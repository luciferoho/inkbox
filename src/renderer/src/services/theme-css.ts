import type { ThemeInfo } from '@shared/types'

/** Typora 主题 CSS 兼容管线（M3 3.1）。
 *
 *  Typora 的做法：整个窗口就是文档，主题 CSS 全局注入，主题用 :root 变量
 *  （--bg-color/--text-color/--primary-color…）+ #write 正文容器 + 相对 url
 *  引用「同名资源文件夹」里的字体图片，@import 拆分文件。
 *
 *  我们不能照搬全局注入（自绘界面会被 body/button/input 等规则污染），管线为：
 *    1. 内联本地 @import（环检测）；远程 @import 保留
 *    2. 相对 url() → theme-resource://t/<路径>（导出模式内联为 data URL）
 *    3. 选择器作用域化：html/body/#write/content → :is(.md-preview,.luci-prose)，
 *       其余裸选择器加该前缀；:root 与 @font-face/@keyframes 原样
 *    4. 双向变量桥：前置别名（主题引用但未定义的变量落回我们的令牌）+
 *       后置取值（主题定义的变量扩散到我们的设计令牌，整个应用跟主题走） */

/** 内容容器作用域。类名重复三遍是为了把特异性抬到 (0,3,x)：
 *  主题规则必须压过内置内容样式——dev 下 Vite 可能在主题 style 之后才注入
 *  组件 CSS（如 wysiwyg.css 的 .wysiwyg-host .luci-prose pre），同特异性会让
 *  主题的表格/代码样式被内置样式盖掉（sonnet 实测）。 */
const SCOPE = ':is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)'

/** 剥掉全部块注释：仅用于「分析」通道（变量收集/字号探测/cm 色提取）。
 *  主题包常用注释保留多套可选配置（phycat 的 --autonum 整段注释），
 *  裸正则会把注释里的定义当真——Typora 不生效的变量我们也不能生效。 */
export function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, ' ')
}

/* ---------- 相对路径工具 ---------- */

function dirnameOf(file: string): string {
  const i = file.lastIndexOf('/')
  return i < 0 ? '' : file.slice(0, i)
}

