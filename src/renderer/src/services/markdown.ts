import MarkdownItDefault from 'markdown-it'
import type { MarkdownIt, RendererRule, StateCore } from 'markdown-it'
// core + 常用语言显式注册：lib/common 全量 40+ 语言约占启动包 300KB，
// 未注册语言自动回退纯文本渲染（语言模块自带 alias，sh/ts 等别名仍可用）
import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import c from 'highlight.js/lib/languages/c'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import go from 'highlight.js/lib/languages/go'
import graphql from 'highlight.js/lib/languages/graphql'
import ini from 'highlight.js/lib/languages/ini'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import less from 'highlight.js/lib/languages/less'
import lua from 'highlight.js/lib/languages/lua'
import makefile from 'highlight.js/lib/languages/makefile'
import markdown from 'highlight.js/lib/languages/markdown'
import nginx from 'highlight.js/lib/languages/nginx'
import objectivec from 'highlight.js/lib/languages/objectivec'
import perl from 'highlight.js/lib/languages/perl'
import php from 'highlight.js/lib/languages/php'
import plaintext from 'highlight.js/lib/languages/plaintext'
import python from 'highlight.js/lib/languages/python'
import r from 'highlight.js/lib/languages/r'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import scss from 'highlight.js/lib/languages/scss'
import shell from 'highlight.js/lib/languages/shell'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'
import 'katex/dist/katex.min.css'
import { t } from '@/i18n'
import { applyCopiedFeedback, COPY_ICON, writeClipboard } from '@/editor/code-copy'
import { colorTone, parseCellBgComment, parseColorOpenTag } from '@/editor/color-palette'
import { parseSpanComment } from '@/editor/table-span'

for (const [name, lang] of Object.entries({
  bash,
  c,
  cpp,
  csharp,
  css,
  diff,
  dockerfile,
  go,
  graphql,
  ini,
  java,
  javascript,
  json,
  kotlin,
  less,
  lua,
  makefile,
  markdown,
  nginx,
  objectivec,
  perl,
  php,
  plaintext,
  python,
  r,
  ruby,
  rust,
  scss,
  shell,
  sql,
  swift,
  typescript,
  xml,
  yaml
})) {
  hljs.registerLanguage(name, lang)
}
// 供预览/即显两条管线共用同一份 hljs 语言注册表（即显代码高亮见 pm-code-highlight.ts）
export { hljs }
// 扩展语法（1.12）：==高亮== / 上下标 / 脚注；[TOC] 由下方自写规则实现
import mark from 'markdown-it-mark'
import sub from 'markdown-it-sub'
import sup from 'markdown-it-sup'
import footnote from 'markdown-it-footnote'
// full = GitHub 名单全量词表（bare/light 为精简版）
import { full as emoji } from 'markdown-it-emoji'

/**
 * 统一的 markdown 渲染管线：
 * - html: false —— 原文 HTML 一律转义（安全基线）
 * - 顶层块打 data-source-line 标记 —— 预览/编辑双栏同步滚动用
 * - 任务列表 [ ] / [x] 渲染为复选框
 * - 链接强制新窗口打开
 * - 数学公式 $...$ / $$...$$（katex 懒加载，见 ensureMath）
 * - mermaid 围栏 → 占位 div，由 Preview 异步渲染
 * - 扩展语法：==高亮== ^上标~下标 脚注 [TOC] :emoji: 短代码
 */
export const md: MarkdownIt = MarkdownItDefault({
  html: false,
  linkify: true,
  // 单换行渲染为 <br>（Typora 默认行为）：源码里的换行在预览保持换行观感
  breaks: true,
  highlight(code, lang): string {
    if (lang && hljs.getLanguage(lang)) {
      try {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
      } catch {
        /* fallthrough */
      }
    }
    return ''
  }
})
  .use(mark)
  .use(sub)
  .use(sup)
  .use(footnote)
  .use(emoji)

/* 智能标点（4.3，可选开关）：markdown-it 的 typographer——直引号→弯引号、
   --→en 破折号、---→em 破折号、...→省略号。只影响预览/导出渲染，
   源码与即显序列化不动；默认关（写作场景中文为主，直引号替换易误伤代码示例） */
export function setTypographer(enabled: boolean): void {
  md.set({ typographer: enabled })
}

/* 表格外套横向滚动容器：窄窗口/超宽表格不压扁内容，改为容器内横向滚动；
   列宽拖拽（2.2）注入的固定 px 宽度也由该容器承接溢出。
   合并单元格表（luci_resolve_cell_span 打的 data-has-merge）把标记同步到外壳上：
   外框/圆角改由矩形完整的外壳承担（表格子元素的 :last-child 判定在 rowspan/
   colspan 下会错位——圆角跑到倒数第二列、右/底边框断开） */
md.renderer.rules.table_open = (tokens, idx, options, _env, self) => {
  const merged = tokens[idx].attrGet('data-has-merge') != null ? ' data-has-merge' : ''
  return `<div class="md-table-wrap"${merged}>${self.renderToken(tokens, idx, options)}`
}
md.renderer.rules.table_close = (tokens, idx, options, _env, self) =>
  `${self.renderToken(tokens, idx, options)}</div>`

/* 行内 HTML 白名单（ROADMAP 1.9）：html:false 下原文一律转义，仅白名单内的
   标签放行为真实元素（与即显侧 wysiwyg-extensions 的白名单一致），其余照旧转义。
   不做配对校验：未闭合标签由浏览器就近闭合，行为与 Typora 一致 */
const HTML_WL_RE = /^<(\/?)(u|mark|sub|sup|kbd|b|strong|i|em|s|del|br)(\s[^>]*)?\/?>/i
md.inline.ruler.after('escape', 'luci_html_whitelist', (state, silent) => {
  const m = HTML_WL_RE.exec(state.src.slice(state.pos))
  if (!m) return false
  if (!silent) {
    const tok = state.push('html_inline', '', 0)
    tok.content = m[0]
  }
  state.pos += m[0].length
  return true
})

/* 行内文字颜色（`<span style="color: ...">` / `<font color="...">`）与表格单元格
   填充注释（`<!-- bg:#xxxxxx -->`）：在 inline 阶段先识别为专用 token（早于
   typographer 的 smartquotes/replacements，避免直引号与 `--` 被改写），再由下方
   core 规则在 replacements 之前完成配对与单元格属性写入；未配对或不在表格内的退回
   转义纯文本，保持 html:false 的安全基线 */
const COLOR_TAG_OPEN_RE = /^<(?:span|font)\s[^<>]+>/i
const COLOR_TAG_CLOSE_RE = /^<\/(span|font)\s*>/i
const CELL_BG_INLINE_RE = /^<!--\s*bg\s*:\s*[^<>]+?\s*-->/i

md.inline.ruler.after('luci_html_whitelist', 'luci_color_and_cell_bg', (state, silent) => {
  const rest = state.src.slice(state.pos)
  if (rest[0] !== '<') return false

  const bgm = CELL_BG_INLINE_RE.exec(rest)
  if (bgm) {
    const color = parseCellBgComment(bgm[0])
    if (!color) return false
    if (!silent) {
      const tok = state.push('luci_cell_bg', '', 0)
      tok.content = bgm[0]
      tok.meta = { color }
    }
    state.pos += bgm[0].length
    return true
  }

  const om = COLOR_TAG_OPEN_RE.exec(rest)
  if (om) {
    const parsed = parseColorOpenTag(om[0])
    if (!parsed) return false
    if (!silent) {
      const tok = state.push('luci_color_open', '', 0)
      tok.content = om[0]
      tok.meta = parsed
    }
    state.pos += om[0].length
    return true
  }

  const cm = COLOR_TAG_CLOSE_RE.exec(rest)
  if (cm) {
    if (!silent) {
      const tok = state.push('luci_color_close', '', 0)
      tok.content = cm[0]
      tok.meta = { tag: cm[1].toLowerCase() }
    }
    state.pos += cm[0].length
    return true
  }

  return false
})

/* 表格合并单元格标记（`<!-- span:CxR -->`）：inline 阶段识别为专用 token（同
   bg 注释的先例，html:false 下原文一律转义），再由下方 core 规则计算覆盖网格、
   写 rowspan/colspan 属性并丢弃覆盖位单元格；不在合法位置的标记回退转义纯文本 */
md.inline.ruler.after('luci_color_and_cell_bg', 'luci_cell_span', (state, silent) => {
  const rest = state.src.slice(state.pos)
  if (rest[0] !== '<') return false
  const m = /^<!--\s*span\s*:\s*(\d+)\s*[x×]\s*(\d+)\s*-->/i.exec(rest)
  if (!m) return false
  const colspan = Number(m[1])
  const rowspan = Number(m[2])
  if (!(colspan >= 1 && rowspan >= 1 && (colspan > 1 || rowspan > 1))) return false
  if (!silent) {
    const tok = state.push('luci_cell_span', '', 0)
    tok.content = m[0]
    tok.meta = { colspan, rowspan }
  }
  state.pos += m[0].length
  return true
})

md.core.ruler.before('replacements', 'luci_resolve_color_and_cell_bg', (state: StateCore) => {
  const toks = state.tokens
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i]
    if (tok.type !== 'inline' || !tok.children || tok.children.length === 0) continue

    // 1. 表格单元格填充色：把 td_open / th_open 紧随 inline 中的 luci_cell_bg 写入格属性
    const prev = i > 0 ? toks[i - 1] : null
    const inTableCell = !!prev && (prev.type === 'td_open' || prev.type === 'th_open')
    let cellBg: string | null = null
    const nextChildren: typeof tok.children = []
    for (const child of tok.children) {
      if (child.type === 'luci_cell_bg') {
        if (inTableCell) {
          cellBg = String((child.meta as { color?: string } | undefined)?.color ?? '') || cellBg
          continue
        }
        // 不在表格内：回退为转义纯文本
        child.type = 'text'
      }
      nextChildren.push(child)
    }
    if (inTableCell && cellBg && prev) {
      const prevStyle = prev.attrGet('style')
      const base = prevStyle ? `${String(prevStyle).replace(/;?\s*$/, '; ')}` : ''
      prev.attrSet('style', `${base}background-color: ${cellBg}; --luci-cell-bg: ${cellBg}`)
      prev.attrSet('data-cell-bg', cellBg)
      const tone = colorTone(cellBg)
      if (tone) prev.attrSet('data-cell-tone', tone)
    }
    tok.children = nextChildren

    // 2. 配对文字颜色开闭标签（栈配对，未配对退回纯文本，不泄漏悬空标签）
    const stack: { idx: number; tag: string; color: string }[] = []
    for (let k = 0; k < tok.children.length; k++) {
      const child = tok.children[k]
      if (child.type === 'luci_color_open') {
        const meta = child.meta as { tag: string; color: string }
        stack.push({ idx: k, tag: meta.tag, color: meta.color })
      } else if (child.type === 'luci_color_close') {
        const closeTag = String((child.meta as { tag?: string } | undefined)?.tag ?? '')
        let hit = -1
        for (let s = stack.length - 1; s >= 0; s--) {
          if (stack[s].tag === closeTag) {
            hit = s
            break
          }
        }
        if (hit >= 0) {
          const open = stack.splice(hit, 1)[0]
          const openTok = tok.children[open.idx]
          openTok.type = 'html_inline'
          openTok.content = `<span data-text-color="${escapeHtml(open.color)}" style="color: ${escapeHtml(open.color)}; --luci-fg: ${escapeHtml(open.color)}">`
          child.type = 'html_inline'
          child.content = '</span>'
        } else {
          child.type = 'text'
        }
      }
    }
    for (const unclosed of stack) {
      tok.children[unclosed.idx].type = 'text'
    }
  }
})

/* 表格合并单元格（`<!-- span:CxR -->`）：按锚格标记模拟覆盖网格，给锚格 td/th
   写 rowspan/colspan 属性、丢弃覆盖位单元格的 token 区间、剥掉标记 token。
   表格保持矩形时（本应用序列化形态）覆盖位是占位空格；非矩形（外来手写）按
   「格子依次填入未覆盖位」解释。HTML 表格的原生合并语义自动获得跨列/跨行布局。 */
interface SpanCellRange {
  openIdx: number
  closeIdx: number
  inlineIdx: number
}

function readSpanToken(
  toks: StateCore['tokens'],
  inlineIdx: number
): { colspan: number; rowspan: number } | null {
  const inline = toks[inlineIdx]
  if (!inline || inline.type !== 'inline' || !inline.children) return null
  for (const child of inline.children) {
    if (child.type !== 'luci_cell_span') continue
    const meta = child.meta as { colspan?: number; rowspan?: number } | undefined
    if (
      meta &&
      typeof meta.colspan === 'number' &&
      typeof meta.rowspan === 'number' &&
      meta.colspan >= 1 &&
      meta.rowspan >= 1
    ) {
      return { colspan: meta.colspan, rowspan: meta.rowspan }
    }
  }
  return null
}

function stripSpanToken(toks: StateCore['tokens'], inlineIdx: number): void {
  const inline = toks[inlineIdx]
  if (!inline?.children) return
  inline.children = inline.children.filter((c) => c.type !== 'luci_cell_span')
}

function applySpanAttrs(
  openTok: StateCore['tokens'][number],
  span: { colspan: number; rowspan: number }
): void {
  if (span.colspan > 1) openTok.attrSet('colspan', String(span.colspan))
  if (span.rowspan > 1) openTok.attrSet('rowspan', String(span.rowspan))
}

/** 处理一张表；返回删除的 token 数（调用方据此修正扫描游标） */
function resolveSpanTable(toks: StateCore['tokens'], start: number, end: number): number {
  interface RowRange {
    cells: SpanCellRange[]
  }
  const rows: RowRange[] = []
  let cur: RowRange | null = null
  for (let k = start + 1; k < end; k++) {
    const ty = toks[k].type
    if (ty === 'tr_open') {
      cur = { cells: [] }
    } else if (ty === 'tr_close') {
      if (cur) {
        rows.push(cur)
        cur = null
      }
    } else if ((ty === 'td_open' || ty === 'th_open') && cur) {
      let c = k + 1
      while (c < end && toks[c].type !== 'td_close' && toks[c].type !== 'th_close') c++
      cur.cells.push({ openIdx: k, closeIdx: c, inlineIdx: k + 1 })
      k = c
    }
  }
  if (rows.length === 0) return 0
  const n0 = rows[0].cells.length
  const deadTokens: number[] = []
  // 合并标记计数：有任一锚格写 rowspan/colspan 时给 table_open 打 data-has-merge，
  // preview.css 用它与即显同款退回 auto 布局（防长文本按 max-content 撑爆）
  let mergeApplied = 0

  if (rows.every((r) => r.cells.length === n0)) {
    // 矩形（本应用序列化形态）：格子下标即网格列，覆盖位是占位空格
    let colCount = n0
    const spanByCell = new Map<string, { colspan: number; rowspan: number }>()
    rows.forEach((row, r) => {
      row.cells.forEach((cell, c) => {
        const span = readSpanToken(toks, cell.inlineIdx)
        if (span) {
          spanByCell.set(`${r}:${c}`, span)
          colCount = Math.max(colCount, c + span.colspan)
        }
      })
    })
    const covered = new Set<string>()
    rows.forEach((row, r) => {
      row.cells.forEach((cell, c) => {
        if (covered.has(`${r}:${c}`)) {
          for (let k = cell.openIdx; k <= cell.closeIdx; k++) deadTokens.push(k)
          return
        }
        const span = spanByCell.get(`${r}:${c}`)
        if (span) {
          const colspan = Math.min(span.colspan, colCount - c)
          const rowspan = Math.min(span.rowspan, rows.length - r)
          if (colspan > 1 || rowspan > 1) {
            applySpanAttrs(toks[cell.openIdx], { colspan, rowspan })
            mergeApplied++
            for (let rr = r; rr < r + rowspan; rr++) {
              for (let cc = c; cc < c + colspan; cc++) {
                if (!(rr === r && cc === c)) covered.add(`${rr}:${cc}`)
              }
            }
          }
        }
        stripSpanToken(toks, cell.inlineIdx)
      })
    })
  } else {
    // 非矩形（外来手写、无占位格）：格子依次填入未覆盖位
    const coveredRow = new Map<number, Set<number>>()
    rows.forEach((row, r) => {
      const cs = coveredRow.get(r) ?? new Set<number>()
      coveredRow.set(r, cs)
      let cursor = 0
      for (const cell of row.cells) {
        while (cs.has(cursor)) cursor++
        const span = readSpanToken(toks, cell.inlineIdx)
        stripSpanToken(toks, cell.inlineIdx)
        if (span) {
          applySpanAttrs(toks[cell.openIdx], span)
          mergeApplied++
          for (let rr = r; rr < r + span.rowspan; rr++) {
            let set = coveredRow.get(rr)
            if (!set) {
              set = new Set<number>()
              coveredRow.set(rr, set)
            }
            for (let cc = cursor; cc < cursor + span.colspan; cc++) {
              if (!(rr === r && cc === cursor)) set.add(cc)
            }
          }
          cursor += span.colspan
        } else {
          cursor += 1
        }
      }
    })
  }

  // 有合并格时给 table_open 打标记：preview.css 对 table[data-has-merge]
  // 退回 auto 布局（同即显侧，防合并长文本按 max-content 撑破内容列）
  if (mergeApplied > 0) toks[start].attrSet('data-has-merge', '')

  deadTokens.sort((a, b) => b - a)
  for (const idx of deadTokens) toks.splice(idx, 1)
  return deadTokens.length
}