/** 以 dir 为基准解析相对路径（不请求文件系统，纯字符串归一） */
function resolveRel(dir: string, rel: string): string {
  const raw = rel.replace(/\\/g, '/').replace(/^\.\//, '')
  const parts = (dir ? dir.split('/') : [])
  for (const seg of raw.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

function encodeRelPath(rel: string): string {
  return rel.split('/').map(encodeURIComponent).join('/')
}

/* ---------- 1. 内联 @import ---------- */

async function inlineImports(file: string, seen: Set<string>, depth: number): Promise<string> {
  if (depth > 6 || seen.has(file)) return ''
  seen.add(file)
  const css = await window.api.theme.readCss(file)
  if (css === null) return ''
  const dir = dirnameOf(file)
  const jobs: Promise<string>[] = []
  const out = css.replace(
    /@import\s+(?:url\(\s*(['"]?)([^'")]+)\1\s*\)|(['"])([^'"]+)\3)\s*[^;]*;/g,
    (whole, _q1, u1, _q2, u2) => {
      const target = (u1 ?? u2) as string | undefined
      if (!target) return whole
      if (/^(https?:)?\/\//i.test(target) || /^data:/i.test(target)) return whole // 远程/内联保留
      const rel = resolveRel(dir, target)
      if (!rel.toLowerCase().endsWith('.css')) return whole
      const idx = jobs.length
      jobs.push(inlineImports(rel, seen, depth + 1))
      return `\u0000IMPORT${idx}\u0000`
    }
  )
  const inlined = await Promise.all(jobs)
  return out.replace(/\u0000IMPORT(\d+)\u0000/g, (_, i) => `\n/* inlined @import */\n${inlined[Number(i)]}\n`)
}

/* ---------- 2. url() 重写 ---------- */

const SKIP_URL = /^(data:|https?:|\/\/|#|about:)/i

async function toDataUrl(url: string): Promise<string | null> {
  try {
    const res = await fetch(url)
    if (!res.ok) return null
    const buf = new Uint8Array(await res.arrayBuffer())
    let bin = ''
    for (let i = 0; i < buf.length; i += 0x8000) {
      bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
    }
    const mime = res.headers.get('content-type') ?? 'application/octet-stream'
    return `data:${mime};base64,${btoa(bin)}`
  } catch {
    return null
  }
}

/** 重写本地相对 url()；preview → 协议 URL，export → data URL 内联（打印页无协议上下文风险） */
async function rewriteUrls(css: string, dir: string, mode: 'preview' | 'export'): Promise<string> {
  const jobs: Promise<string | null>[] = []
  const replaced = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (whole, _q, raw) => {
    const val = raw.trim()
    if (!val || SKIP_URL.test(val)) return whole
    const rel = resolveRel(dir, val)
    if (!rel) return whole
    const url = `theme-resource://t/${encodeRelPath(rel)}`
    if (mode === 'preview') return `url('${url}')`
    const idx = jobs.length
    jobs.push(toDataUrl(url))
    return `\u0000URL${idx}\u0000`
  })
  if (jobs.length === 0) return replaced
  const datas = await Promise.all(jobs)
  return replaced.replace(/\u0000URL(\d+)\u0000/g, (_, i) => {
    const d = datas[Number(i)]
    return d ? `url('${d}')` : "url('')"
  })
}

/* ---------- 3. 选择器作用域化 ---------- */

/** 把注释替换成占位符，处理完再还原（版权头等注释要保留） */
function protectComments(css: string): { text: string; restore: (s: string) => string } {
  const kept: string[] = []
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => {
    kept.push(m)
    return `\u0000C${kept.length - 1}\u0000`
  })
  return { text, restore: (s) => s.replace(/\u0000C(\d+)\u0000/g, (_, i) => kept[Number(i)]) }
}

/** 任务勾选态兄弟选择器桥：Typora 的 checkbox 是 li 直接子节点、与段落是兄弟，
 *  主题用 `input:checked + p` 做「勾选后文字变灰/划线」（phycat 的任务完成态、
 *  `input[type=checkbox] + p` 的划线生长底）；我们的 checkbox 在段落内部，
 *  兄弟关系不成立——转成 li:has(input...) 后代判定，声明的落点同为该段落。
 *  返回 null 表示不匹配（含伪元素/无 task 语境的照原样走通用管线） */
function bridgeTaskSibling(sel: string): string | null {
  const inputAt = sel.search(/(^|[^\w-])input(?![\w-])/i)
  if (inputAt < 0 || !/task-list-item/i.test(sel.slice(0, inputAt))) return null
  const m = sel.slice(inputAt).match(/^\s*(input(?![\w-])[^{}+~]*?)\s*([+~])\s*([^{}+~][^{}]*)$/i)
  if (!m) return null
  const chain = m[3].trim()
  if (/task-list-item/i.test(chain)) return null
  return `:is(li.task-list-item, li[data-item-type='task']):has(${m[1].trim()}) ${chain}`
}

/** 单个选择器 → 作用域化。
 *  选择器里的注释（如 `/*核心变量*​/ :root`）直接剥掉再判定，否则占位符
 *  会破坏 :root/前缀判定，产出永远匹配不到的选择器。
 *  :root 也作用域化：主题常在里面重定义 --font-ui/--font-mono，全局注入会
 *  把应用界面字体一起改掉；限制在内容容器后变量仍向内容后代继承，
 *  应用级配色另由 typoraValueBridge 映射。 */
function scopeSelector(sel: string): string {
  let s = sel.replace(/\u0000C\d+\u0000/g, '').trim()
  if (!s) return s
  // 状态前缀（:root[data-theme='dark'] / [data-theme='dark']）：记录在 <html>
  // 上的属性，作用域化后必须保留在根节点侧，内容容器挂在它后面
  let statePrefix = ''
  const stateMatch = s.match(/^(:root)?(\[[^\]]*data-theme[^\]]*\])([\s>+~]*)/i)
  if (stateMatch) {
    statePrefix = `:root${stateMatch[2]}`
    s = s.slice(stateMatch[0].length).trim()
    if (!s) return `${statePrefix} ${SCOPE}`
  }
  // 任务勾选态兄弟选择器桥（必须在通用替换前：桥产物里 task-list-item 已
  // 消化成 :is() 形态，不再吃裸类替换）
  const bridged = bridgeTaskSibling(s)
  if (bridged) s = bridged
  // :root / html / body / #write / content / .write（Typora 正文容器别名）→ SCOPE；
  // .md-fences（Typora 代码块）→ pre（我们的代码块同样是 pre 元素）。
  // .CodeMirror-lines 不映射：那是 CodeMirror 的行内层，主题常给它带底色
  // （lightmind 的 background !important 曾整层漏进围栏 code）；字号/字族
  // 已由 extractCmWrapperStyle / linesRule 提取成令牌，规则本体放行不命中即可
  const out = s
    .replace(
      /(^|[\s>+~(])(:root|html|body|content|#write|\.write)(?![\w-])/gi,
      (_m, pre) => `${pre}${SCOPE}`
    )
    // front matter：Typora 是 pre.md-meta-block，即显侧是 div.fm-block——
    // 复合映射后主题的 YAML 卡样式（虚线框/YAML 角标）两种 DOM 都命中
    .replace(
      /(^|[\s>+~(])pre\.md-meta-block(?![\w-])/gi,
      '$1:is(pre.md-meta-block, .fm-block)'
    )
    // pre.md-fences 复合写法先剥类（night 等官方主题），再于通用替换兜底——
    // 否则 `.md-fences → pre` 会产出非法的 prepre，整条规则作废（底色丢失）。
    // 两处都排除 md-meta-block：裸 pre/类映射不能命中 front matter（nord 的
    // .md-fences 底色在 Typora 里不会染到元信息块，这里同样不能）
    .replace(/(^|[\s>+~(])pre\.md-fences(?![\w-])/gi, '$1pre:not(.md-meta-block)')
    .replace(/\.md-fences(?![\w-])/gi, 'pre:not(.md-meta-block)')
    // thead 桥：Typora 表格有 thead，即显（ProseMirror）表头行在 tbody 首行——
    // 主题给 thead/thead tr 的表头配色（lightmind/sonnet/kiro/vue/newsprint…）
    // 不桥接则即显侧整行丢失。先桥「thead tr」成对形式（tr 不能嵌 tr），
    // 再桥裸 thead；:is 取两侧各自命中的分支
    .replace(/(^|[\s>+~(])thead\s+tr(?![\w-])/gi, '$1:is(thead tr, tr:first-child)')
    .replace(/(^|[\s>+~(])thead(?![\w-])/gi, '$1:is(thead, tr:first-child)')
    // Typora 惯用内部类 → 我们预览/即显两侧 DOM 都命中的等价物
    // .md-heading 是 Typora 阅读视图给标题加的类（预览渲染不带）；剥掉后
    // 主题的 h3-h6 尾部图标等规则才能命中（phycat 实测全部图标丢失）。
    // .md-focus 等编辑态类不剥：阅读视图本就不该命中
    .replace(/(^|[\s>+~(])h([1-6])\.md-heading(?![\w-])/gi, '$1h$2')
    .replace(/\.md-table(?![\w-])/gi, 'table')
    .replace(/\.md-footnote(?![\w-])/gi, '.footnote-ref')
    .replace(
      /\.md-task-list-item(?![\w-])/gi,
      ":is(li.task-list-item, li[data-item-type='task'])"
    )
  const scoped = (() => {
    const scopePat = SCOPE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const onlyScope = new RegExp(`^${scopePat}([\\s>+~]+${scopePat})*$`, 'i')
    const t = out.trim()
    if (onlyScope.test(t)) return SCOPE.trim()
    if (t.startsWith(SCOPE) || t.startsWith(':root') || t.startsWith('[')) return t
    return `${SCOPE} ${t}`
  })()
  // .md-fences 的装饰性伪元素（orangeheart 的 mac 圆点条、语言徽标等）依赖
  // CodeMirror 包装 DOM，直接叠到普通 pre 上会盖住首行代码——丢弃
  if (/::?(before|after)\s*$/i.test(s.trim())) {
    const stripped = scoped.replace(/::?(before|after)\s*$/i, '').trim()
    if (stripped === 'pre:not(.md-meta-block)' || stripped.endsWith(' pre:not(.md-meta-block)')) {
      return ''
    }
  }
  return statePrefix ? `${statePrefix} ${scoped}` : scoped
}

/** 顶层逗号切分（忽略 :is()/:not() 等括号内逗号） */
function splitTopLevel(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of list) {
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth--
    if (ch === ',' && depth === 0) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  parts.push(cur)
  return parts
}

/** 选择器列表（顶层逗号切分）逐个作用域化 */
function scopeSelectorList(list: string): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const p of splitTopLevel(list)) {
    const t = scopeSelector(p).trim()
    if (t && !seen.has(t)) {
      seen.add(t)
      out.push(t)
    }
  }
  return out.join(', ')
}

/** 只对「选择器主体就是页面/正文容器本身」的规则做声明让位。
 *  #write p / .write th 这类后代规则必须原样保留——否则主题的段落缩进、
 *  表格单元格 padding、表头边框会被一起删掉（sonnet 实测：整张表退化成
 *  内置样式）。混合列表（容器 + 后代）按保守处理：保留声明。 */
function allContainerSubjects(head: string): boolean {
  const parts = splitTopLevel(head)
    .map((p) => p.replace(/\u0000C\d+\u0000/g, '').trim())
    .filter(Boolean)
  if (parts.length === 0) return false
  return parts.every((p) => {
    const last = p.split(/[\s>+~]+/).filter(Boolean).pop() ?? ''
    return /^(?::root|html|body|#write|\.write|content)(?:\[[^\]]*\])?$/.test(last)
  })
}

/** 丢弃页面级/容器级的有害声明：
 *  - margin/padding：html/body 的页面留白会把容器内边距清零
 *  - display/flex/gap：Typora 用 #write{display:flex;gap} 排版，套到我们的
 *    容器会破坏块级流（空行占位/表格包装器/前置元数据块全部变形）
 *  - background(-color/-image)：页面底色已由令牌桥接管；容器再叠主题页面底色
 *    会在纸卡上出现「内容列 + 两侧异色竖带」（sonnet 实测） */
function stripContainerDecls(body: string): string {
  return body
    .replace(/(^|[;{\n])\s*(margin|padding)(?:-(?:top|right|bottom|left))?\s*:[^;}]*;?/gi, '$1')
    .replace(
      /(^|[;{\n])\s*(display|gap|row-gap|column-gap|flex(?:-(?:direction|wrap|flow|grow|shrink|basis))?)\s*:[^;}]*;?/gi,
      '$1'
    )
    .replace(/(^|[;{\n])\s*background(?:-color|-image)?\s*:[^;}]*;?/gi, '$1')
}

/** 主题容器的 flex 纵向间距（`#write{display:flex;flex-direction:column;gap}`
 *  是 Typora 主题的常见排版约定，sonnet 即此）：gap 被 stripContainerDecls
 *  剥离后块间距全丢——sonnet 实测 p margin 全 0、代码块贴正文、标题负 margin
 *  叠进正文（用户反馈「过于拥挤」）。记下行间距值，由 processThemeCss 在
 *  CONTENT_FINAL 之后补相邻块 margin-top，语义等同 gap。 */
let themeFlexGap: string | null = null

function containerRowGap(body: string): string | null {
  const disp = body.match(/(?:^|[;{\n])\s*display\s*:\s*([^;}]+)/i)
  if (!disp || !/\bflex\b/i.test(disp[1])) return null
  const dir = body.match(/(?:^|[;{\n])\s*flex-direction\s*:\s*([^;}]+)/i)
  if (dir && !/column/i.test(dir[1])) return null // 横向 flex 的 gap 是列间距，不补
  const row = body.match(/(?:^|[;{\n])\s*row-gap\s*:\s*([^;}]+)/i)
  if (row) return row[1].trim()
  const g = body.match(/(?:^|[;{\n])\s*gap\s*:\s*([^;}]+)/i)
  if (!g) return null
  const first = g[1].trim().split(/[\s/]+/)[0] ?? ''
  // normal 等关键字没有长度语义，写进 margin 声明是非法的
  return /^(normal|initial|inherit|unset|revert)$/i.test(first) ? null : first
}

/** 注释占位符（protectComments 产物，NUL 包裹的 C<n>）整体剥离。
 *  源码用 fromCharCode 构造，避免转义写法 */
const commentHolderRe = new RegExp(String.fromCharCode(0) + 'C[0-9]+' + String.fromCharCode(0), 'g')

/** 遍历块结构做作用域化；@font-face/@keyframes 等原样，@media/@supports 递归。
 *  nested：@media 等内层——gap 捕获只认顶层容器规则（打印媒体里的 gap
 *  不能决定屏幕排版节奏） */
function scopeBlocks(css: string, nested = false): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) {
      out += css.slice(i)
      break
    }
    const head = css.slice(i, open)
    const openHead = head.lastIndexOf(';')
    const headPart = openHead >= 0 ? head.slice(openHead + 1) : head
    // 找配对右括号（主题 CSS 里普通规则体不会再嵌套 {}，@media 会——统一计数）
    let depth = 1
    let j = open + 1
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') depth--
      j++
    }
    const body = css.slice(open + 1, j - 1)
    // head 里可能残留前一条无块语句（@import/@charset 的 ;）：前缀原样保留
    const headPrefix = openHead >= 0 ? head.slice(0, openHead + 1) : ''
    // 注释占位符会破坏 ^@ 判定（注释后跟 @media 会掉进普通规则分支，产出
    // `:is(scope) @media print` 非法样式、打印规则整体丢失）：判定前先剥占位符
    const at = headPart.replace(commentHolderRe, '').trim().match(/^@([\w-]+)/)
    if (at) {
      const name = at[1].toLowerCase()
      if (name === 'media' || name === 'supports' || name === 'container' || name === 'layer' || name === 'scope') {
        out += headPrefix + headPart + '{' + scopeBlocks(body, true) + '}'
      } else {
        out += headPrefix + headPart + '{' + body + '}' // @font-face/@keyframes/@property 等原样
      }
    } else {
      // 容器本身（html/body/#write/:root/.write）的页面盒模型/布局/底色声明让位；
      // 后代规则（#write p、.write th…）原样保留
      const isContainer = allContainerSubjects(headPart)
      if (isContainer && !nested) {
        const gap = containerRowGap(body)
        if (gap) themeFlexGap = gap
      }
      const decls = isContainer ? stripContainerDecls(body) : body
      const scopedSel = scopeSelectorList(headPart.trim())
      if (!scopedSel.trim()) {
        // 选择器整体被丢弃（如 .md-fences 的装饰性 ::before/::after）
        out += headPrefix
      } else {
        out += headPrefix + scopedSel + ' {' + decls + '}'
      }
    }
    i = j
  }
  return out
}

function scopeThemeCss(css: string): string {
  const { text, restore } = protectComments(css)
  return restore(scopeBlocks(text))
}

/* ---------- 3.5 rem 基准换算 ---------- */

/** 主题根字号（rem 基准）：顶层 html/:root 规则里的 font-size（px）。
 *  作用域化后 html 规则不再作用于真实根元素，而 rem 永远按真实根解析——
 *  blubook（14px）/ nord（18px）这类改根字号的主题，全部 rem 字号会整体
 *  偏大/偏小 12–14%。这里读出主题想要的基准，由 convertRem 把 rem 换算成
 *  等值 px（基准 16px 的主题是恒等变换，不做替换）。
 *  @media 内的 html font-size（如 vue 打印时 13px）不改屏幕 rem 基准，跳过。 */
function themeRootFontSize(css: string): number | null {
  let root: number | null = null
  let i = 0
  while (i < css.length) {
    const open = css.indexOf('{', i)
    if (open < 0) break
    const headStart = Math.max(css.lastIndexOf('}', open), css.lastIndexOf(';', open)) + 1
    const head = css.slice(headStart, open).trim()
    let depth = 1
    let j = open + 1
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++
      else if (css[j] === '}') depth--
      j++
    }
    const body = css.slice(open + 1, j - 1)
    if (!head.startsWith('@') && /(^|[\s,>+~])(html|:root)(?![\w-])/i.test(head)) {
      const m = body.match(/(?:^|;)\s*font-size\s*:\s*(\d*\.?\d+)px/i)
      if (m) root = Number(m[1]) // 同文件多条 html 字号规则按级联取最后一条
    }
    i = j
  }
  return root
}

/** rem → px 换算（含变量定义值与 calc 内的 rem；url() 里带数字 rem 的文件名
 *  属天文数字级别的巧合，不设防） */
function convertRem(css: string, rootPx: number): string {
  if (!rootPx || Math.abs(rootPx - 16) < 0.01) return css
  return css.replace(/(-?\d*\.?\d+)rem\b/gi, (_m, n: string) => {
    const px = Number(n) * rootPx
    return `${Math.round(px * 100) / 100}px`
  })
}

/* ---------- 4. 双向变量桥 ---------- */

/** 应用自身的设计令牌（M3）：主题定义了同名变量时原样接管 */
const APP_TOKENS = [
  '--bg',
  '--bg-rail',
  '--surface',
  '--surface-2',
  '--border',
  '--win-border',
  '--text',
  '--text-2',
  '--accent',
  '--accent-strong',
  '--accent-soft',
  '--selection',
  '--danger',
  '--ok',
  '--code-bg',
  '--code-bar',
  '--code-fg',
  '--code-edge',
  '--code-comment',
  '--code-keyword',
  '--code-string',
  '--code-number',
  '--code-title',
  '--code-attr',
  '--code-type',
  '--code-deletion',
  '--inline-code-bg',
  '--inline-code-fg',
  '--inline-code-border'
]

const CODE_TOKENS = [
  '--code-bg',
  '--code-bar',
  '--code-fg',
  '--code-edge',
  '--code-comment',
  '--code-keyword',
  '--code-string',
  '--code-number',
  '--code-title',
  '--code-attr',
  '--code-type',
  '--code-deletion'
]

/** 需要做可读性兜底的语法前景令牌（背景/描边类不参与） */
const SYNTAX_TOKENS = [
  '--code-fg',
  '--code-comment',
  '--code-keyword',
  '--code-string',
  '--code-number',
  '--code-title',
  '--code-attr',
  '--code-type',
  '--code-deletion'
]

/** 明暗兜底令牌：主题只给了主色时，代码块/图标/危险色等仍要跟主题明暗一致。
 *  值与 base.css 的双主题调色板对齐（主题自己定义的同名令牌优先） */
const POLARITY_LIGHT: Record<string, string> = {
  '--bg': '#faf5ee',
  '--bg-rail': '#f4eadc',
  '--surface': '#fffef5',
  '--surface-2': '#f7eddf',
  '--border': '#eaddc8',
  '--win-border': '#aaaaaa',
  '--text': '#342e27',
  '--text-2': '#6e6555',
  '--accent': '#2c7281',
  '--accent-strong': '#1f5a68',
  '--accent-soft': 'rgba(44, 115, 130, 0.1)',
  '--selection': 'rgba(104, 176, 192, 0.36)',
  '--danger': '#c0524a',
  '--ok': '#3a8a6a',
  '--shadow-card': '0 1px 3px rgba(64, 48, 38, 0.06), 0 10px 28px rgba(64, 48, 38, 0.07)',
  '--shadow-pop': '0 2px 6px rgba(64, 48, 38, 0.08), 0 16px 40px rgba(64, 48, 38, 0.13)',
  '--code-bg': '#f8eee0',
  '--code-bar': '#efe4d1',
  '--code-fg': '#342e27',
  '--code-edge': 'rgba(52, 46, 39, 0.09)',
  '--code-comment': '#7e8986',
  '--code-keyword': '#a85a3f',
  '--code-string': '#557d4f',
  '--code-number': '#9a6a2a',
  '--code-title': '#2f6b94',
  '--code-attr': '#8a6a33',
  '--code-type': '#7560a3',
  '--code-deletion': '#c0524a'
}

const POLARITY_DARK: Record<string, string> = {
  '--bg': '#131a1c',
  '--bg-rail': '#0e1416',
  '--surface': '#1a2225',
  '--surface-2': '#222c2f',
  '--border': '#2c373a',
  '--win-border': '#555555',
  '--text': '#c8d0ce',
  '--text-2': '#8a9693',
  '--accent': '#74c0cf',
  '--accent-strong': '#97d3de',
  '--accent-soft': 'rgba(116, 192, 207, 0.13)',
  '--selection': 'rgba(86, 160, 178, 0.42)',
  '--danger': '#e2837b',
  '--ok': '#6fc2a0',
  '--shadow-card': '0 1px 3px rgba(0, 0, 0, 0.3), 0 10px 28px rgba(0, 0, 0, 0.26)',
  '--shadow-pop': '0 2px 6px rgba(0, 0, 0, 0.34), 0 16px 40px rgba(0, 0, 0, 0.46)',
  '--code-bg': '#151c1f',
  '--code-bar': '#1c2528',
  '--code-fg': '#c8d0ce',
  '--code-edge': 'rgba(200, 208, 206, 0.1)',
  '--code-comment': '#6f7c79',
  '--code-keyword': '#e0937a',
  '--code-string': '#9cc48f',
  '--code-number': '#e0ad6c',
  '--code-title': '#85b8e0',
  '--code-attr': '#d4b47c',
  '--code-type': '#b9a3e0',
  '--code-deletion': '#e2837b'
}

/** 后置取值桥：主题定义的 Typora 变量值 → 我们的设计令牌（整应用跟随主题） */
const VALUE_BRIDGE: [typora: string, inkbox: string][] = [
  ['--bg-color', '--bg'],
  ['--side-bar-bg-color', '--bg-rail'],
  ['--window-bg-color', '--bg'],
  ['--text-color', '--text'],
  ['--control-text-color', '--text-2'],
  ['--primary-color', '--accent'],
  ['--accent-color', '--accent'],
  ['--primary-color-dark', '--accent-strong'],
  ['--a-color', '--accent-strong'],
  ['--link-color', '--accent-strong'],
  ['--link-hover-color', '--accent-strong'],
  // sonnet：围栏代码块用 --pre-bg-color（半透明白），--code-bg-color 是行内代码的淡染；
  // 块底色优先取 --pre-bg-color（存在时），行内底色始终取 --code-bg-color
  ['--pre-bg-color', '--code-bg'],
  ['--code-bg-color', '--code-bg'],
  ['--code-bg-color', '--inline-code-bg'],
  ['--code-border', '--inline-code-border'],
  ['--surface-code', '--code-bg'],
  ['--code-text-color', '--code-fg'],
  ['--code-text', '--code-fg'],
  ['--code-border-color', '--code-edge'],
  ['--code-border', '--code-edge'],
  ['--code-toolbar', '--code-bar'],
  // sonnet 等主题的自有命名
  ['--font-color', '--text'],
  ['--pre-border-color', '--code-edge'],
  ['--pre-inputfont-color', '--code-fg'],
  ['--code-font-color', '--inline-code-fg'],
  ['--code-muted-color', '--code-comment'],
  ['--code-comment-color', '--code-comment'],
  ['--code-muted', '--code-comment'],
  ['--code-keyword-color', '--code-keyword'],
  ['--code-string-color', '--code-string'],
  ['--code-number-color', '--code-number'],
  ['--code-symbol-color', '--code-attr'],
  ['--code-operator', '--code-attr'],
  ['--code-property', '--code-title'],
  ['--code-variable', '--code-fg'],
  ['--code-tag', '--code-keyword'],
  ['--code-type-color', '--code-type'],
  ['--bg-inline-code', '--inline-code-bg'],
  ['--inline-code-bg', '--inline-code-bg'],
  ['--inline-code-bg-color', '--inline-code-bg'],
  ['--inline-code-color', '--inline-code-fg'],
  ['--inline-code-text', '--inline-code-fg'],
  ['--inline-code-border-color', '--inline-code-border'],
  ['--border-color', '--border'],
  ['--select-text-bg-color', '--selection'],
  ['--selection-color', '--selection'],
  // 应用令牌同名直通（esther / lightmind 这类主题直接用了我们的命名）
  ...APP_TOKENS.map((t) => [t, t] as [string, string])
]

/** 颜色解析：返回 [r, g, b, a]（a 缺省 1）。无法解析返回 null */
function parseColor(v: string): [number, number, number, number] | null {
  const s = v.trim()
  const hex = s.match(/^#([0-9a-f]{3,8})$/i)
  if (hex) {
    const h = hex[1]
    if (h.length === 3 || h.length === 4) {
      const rgb = [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16))
      const a = h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1
      return [rgb[0], rgb[1], rgb[2], a]
    }
    if (h.length >= 6) {
      const rgb = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16))
      const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1
      return [rgb[0], rgb[1], rgb[2], a]
    }
  }
  const rgb = s.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const p = rgb[1].split(/[,\s/]+/).map(Number)
    if (p.length >= 3 && p.slice(0, 3).every((n) => Number.isFinite(n))) {
      const a = p.length >= 4 && Number.isFinite(p[3]) ? p[3] : 1
      return [p[0], p[1], p[2], a]
    }
  }
  return null
}

/** 半透明色在底色上的合成结果（backdrop 须为不透明） */
function compositeOver(v: string, backdrop: [number, number, number, number]): [number, number, number, number] | null {
  const c = parseColor(v)
  if (!c) return null
  if (c[3] >= 1) return c
  return [
    c[0] * c[3] + backdrop[0] * (1 - c[3]),
    c[1] * c[3] + backdrop[1] * (1 - c[3]),
    c[2] * c[3] + backdrop[2] * (1 - c[3]),
    1
  ]
}

function isLightColor(v: string, backdrop?: string): boolean {
  const bd = (backdrop && parseColor(backdrop)) || [255, 255, 255, 1]
  const c = compositeOver(v, bd as [number, number, number, number])
  if (!c) return true
  return (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255 > 0.5
}

/** WCAG 相对亮度（只用于判定「语法色在代码底上还能不能看清」） */
function relativeLuminance(c: [number, number, number]): number {
  const [r, g, b] = c.map((x) => {
    const s = x / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrastRatio(a: [number, number, number], b: [number, number, number]): number {
  const l1 = relativeLuminance(a)
  const l2 = relativeLuminance(b)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

/** Typora 的代码块语法色大多走 CodeMirror 类名（.cm-keyword 等）而不是
 *  --code-* 变量；把主题里 .cm-* 规则的颜色提取到我们的高亮令牌（缺席才补），
 *  高亮观感才能与 Typora 一致（sonnet 实测：紫关键字/绿字符串/红属性）。 */
const CM_TOKEN_MAP: [RegExp, string][] = [
  [/^comment$|^meta$/, '--code-comment'],
  [/^keyword$|^builtin$/, '--code-keyword'],
  [/^string$|^string-2$/, '--code-string'],
  [/^number$|^atom$/, '--code-number'],
  [/^attribute$|^property$|^qualifier$|^link$/, '--code-attr'],
  [/^def$/, '--code-type'],
  [/^tag$/, '--code-keyword'],
  [/^header$/, '--code-title'],
  [/^variable$|^operator$|^bracket$/, '--code-fg']
]

function extractCmTokenColors(css: string, set: Map<string, string>, defs: Map<string, string>): void {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1]
    // Typora 源码模式调色板（.cm-s-typora-default / #typora-source）不是内容
    // 围栏的配色（blubook 内嵌了一套 Source Code Pro 绿字调色板，混进来会把
    // 围栏前景染成源码模式的绿），一律排除
    if (/cm-s-typora-default|typora-source|#typora-/.test(sel)) continue
    const cmHits = [...sel.matchAll(/\.cm-([\w-]+)/g)]
    if (cmHits.length === 0) continue
    const colorHit = m[2].match(/(?:^|;)\s*color\s*:\s*([^;!}]+)/i)
    if (!colorHit) continue
    // 一条规则常带多个 cm 类（.cm-tag,.cm-attribute,.cm-property{...}），逐个尝试
    for (const cm of cmHits) {
      for (const [re, token] of CM_TOKEN_MAP) {
        if (!re.test(cm[1]) || set.has(token)) continue
        let v = colorHit[1].replace(/!important/i, '').trim()
        if (/^var\(/i.test(v)) {
          const inner = defs.get(v.slice(4, -1).trim())
          if (!inner) continue
          v = inner
        }
        if (parseColor(v)) set.set(token, v)
        break
      }
    }
  }
}

/** CodeMirror 包装层的围栏外形：blubook 等主题把代码块底色/前景/圆角写在
 *  .cm-s-inner.CodeMirror（或裸 .CodeMirror / -gutters）上而不是 .md-fences，
 *  不提取会出现「深藏青代码块变白底」的重大观感偏差。仅在对应令牌缺席时兜底，
 *  排除 Typora 源码模式（#typora-source 等）的编辑器规则。 */
function extractCmWrapperStyle(css: string, set: Map<string, string>, defs: Map<string, string>): void {
  const resolve = (v: string): string | null => {
    let out = v.replace(/!important/i, '').trim()
    if (/^var\(/i.test(out)) {
      const inner = defs.get(out.slice(4, -1).trim())
      if (!inner) return null
      out = inner.trim()
    }
    return out || null
  }
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1]
    // 源码模式/选区/光标等不是围栏盒子的外观：CodeMirror-selected 的底色是
    // 文本选中高亮（blubook 的 #5b808d），误提取会把围栏底染成选区色；
    // 语法色规则（.cm-s-inner .cm-error 的红底等）同理——只认选择器终点
    // 就是包装层自身的规则
    if (
      /cm-s-typora-default|#[\w-]*source|#typora-|\.typora-|CodeMirror-selected|CodeMirror-cursor|CodeMirror-activeline|CodeMirror-highlight|CodeMirror-crosshair/i.test(
        sel
      )
    ) {
      continue
    }
    if (/(\.cm-s-inner|\.CodeMirror)\s+\.cm-[\w-]/i.test(sel)) continue
    // 带伪元素的选择器（::selection/::-moz-selection/::before…）画的是
    // 选区/装饰不是盒子外观，一并跳过（blubook 的 ::selection 10% 白实测漏网）
    if (/::/.test(sel)) continue
    // .CodeMirror-lines/.CodeMirror-selected 等由别的通道处理，不算包装层
    if (!/\.cm-s-inner|\.CodeMirror(?![\w-])/.test(sel)) continue
    const pick = (re: RegExp): string | null => {
      const hit = m[2].match(re)
      return hit ? resolve(hit[1]) : null
    }
    const bg = pick(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;!}]+)/i)
    // 后规则覆盖先规则（级联顺序）：主题常有同选择器的成对规则，后者修正
    // 前者——phycat 基座第一条 .cm-s-inner.CodeMirror 误写 background-color:
    // #fa0303，Typora 里被后面的 #f8f8f8 按顺序盖掉；取首条会把红色提进
    // --code-bg 染红整个代码块
    if (bg && parseColor(bg)) set.set('--code-bg', bg)
    const fg = pick(/(?:^|;)\s*color\s*:\s*([^;!}]+)/i)
    if (fg && parseColor(fg)) set.set('--code-fg', fg)
    const radius = pick(/(?:^|;)\s*border-radius\s*:\s*([^;!}]+)/i)
    if (radius) set.set('--code-radius', radius)
    // 围栏内间距/字族/字号：Typora 围栏的 padding 在 CodeMirror 包装层上
    //（phycat: 20px 12px 12px 20px + CascadiaCode），不提取则代码块贴边、
    // 字体退回内置默认——与 Typora 同主题观感差一截。行内层（.CodeMirror-lines）
    // 的字号由别处提取且优先，这里只在缺席时补。
    // padding 按 CodeMirror 实际展开记每侧：包装层值 + CM 默认内层
    //（.CodeMirror-lines 4px 上下 + 行 0 4px 左右）才是 Typora 代码文字的真实内距
    const pad = pick(/(?:^|;)\s*padding\s*:\s*([^;!}]+)/i)
    if (pad) {
      const parts = pad.replace(/!important/i, '').trim().split(/\s+/)
      if (parts.length <= 4 && parts.every((p) => /^[-\d.\w%]+$/.test(p))) {
        const [t, r = t, b = t, l = r] = parts
        // 包装层内距全 0（sonnet 的 .CodeMirror pre{padding:0} 会命中这里）：
        // 没有可搬走的内距，fenceChrome 再把 pre 归零只会丢掉主题写在
        // .md-fences 上的真实内距（sonnet 14px → 实测内容贴边 1px）——视为缺席，
        // pre 保留主题自身 padding（与 Typora 一致：fences 内距 + CM 内距本就叠加）
        const allZero = [t, r, b, l].every((v) => parseFloat(v) === 0)
        if (!allZero) {
          const plus4 = (v: string) => `calc(${v} + 4px)`
          set.set('--code-pad-t', plus4(t))
          set.set('--code-pad-r', plus4(r))
          set.set('--code-pad-b', plus4(b))
          set.set('--code-pad-l', plus4(l))
        }
      } else {
        set.set('--code-pad', pad) // 复杂值原样兜底
      }
    }
    const ff = pick(/(?:^|;)\s*font-family\s*:\s*([^;!}]+)/i)
    if (ff && !set.has('--code-font-family')) set.set('--code-font-family', ff)
    const fsz = pick(/(?:^|;)\s*font-size\s*:\s*([^;!}]+)/i)
    if (fsz && !set.has('--code-font-size')) set.set('--code-font-size', fsz)
  }
}

/** 主题围栏盒内距（.md-fences/pre 本体规则；简写/长手按文档序后者覆盖前者，
 *  与级联同向）。top/sides 缺省 null；sides 取左右较小值（更贴边的一侧决定
 *  下限）。单位原样返回（rem 已过 convertRem，em 运行时按元素字号解析）。
 *  两道过滤（2026-11-05 全主题审计实测）：
 *  ① 只认「末段主体就是围栏/pre 本身」的分组——`.md-fences .CodeMirror-line`
 *     这类后代规则的 padding 属于子元素，算进来会污染真值；
 *  ② 跳过我们 DOM 永不出现的状态（Typora 预览态 .md-fences-with-preview、
 *     focus 态 .md-focus、行元素 .CodeMirror-line、语言限定 [lang=…]、子态
 *     :has(…)）——lightmind 的 `.md-fences-with-preview{padding:0}` 曾按
 *     “后写胜”把 48px 顶距盖成 0、触发误判贴边。`:not(…)` 里的同名条件是
 *     反状态（我们正属该态），必须保留。 */
function fenceBoxPadding(css: string): { top: string | null; sides: string | null } {
  const norm = (v: string): string => (/^[-\d.]+$/.test(v) ? v + 'px' : v)
  const px = (v: string): number => {
    const n = parseFloat(v)
    if (!Number.isFinite(n)) return 0
    return /rem|em/i.test(v) ? n * 16 : n
  }
  const stateful =
    /(?<!:not\()(?<!:has\()(?:\.md-fences-with-preview|\.md-focus|\.CodeMirror-line|\.md-diagram-panel|:has\(|\[[\w-]+(?==))/
  const subjectOk = (part: string): boolean => {
    const seg = part.split(/[\s>+~]+/).filter(Boolean).pop() ?? ''
    if (/::?(?:before|after)\b/i.test(seg)) return false // 伪元素段
    if (/^pre(?![\w.-])/.test(seg)) {
      // pre 本体：裸 pre 或 #write pre（Typora 围栏）。`.md-fences pre` /
      // `.CodeMirror pre` 是围栏内层的 CodeMirror pre（主题用它 padding:0
      // 归零，sonnet 实测会把 .md-fences 的 0.875rem 盖掉），不算主体
      if (/\.md-fences\s/.test(part)) return false
      return !/[\s>+~]/.test(part) || /^#write[\s>+~]/.test(part)
    }
    return /^\.md-fences(?![\w-])/.test(seg)
  }
  let t: string | null = null
  let l: string | null = null
  let r: string | null = null
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parts = m[1].split(',').map((s) => s.trim())
    if (!parts.some((p) => subjectOk(p) && !stateful.test(p))) continue
    const body = m[2]
    const sh = body.match(/(?:^|[;{\n])\s*padding\s*:\s*([^;!}]+)/i)
    if (sh) {
      const p = sh[1].trim().split(/\s+/)
      const [pt, pr = pt, , pl = pr] = p
      t = norm(pt)
      l = norm(pl)
      r = norm(pr)
    }
    const hit = (re: RegExp): string | null => {
      const v = body.match(re)
      return v ? norm(v[1].trim()) : null
    }
    const pt = hit(/(?:^|[;{\n])\s*padding-top\s*:\s*([^;!}]+)/i)
    if (pt) t = pt
    const pl = hit(/(?:^|[;{\n])\s*padding-left\s*:\s*([^;!}]+)/i)
    if (pl) l = pl
    const pr = hit(/(?:^|[;{\n])\s*padding-right\s*:\s*([^;!}]+)/i)
    if (pr) r = pr
  }
  const sides =
    l === null && r === null ? null : l === null ? (r as string) : r === null ? l : px(l) <= px(r) ? l : r
  return { top: t, sides }
}

/** 主题给围栏画了流内头部条带（phycat 的语言条：.md-fences::before 实高
 *  且非 absolute）——条带本身撑起头部空间，浮层标签落在条带里，无需再补
 *  预留带（补了反而把条带压下去、标签浮到条带上方）。 */
function themeHasInFlowStrip(css: string): boolean {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const parts = m[1].split(',').map((s) => s.trim())
    const isFencePseudo = parts.some((p) => /^\.md-fences\b[^ >+~]*::?(?:before|after)$/i.test(p))
    if (!isFencePseudo) continue
    const body = m[2]
    if (/content\s*:\s*none\b/i.test(body)) continue // content:none 不生成盒
    if (/position\s*:\s*(?:absolute|fixed)/i.test(body)) continue // 绝对定位不吃流内高度
    const h = body.match(/(?:^|[;{\n])\s*height\s*:\s*([-\d.]+)(px|rem|em)?/i)
    if (!h) continue
    const px = parseFloat(h[1]) * (/^(?:rem|em)$/i.test(h[2] ?? 'px') ? 16 : 1)
    if (px >= 24) return true
  }
  return false
}

/** [data-theme='dark'] 属性选择器（含无引号写法）——与主进程扫描器
 *  detectDualTone 同口径 */
const DARK_POLARITY_SEL = /data-theme\s*=\s*(['"]?)dark\1\s*(?=\])/i

/** 暗色极性块里的变量定义（首现优先）：选择器含 [data-theme=dark] 的规则块。
 *  叶子块扫描，@media 内层也能命中；只在剥注释后的文本上做。 */
function collectDarkDefs(css: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!DARK_POLARITY_SEL.test(m[1])) continue
    for (const d of m[2].matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
      if (!out.has(d[1])) out.set(d[1], d[2].trim())
    }
  }
  return out
}

/** 桥接源键集合：dark 块定义了其中任意一个才认为主题真的提供暗色令牌集
 *  （只在暗色块里写无关变量不算双极性） */
const BRIDGE_SOURCES = new Set(VALUE_BRIDGE.map(([from]) => from))

/** 令牌集构建（typoraValueBridge 的收集主体）：css（已剥注释）/defs（变量表）/
 *  polarity 由调用方给定。双极性主题浅/深各构建一次（dark pass 传 overrides=
 *  dark 块定义表）；单极性主题与原行为一致。 */
function buildTokenSet(
  css: string,
  defs: Map<string, string>,
  polarity: 'light' | 'dark',
  overrides?: Map<string, string>
): { set: Map<string, string>; panelSkin: string; light: boolean } {
  // 桥接值为 var() 引用时就地解析，解析不到（变量定义在非全局选择器上）
  // 就跳过该条，绝不能把未定义引用写进我们的令牌（会把 --bg 变成空值，
  // 整应用丢底色）
  const resolve = (value: string, depth = 0): string | null => {
    const v = value.trim()
    if (!v) return null
    if (!/^var\(--[\w-]+\)$/i.test(v)) return v
    if (depth >= 4) return null
    const inner = defs.get(v.slice(4, -1).trim())
    return inner ? resolve(inner, depth + 1) : null
  }
  const valueOf = (name: string): string | null => {
    const raw = defs.get(name)
    return raw === undefined ? null : resolve(raw)
  }

  const set = new Map<string, string>()
  // 暗色直定义优先入表：VALUE_BRIDGE 的 Typora 别名映射（--bg-color→--bg 等）
  // 排在前面，浅色 :root 的别名值会把 dark pass 的同名应用令牌回写成浅色
  //（example 实测：--bg 被抢先、整段暗色令牌全部变浅）。dark 块直接定义的
  // 应用令牌必须先占位，别名桥遇 set.has(to) 让路。浅色 pass 不传 overrides，
  // 行为与原单遍收集完全一致
  if (overrides) {
    for (const k of APP_TOKENS) {
      if (!overrides.has(k)) continue
      const v = resolve(defs.get(k) ?? '')
      if (v) set.set(k, v)
    }
  }
  // CodeMirror 语法色提取先行：Typora 渲染代码就是 CodeMirror，cm 规则的颜色
  // 才是用户实际看到的（sonnet 的 --pre-inputfont-color 只是编辑输入态色）；
  // 直接定义 --code-* 变量的主题不受影响（cm 规则引用同名变量时解析结果一致）
  extractCmTokenColors(css, set, defs)
  // 包装层外形其次（blubook 把围栏底色/圆角写在 .cm-s-inner.CodeMirror 上，
  // 这才是 Typora 里实际可见的盒子），.md-fences 的底色作缺席兜底
  extractCmWrapperStyle(css, set, defs)
  // 围栏代码块的外形参数：Typora 由 .md-fences 的圆角、底色，.CodeMirror-lines
  // 的字号定义，我们没有等价类名（.md-fences → pre 只带声明），提取成令牌供
  // 主题模式复位使用
  for (const m of css.matchAll(/\.md-fences(?![\w-])[^{}]*\{([^}]*)\}/gi)) {
    if (!set.has('--code-bg')) {
      const bg = m[1].match(/(?:^|;)\s*background(?:-color)?\s*:\s*([^;}]+)/i)
      const v = bg?.[1].replace(/!important/i, '').trim()
      if (v && parseColor(v)) set.set('--code-bg', v)
    }
    const r = m[1].match(/border-radius\s*:\s*([^;}]+)/i)
    if (r) {
      set.set('--code-radius', r[1].replace(/!important/i, '').trim())
      break
    }
  }
  const linesRule = css.match(/\.CodeMirror-lines(?![\w-])[^{}]*\{([^}]*)\}/i)
  const linesFont = linesRule?.[1].match(/font-size\s*:\s*([^;}]+)/i)
  if (linesFont) set.set('--code-font-size', linesFont[1].replace(/!important/i, '').trim())
  // 侧栏底色（Typora --side-bar-bg-color）：控制文本色是侧栏专用文字色，
  // 侧栏与页面底色不同极性时（blubook 藏青侧栏 + 白页面）不能映射进 --text-2
  //（#ddd 落到白底页面的次要文字上全不可读），这类主题的 text-2 走派生
  const sideBg = (() => {
    const v = valueOf('--side-bar-bg-color')
    return v && parseColor(v) ? v : null
  })()
  for (const [from, to] of VALUE_BRIDGE) {
    if (set.has(to)) continue // 前面的映射优先级更高
    if (from === '--control-text-color' && sideBg) {
      // 极性判定延后到页面底色已知（下面单独处理）
      continue
    }
    const v = valueOf(from)
    if (v) set.set(to, v)
  }

  // 大纲自动编号变量透传：侧栏大纲适配（base.css 主题模式）要用它们给
  // 大纲行加编号，typoraValueBridge 只发映射令牌，这里单独带过去
  for (let n = 1; n <= 6; n++) {
    const v = valueOf(`--autonum-h${n}`)
    if (v) set.set(`--autonum-h${n}`, v)
  }

  // 派生缺失的表面令牌：主题只给 bg/text 时，卡片/表头/边框也要跟着明暗走，
  // 否则「浅色主题 + 应用深色模式」会出现深色表头配浅色正文（Typora 是整窗换肤）
  // 页面底/前景兜底：nord 这类主题用 --bg-color1 + body{background} 而非标准
  // 变量名——从 body/html 规则声明里取值（var() 引用就地解析），整应用皮肤才能跟随
  const bodyBg = (() => {
    const m = css.match(
      /(?:^|[}\n])\s*(?:html[\s,]*)?body\b[^{}]*\{[^}]*?background(?:-color)?\s*:\s*([^;}]+)/i
    )
    const v = m ? resolve(m[1]) : null
    return v && parseColor(v) ? v : null
  })()
  const bodyFg = (() => {
    const m = css.match(/(?:^|[}\n])\s*(?:html[\s,]*)?body\b[^{}]*\{[^}]*?(?:^|[;{])\s*color\s*:\s*([^;}]+)/i)
    const v = m ? resolve(m[1]) : null
    return v && parseColor(v) ? v : null
  })()
  let bg = set.get('--bg') ?? valueOf('--bg-color') ?? bodyBg
  const text = set.get('--text') ?? valueOf('--text-color') ?? bodyFg
  // 兜底得到的页面底/前景也要进令牌集：nord（--bg-color1 + body 声明）、
  // blubook（只有 body background）这类不用标准变量名的主题，应用主底色
  // 才能跟随主题，而不是停在内置调色板
  if (bg && !set.has('--bg')) set.set('--bg', bg)
  if (text && !set.has('--text')) set.set('--text', text)
  // 主题没定义页面底色（phycat 浅色系靠 Typora 默认白纸）时按极性给中性底，
  // 否则应用框架/侧栏停在内置米黄，与主题内容两张皮；深色主题仍走内置暗板
  if (!bg && polarity !== 'dark') {
    bg = '#ffffff'
    set.set('--bg', bg)
  }
  const light = bg ? isLightColor(bg) : true
  const mix = (color: string, toward: string, pct: number): string =>
    `color-mix(in srgb, ${color} ${pct}%, ${toward})`
  // 控制文本色→次要文字：仅在侧栏与页面同极性时映射（blubook 的 #ddd 是
  // 藏青侧栏专用，白页面上不可读——这类主题 text-2 由上面的派生兜底）
  if (sideBg && light === isLightColor(sideBg)) {
    const v = valueOf('--control-text-color')
    if (v && !set.has('--text-2')) set.set('--text-2', v)
  }
  // 主题显式声明的边框色快照（--border-color 桥接或同名 --border，取自派生之前）：
  // 窗口框线 --win-border 随后由它接管；仅从底色派生的 --border 不算显式声明，
  // 框线保持默认中性灰（#AAAAAA/#555555），避免跟随过淡的派生值又看不清
  const explicitBorder = set.has('--border') ? set.get('--border') : null
  if (bg) {
    const derived: [string, string][] = [
      ['--surface', mix(bg, '#fff', light ? 45 : 92)],
      ['--surface-2', light ? mix(bg, '#000', 92) : mix(bg, '#fff', 88)],
      ['--border', light ? mix(bg, '#000', 86) : mix(bg, '#fff', 82)],
      ['--bg-rail', mix(bg, '#000', 94)]
    ]
    if (text) derived.push(['--text-2', mix(text, bg, light ? 55 : 62)])
    for (const [k, v] of derived) if (!set.has(k)) set.set(k, v)
  }
  // 兜底令牌按主题明暗补齐：危险色/阴影等主题没定义时也必须与主题同一极性；
  // 代码块单独按其自身底色合成到页面底上再判定（sonnet 的代码底是 5% 透明淡染，
  // 直接判亮度会把浅色主题误判成深色代码块 → 浅底配奶白文字，完全看不清）
  const themeSet = new Set(set.keys())
  const codeBgRaw = set.get('--code-bg')
  const codeBgParsed = codeBgRaw ? parseColor(codeBgRaw) : null
  let codeBundle: Record<string, string>
  if (codeBgParsed && codeBgParsed[3] >= 0.5) {
    codeBundle = isLightColor(codeBgRaw as string) ? POLARITY_LIGHT : POLARITY_DARK
  } else {
    codeBundle = light ? POLARITY_LIGHT : POLARITY_DARK
  }
  for (const k of CODE_TOKENS) if (!set.has(k)) set.set(k, codeBundle[k])
  const bundle = light ? POLARITY_LIGHT : POLARITY_DARK
  // 窗口框线接管要先于极性兜底：主题显式声明了边框色（且没自己写 --win-border）
  // 时跟随主题，否则落 #AAAAAA/#555555 默认
  if (explicitBorder && !set.has('--win-border')) set.set('--win-border', explicitBorder)
  for (const [k, v] of Object.entries(bundle)) if (!set.has(k)) set.set(k, v)
  // 语法色可读性兜底：主题作者常把浅色变体的 cm-def 颜色原样留在暗色文件里
  // （sonnet-dark 的 #0051c2 在 #262624 上几乎看不见）。能静态解析的颜色在
  // 代码底上对比度低于 2.2 时换用同极性兜底色——宁可色相略偏，也不能看不清
  const pageBgParsed = (parseColor(bg ?? '#ffffff') ?? [255, 255, 255, 1]) as [
    number,
    number,
    number,
    number
  ]
  const codeBg4 = (codeBgRaw && compositeOver(codeBgRaw, pageBgParsed)) || pageBgParsed
  const codeBgTriple: [number, number, number] = [codeBg4[0], codeBg4[1], codeBg4[2]]
  for (const tok of SYNTAX_TOKENS) {
    if (!themeSet.has(tok)) continue
    const raw = set.get(tok)
    if (!raw) continue
    const parsed = parseColor(raw)
    if (!parsed) continue // color-mix()/hsl() 等无法静态判定，交给浏览器
    const over = compositeOver(raw, [codeBgTriple[0], codeBgTriple[1], codeBgTriple[2], 1])
    if (!over) continue
    if (contrastRatio([over[0], over[1], over[2]], codeBgTriple) < 2.2 && codeBundle[tok]) {
      set.set(tok, codeBundle[tok])
    }
  }
  // 代码块顶栏/描边主题通常不单独定义：从代码底色派生，避免「白底代码 + 奶油色顶栏」
  if (codeBgRaw) {
    if (!themeSet.has('--code-bar')) {
      set.set('--code-bar', mix(codeBgRaw, codeBundle === POLARITY_LIGHT ? '#000' : '#fff', 96))
    }
    if (!themeSet.has('--code-edge') && text) {
      set.set('--code-edge', `color-mix(in srgb, ${text} 14%, transparent)`)
    }
  }
  // 侧栏图标颜色：优先主题的侧栏文字色（blubook 的 #ddd 配藏青 rail 才可读，
  // 用页面文字色混出来是深灰贴藏青近乎不可见）；没有则用页面前景色派生
  const railText = valueOf('--control-text-color') ?? text
  if (railText) {
    set.set('--rail-icon', `color-mix(in srgb, ${railText} 70%, transparent)`)
    set.set('--rail-hover', `color-mix(in srgb, ${railText} 8%, transparent)`)
  }
  // 侧栏面板令牌：主题显式给了 --side-bar-bg-color（blubook 藏青侧栏这类
  // 「侧栏即主题皮」的设计）时，面板整块跟随侧栏色系——文字用侧栏文字色，
  // 活动项用主题的 --active-file-bg-color。未声明的主题不emit，面板维持现状
  let panelSkin = ''
  if (sideBg) {
    const sideText = valueOf('--control-text-color') ?? '#ddd'
    set.set('--side-text', sideText)
    const sideActive = valueOf('--active-file-bg-color')
    if (sideActive) set.set('--side-active', sideActive)
    // 文件树活动项文字色：主题自带 --active-file-text-color 就用主题的，
    // 否则用侧栏文字色（藏青底上的琥珀 --accent-strong 对比不可控）
    const sideActiveText = valueOf('--active-file-text-color')
    if (sideActiveText) set.set('--side-active-text', sideActiveText)
    panelSkin = `
/* 侧栏面板跟随主题侧栏色（--side-bar-bg-color 与页面底色成对设计，如 blubook）：
   在面板作用域重定义局部令牌，子元素沿用的 surface/text/border 全部换肤 */
html[data-theme-css] .sidebar-wrap .panel {
  --surface: var(--bg-rail);
  --surface-2: color-mix(in srgb, var(--side-text) 10%, var(--bg-rail));
  --text: var(--side-text);
  --text-2: color-mix(in srgb, var(--side-text) 72%, var(--bg-rail));
  --border: color-mix(in srgb, var(--side-text) 16%, var(--bg-rail));
  --accent-soft: var(--side-active, color-mix(in srgb, var(--side-text) 14%, var(--bg-rail)));
}
/* 文件树当前文档高亮的文字色随侧栏皮（特异性压过组件 scoped 的 accent-strong） */
html[data-theme-css] .sidebar-wrap .panel .node.active {
  color: var(--side-active-text, var(--side-text));
}
`
  }
  const accent = set.get('--accent')
  if (accent) set.set('--rail-icon-hover', accent)
  // 主题给了主色但没给配套的强调变体（phycat 只有 --primary-color）：soft/strong
  // 若停留在内置琥珀系，悬停底/强调字会与主题主色两张皮（sakura 粉主色实测）。
  // 判断用 themeSet（极性兜底包填入前的快照）：POLARITY_* 已塞的琥珀值要被覆盖，
  // 主题自己定义的 --primary-color-dark 等才保留
  if (accent) {
    if (!themeSet.has('--accent-strong')) {
      set.set('--accent-strong', light ? mix(accent, '#000', 60) : mix(accent, '#fff', 35))
    }
    if (!themeSet.has('--accent-soft')) {
      set.set('--accent-soft', `color-mix(in srgb, ${accent} 14%, transparent)`)
    }
  }

  return { set, panelSkin, light }
}