md.core.ruler.before('replacements', 'luci_resolve_cell_span', (state: StateCore) => {
  const toks = state.tokens
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== 'table_open') continue
    let close = -1
    for (let j = i + 1; j < toks.length; j++) {
      if (toks[j].type === 'table_close') {
        close = j
        break
      }
    }
    if (close < 0) break
    const removed = resolveSpanTable(toks, i, close)
    i = close - removed
  }
})

/* YAML front matter（ROADMAP 1.7）：文档开头的 `---` 块是元信息不是正文，
   默认解析会把它撕成 hr/标题/hr 的碎片——这里按原文行扫描识别出 fm 范围，
   把覆盖到的顶层 token 整体替换为元信息块（带源码行号，参与双栏同步） */
md.core.ruler.push('luci_front_matter', (state: StateCore) => {
  const shifts: number[] = (state.env as { shifts?: number[] } | undefined)?.shifts ?? []
  const toRaw = (processed: number): number => {
    let raw = processed
    for (const s of shifts) if (s <= raw) raw--
    return raw
  }
  const lines = state.src.split('\n')
  if ((lines[0] ?? '').trim() !== '---') return
  let end = -1
  for (let i = 1; i < lines.length; i++) {
    const t = (lines[i] ?? '').trimEnd()
    if (t === '---' || t === '...') {
      end = i
      break
    }
  }
  if (end < 1) return
  const tok = new state.Token('luci_front_matter_block', '', 0)
  tok.content = lines.slice(1, end).join('\n')
  tok.attrSet('data-source-line', '0')
  tok.attrSet('data-source-line-end', String(toRaw(end)))
  // 凡起点落在 fm 行区间内的顶层 token 一律替换（不依赖 token 数组的连续前缀：
  // 集合列表/setext 等结构的 token map 顺序不能想当然）
  state.tokens = [tok, ...state.tokens.filter((t) => !(t.map && t.map[0] <= end))]
})

md.renderer.rules.luci_front_matter_block = (tokens, idx) => {
  const tok = tokens[idx]
  const attrs = ['data-source-line', 'data-source-line-end']
    .map((n) => {
      const v = tok.attrGet(n)
      return v !== null && v !== undefined ? ` ${n}="${escapeHtml(String(v))}"` : ''
    })
    .join('')
  // md-meta-block：Typora 的 front matter 惯用类，主题的 pre.md-meta-block
  // 规则（night 虚线底边/blubook 圆角灰底）借此直接命中我们的元信息块
  return `<section class="md-front-matter"${attrs}><pre class="md-fm-pre md-meta-block">${escapeHtml(tok.content)}</pre></section>\n`
}

/* 顶层块附源码行号（token.map 为 0 基，[start, end)）：供双栏同步滚动插值；
 * 图片 token 另打所在精确行（段内按软/硬换行累计）——供双栏「光标在图片语法上 →
 * 预览对应图高亮」按行定位（同段多图按 DOM 顺序区分）。
 * 渲染源码经过 splitAdjacentOrderedLists 注入过哨兵行，token.map 是「处理后」
 * 行号；编辑器/序列化用的是原始行号——这里统一回映射成原始行号（env.shifts
 * 记录了每个注入点在处理后源码中的行位置），双栏两侧的行号体系才一致 */
md.core.ruler.push('luci_source_line', (state: StateCore) => {
  const shifts: number[] = (state.env as { shifts?: number[] } | undefined)?.shifts ?? []
  const toRaw = (processed: number): number => {
    let raw = processed
    for (const s of shifts) if (s <= raw) raw--
    return raw
  }
  for (const tok of state.tokens) {
    if (tok.map && tok.level === 0 && tok.nesting !== -1) {
      tok.attrSet('data-source-line', String(toRaw(tok.map[0])))
      tok.attrSet('data-source-line-end', String(toRaw(tok.map[1])))
    }
    if (tok.type === 'inline' && tok.map && tok.children) {
      let line = tok.map[0]
      for (const child of tok.children) {
        if (child.type === 'softbreak' || child.type === 'hardbreak') line++
        else if (child.type === 'image') {
          child.attrSet('data-source-line', String(toRaw(line)))
        }
      }
    }
  }
})

/* 相邻有序列表分隔哨兵（splitAdjacentOrderedLists 注入的裸 `#` = 空一级标题）：
   即显侧由 remark 插件 dropSplitHeadings 移除，预览侧此前没有对应步骤——
   空标题渲染成一条空发丝线，主题（phycat 标题自动编号 + 居中下划线）下
   放大成漂浮的孤立巨号（2026-12-04 实测）。这里对称移除空一级标题，
   用户手打的裸 `#` 同样不渲染，两端行为一致 */
md.core.ruler.push('luci_drop_split_headings', (state: StateCore) => {
  const toks = state.tokens
  for (let i = 0; i < toks.length - 2; i++) {
    if (
      toks[i].type === 'heading_open' &&
      toks[i].tag === 'h1' &&
      toks[i + 1].type === 'inline' &&
      (toks[i + 1].children?.length ?? 0) === 0 &&
      toks[i + 2].type === 'heading_close'
    ) {
      toks.splice(i, 3)
      i--
    }
  }
})

/* 标题锚点 id + [TOC] 目录（1-3 级）。
   独占一段的 [TOC]（大小写不限）替换为生成的目录块；标题文本是我们自己
   转义后输出的，不受 html:false 转义策略影响（自定义 token 走专用渲染规则） */
md.core.ruler.push('luci_toc', (state: StateCore) => {
  const toks = state.tokens
  const headings: { level: number; text: string; id: string }[] = []
  let n = 0
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type === 'heading_open') {
      const level = Number(toks[i].tag.slice(1)) || 1
      const id = `luci-h-${++n}`
      toks[i].attrSet('id', id)
      // Typora [TOC] 收全部 1-6 级（只收 1-3 会缺四五级，用户实测）
      if (level <= 6) headings.push({ level, text: toks[i + 1]?.content ?? '', id })
    }
  }
  for (let i = 1; i < toks.length - 1; i++) {
    if (toks[i].type !== 'inline' || !/^\s*\[TOC\]\s*$/i.test(toks[i].content)) continue
    if (toks[i - 1].type !== 'paragraph_open' || toks[i + 1].type !== 'paragraph_close') continue
    const line = toks[i - 1].attrGet('data-source-line')
    const lineEnd = toks[i - 1].attrGet('data-source-line-end')
    const tok = new state.Token('luci_toc_block', '', 0)
    tok.content = buildTocHtml(headings)
    if (line !== null) tok.attrSet('data-source-line', line)
    if (lineEnd !== null) tok.attrSet('data-source-line-end', lineEnd)
    toks.splice(i - 1, 3, tok)
  }
})

/** 目录块 HTML：扁平列表（Typora 同款，条目平级 + md-toc-hN 缩进交给主题
 *  margin-left；嵌套结构会让 ：hover 沿祖先链整链点亮）。内部生成，文本已转义 */
function buildTocHtml(headings: { level: number; text: string; id: string }[]): string {
  if (headings.length === 0) return ''
  let html = '<ul>'
  for (const h of headings) {
    html += `<li class="md-toc-item md-toc-h${h.level}"><a href="#${h.id}">${escapeHtml(h.text)}</a></li>`
  }
  html += '</ul>'
  return `<nav class="md-toc"><p class="md-toc-title">目录</p>${html}</nav>`
}

md.renderer.rules.luci_toc_block = (tokens, idx) => {
  const tok = tokens[idx]
  // 行号属性一并输出：目录块参与双栏滚动锚定与空行占位统计
  const attrs = ['data-source-line', 'data-source-line-end']
    .map((n) => {
      const v = tok.attrGet(n)
      return v !== null && v !== undefined ? ` ${n}="${escapeHtml(String(v))}"` : ''
    })
    .join('')
  return tok.content.replace('<nav class="md-toc">', `<nav class="md-toc"${attrs}>`)
}

/* GitHub / Typora 1.15+ 警告块：`> [!NOTE]` 等标记的 blockquote 渲染为
   .md-alert 结构（Typora 的 DOM 约定，主题按它上色——phycat 全套配色/水印） */