/** 围栏包装层外形补充（仅在主题确实给了包装层参数时输出）：Typora 围栏的
 *  内边距在 CodeMirror 包装层上，对应我们的【code 内容】而不是 pre 容器——
 *  pre 的 ::before 是主题圆点条（.md-fences::before），padding 若留在 pre 上
 *  会变成「圆点条上方多一截、圆点条与代码贴死」（与 Typora 相反，实测）。
 *  正确分布：pre padding 归零（圆点条贴顶），code 拿到整套 padding
 *（20px 顶 = 圆点条与代码的间距）。字族仍在 pre 上向下继承。
 *  绝不能无条件输出，否则主题只写 .md-fences padding 时会被我们的回退值覆盖。
 *  只依赖提取结果有没有 pad/字族（与令牌值无关）——双极性两套收集同源，取浅色侧 */
function buildFenceChrome(set: Map<string, string>): string {
  const hasPad = set.has('--code-pad-t')
  if (!hasPad && !set.has('--code-pad') && !set.has('--code-font-family')) return ''
  const preDecls = [
    hasPad || set.has('--code-pad') ? 'padding: 0;' : '',
    set.has('--code-font-family') ? 'font-family: var(--code-font-family);' : ''
  ]
    .filter(Boolean)
    .join(' ')
  const codePad = hasPad
    ? `padding: var(--code-pad-t) var(--code-pad-r) var(--code-pad-b) var(--code-pad-l) !important;`
    : set.has('--code-pad')
      ? `padding: var(--code-pad) !important;`
      : ''
  return `
/* 围栏包装层外形（.cm-s-inner.CodeMirror 的 padding/font——Typora 围栏实际观感） */
${SCOPE} pre:not(.md-meta-block):not(.md-mermaid) { ${preDecls} }
${SCOPE} pre:not(.md-meta-block):not(.md-mermaid) > code {
  ${codePad}
  /* code 默认 inline：inline 盒的 padding-left 只作用第一行，后续行全部贴边 */
  display: block;
}
`
}