const GH_ALERT_ICONS: Record<string, string> = {
  note: 'M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z',
  tip: 'M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.75.75 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z',
  important:
    'M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25a.75.75 0 0 1 .75.75v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 .75-.75ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  warning:
    'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.083 15H1.917a1.75 1.75 0 0 1-1.542-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
  caution:
    'M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25a.749.749 0 0 1-.53.22H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 3.564a.749.749 0 1 0-1.06 1.06L5.939 7 4.25 8.656a.749.749 0 1 0 1.06 1.06L7 9.061l1.656 1.655a.749.749 0 1 0 1.06-1.06L8.061 8l1.655-1.656a.749.749 0 1 0-1.06-1.06L7 6.939Z'
}
const GH_ALERT_TITLES: Record<string, string> = {
  note: 'Note',
  tip: 'Tip',
  important: 'Important',
  warning: 'Warning',
  caution: 'Caution'
}

md.core.ruler.push('luci_alerts', (state: StateCore) => {
  const toks = state.tokens
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== 'blockquote_open') continue
    const pOpen = toks[i + 1]
    const inline = toks[i + 2]
    const pClose = toks[i + 3]
    if (
      !pOpen || pOpen.type !== 'paragraph_open' ||
      !inline || inline.type !== 'inline' ||
      !pClose || pClose.type !== 'paragraph_close'
    ) {
      continue
    }
    // 允许可选的前置反斜杠：即显序列化器会把 [ 转义成 \[ 回写文档（防误判
    // 链接语法），圆括号标记被写成 \[!TIP]，按字面匹配就永远命不中了
    const m = /^\s*\\?\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*/i.exec(inline.content)
    if (!m) continue
    const type = m[1].toLowerCase()
    toks[i].attrJoin('class', `md-alert md-alert-${type}`)
    const rest = inline.content.slice(m[0].length).trim()
    const title =
      `<p class="md-alert-text-container">` +
      `<span class="md-alert-text md-alert-text-${type}">` +
      `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${GH_ALERT_ICONS[type]}"/></svg>` +
      `${GH_ALERT_TITLES[type]}</span></p>\n`
    const t = new state.Token('luci_alert_title', '', 0)
    t.content = title
    if (rest) {
      // 标记行带正文：剥掉标记保留该段，标题容器插在它前面
      inline.content = rest
      const first = inline.children?.[0]
      if (first && first.type === 'text') {
        first.content = rest
        inline.children!.length = 1 // 标记行的硬换行等子 token 一并丢弃
      }
      toks.splice(i + 1, 0, t)
    } else {
      // 标记独占一行：整段替换为标题容器
      toks.splice(i + 1, 3, t)
    }
  }
})
md.renderer.rules.luci_alert_title = (tokens, idx) => tokens[idx].content

/* Typora 分页标记：`<p class="page-break"/>`（html:false 下会被转义成字面文本），
   渲染为隐藏的 .md-pagebreak（应用内不可见，导出/PDF 凭 break-after 分页） */
md.core.ruler.push('luci_page_break', (state: StateCore) => {
  const toks = state.tokens
  for (const tok of toks) {
    if (tok.type !== 'inline' || !tok.children) continue
    const children = tok.children
    for (let k = 0; k < children.length; k++) {
      const child = children[k]
      if (child.type !== 'text') continue
      if (!/^\s*<(p|div)\s+class="page-break"\s*\/?>\s*$/i.test(child.content)) continue
      const br = new state.Token('html_inline', '', 0)
      br.content = '<span class="md-pagebreak"></span>'
      children[k] = br
    }
  }
})

/* 任务列表：把行首 [ ] / [x] / [X] 变成禁用复选框（预览只读） */
md.core.ruler.push('luci_task_lists', (state: StateCore) => {
  const toks = state.tokens
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].type !== 'inline') continue
    // inline 的前一个 token 必须是 paragraph_open，且再往前是 list_item_open（列表项首段）
    if (i < 2 || toks[i - 1].type !== 'paragraph_open' || toks[i - 2].type !== 'list_item_open') {
      continue
    }
    const first = toks[i].children?.[0]
    if (!first || first.type !== 'text') continue
    // 空任务项「- [ ]」复选框后无内容：也按任务项渲染（GFM 语义），
    // 否则预览里显示成字面 [ ] 的普通列表项
    const m = /^\[([ xX])\](\s+|$)/.exec(first.content)
    if (!m) continue
    const checked = m[1] !== ' '
    first.content = first.content.slice(m[0].length)
    const box = new state.Token('html_inline', '', 0)
    box.content = `<input class="task-item-checkbox" type="checkbox" ${
      checked ? 'checked ' : ''
    }disabled tabindex="-1"> `
    toks[i].children!.unshift(box)
    toks[i - 2].attrJoin('class', 'task-list-item')
    // Typora 的任务项永远是 li > input + p 结构（主题的 input:checked+p 等
    // 兄弟规则、input+p 几何规则全以此为前提），紧列表也要渲染出 p；
    // 间距由 preview.css 的 p:only-child margin 归零补偿，观感与裸文本一致
    if (toks[i - 1].hidden) {
      toks[i - 1].hidden = false
      for (let j = i + 1; j < toks.length; j++) {
        if (toks[j].type === 'paragraph_close') {
          toks[j].hidden = false
          break
        }
        if (toks[j].type === 'list_item_open' || toks[j].type === 'list_item_close') break
      }
    }
  }
})

/* 标题内层包一层 span（对齐 Typora DOM）：主题普遍把标题编号写在
   `hN > span:first-of-type::before`、把标题文字样式写在 `#write hN span`
   上（phycat 的 h3-h6 自动编号整组失效）；无类名的裸 span 对内置样式透明 */
md.renderer.rules.heading_open = (tokens, idx, options, _env, self) =>
  self.renderToken(tokens, idx, options) + '<span>'
md.renderer.rules.heading_close = (tokens, idx, options, _env, self) =>
  '</span>' + self.renderToken(tokens, idx, options)

/* 链接新窗口 + noopener */
const defaultLinkOpen: RendererRule =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  tokens[idx].attrSet('target', '_blank')
  tokens[idx].attrSet('rel', 'noopener noreferrer')
  return defaultLinkOpen(tokens, idx, options, env, self)
}

/* 放行 data URI 图片（含 base64 嵌入图与 SVG）与 file:/// 本地绝对路径图片：
   img 上下文不执行脚本，CSP 另有兜底；javascript:/vbscript: 等仍由默认策略拦截。
   file: 放行后由下方图片规则转成 luci-img 协议，预览不直接以 file: 加载 */
const defaultValidateLink = md.validateLink
md.validateLink = (url: string): boolean => {
  if (/^data:image\//i.test(url)) return true
  if (/^file:\/\/\//i.test(url)) return true
  return defaultValidateLink(url)
}

/* 相对路径图片 → luci-img:// 协议（本地文件）；文档目录经 render(src, { docDir }) 传入。
 * alt 支持 `![文字|60%|center](src)` 修饰符（尺寸/对齐，与 editor/image-utils 同一套语法）。
 * 注意 alt 属性在默认规则里由 children 文本渲染而来，这里必须显式经
 * renderInlineAsText 取原文、解析修饰符后自行 renderToken（defaultImage 会覆盖回去） */
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const tok = tokens[idx]
  const raw = String(tok.attrGet('src') ?? '')
  const docDir: string | undefined = (env as { docDir?: string } | undefined)?.docDir
  // file:/// 与盘符绝对路径 → luci-img（不依赖 docDir；与即显 toWysiwygSource 同规则，
  // dev 的 http 源加载不了 file: 子资源）
  const absFile = /^(?:file:\/\/\/)?([a-zA-Z]:[\/\\][^)\s]*)$/i.exec(raw)
  if (absFile) {
    let abs = absFile[1].replace(/\\/g, '/')
    try {
      abs = decodeURIComponent(abs)
    } catch {
      /* 游离 % 序列：按原样拼接 */
    }
    tok.attrSet('src', 'luci-img://' + encodeURIComponent(abs).replace(/%2F/gi, '/'))
  } else if (raw && docDir && !/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|#)/.test(raw)) {
    // markdown-it 对链接目标做过一次百分号编码（中文/空格 → %XX）：先解码回原始文件名
    // 再重组，否则 encodeURIComponent 二次编码会让主进程解码后剩字面量 % 路径（404 裂图）
    let rel = raw.replace(/^\.\//, '')
    try {
      rel = decodeURIComponent(rel)
    } catch {
      /* 游离 % 序列：按原样拼接 */
    }
    const abs = docDir.replace(/[\\/]+$/, '').replace(/\\/g, '/') + '/' + rel
    tok.attrSet('src', 'luci-img://' + encodeURIComponent(abs).replace(/%2F/gi, '/'))
  }
  // alt 原文（children 渲染成文本，含 | 修饰符）
  let alt = ''
  try {
    alt = self.renderInlineAsText(tok.children ?? [], options, env)
  } catch {
    alt = tok.content ?? ''
  }
  const styles: string[] = []
  let width: string | undefined
  let height: string | undefined
  let altOut = alt
  if (alt.includes('|')) {
    const pipe = alt.indexOf('|')
    altOut = alt.slice(0, pipe)
    for (const t of alt.slice(pipe + 1).split('|')) {
      const tk = t.trim()
      if (/^(left|center|right)$/i.test(tk)) {
        // margin-block 与即显 modsToStyle 同步：块级对齐图与列表/段落保持间距节奏
        if (tk.toLowerCase() === 'center') styles.push('display:block', 'margin-block:0.6em', 'margin-inline:auto')
        else if (tk.toLowerCase() === 'right') styles.push('display:block', 'margin-block:0.6em', 'margin-left:auto', 'margin-right:0')
        else styles.push('display:block', 'margin-block:0.6em', 'margin-right:auto', 'margin-left:0')
      } else if (/^\d+(\.\d+)?%$/.test(tk)) width = tk
      else {
        const wh = /^(\d+)x(\d+)$/.exec(tk)
        if (wh) {
          width = `${wh[1]}px`
          height = `${wh[2]}px`
        } else if (/^\d+(px)?$/i.test(tk)) width = tk.endsWith('px') ? tk : `${tk}px`
      }
    }
  }
  tok.attrSet('alt', altOut)
  if (width) styles.unshift(`width:${width}`)
  if (height) styles.unshift(`height:${height}`)
  if (styles.length) tok.attrSet('style', styles.join(';'))
  return self.renderToken(tokens, idx, options)
}

/**
 * GitHub 风格居中块（<div align="center"> / <p align="center">，README 最常见的
 * HTML 写法）：白名单式支持——标签必须独占一行，内部内容仍按 markdown 正常渲染，
 * 其余任意 HTML 照旧转义，安全面不变。开/闭标签行原地替换为哨兵，行数一一对应
 * （双栏同步滚动依赖源码行号）。
 */
const CENTER_BLOCK_RE =
  /^[ \t]*<(div|p)\s+align=["']center["']\s*>[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*<\/\1>[ \t]*$/gim

export function preprocessCenter(src: string): string {
  return src.replace(CENTER_BLOCK_RE, (_m, _tag: string, inner: string) => {
    return `@@CENTER_START@@\n${inner}\n@@CENTER_END@@`
  })
}

/**
 * 块级 HTML 表格白名单（GitHub README 常见的 <table> 图片布局写法）：
 * 首行 <table…>、末行 </table> 的整块放行为原始 HTML——与 GitHub 的 html block
 * 语义一致，块内不再走 markdown 解析；但逐标签过滤：只放行表格骨架 + 行内
 * 格式标签 + 链接（a[href]，href 仅 http(s)/mailto/相对路径/锚点），属性仅
 * align/width/height/colspan/rowspan/valign/src/alt/title（src 仅 http(s)/相对
 * 路径），其余标签与属性一律转义，安全面与 html:false 相同。
 * 未闭合的表格块不命中，照旧按转义文本渲染。html_block token 自带 map，
 * 双栏同步滚动沿用既有源码行号链路。即显侧由 wysiwyg-extensions 的
 * htmlTableBlock 复用同一套净化规则投影（原始 HTML 存节点属性）。
 */
const TABLE_ALLOWED_TAGS: Record<string, ReadonlySet<string>> = {
  table: new Set(['align', 'width']),
  thead: new Set(['align', 'valign']),
  tbody: new Set(['align', 'valign']),
  tfoot: new Set(['align', 'valign']),
  tr: new Set(['align', 'valign']),
  th: new Set(['align', 'width', 'colspan', 'rowspan', 'valign']),
  td: new Set(['align', 'width', 'colspan', 'rowspan', 'valign']),
  caption: new Set(['align']),
  colgroup: new Set(['align', 'width', 'span']),
  col: new Set(['align', 'width', 'span']),
  strong: new Set([]),
  b: new Set([]),
  em: new Set([]),
  i: new Set([]),
  del: new Set([]),
  s: new Set([]),
  sub: new Set([]),
  sup: new Set([]),
  mark: new Set([]),
  u: new Set([]),
  kbd: new Set([]),
  br: new Set([]),
  a: new Set(['href', 'title']),
  img: new Set(['src', 'alt', 'width', 'height'])
}

const TABLE_TAG_RE = /^<(\/?)([a-z][a-z0-9-]*)((?:\s[^<>]*?)?)(\/?)>$/i
const TABLE_ATTR_RE = /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
const TABLE_SAFE_SRC_RE = /^(https?:\/\/|\.?\/|#)/i
/** href 只放行 http(s)/mailto 与相对路径、锚点（挡 javascript:/data: 等协议） */
function isSafeHtmlHref(value: string): boolean {
  const t = value.trim()
  if (!t) return true
  if (/^(?:https?:\/\/|mailto:)/i.test(t)) return true
  return !/^[a-z][a-z0-9+.-]*:/i.test(t)
}

export function sanitizeHtmlTableBlock(raw: string): string {
  return raw.replace(/<[^>]*>/g, (whole) => {
    const m = TABLE_TAG_RE.exec(whole)
    if (!m) return escapeHtml(whole)
    const [, slash, rawName, attrPart = '', selfClose] = m
    const tag = rawName.toLowerCase()
    const allowed = TABLE_ALLOWED_TAGS[tag]
    if (!allowed) return escapeHtml(whole)
    if (slash) return `</${tag}>`
    const attrs: string[] = []
    if (tag !== 'br') {
      let am: RegExpExecArray | null
      TABLE_ATTR_RE.lastIndex = 0
      while ((am = TABLE_ATTR_RE.exec(attrPart))) {
        const name = am[1].toLowerCase()
        const value = am[2] ?? am[3] ?? am[4] ?? ''
        if (!allowed.has(name)) continue
        if (name === 'src' && !TABLE_SAFE_SRC_RE.test(value.trim())) continue
        if (name === 'href' && !isSafeHtmlHref(value)) continue
        attrs.push(`${name}="${escapeHtml(value)}"`)
      }
    }
    const voidSuffix = selfClose || tag === 'br' || tag === 'img' ? ' /' : ''
    // 自带标记类（不让用户 class 过白名单）：样式层据此把 HTML 表格钉在内容宽内
    const ownClass = tag === 'table' ? ' class="luci-html-table"' : ''
    return `<${tag}${ownClass}${attrs.length ? ' ' + attrs.join(' ') : ''}${voidSuffix}>`
  })
}

md.block.ruler.before('paragraph', 'luci_html_table', (state, startLine, endLine, silent) => {
  if (silent) return false
  const lineText = (l: number): string =>
    state.src.slice(state.bMarks[l] + state.tShift[l], state.eMarks[l]).trim()
  if (!/^<table(\s[^<>]*)?>$/i.test(lineText(startLine))) return false
  let close = -1
  for (let l = startLine + 1; l < endLine; l++) {
    if (/^<\/table>$/i.test(lineText(l))) {
      close = l
      break
    }
  }
  if (close < 0) return false
  const raw = state.src.slice(state.bMarks[startLine], state.eMarks[close])
  const token = state.push('html_block', '', 0)
  token.content = sanitizeHtmlTableBlock(raw)
  token.map = [startLine, close + 1]
  token.markup = 'luci_html_table'
  state.line = close + 1
  return true
})

/* 白名单表格块内的 <img> 与 markdown 图片走同一套路径解析：相对路径（含
   file:/// 与盘符绝对路径）→ luci-img:// 协议，依赖文档目录 docDir；
   http(s)/锚点/根绝对路径原样保留。预览渲染规则与即显表格视图共用 */
export function rewriteHtmlImgSrc(html: string, docDir: string | null | undefined): string {
  if (!docDir || !html.includes('<img')) return html
  const toLuciImg = (abs: string): string =>
    `luci-img://${encodeURIComponent(abs).replace(/%2F/gi, '/')}`
  return html.replace(/(<img\b[^>]*?\bsrc=)(["'])([^"']*?)\2/gi, (whole, head, quote, raw) => {
    const trimmed = raw.trim()
    if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|#)/.test(trimmed)) {
      const absFile = /^(?:file:\/\/\/)?([a-zA-Z]:[\\/].*)$/i.exec(trimmed)
      if (!absFile) return whole
      let abs = absFile[1].replace(/\\/g, '/')
      try {
        abs = decodeURIComponent(abs)
      } catch {
        /* 游离 % 序列：按原样拼接 */
      }
      return `${head}${quote}${toLuciImg(abs)}${quote}`
    }
    let rel = trimmed.replace(/^\.\//, '')
    try {
      rel = decodeURIComponent(rel)
    } catch {
      /* 游离 % 序列：按原样拼接 */
    }
    const abs = docDir.replace(/[\\/]+$/, '').replace(/\\/g, '/') + '/' + rel
    return `${head}${quote}${toLuciImg(abs)}${quote}`
  })
}

md.renderer.rules.html_block = (tokens, idx, _options, env) => {
  const docDir: string | undefined = (env as { docDir?: string } | undefined)?.docDir
  return rewriteHtmlImgSrc(tokens[idx].content, docDir) + '\n'
}

/**
 * 相邻有序列表分隔（仅渲染层，不改文档内容）：
 * 退出列表后新开的有序列表与上一个列表之间只隔空行时，CommonMark/markdown-it
 * 会把两者并成一个列表继续编号。在接缝注入空 ATX 标题行终止上一个列表——
 * 只分隔、不改写序号：源里是什么号预览就显示什么号（第二个 <ol> 带原字面 start）。
 * 即显（milkdown/remark）管线经 toWysiwygSource 注入同样的哨兵，
 * remark transformer 在解析后移除。
 * shifts（可选）：收集每个哨兵行注入后在输出中的行位置——预览的行号标记
 * 需要凭它把「处理后行号」映射回原始行号（见 luci_source_line 规则）。
 * 顺带：整行 `<br />`（即显空段落的序列化残留）在渲染层视为空行，
 * 避免 html:false 转义后显示成字面文本。
 */
const BR_ONLY_RE = /^[ \t]*<br\s*\/?>[ \t]*$/i

export function splitAdjacentOrderedLists(src: string, shifts?: number[]): string {
  const lines = src.split('\n')
  const out: string[] = []
  let fence: string | null = null
  let prevWasList = false // 最近一个非空行是列表项行（任意标记/缩进）
  let blankRun = 0
  for (const line of lines) {
    const fenceMatch = /^(```+|~~~+).*$/.exec(line)
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1].slice(0, 3)
      else if (line.startsWith(fence)) fence = null
      out.push(line)
      prevWasList = false
      blankRun = 0
      continue
    }
    if (fence !== null) {
      out.push(line)
      continue
    }
    if (!line.trim() || BR_ONLY_RE.test(line)) {
      blankRun++
      out.push(BR_ONLY_RE.test(line) ? '' : line)
      continue
    }
    const isTopOrdered = /^\d+[.)][ \t]+\S/.test(line) && line === line.trimStart()
    if (isTopOrdered && blankRun > 0 && prevWasList) {
      // 新组从 1 重新显示：终止符 + 组首项字号重写（组内其余字面号不影响渲染，
      // <ol> 顺序编号；即显里编辑后序列化会把重排落盘）
      out.push('#')
      if (shifts) shifts.push(out.length - 1)
      out.push(line.replace(/^\d+/, '1'))
      prevWasList = true
      blankRun = 0
      continue
    }
    out.push(line)
    prevWasList = /^\s*(?:[-*+]|\d+[.)])[ \t]/.test(line)
    blankRun = 0
  }
  return out.join('\n')
}

/**
 * 有序列表编号归一化（文档打开时一次性整理，Typora 语义）：
 * 空行分隔的有序列表 = 独立列表，各组成员重写为 1..n——源码与预览从打开起就一致，
 * 不必等编辑触发。限制：仅顶层有序组；组前没有其它列表（文档开头/段落后的首个组）
 * 保留字面起始号（「3. 1922 年」类意图）；更深的子列表不动；代码围栏内不动；
 * 分隔符风格（. 或 )）保留原样。
 */
export function normalizeOrderedNumbering(src: string): string {
  const lines = src.split('\n')
  let fence: string | null = null
  let prevTopList = false // 上一个顶层块是有序列表
  let blankRun = 0
  let groupNum = 0 // 当前组的顺序号（0 = 不在组内）
  let groupQualified = false // 当前组前面还有另一个列表（有资格重排）
  for (let i = 0; i < lines.length; i++) {
    const fm = /^(```+|~~~+).*$/.exec(lines[i])
    if (fm) {
      if (fence === null) fence = fm[1].slice(0, 3)
      else if (lines[i].startsWith(fm[1].slice(0, 3))) fence = null
      prevTopList = false
      blankRun = 0
      groupNum = 0
      continue
    }
    if (fence !== null) continue
    if (!lines[i].trim()) {
      blankRun++
      continue
    }
    const isTopOrdered = /^\d+[.)][ \t]+\S/.test(lines[i]) && lines[i] === lines[i].trimStart()
    if (isTopOrdered) {
      // 分隔符风格统一为点号（源里可能混有 milkdown 序列化残留的右括号风格）
      if (/^\d+\)/.test(lines[i])) {
        lines[i] = lines[i].replace(/^(\d+)\)/, (_m, d: string) => `${d}.`)
      }
      if (groupNum === 0 || blankRun > 0) {
        // 组首项：前一个顶层块是有序列表 → 本组有资格从 1 重新编号
        groupQualified = prevTopList
        groupNum = 1
      } else {
        groupNum++
      }
      if (groupQualified) {
        const rewritten = lines[i].replace(/^\d+/, String(groupNum))
        if (rewritten !== lines[i]) lines[i] = rewritten
      }
      prevTopList = true
      blankRun = 0
      continue
    }
    if (lines[i] === lines[i].trimStart()) {
      // 顶层非列表内容行（标题/段落/无序项等）：断组
      prevTopList = false
      groupNum = 0
    }
    blankRun = 0
  }
  return lines.join('\n')
}

/**
 * 单行块级公式归一化（文档打开时一次性整理，Typora 语义）：
 * 独占一行的 `$$E=mc^2$$` 在 micromark 里不构成块级 flow math（flow math 需
 * 跨行围栏），又会被行内 `$$..$$` 护栏按字面拒绝 → 退化成普通文本，序列化
 * 时 `_` 被转义成 `\_`，于是「打开即未保存」且公式不渲染。
 * 这里把该形态改写成三行围栏（`$$` / 内容 / `$$`），打开即与预览一致；
 * 脏标记不变，用户实际编辑保存时才写入磁盘（与有序列表编号归一同一策略）。
 * 代码围栏内、行内混排（行首行尾之外还有别的字符）不动。
 */
export function normalizeSingleLineBlockMath(src: string): string {
  const lines = src.split('\n')
  let fence: string | null = null
  let changed = false
  for (let i = 0; i < lines.length; i++) {
    const fm = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i])
    if (fm) {
      if (fence === null) fence = fm[1][0]
      else if (fm[1][0] === fence) fence = null
      continue
    }
    if (fence !== null) continue
    const m = /^(\s*)\$\$([^$\n]+)\$\$\s*$/.exec(lines[i])
    if (!m) continue
    const indent = m[1]
    lines.splice(i, 1, `${indent}$$`, `${indent}${m[2].trim()}`, `${indent}$$`)
    i += 2
    changed = true
  }
  return changed ? lines.join('\n') : src
}