/** 头部预留带 + 最小左右内距（2026-11-05 全主题审计）：
 *  浮层语言栏占代码块顶部固定 28px（wysiwyg.css 等高配平）。主题自带流内
 *  条带（phycat 语言条）的条带本身就是头部→跳过；其余主题首行会钻到工具栏
 *  底下（vue/eyes-green/claude-like/kiro/sonnet/orangeheart 实测重叠）→按主题
 *  自身顶距补足到 28px，fenceChrome 把内距搬去 code 的主题按 code 顶距扣减
 *（max 里减 var，避免顶距叠高）。左右内距 <14px 的（vue 0/eyes-green 4/
 *  newsprint 7）抬到 14px——只在未启用内距搬运（!hasPad）时做，搬运主题的
 *  内距在 code 层（morandigarden 14/orangeheart 12）本就正常。 */
function buildHeaderFix(css: string, set: Map<string, string>): string {
  const hasPad = set.has('--code-pad-t')
  const fencePad = fenceBoxPadding(css)
  const sidesPx = fencePad.sides
    ? parseFloat(fencePad.sides) * (/rem|em/i.test(fencePad.sides) ? 16 : 1)
    : 0
  const headerFix: string[] = []
  // 选择器带 html[data-theme-css] 前缀：特异性 (0,6,1)!important 压过主题
  // 同语义 !important 覆盖（inkbox-classic 的 padding-top:14px!important
  // (0,5,1) 与本条同出管线后段，曾按同特异度让首行钻到浮层语言栏底下）
  if (!themeHasInFlowStrip(css)) {
    headerFix.push(
      `html[data-theme-css] ${SCOPE} pre:not(.md-meta-block):not(.md-mermaid) {\n  padding-top: max(${fencePad.top ?? '0px'}, calc(28px - var(--code-pad-t, 0px))) !important;\n}`
    )
  }
  if (!hasPad && sidesPx < 14) {
    headerFix.push(
      `html[data-theme-css] ${SCOPE} pre:not(.md-meta-block):not(.md-mermaid) {\n  padding-inline: max(${fencePad.sides ?? '0px'}, 14px) !important;\n}`
    )
  }
  return headerFix.length
    ? `\n/* 代码块头部预留带 / 最小左右内距（见上注） */\n${headerFix.join('\n')}\n`
    : ''
}

/** 后置取值桥入口：主题定义的 Typora 变量值 → 我们的设计令牌（整应用跟随主题）。
 *  单极性主题发一段 :root[data-theme]（原行为，值 = 全文件首现收集结果）；
 *  单文件双极性主题（内含 [data-theme='dark'] 令牌块）发
 *  :root[data-theme='light'] / :root[data-theme='dark'] 两段 + 容器层暗色别名
 *  重挂——应用令牌随明暗切换整窗换肤，主题文件内自定义的暗色令牌生效 */
export function typoraValueBridge(inputCss: string, polarity?: 'light' | 'dark'): string {
  // 主题里全部变量定义（首现优先）：分析在剥注释的副本上做，注释掉的可选
  // 配置不能泄漏成真样式（phycat 注释掉的 --autonum 曾让标题凭空编号，
  // Typora 无此现象）
  const css = stripCssComments(inputCss)
  const defs = new Map<string, string>()
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) {
    if (!defs.has(m[1])) defs.set(m[1], m[2].trim())
  }
  const darkDefs = collectDarkDefs(css)
  const dual = [...darkDefs.keys()].some((k) => BRIDGE_SOURCES.has(k))
  const base = buildTokenSet(css, defs, dual ? 'light' : polarity === 'dark' ? 'dark' : 'light')
  const fenceChrome = buildFenceChrome(base.set)
  const headerFixCss = buildHeaderFix(css, base.set)
  if (!dual) {
    const rules = [...base.set].map(([k, v]) => `${k}: ${v};`)
    // color-scheme 跟随主题明暗：内容里的原生控件/滚动条不再按应用模式走。
    // 选择器带上 [data-theme]：特异性高于 base.css 的 [data-theme='dark'] 调色板，
    // 主题配色才能真正接管（对齐 Typora：选主题即整窗换肤）
    rules.unshift(`color-scheme: ${base.light ? 'light' : 'dark'};`)
    return (
      (rules.length ? `\n/* Typora 变量 → 应用令牌 */\n:root[data-theme] { ${rules.join(' ')} }\n` : '') +
      base.panelSkin +
      fenceChrome +
      headerFixCss
    )
  }
  // 双极性：dark 块变量并入 defs 构建深色侧（var() 引用解析同样走合并表），
  // 浅/深两段各自带 color-scheme；两套收集同源，panelSkin/fenceChrome/headerFix
  // 只发浅色侧一份（内部全是 var() 引用或与令牌值无关，自动跟随极性）
  const merged = new Map(defs)
  for (const [k, v] of darkDefs) merged.set(k, v)
  const dark = buildTokenSet(css, merged, 'dark', darkDefs)
  const lightRules = [...base.set].map(([k, v]) => `${k}: ${v};`)
  lightRules.unshift(`color-scheme: ${base.light ? 'light' : 'dark'};`)
  const darkRules = [...dark.set].map(([k, v]) => `${k}: ${v};`)
  darkRules.unshift(`color-scheme: ${dark.light ? 'light' : 'dark'};`)
  return (
    `\n/* Typora 变量 → 应用令牌（单文件双极性：浅/深随应用明暗切换） */\n` +
    `:root[data-theme='light'] { ${lightRules.join(' ')} }\n` +
    `:root[data-theme='dark'] { ${darkRules.join(' ')} }\n` +
    `\n/* 双极性主题的容器层别名重挂：主题浅色 :root 规则作用域化后把 Typora 别名
   直接定义在内容容器上（压过根层 ALIAS_BLOCK 的继承），暗色极性下让别名重新
   指向容器令牌（--bg 已随暗色块翻深），引用 --bg-color 等的主题规则才跟随 */
:root[data-theme='dark'] ${SCOPE} {
  ${ALIAS_DECLS};
}
` +
    base.panelSkin +
    fenceChrome +
    headerFixCss
  )
}

/** 前置别名声明：应用令牌 → Typora 变量（主题引用但未定义的变量回落；
 *  主题自己定义的会覆盖这里）。根层 ALIAS_BLOCK 与双极性主题的暗色容器层
 *  重挂共用同一份声明 */
const ALIAS_DECLS = `--bg-color: var(--bg);
  --side-bar-bg-color: var(--bg-rail);
  --text-color: var(--text);
  --control-text-color: var(--text-2);
  --primary-color: var(--accent);
  --accent-color: var(--accent);
  --primary-color-dark: var(--accent-strong);
  --a-color: var(--accent-strong);
  --link-color: var(--accent-strong);
  --code-bg-color: var(--code-bg);
  --code-text-color: var(--code-fg);
  --border-color: var(--border);
  --select-text-bg-color: var(--selection);
  /* 常被引用但主题常忘定义的：围栏/字体族/内部标记色 */
  --pre-bg-color: var(--code-bg);
  --pre-border-color: var(--code-edge);
  --md-char-color: var(--text-2);
  --meta-content-color: var(--text-2);
  --monospace: var(--font-code);
  --font-main: var(--font-body);
  --sans-serif: var(--font-body);
  --font-sans-serif: var(--font-body);
  --font-monospace: var(--font-code)`

/** 前置别名桥：主题引用但未定义的变量回落到我们的令牌（主题自己定义的会覆盖这里） */
const ALIAS_BLOCK = `
/* 应用令牌 → Typora 变量别名（主题未定义的变量回落；主题定义值优先） */
:root {
  ${ALIAS_DECLS};
}
`

/** 主题接管时的默认样式让位：Typora 主题普遍给 thead（而不是 th）上色，
 *  我们的 th 底色会盖住主题表头（浅底 + 主题给表头的浅色文字 = 看不清） */
const THEME_RESET = `
/* 主题模式：表格默认底色让位（主题的 thead/tr 规则接管） */
${SCOPE} th { background: transparent; }
/* 表格：Typora 的表格默认占满正文宽度、按内容分配列宽（用户手动拖过列宽
   的表格带 data-colwidth，保持固定布局不动）。min-width 防挤压：列总宽超出
   容器时 auto 布局会把「可断行」的列压到一字宽（CJK 内容 min-content 极小），
   抬高列下限让表格溢出交给 md-table-wrap 横向滚动 */
${SCOPE} table:not(:has([data-colwidth])) {
  table-layout: auto;
  width: 100%;
}
${SCOPE} th,
${SCOPE} td {
  min-width: 4em;
}
/* 单元格换行交给主题：内置的 anywhere 会让表格按「最短可断行」压窄列，
   Typora 主题按最长单词定列宽（sonnet 实测 pagingParams 被拆成 pagingParam+s） */
${SCOPE} th,
${SCOPE} td {
  word-break: normal;
  overflow-wrap: break-word;
}
/* 表格单元格里的段落：Typora 的单元格是纯文本，没有 <p>；主题的 #write p
   缩进（sonnet: padding 0 2rem 0 .5rem）套到单元格里会把可用宽度吃掉半截，
   导致 pagingParams 被拆成 pagingParam + s */
${SCOPE} th > p,
${SCOPE} td > p {
  margin: 0;
  padding: 0;
}
/* 主题的行内 code 规则（底色/描边/下划线/红色前景）不许污染围栏代码：
   Typora 里围栏是 CodeMirror 不受 code 选择器影响，我们两者都是 code 元素 */
/* 主题的行内 code 规则（底色/描边/下划线/红色前景）不许污染围栏代码：
   Typora 里围栏是 CodeMirror 不受 code 选择器影响，我们两者都是 code 元素。
   :is 取参里带主题惯用的 :not(.md-fencescode) 形态抬特异性到 (0,4,2)——
   主题的 code:not(.md-fencescode) 是 (0,4,1)，普通 pre code 重置 (0,3,1)
   会被压过（phycat 行内代码底色染红整块围栏实测）；带 :hover 的成对规则
   (0,5,1) 再高一级，同样补一条 :hover 形态（phycat 悬停给行内代码上底色
   + scale，围栏是跨行 inline 元素一悬停整块每行都亮实测）。
   !important 必须带：主题的行内代码规则可以带 !important（blubook 的
   code:not(.md-search-expand) 芯片底实测），同为 important 时靠 (0,4,2) 胜 */
${SCOPE} :is(pre code, pre code:not(.md-fencescode)),
${SCOPE} :is(pre code, pre code:not(.md-fencescode)):hover {
  background: none !important;
  border: none !important;
  box-shadow: none !important;
  text-decoration: none !important;
  color: inherit !important;
  font-size: var(--code-font-size, inherit) !important;
  padding: 0 !important;
  margin: 0 !important;
  letter-spacing: normal !important;
  vertical-align: baseline !important;
  transform: none !important;
  transition: none !important;
}
/* 分割线：内置样式给 hr 限宽 62% 居中（纸面装饰），Typora 主题的 hr 是
   全宽色条——宽度/水平边距约束会让主题 hr「显示不全」；主题自己想画
   短分割线时它的 width/margin 规则在本条之后，照常覆盖 */
${SCOPE} hr {
  width: auto;
  margin-inline: 0;
}
/* 内容字体跟随主题容器（Typora 标题/表头继承 #write 的字族，我们内置 h1/th 写死了 UI 字体） */
${SCOPE} :is(h1, h2, h3, h4, h5, h6, th) {
  font-family: inherit;
}
/* Typora 基础样式给 li position:relative，主题的列表装饰伪元素（phycat 的
   列表连接线等绝对定位）依赖它；缺席时会锚到滚动容器，画成贯穿全页的一条线 */
${SCOPE} li {
  position: relative;
}
/* 警告块不吃普通引用块的装饰伪元素：主题的 blockquote::before（phycat 的 ✨，
   钉在 left:16px top:18px）正好压在 .md-alert 标题胶囊的图标位置，隔着半透明
   胶囊底透出来像被遮挡；(0,4,2) 高于主题 blockquote::before 的 (0,4,1) */
${SCOPE} blockquote.md-alert::before {
  content: none;
}
/* 目录标题让位主题：Typora 的「目录」标题来自主题 .md-toc::before（phycat），
   我们自带的 md-toc-title 文本在主题模式下隐藏，避免主题 ::before + 内置
   标题双标题；主题没画标题时与 Typora 同样无标题 */
${SCOPE} .md-toc-title {
  display: none;
}
/* 目录内部结构对齐 Typora：缩进交给主题 .md-toc-hN margin-left，
   我们的 ul 缩进/li 间距让位（否则双重缩进）；Typora 的 [TOC] 条目是
   span 不是 li，主题的 #write li:before 列表连接线（morandi 绿竖线，
   !important 同特异性靠序位本会压过这里）碰不到它，目录内排除——
   :is 复合把特异性抬到 (0,6,1)!important，压过主题 #write li:before (0,4,1)!important */
${SCOPE} .md-toc ul {
  padding-left: 0 !important;
  margin: 0 !important;
}
${SCOPE} .md-toc li {
  /* 只收纵向间距；margin-left 是主题 .md-toc-hN 的层级缩进，不能拦 */
  margin-block: 0 !important;
}
${SCOPE} :is(.md-toc, .md-toc .md-toc-content) li::before {
  content: none !important;
}
/* 目录条目颜色：Typora 里 #write a{color:主色} 的 ID 特异性 (1,0,1) 压过
   .md-toc-item a{color:inherit}，条目呈链接主色（phycat 实测绿）；作用域化
   把 ID 特异性抹平成 (0,3,1) 后 inherit（muted 灰绿）反赢，再乘主题按级
   递减的 opacity，四五六级几乎不可读（用户实测）。按 Typora 实观补齐主色，
   并撤销自带 a:hover 变色——主题 hover 是整行底色/缩进滑动/辉光，链接色不动 */
${SCOPE} .md-toc-item a,
${SCOPE} .md-toc-item a:hover {
  color: var(--primary-color, inherit) !important;
}
/* 脚注定义区对齐 Typora 实际观感：主题 .footnote-item em 的 display:block
   会把定义里的行内格式拆成整行（phycat 实测「格式」「代码」各占一行），
   Typora 里它们是行内的；对齐一律左起（配 :has(img) 分隔符排除使用） */
${SCOPE} .footnote-item em {
  display: inline !important;
}
${SCOPE} .footnote-item p {
  text-align: left;
}
/* 预览的 front matter 内层 pre 必须继承外卡字号：主题的通用 pre 字号
   （pre:not(.md-meta-block) 也命中 .md-fm-pre）会与内置外卡 0.84em 叠乘
   （claude-like/eyes-green 实测 10.7px）；主题自己的元信息块样式映射在
   外层 :is(pre.md-meta-block, .fm-block) 上，不受影响 */
${SCOPE} pre.md-fm-pre {
  font-size: inherit !important;
}
/* 内置的「釉珠」装饰与自绘件是内置模式的设计语言，主题模式下必须让位：
   主题有自己的标题装饰（phycat 的 span 内编号/图标片）、引用装饰（✨）、
   表格框线与任务框写法。同特异度时主题规则在本文之后注入，照常覆盖 */
${SCOPE} h1::before,
${SCOPE} h1::after,
${SCOPE} h2::before,
${SCOPE} h3::before,
${SCOPE} blockquote::before,
${SCOPE} hr::after {
  content: none;
}
/* 自绘任务勾选让位：主题自己画勾（takeover）或还原原生（guard）时，
   内置的勾形伪元素与圆角描边都不能残留 */
${SCOPE} .task-item-checkbox::after {
  content: none;
}
/* 表格：内置用 separate 画圆角框线，Typora 表格默认 collapse（每格自带四边）；
   圆角是内置装饰，主题表格没有圆角语义 */
${SCOPE} table {
  border-collapse: collapse;
  border-spacing: 0;
}
${SCOPE} th,
${SCOPE} td {
  border-radius: 0;
}
/* 图片的 1px 收边是内置装饰（浅色图浮在浅底上没边），主题图片自带描边时别叠 */
${SCOPE} img {
  box-shadow: none;
}
`

/** 主题样式之后的兜底：Typora 的 #write 由 base 居中（max-width + margin auto），
 *  主题只给 max-width；我们的容器必须补 margin-inline:auto 才能居中（否则内容
 *  列贴左、右侧大片空白，sonnet 实测）。字号/行距保持用户设置优先。
 *  内容列统一宽度：主题 #write 各自的 max-width（实测 640–1200px/无限制不等）
 *  一律覆盖到 --content-width，全部主题同一列宽；!important 压过主题的
 *  同名 important（blubook 的 margin 实测用过）；min() 在窄窗口退化为占满。
 *  放在主题 CSS 之后是必须的：与主题规则同特异度时靠后即可覆盖（THEME_RESET
 *  在主题之前，只适合主题不会写同选择器的场景）。 */