/** 渲染结果后处理：哨兵段落替换为真实包裹层（段落带 data-source-line 属性） */
function applyCenter(html: string): string {
  return html
    .replace(/<p[^>]*>@@CENTER_START@@<\/p>/g, '<div class="md-center">')
    .replace(/<p[^>]*>@@CENTER_END@@<\/p>/g, '</div>')
}

/* ---------- 风格归一（内容等价比对专用，不回写文档） ---------- */

/** 表格分隔行单元格（`:---`/`--:` 等） */
const SEP_CELL_RE = /^\s*:?-+:?\s*$/
/** 整行主题分割线：`***`/`---`/`___` 系列（内部可含空格） */
const HR_LINE_RE = /^[ \t]{0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/

/** 表格行判定：以 | 开头且含未转义 |（即显序列化恒补行首管道；无行首管道的
 *  写法不归一，宁可保守漏配也不误伤普通含 | 的段落） */
function isTableRow(line: string): boolean {
  return /^\|/.test(line) && /(?<!\\)\|/.test(line)
}

/** 行 → 单元格（与 editor/table-utils.splitCells 同规则：去首尾管道、
 *  按未转义 | 切分并 trim；结尾 \| 是转义内容不算收尾管道） */
function splitRowCells(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map((c) => c.trim())
}

const joinRowCells = (cells: string[]): string => `| ${cells.join(' | ')} |`

/** 分隔行单元格定长化：`:-`/`--:`/按列宽补横线等写法与 `:---`/`---:` 对齐语义一致 */
function canonicalSepCell(cell: string): string {
  const l = cell.startsWith(':')
  const r = cell.endsWith(':')
  return l && r ? ':---:' : l ? ':---' : r ? '---:' : '---'
}

/**
 * 风格归一（masked = 围栏代码块内行，原样保留）：
 * - 表格块：即显序列化会给单元格按列宽补空格、分隔行写最短 `:-` 或按列宽补
 *   横线——同一张表两种写法渲染完全一致，逐字比对不等（"打开即未保存"的主因）。
 *   「表头行 + 整行皆分隔单元格的第 2 行 + 紧随的数据行」整块归一为
 *   `| c1 | c2 |`：单元格去首尾空白，分隔行标记定长。
 * - 主题分割线：`***`/`___`/`- - -` 统一 `---`；仅前行为空行时归一——
 *   紧贴段落的 `---` 是 setext 标题下划线，语义不同，不能碰。
 * - 链接/图片目标的 `./` 前缀（管线把相对路径补成 `./x` 回推）。
 * - PM 序列化器的防误判转义：`[TOC]`/`[!NOTE]` 等行首标记被回写成 `\[TOC]`/`\[!`
 *   （与 gh-alerts 解析侧的可选转义配对），渲染语义相同，归一防"打开即未保存"。
 * - autolink 包装：裸网址被回写成 `<https://…>`，渲染等价，剥包装比较。
 */
function normalizeStyleLines(lines: string[], masked: Set<number>): string[] {
  // 第一遍：链接目标 ./ 前缀 + `[` 类标记的转义剥除 + autolink 剥包装（围栏内容不动）
  const out = lines.map((l, i) =>
    masked.has(i)
      ? l
      : l
          .replace(/\]\(\.\//g, '](')
          .replace(/\\(\[TOC\]|\[!)/g, '$1')
          .replace(/<((?:https?|ftp):\/\/[^<>\s]+)>/g, '$1')
  )
  const res: string[] = []
  let i = 0
  while (i < out.length) {
    const l = out[i]
    if (masked.has(i)) {
      res.push(l)
      i++
      continue
    }
    // 表格块（第 2 行整行都是分隔单元格才算，普通含 | 的段落不动）
    const sepCells =
      i + 1 < out.length && !masked.has(i + 1) && isTableRow(l) && isTableRow(out[i + 1])
        ? splitRowCells(out[i + 1])
        : null
    if (sepCells && sepCells.length > 0 && sepCells.every((c) => SEP_CELL_RE.test(c))) {
      let j = i + 2
      while (j < out.length && !masked.has(j) && isTableRow(out[j])) j++
      res.push(joinRowCells(splitRowCells(l)))
      res.push(joinRowCells(sepCells.map(canonicalSepCell)))
      for (let k = i + 2; k < j; k++) res.push(joinRowCells(splitRowCells(out[k])))
      i = j
      continue
    }
    // 主题分割线（前行为空行才归一，避开 setext 下划线）
    if (HR_LINE_RE.test(l) && (i === 0 || !out[i - 1].trim())) {
      res.push('---')
      i++
      continue
    }
    res.push(l)
    i++
  }
  return res
}

/**
 * 内容规范化（草稿新旧比对用，纯文本变换）：与「打开归一化 + 即显序列化归一化」
 * 同规则——编号重排、`1)`→`1.`、`*`/`+` 项→`-` 项、空白行归一、列表项行首缩进
 * 抹平（嵌套层级的空格风格 milkdown 会重排）、段落行首最多 3 空格剥除
 * （CommonMark 不构成缩进）、围栏标记剥缩进、围栏内容剥公共缩进（列表项内
 * 代码块的框架缩进会被即显序列化抹平；逐行层次缩进不受影响）、列表项之前的
 * 引导空行剥除。围栏代码块内的内容原样保留（真实编辑）。
 * 若两版本仅在这些风格差异上不同（用户没有真实编辑，只是即显序列化回写过），
 * 视为等价：崩溃恢复时草稿丢弃、即显回推不算脏，避免"打开即未保存"。
 * 表格列对齐/分隔行写法、分割线写法、链接目标 ./ 前缀的归一见 normalizeStyleLines。
 */
export function canonicalizeContent(src: string): string {
  const lines = normalizeOrderedNumbering(src.replace(/\r\n?/g, '\n')).split('\n')
  const out: string[] = []
  // 围栏内容/标记行在 out 中的下标（真实内容，风格归一不得触碰）
  const masked = new Set<number>()
  let inFence = false
  let fence: string[] = []
  const flushFence = (): void => {
    const indents = fence.filter((l) => l.trim()).map((l) => /^[\t ]*/.exec(l)![0].length)
    const cut = indents.length ? Math.min(...indents) : 0
    for (const l of fence) {
      masked.add(out.length)
      out.push(cut ? l.slice(Math.min(cut, /^[\t ]*/.exec(l)![0].length)) : l)
    }
    fence = []
  }
  for (const l of lines) {
    if (inFence) {
      if (/^[\t ]*(?:```|~~~)/.test(l)) {
        inFence = false
        flushFence()
        masked.add(out.length)
        out.push(l.replace(/^[\t ]+/, ''))
      } else {
        fence.push(l)
      }
      continue
    }
    if (!l.trim()) {
      out.push('')
      continue
    }
    const stripped = l
      .replace(/^([\t ]*\d+[.)])[\t ]*<br\s*\/?>[\t ]*$/i, '$1') // 列表项内空段落：`2. <br />` → `2.`
      .replace(/^([\t ]*)[*+]([\t ])/, '$1-$2')
      .replace(/^([\t ]*\d+)\)/, '$1.')
    if (/^[\t ]*(?:```|~~~)/.test(stripped)) {
      inFence = true
      masked.add(out.length)
      out.push(stripped.replace(/^[\t ]+/, ''))
      continue
    }
    // 列表项：嵌套缩进整体抹平；普通段落：行首最多 3 空格不构成缩进
    out.push(
      /^[\t ]*(?:[-*+]|\d+[.)])[\t ]/.test(stripped)
        ? stripped.replace(/^[\t ]+/, '')
        : stripped.replace(/^[\t ]{1,3}/, '')
    )
  }
  flushFence()
  // 列表项之前的引导空行：即显序列化常省略（无序列表可打断段落）；
  // 脚注定义 `[^x]:` 之前的引导空行：即显序列化常补插。两类同属风格件。
  // 尾随空行/换行同样抹平：milkdown 序列化不保证文末换行，与磁盘文本（Typora
  // 惯例保留尾随换行）只差文末空行时不算真实编辑——否则"打开即未保存"
  return normalizeStyleLines(out, masked)
    .join('\n')
    .replace(/\n\n+(?=(?:[-*+]|\d+[.)])[\t ])/g, '\n')
    .replace(/\n\n+(?=\[\^[^\]\n]+\]:)/g, '\n')
    // 标题行之前的引导空行：ATX 标题自成块，紧排与空行分隔渲染一致
    // （即显序列化恒在标题间补空行；示例文档的紧排标题层级演示即为此类）
    .replace(/\n\n+(?=#{1,6}[\t ])/g, '\n')
    .replace(/[\s\n]+$/, '')
}

/** 空标题哨兵的渲染产物（splitAdjacentOrderedLists 注入，渲染后剥除） */
const LIST_SPLIT_RE = /<h1(\s[^>]*)?>\s*<\/h1>\n?/g

/** 带文档目录渲染（相对图片解析用） */
export function renderWithDir(src: string, docDir: string | null): string {
  const shifts: number[] = []
  const preprocessed = splitAdjacentOrderedLists(preprocessCenter(src), shifts)
  const env: { docDir?: string; shifts?: number[] } = { shifts }
  if (docDir) env.docDir = docDir
  const html = md.render(preprocessed, env)
  return applyCenter(html).replace(LIST_SPLIT_RE, '')
}

/* ---------- 数学公式：katex 懒加载 ---------- */

type KatexModule = typeof import('katex')
let katexMod: KatexModule | null = null
let katexLoading: Promise<void> | null = null

function katexRender(tex: string, displayMode: boolean): string {
  if (!katexMod) return ''
  try {
    return katexMod.renderToString(tex, {
      displayMode,
      throwOnError: false,
      strict: false,
      output: 'html'
    })
  } catch {
    return `<code class="math-error">${escapeHtml(tex)}</code>`
  }
}

function installMathRules(): void {
  // 行内 $...$：内容非空且不以空白起止（挡住 "$100 和 $200" 这类货币写法）
  md.inline.ruler.after('escape', 'luci_math_inline', (state, silent) => {
    const start = state.pos
    if (state.src[start] !== '$' || state.src[start + 1] === '$') return false
    const end = state.src.indexOf('$', start + 1)
    if (end < 0) return false
    const tex = state.src.slice(start + 1, end)
    if (!tex.trim() || /^\s|\s$/.test(tex)) return false
    if (!silent) {
      const token = state.push('html_inline', '', 0)
      token.content = katexRender(tex, false)
      // 原始 TeX 存 meta：导出 LaTeX 需要公式源码（content 已是渲染 HTML）
      token.meta = { tex }
      state.pos = end + 1
    } else {
      state.pos = end + 1
    }
    return true
  })

  // 块级 $$...$$（单行或跨行）
  md.block.ruler.before('paragraph', 'luci_math_block', (state, startLine, endLine, silent) => {
    const lineStart = state.bMarks[startLine] + state.tShift[startLine]
    const firstLine = state.src.slice(lineStart, state.eMarks[startLine])
    if (!firstLine.trimStart().startsWith('$$')) return false

    let tex: string
    let lastLine: number
    const inlineEnd = firstLine.trimStart().indexOf('$$', 2)
    if (inlineEnd >= 2) {
      tex = firstLine.trimStart().slice(2, inlineEnd)
      lastLine = startLine
    } else {
      const lines: string[] = []
      let found = false
      let line = startLine + 1
      for (; line < endLine; line++) {
        const text = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line])
        const closeIdx = text.indexOf('$$')
        if (closeIdx >= 0) {
          if (closeIdx > 0) lines.push(text.slice(0, closeIdx))
          found = true
          break
        }
        lines.push(text)
      }
      if (!found) return false
      tex = lines.join('\n')
      lastLine = line
    }
    if (!tex.trim()) return false

    if (!silent) {
      const token = state.push('luci_math_block', 'math', 0)
      token.content = tex
      token.markup = '$$'
      token.map = [startLine, lastLine + 1]
      token.block = true
    }
    state.line = lastLine + 1
    return true
  })

  md.renderer.rules.luci_math_block = (tokens, idx) => {
    const tok = tokens[idx]
    const line = tok.attrGet('data-source-line')
    const lineEnd = tok.attrGet('data-source-line-end')
    const attrs = [
      line !== null ? `data-source-line="${line}"` : '',
      lineEnd !== null ? `data-source-line-end="${lineEnd}"` : ''
    ]
      .filter(Boolean)
      .join(' ')
    return `<div class="math-block" ${attrs}>${katexRender(tok.content, true)}</div>`
  }
}

/** 文档含 $ 时才加载 katex（约 300KB），加载后数学规则生效 */
export function ensureMath(src: string): Promise<void> {
  if (katexMod || !src.includes('$')) return Promise.resolve()
  katexLoading ??= import('katex').then((m) => {
    katexMod = (m.default ?? m) as KatexModule
    installMathRules()
  })
  return katexLoading
}

/* ---------- 代码块 chrome：语言标签栏 + 复制按钮（md-preview 渲染管线） ---------- */

let codeCopyBound = false
function ensureCodeCopyHandler(): void {
  if (codeCopyBound) return
  codeCopyBound = true
  document.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement | null)?.closest?.(
      '.md-code-copy'
    ) as HTMLButtonElement | null
    if (!btn) return
    const text = btn.closest('.md-code')?.querySelector('pre code')?.textContent ?? ''
    if (!text) return
    void writeClipboard(text).then((ok) => {
      if (ok) applyCopiedFeedback(btn, t('code.copied'), t('code.copy'))
    })
  })
}