const CONTENT_FINAL = `
${SCOPE} {
  /* width 一并收回（blubook #write{width:90%} 会让实际列宽 ≠ 设定值） */
  width: auto !important;
  max-width: min(var(--content-width, 1600px), 100%) !important;
  margin-inline: auto !important;
  font-size: var(--preview-font-size, 16px);
  line-height: var(--preview-line-height, 1.7);
}
/* 块级 HTML 表格（图片版式）：固定吃满内容宽 + 固定布局，列宽按 width 属性
   分配、图片按列收缩。必须放在主题 CSS 之后并带 !important——THEME_RESET 的
   table:not(:has([data-colwidth])) 规则是 auto 布局，会让 2560px 大图的
   min-content 把表格撑出内容列（内置主题下实测只能横向滚动查看） */
${SCOPE} table.luci-html-table {
  table-layout: fixed !important;
  width: 100% !important;
  min-width: 0 !important;
}
${SCOPE} table.luci-html-table th,
${SCOPE} table.luci-html-table td {
  min-width: 0 !important;
}
${SCOPE} table.luci-html-table img {
  max-width: 100% !important;
  height: auto !important;
}
/* 围栏底色回收到令牌：主题的 .md-fences 直涂底色（特异性 (0,3,1) 压过内置
   pre 规则）盖掉了 --code-bg——而 Typora 里实际可见的是 CodeMirror 包装层
   底色（blubook 藏青 !important 压浅灰），令牌提取时已按可见值取
   （选区/光标规则除外），这里统一以令牌为底，语法色与底色才同源 */
${SCOPE} pre:not(.md-meta-block) {
  background: var(--code-bg);
}
/* 代码块内横向滚动：主题的 .md-fences 规则（三重特异度）常把内置的
   overflow-x:auto 覆盖成 visible，长代码行会把整页撑出横向滚动条（blubook
   实测 108px）。这里按同一口径收回滚动；mermaid 图表容器除外——图表要按
   自身尺寸呈现，不是可滚动的代码文本 */
${SCOPE} pre:not(.md-meta-block):not(.md-mermaid) {
  overflow-x: auto;
}
/* 代码块的横向滚动条同样用箭头光标；文本光标落在内部 code 上
   （主题规则特异性高于内置，必须在这里补） */
${SCOPE} pre:not(.md-meta-block) {
  cursor: default;
}
${SCOPE} pre code {
  cursor: text;
}
/* Mermaid 图表容器：Typora 里图表不是代码块——主题的 pre/.md-fences 底色
   不能画在图表外壳上（即显侧图表外壳就是 pre.md-mermaid，语言栏留位会
   露出主题 pre 的近黑底色，变成图表上方一道黑带）。内置卡片底/内边距
   一并让位，图表直接落在页面底上，与 Typora 观感一致。
   :is 连写两遍抬特异性到 (0,5,2)，!important 压过主题的
   background-color !important（vue 的 #F8F8F8 !important 实测）：
   图表壳不是代码块，属于应用级口径 */
${SCOPE} :is(.mermaid, .md-mermaid, pre.md-mermaid, .md-mermaid-render):is(.mermaid, .md-mermaid, pre.md-mermaid, .md-mermaid-render) {
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
  padding: 0 !important;
}
${SCOPE} .md-mermaid-render {
  margin-top: 0;
}
/* 用户显式设置的单元格填充色与文字颜色优先于主题表头/斑马纹/强调色 */
${SCOPE} :is(th, td)[data-cell-bg] {
  background-color: var(--luci-cell-bg) !important;
}
${SCOPE} :is(th, td)[data-cell-bg][data-cell-tone='light'] {
  color: #2b2620 !important;
}
${SCOPE} :is(th, td)[data-cell-bg][data-cell-tone='dark'] {
  color: #f5f3ef !important;
}
${SCOPE} [data-text-color] {
  color: var(--luci-fg) !important;
}
${SCOPE} [data-text-color] :is(strong, b, em, i, del, s, u, mark, sub, sup) {
  color: inherit !important;
}
${SCOPE} [data-text-color]::selection,
${SCOPE} [data-text-color] *::selection {
  color: var(--luci-fg) !important;
  background: color-mix(in srgb, var(--text) 20%, transparent);
}
`

/* ---------- 任务复选框：防护 / 交还主题（按主题内容二选一注入） ---------- */

/** 主题是否自绘任务复选框：Typora 主机的 checkbox 是去原生化基底，主题用
 *  ::before/::after 或显式 appearance 自绘形状（phycat 圆形辉光/night √ 框/
 *  newsprint 按钮 √）。剥注释后扫描：task-list 语境（.md-task-list-item /
 *  .task-list-item）的 input 规则或通用 input[type=checkbox]，且带伪元素或
 *  appearance 声明才算自绘——只微调位置（top/left）的规则不接管，保留防护 */
function themeDrawsTaskCheckbox(css: string): boolean {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const appearanceDecl = /(?:^|;)\s*(?:-[a-z]+-)?appearance\s*:/i.test(m[2])
    for (const part of splitTopLevel(m[1])) {
      const sel = part.replace(/\u0000C\d+\u0000/g, '').trim()
      // Typora 界面壳（偏好面板/对话框/菜单）里的 checkbox 不是内容复选框
      // （eyes-green 的 .ty-preferences input[type=checkbox] 实测）
      if (/\.ty-|#typora|\.modal|dialog|\.menu-/i.test(sel)) continue
      const hasCheckbox =
        (/task-list-item/i.test(sel) && /(^|[^\w-])input(?![\w-])/i.test(sel)) ||
        /(^|[^\w-])input\[type\s*=\s*(['"]?)checkbox\2\]/i.test(sel)
      if (!hasCheckbox) continue
      if (appearanceDecl || /::?(before|after)\s*$/i.test(sel)) return true
    }
  }
  return false
}

/** 自绘复选框是「流内伪元素 + input 未给宽高」型（newsprint 的 √ 盒大于 UA
 *  的 13×13）：必须去原生化并按伪元素收缩，否则原生面只露顶边、√ 吊在盒下。
 *  有显式宽高的主题（sonnet/morandi/phycat/lightmind）盒子由主题自己定，不进
 *  此分支（避免动到已验收的外观）。返回是否需要内容收缩。
 *  调用方传入 stripCssComments 后的 css，无注释占位符，无需再剥 */
function themeTaskCheckboxContentSizing(css: string): boolean {
  let staticPseudo = false
  let inputSized = false
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const part of splitTopLevel(m[1])) {
      const sel = part.trim()
      if (/\.ty-|#typora|\.modal|dialog|\.menu-/i.test(sel)) continue
      const hasCheckbox =
        (/task-list-item/i.test(sel) && /(^|[^\w-])input(?![\w-])/i.test(sel)) ||
        /(^|[^\w-])input\[type\s*=\s*["']?checkbox["']?\]/i.test(sel)
      if (!hasCheckbox) continue
      if (/::?(before|after)\s*$/i.test(sel)) {
        if (!/(?:^|[;{\n])\s*position\s*:\s*(?:absolute|fixed)/i.test(m[2])) staticPseudo = true
      } else if (/(?:^|[;{\n])\s*(?:width|height)\s*:/i.test(m[2])) {
        inputSized = true
      }
    }
  }
  return staticPseudo && !inputSized
}

/** newsprint 型（流内伪元素自绘 + input 无显式宽高）。主题把可见形状整个画在
 *  input::before 上：content:'√'、未勾选 #ddd、背景 #F3F2EE——背景与纸色相同，
 *  盒子不可见，只剩一个「幽灵勾」，未勾选态几乎看不清（内置 newsprint 的原始
 *  设计如此，非渲染缺陷；Typora 里同样是淡勾）。这里按主题自己声明的输入框
 *  边框色 (#aaa) 把伪元素做成可见方框：未勾选空框、勾选墨色勾。宽度沿用主题
 *  的 1.25rem，高度由 1.6rem 收到 1.25rem——主题那 1.6rem 是给隐形底座的，
 *  做成可见框后必须方正。
 *  Chromium 只有 appearance:none 才把 checkbox 当普通盒子渲染伪元素（实测
 *  13×13→22×29），同时压过主题作用域的 appearance:button。
 *  只在本分支注入——sonnet/lightmind/phycat/morandi 显式定尺寸、自己画边框，
 *  不进此分支，不受影响 */
const TASK_CHECKBOX_CONTENT_SIZE = `
html[data-theme-css] :is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)
  .task-item-checkbox {
  -webkit-appearance: none !important;
  appearance: none !important;
  box-sizing: border-box !important;
  width: 1.25rem !important;
  height: 1.25rem !important;
  border: none !important;
  color: inherit !important;
}
html[data-theme-css] :is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)
  .task-item-checkbox::before {
  box-sizing: border-box;
  display: flex !important;
  align-items: center;
  justify-content: center;
  width: 100% !important;
  height: 100% !important;
  border: 1px solid #aaa !important;
  background: transparent !important;
  color: transparent !important;
  /* 勾形比正文小一档：Times 的 √ 在 20px 方框里贴角，收到 14px 才有留白 */
  font-size: .875em !important;
}
html[data-theme-css] :is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)
  .task-item-checkbox:checked::before {
  color: inherit !important;
}
`

/** 自绘复选框的「圆形逃逸量」：个别主题把可见圆画在 input 盒外（::before
 *  position:absolute + 正 left 偏移，phycat 亮色基座 left:18px），而 left 值
 *  仍按「圆应悬在沟槽」设计——实际渲染圆心右移、盖住正文（该选择器在真实
 *  Typora 里因 md- 前缀缺失不命中，作者从未见过实际效果）。返回逃逸 px，
 *  由接管块把 input 整体左移同等距离补回。无逃逸返回 null */
function themeTaskCircleEscape(css: string): string | null {
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].replace(/\u0000C\d+\u0000/g, '').trim()
    if (!/(^|[^\w-])input(?![\w-])[^{}]*::?(before|after)\s*$/i.test(sel)) continue
    if (!/task-list-item/i.test(sel) && !/input\[type\s*=\s*(['"]?)checkbox\1\]/i.test(sel)) continue
    if (!/position\s*:\s*absolute/i.test(m[2])) continue
    const left = m[2].match(/(?:^|;)\s*left\s*:\s*(\d*\.?\d+)px/i)
    if (left && Number(left[1]) > 4) return `${left[1]}px` // ≤4px 视为居中微调，不算逃逸
  }
  return null
}

/** 主题未自绘任务复选框时的防护：复选框是功能件不是内容。部分主题的通用
 *  input 规则（全局边框、appearance:button 巨形控件）会落到内联复选框上——
 *  统一恢复原生外观与尺寸，仅保留主题强调色（accent-color 由 preview/wysiwyg
 *  的默认规则提供）。主题自绘时整段不发（见 TASK_CHECKBOX_TAKEOVER） */
const TASK_CHECKBOX_GUARD = `
/* 主题模式：任务复选框防护（主题未自绘复选框时才注入）。
   无定位声明：原生复选框内联在段首文字流里（Typora 未装主题的原生观感）；
   内置的悬挂定位规则已随内置模式一起门控，不会再把它拉到沟槽里 */
html[data-theme-css] .task-item-checkbox {
  -webkit-appearance: checkbox !important;
  appearance: checkbox !important;
  width: 13px !important;
  height: 13px !important;
  margin: 0 7px 0 0 !important;
  border: 0 !important;
  border-radius: 3px !important;
  background: none !important;
  accent-color: var(--accent);
  vertical-align: -1.5px !important;
}
html[data-theme-css] .task-item-checkbox::before {
  content: none !important;
}
/* 任务项统一渲染 li > p 后（对齐 Typora 结构），紧列表的唯一段落不吃主题
   的通用 #write p 边距（防护主题下它原本作用于裸文本，等效无边距） */
html[data-theme-css] :is(li.task-list-item, li[data-item-type='task']) > p:only-child {
  margin: 0 !important;
}
`

/** 主题自绘任务复选框时的主机职责：Typora 里 checkbox 默认就是去原生化
 *  （appearance:none），主题的 ::before/::after 自绘才能着色（本 Chromium 的
 *  appearance 初值即 none，主题写的 -webkit-appearance:initial 无需改写）。
 *  仅补主机基底，形状/几何/配色交主题自己的规则——作用域化后恒为 (0,4,x)，
 *  压过这里的 (0,2,0)，主题写没写 appearance 都不受影响。
 *  li 的负 margin 同时收回：那是给内联复选框腾位的补偿，主题的 checkbox 是
 *  绝对定位悬挂在列表缩进沟槽里（Typora 几何），叠加负 margin 会把圆圈推出
 *  ul 盒子、贴死正文（radiation/vampire 实测） */
const TASK_CHECKBOX_TAKEOVER = `
/* 主题自绘任务复选框：主机去原生化（Typora 行为），外观交主题 */
html[data-theme-css] .task-item-checkbox {
  -webkit-appearance: none;
  appearance: none;
}
/* 主机几何默认值：内置自绘框的悬挂定位随内置规则一起门控后，自绘主题里
   没写 left/尺寸的（lightmind 只有 margin）仍需要默认锚点；主题自己写了
   （phycat -19px/-22px、morandi 4px、sonnet）按 (0,4,x) 照常覆盖。
   横向 margin 一并归零：绝对定位下主题的 margin-left（newsprint -1.7em，
   其 Typora 内联按钮几何）会与默认 left 双重偏移、把圆圈推出列外；
   圆形逃逸补偿（下方按序后置）与主题自己的 margin 仍可覆盖 */
html[data-theme-css] .task-item-checkbox {
  position: absolute;
  left: -1.5em;
  width: 1em;
  height: 1em;
  margin-left: 0 !important;
  margin-right: 0 !important;
}
/* 恢复 Typora 几何：任务项不吃内联复选框的负 margin 补偿，圆圈悬在沟槽。
   (0,3,1) 严格压过内置 li 负 margin 规则 (0,2,1)（不靠样式表顺序），又低于
   主题作用域化规则的地板 (0,4,1)——主题想自己设任务项 margin 时仍可覆盖 */
html[data-theme-css] :is(.md-preview, .luci-prose) :is(li.task-list-item, li[data-item-type='task']) {
  margin-left: 0;
}
/* checkbox 的锚点对齐 Typora：主题常给任务段落 position:relative（phycat），
   绝对定位的 checkbox 会锚到段落盒——段落自身的缩进（phycat #write p 的
   margin 0 10px）会把圆圈一起右移、贴死正文（实测间距 -1px，Typora 9px）。
   Typora 里 checkbox 的锚是 li，段内取消定位即可，定位值仍由主题给出 */
html[data-theme-css] :is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)
  :is(li.task-list-item, li[data-item-type='task']) > p {
  position: static;
  margin-top: 0;
}
/* 纵向对齐由主机接管：主题的 top 值（phycat 9px）按 Typora 行盒度量调的，
   在我们的行高/字号体系里圆心比文字中心低 ~5px。top 取首行行盒中心
   （1lh 跟随继承行高=内容字号×行距），translate 上移自身半高——圆心精确
   对齐行中心且适配任意主题圆圈尺寸；translate 是独立属性，与主题自己的
   transform（morandi 的微调）叠加不互覆盖。
   font:inherit 必须带：input 的 UA 默认字体不随内容（13.33px/normal），
   lh 单位会失真成 15px（内容行盒实为 27px，实测 dy -4.5）。
   (0,5,0) 压过主题作用域化地板 (0,4,1)——主题残留的 !important 旧坐标
   （morandi top:3px、sonnet margin-top）同特异性下靠它作废 */
html[data-theme-css] :is(.md-preview.md-preview.md-preview, .luci-prose.luci-prose.luci-prose)
  .task-item-checkbox {
  position: absolute !important;
  font: inherit;
  top: 0.5lh !important;
  translate: 0 -50%;
  transform: none !important; /* morandi 的 -5px 纵向微调随旧坐标系作废（实测 dy -4.4） */
  margin-block: 0 !important;
}
`

/* ---------- 入口 ---------- */

/** 主题条目：ThemeInfo 已含 name/file/family/variant */
export type ThemeEntry = ThemeInfo

/** 主题键 → 实际文件：
 *  - 同族（base.css + base-dark.css + base-grey.css 这类）按 variant 选择：
 *    指定变体优先，auto 时浅/深跟随应用（或导出）明暗
 *  - 单文件主题/旧配置里的完整文件名直接命中
 *  目录里可能挪动，每次解析现查 */
export async function resolveThemeEntry(
  name: string,
  forceTheme?: 'light' | 'dark',
  variant?: string
): Promise<ThemeEntry | null> {
  if (!name) return null
  const list = await window.api.theme.list()
  const family = list.filter((t) => t.family === name)
  if (family.length > 0) {
    if (variant && variant !== 'auto') {
      const picked = family.find((t) => t.variantKey === variant)
      if (picked) return picked
    }
    const want = forceTheme ?? (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light')
    return (
      family.find((t) => t.variant === want) ??
      family.find((t) => t.variant !== 'other') ??
      family[0]
    )
  }
  return list.find((t) => t.name === name) ?? null
}

/** 完整管线：入口主题文件 → 可注入的 CSS（不成功返回空串）。
 *  forceTheme：导出时按导出明暗选变体（PDF 固定浅色），缺省跟随应用；
 *  variant：用户显式指定的变体（auto = 跟随明暗） */
export async function processThemeCss(
  name: string,
  mode: 'preview' | 'export',
  forceTheme?: 'light' | 'dark',
  variant?: string
): Promise<string> {
  const entry = await resolveThemeEntry(name, forceTheme, variant)
  if (!entry) return ''
  const dir = dirnameOf(entry.file)
  let raw = await inlineImports(entry.file, new Set(), 0)
  if (!raw) return ''
  // Typora 私有指令：@include-when-export 只在导出时加载（远程字体）。
  // 应用内剥离（避免误触发网络请求），导出时转成标准 @import
  const exportOnly = /@include-when-export\s+(url\([^)]*\))\s*;?/g
  raw =
    mode === 'export'
      ? raw.replace(exportOnly, '@import $1;')
      : raw.replace(exportOnly, '')
  // 根字号 ≠ 16px 的主题（blubook 14px / nord 18px）：rem 先按主题基准换算成
  // 等值 px，再走作用域化——html 规则已不作用于真实根元素，不换算会整体偏大/偏小。
  // 字号探测同样在剥注释后做，注释掉的 html 字号不能决定 rem 基准
  raw = convertRem(raw, themeRootFontSize(stripCssComments(raw)) ?? 16)
  // 标题级别角标（blubook：#write>hN::before{content:'H1'..'H6'}，绝对定位在
  // 标题左侧的 Typora 页边距区）——我们的内容列没有页边距区，角标与折叠箭头
  // 叠挤还被裁（用户确认不显示）。剥掉 content 声明：::before 无内容即不生成
  // （esther 等的 hN::before 空内容装饰线不带 HN 字面量，不受影响）
  raw = raw.replace(/content\s*:\s*(['"])H[1-6]\1\s*;?/gi, '')
  // 主题自绘语言徽标（lightmind 的 .md-fences::after{content:attr(lang)} 左上角
  // 常驻语言名）：与我们可编辑的右上角浮层标签重复显示（用户实测「两处语言」）。
  // 只清空文本保留盒——徽标若带底色/条带设计不破坏；语言显示与编辑统一归浮层
  raw = raw.replace(/content\s*:\s*attr\(\s*(?:lang|data-language)\s*\)\s*;?/gi, "content: '';")
  // phycat 类「标题行内图标片」：hN::after 的 inline-block 图标块（实高 height:
  // 2em）在流内把行盒撑到图标高——文字被基线锁在盒顶，而标题条 top:50% 与折叠
  // 箭头 top:0.5lh 按整盒/行高排 → 三者相差 6-7px（用户实测「没有垂直居中对齐」）。
  // 给同批标题补 line-height: 图标高：行盒=图标高、文字半行距居中，条中心=箭头
  // 中心=文字中心（h3 实测 14→20 全部同心）。三重防线防误伤：只认 inline-block/
  // inline-flex（block 的是换行下划线，补 line-height 无效且 2px 条会把行高压烂）、
  // 高度要撑行量级（图标片 2em/40px；2-4px 的线条排除）、流内（absolute/fixed
  // 不进流不撑盒）
  const chipHeadings: string[] = []
  raw = raw.replace(/([^{}]+)\{([^{}]*)\}/g, (whole, sel: string, body: string) => {
    const parts = sel
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    const isChip =
      parts.length > 0 &&
      parts.every((p) => /::?after\s*$/i.test(p) && /(?:h[1-6]\b|\.md-heading)/i.test(p))
    if (!isChip) return whole
    if (/(?:^|[;{\n])\s*position\s*:\s*(?:absolute|fixed)/i.test(body)) return whole
    const disp = body.match(/(?:^|[;{\n])\s*display\s*:\s*([^;!}]+)/i)
    if (!disp || !/inline-(?:block|flex)/i.test(disp[1])) return whole
    const h = body.match(/(?:^|[;{\n])\s*height\s*:\s*([^;!}]+)/i)
    if (!h) return whole
    const hv = h[1].trim()
    const em = /^([\d.]+)(?:r?em)$/i.exec(hv)
    const px = /^([\d.]+)px$/i.exec(hv)
    const tallEnough = em ? parseFloat(em[1]) >= 1.4 : px ? parseFloat(px[1]) >= 20 : false
    if (!tallEnough) return whole
    chipHeadings.push(
      `${parts.map((p) => p.replace(/::?after\s*$/i, '').trim()).join(', ')} {\n    line-height: ${hv} !important;\n}`
    )
    return whole
  })
  if (chipHeadings.length) raw += '\n' + chipHeadings.join('\n') + '\n'
  // lang → data-language 属性桥：Typora 围栏 pre 用 lang 属性（[lang=mermaid]、
  // attr(lang)），我们用 data-language。不改写时主题的语言判别全部落空——
  // phycat 的 .md-fences:not([lang=mermaid])::before 会把圆点条画到图表上，
  // 徽标文本 attr(lang) 也取不到值（实测）。纯属性名改写，值/运算符原样
  raw = raw
    .replace(/\[\s*lang(\s*[~^|*$]?=|\s*\])/gi, '[data-language$1')
    .replace(/attr\(\s*lang\s*\)/gi, 'attr(data-language)')
  // :has(img) 排除 PM 分隔符：即显 DOM 里每个 void 节点旁都有 .ProseMirror-separator
  // 空 img（caret 实现），主题的 #write p:has(img){text-align:center}（图片段落居中，
  // Typora 本意）会把不含图的段落（脚注定义实测）误判成图片段落居中+折行
  raw = raw.replace(/:has\(([^()]*)\)/gi, (whole, inner: string) => {
    if (/(^|[\s>+~(])img(?![\w-])/i.test(inner)) {
      return `:has(${inner.replace(/(^|[\s>+~(])(img)(?![\w-])/gi, '$1$2:not(.ProseMirror-separator)')})`
    }
    return whole
  })
  // .md-task-list-item > input 子代连接符桥：Typora 的 checkbox 是 li 直接
  // 子节点，我们包在段落里（即显侧 widget 同样挂在段首），子代选择器会整体
  // 落空（night/newsprint 的复选框规则全部失效）——降级为后代选择器
  raw = raw.replace(/(\.md-task-list-item\s*)>(\s*input\b)/gi, '$1 $2')
  const withUrls = await rewriteUrls(raw, dir, mode)
  // 任务复选框按主题内容二选一：主题自绘（phycat/night/newsprint）→ 主机去
  // 原生化、外观交主题；未自绘 → 防护原生外观（通用 input 规则不污染复选框）
  const taskDrawn = themeDrawsTaskCheckbox(stripCssComments(withUrls))
  // 圆形逃逸补偿：可见圆画在 input 盒外的主题（phycat 亮色基座），把 input
  // 左移同等距离让圆回到沟槽
  const circleEscape = taskDrawn ? themeTaskCircleEscape(stripCssComments(withUrls)) : null
  // 流内伪元素自绘且 input 无显式宽高（newsprint 型）：补去原生化+内容收缩
  const contentSizing = taskDrawn && themeTaskCheckboxContentSizing(stripCssComments(withUrls))
  const takeoverCss =
    TASK_CHECKBOX_TAKEOVER +
    (contentSizing ? TASK_CHECKBOX_CONTENT_SIZE : '') +
    (circleEscape
      ? `\n/* 圆形逃逸补偿（::before 右偏 ${circleEscape} 逃出 input 盒盖住正文）：input 等距左移。
   !important 与上方横向 margin 归零同优，靠本块后序取胜 */\nhtml[data-theme-css] .task-item-checkbox { margin-left: -${circleEscape} !important; }\n`
      : '')
  // flex gap 补距：捕获与读取必须同处同步段（themeFlexGap 是模块级单槽，
  // 中间隔 await 会被并发的 processThemeCss 串扰）
  themeFlexGap = null
  const scoped = scopeThemeCss(withUrls)
  const gap = themeFlexGap
  const gapFix = gap
    ? `\n/* 主题靠 #write{display:flex;column;gap} 排版（Typora 惯例），容器级 flex/gap
   已被 stripContainerDecls 剥离——块间距以相邻块 margin-top 补回（flex 不折叠
   margin，正负 margin 折叠结果与 gap+自身 margin 等价）。!important 压过主题的
   普通 margin 规则；主题常带 .md-fences{margin:0!important}（三重作用域 (0,4,1)），
   pre 单独补一条同特异度后代规则（预览侧代码块有包装层，直接子选择器会落空）、
   靠本块在主题之后序位取胜 */
${SCOPE} > * + * { margin-top: ${gap} !important; }
${SCOPE} pre:not(.md-meta-block) { margin-top: ${gap} !important; }\n`
    : ''
  return (
    ALIAS_BLOCK +
    THEME_RESET +
    scoped +
    CONTENT_FINAL +
    gapFix +
    typoraValueBridge(withUrls, entry.variant === 'dark' ? 'dark' : 'light') +
    (taskDrawn ? takeoverCss : TASK_CHECKBOX_GUARD)
  )
}