const defaultFence: RendererRule =
  md.renderer.rules.fence ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))

md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const tok = tokens[idx]
  const info = tok.info.trim()
  if (info.split(/\s+/)[0] !== 'mermaid') {
    // 代码块 chrome：语言标签栏 + 复制按钮（导出走 Preview DOM 剥离，见 ExportDialog）。
    // 行号（七.2）已按用户要求移除（对齐 Typora，2026-10-31）；长行软换行由 CSS 承担。
    // pre 注入 data-language：即显侧一直带该属性，主题的徽标
    // ::before{content:attr(data-language)} 与 [data-language=…] 语言判别在预览侧同样生效
    const lang = escapeHtml(info.split(/\s+/)[0].toLowerCase())
    ensureCodeCopyHandler()
    const inner = defaultFence(tokens, idx, options, env, self)
    const label = escapeHtml(t('code.copy'))
    return (
      `<div class="md-code"><div class="md-code-bar">` +
      `<span class="md-code-lang">${lang}</span>` +
      `<button type="button" class="md-code-copy" title="${label}" aria-label="${label}">${COPY_ICON}</button>` +
      `</div>${inner.replace('<pre>', `<pre data-language="${lang}">`)}</div>`
    )
  }
  const line = tok.attrGet('data-source-line')
  const lineEnd = tok.attrGet('data-source-line-end')
  const attrs = [
    line !== null ? `data-source-line="${line}"` : '',
    lineEnd !== null ? `data-source-line-end="${lineEnd}"` : ''
    // language-mermaid 仅为占位标记，防止 hljs 误高亮
  ]
    .filter(Boolean)
    .join(' ')
  return `<div class="mermaid" ${attrs}>${escapeHtml(tok.content)}</div>`
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface OutlineItem {
  level: number
  text: string
  /** 1 基行号 */
  line: number
}

/** 解析标题树，支持各类合法写法：
 *  - ATX（`## 标题`，允许≤3空格缩进；`## 标题 ##` 闭合式剥尾巴）
 *  - Setext 下划线式（`标题` + `===`/`---`；列表/引用/缩进代码行不参与，
 *    纯 `---` 行（分隔线）本身不作标题文本）
 *  - 引用块 / 列表项内的标题（剥容器前缀后识别）
 *  - YAML frontmatter（文档首 `---` 包裹区）整体跳过
 *  - 围栏代码块（``` / ~~~）与缩进代码块内的 # 一律不识别 */
export function parseOutline(src: string): OutlineItem[] {
  const items: OutlineItem[] = []
  const lines = src.split(/\r?\n/)
  let fence: string | null = null
  /** 上一行可作 Setext 文本时的原文（保留行内标记供大纲渲染样式）；null = 不可 */
  let prevText: string | null = null
  /** 文档首行是 --- 时进入 frontmatter 区，遇到下一个 --- / ... 结束 */
  let inFrontmatter = /^---[ \t]*$/.test(lines[0] ?? '')
  const UNDERLINE_RE = /^[ \t]{0,3}(=+|-+)[ \t]*$/
  const THEMATIC_RE = /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
  const CONTAINER_RE = /^(?:[ \t]{0,3}(?:>[ \t]?|(?:[-*+]|\d+[.)])[ \t]+))+/
  for (const [i, raw] of lines.entries()) {
    const line = raw.replace(/\s+$/, '')
    if (inFrontmatter) {
      if (i > 0 && /^(---|\.\.\.)[ \t]*$/.test(line)) inFrontmatter = false
      continue
    }
    const fenceMatch = /^[ \t]{0,3}(```+|~~~+)/.exec(line)
    if (fenceMatch) {
      if (fence === null) fence = fenceMatch[1].slice(0, 3)
      else if (line.trimStart().startsWith(fence)) fence = null
      prevText = null
      continue
    }
    if (fence !== null) continue

    // Setext：上一行是普通文本行，本行是 === / --- 下划线
    if (prevText !== null && UNDERLINE_RE.test(line)) {
      items.push({ level: line.trimStart()[0] === '=' ? 1 : 2, text: prevText, line: i })
      prevText = null
      continue
    }

    // 剥容器前缀（可叠加的引用/列表标记）后识别 ATX（允许≤3空格缩进）
    const stripped = line.replace(CONTAINER_RE, '')
    const m = /^[ \t]{0,3}(#{1,6})[ \t]+(.*)$/.exec(stripped)
    if (m) {
      // 闭合 ATX：行尾 ` #+`（前置空白）视为闭合序列剥除；`C#` 不受影响
      const text = m[2].replace(/[ \t]+#{1,6}[ \t]*$/, '').trim()
      items.push({ level: m[1].length, text, line: i + 1 })
      prevText = null
      continue
    }

    if (!line.trim()) {
      prevText = null
      continue
    }
    // 可作 Setext 文本的条件：非空、非容器行、非缩进代码、非分隔线/下划线本身
    const isContainer = stripped !== line.trim() && CONTAINER_RE.test(line)
    prevText =
      !isContainer && !/^[ \t]{4,}/.test(line) && !THEMATIC_RE.test(line) && !UNDERLINE_RE.test(line)
        ? stripped.trim()
        : null
  }
  return items
}
