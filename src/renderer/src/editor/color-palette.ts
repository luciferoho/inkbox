import { ref } from 'vue'
import { currentLocale } from '@/i18n'

/**
 * 颜色工具与调色板（文字颜色 + 表格单元格填充颜色共用）：
 * - 严格 CSS 颜色白名单校验（防 XSS / CSS 注入，保持 html:false 安全基线）
 * - 单元格填充注释语法 `<!-- bg:#xxxxxx -->` 的解析/写回（源码/预览/即显单一来源）
 * - `<span style="color: #xxxxxx">` 与旧式 `<font color="...">` 的属性净化
 * - 相对亮度计算（浅底自动配深字、深底自动配浅字，深浅主题下始终可读）
 * - 最近使用的自定义颜色（localStorage 跨会话）
 */

export interface ColorSwatch {
  color: string
  zh: string
  en: string
}

/** 文字颜色预设（两排 20 色，对齐主流文档编辑器习惯）：
 *  上排标准鲜明色（浅色纸面与深色模式均清晰醒目）；下排深沉强调色与黑白 */
export const TEXT_COLOR_PRESETS: readonly ColorSwatch[] = [
  { color: '#e5484d', zh: '红色', en: 'Red' },
  { color: '#f97316', zh: '橙色', en: 'Orange' },
  { color: '#eab308', zh: '黄色', en: 'Yellow' },
  { color: '#22c55e', zh: '绿色', en: 'Green' },
  { color: '#06b6d4', zh: '青色', en: 'Cyan' },
  { color: '#3b82f6', zh: '蓝色', en: 'Blue' },
  { color: '#8b5cf6', zh: '紫色', en: 'Purple' },
  { color: '#ec4899', zh: '粉色', en: 'Pink' },
  { color: '#a8713e', zh: '棕色', en: 'Brown' },
  { color: '#94a3b8', zh: '灰色', en: 'Gray' },
  { color: '#b91c1c', zh: '深红', en: 'Dark red' },
  { color: '#c2410c', zh: '深橙', en: 'Dark orange' },
  { color: '#a16207', zh: '暗黄', en: 'Dark amber' },
  { color: '#15803d', zh: '深绿', en: 'Dark green' },
  { color: '#0e7490', zh: '深青', en: 'Dark cyan' },
  { color: '#1d4ed8', zh: '深蓝', en: 'Dark blue' },
  { color: '#6d28d9', zh: '深紫', en: 'Dark purple' },
  { color: '#be185d', zh: '玫红', en: 'Magenta' },
  { color: '#1f2328', zh: '黑色', en: 'Black' },
  { color: '#ffffff', zh: '白色', en: 'White' }
]

/** 单元格填充预设（三排 30 色，按 10 色相纵向分「柔和浅底 / 清晰中底 / 深沉暗底」）：
 *  浅色模式与深色模式均有自然协调的常用底色，深底自动切换高对比浅字 */
export const CELL_BG_PRESETS: readonly ColorSwatch[] = [
  // 第 1 排：柔和浅底
  { color: '#f3f4f6', zh: '浅灰', en: 'Light gray' },
  { color: '#fee2e2', zh: '浅红', en: 'Light red' },
  { color: '#ffedd5', zh: '浅橙', en: 'Light orange' },
  { color: '#fef3c7', zh: '浅黄', en: 'Light yellow' },
  { color: '#dcfce7', zh: '浅绿', en: 'Light green' },
  { color: '#cffafe', zh: '浅青', en: 'Light cyan' },
  { color: '#dbeafe', zh: '浅蓝', en: 'Light blue' },
  { color: '#ede9fe', zh: '浅紫', en: 'Light purple' },
  { color: '#fce7f3', zh: '浅粉', en: 'Light pink' },
  { color: '#f5ebe0', zh: '浅棕', en: 'Light brown' },
  // 第 2 排：清晰中底
  { color: '#d1d5db', zh: '中灰', en: 'Medium gray' },
  { color: '#fca5a5', zh: '柔红', en: 'Soft red' },
  { color: '#fdba74', zh: '柔橙', en: 'Soft orange' },
  { color: '#fde047', zh: '柔黄', en: 'Soft yellow' },
  { color: '#86efac', zh: '柔绿', en: 'Soft green' },
  { color: '#67e8f9', zh: '柔青', en: 'Soft cyan' },
  { color: '#93c5fd', zh: '柔蓝', en: 'Soft blue' },
  { color: '#c4b5fd', zh: '柔紫', en: 'Soft purple' },
  { color: '#f9a8d4', zh: '柔粉', en: 'Soft pink' },
  { color: '#e3ccb2', zh: '柔棕', en: 'Soft brown' },
  // 第 3 排：深沉暗底（深色主题协调 + 强调表头）
  { color: '#374151', zh: '深灰', en: 'Dark gray' },
  { color: '#7f1d1d', zh: '深红', en: 'Dark red' },
  { color: '#7c2d12', zh: '深橙', en: 'Dark orange' },
  { color: '#713f12', zh: '深黄', en: 'Dark amber' },
  { color: '#14532d', zh: '深绿', en: 'Dark green' },
  { color: '#164e63', zh: '深青', en: 'Dark cyan' },
  { color: '#1e3a8a', zh: '深蓝', en: 'Dark blue' },
  { color: '#4c1d95', zh: '深紫', en: 'Dark purple' },
  { color: '#831843', zh: '深粉', en: 'Dark pink' },
  { color: '#5c3d2e', zh: '深棕', en: 'Dark brown' }
]

export function swatchTitle(s: ColorSwatch): string {
  return `${currentLocale() === 'en' ? s.en : s.zh} (${s.color})`
}

/* ---------- 严格 CSS 颜色校验与亮度换算 ---------- */

const HEX_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const FUNC_COMMA_RE = /^(?:rgba?|hsla?)\(\s*[\d.]+%?(?:\s*,\s*[\d.]+%?){2,3}\s*\)$/i
const FUNC_SPACE_RE = /^(?:rgba?|hsla?)\(\s*[\d.]+%?(?:\s+[\d.]+%?){2}(?:\s*\/\s*[\d.]+%?)?\s*\)$/i
const NAMED_RE = /^[a-z]{3,20}$/i
const BLOCKED_KEYWORDS = new Set([
  'inherit',
  'initial',
  'unset',
  'revert',
  'revertlayer',
  'currentcolor',
  'transparent',
  'none',
  'auto'
])

/** 严格白名单校验 CSS 颜色值（非法/潜在注入返回 null；合法 hex 统一小写） */
export function sanitizeCssColor(raw: string | null | undefined): string | null {
  if (!raw) return null
  const t = raw.trim()
  if (!t || t.length > 64) return null
  if (HEX_RE.test(t)) return t.toLowerCase()
  if (FUNC_COMMA_RE.test(t) || FUNC_SPACE_RE.test(t)) return t.replace(/\s+/g, ' ')
  if (NAMED_RE.test(t) && !BLOCKED_KEYWORDS.has(t.toLowerCase())) return t.toLowerCase()
  return null
}

/** 颜色等价键（#f00 与 #ff0000 等价，供活动色块高亮与内容等价比较） */
export function normalizeColorKey(raw: string | null | undefined): string {
  const c = sanitizeCssColor(raw)
  if (!c) return ''
  if (/^#[0-9a-f]{3}$/.test(c)) {
    return `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}`
  }
  const rgb = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(c)
  if (rgb) {
    const hex = (n: string): string => Math.min(255, Math.max(0, Number(n))).toString(16).padStart(2, '0')
    return `#${hex(rgb[1])}${hex(rgb[2])}${hex(rgb[3])}`
  }
  return c
}

const NAMED_RGB: Record<string, [number, number, number]> = {
  black: [0, 0, 0],
  white: [255, 255, 255],
  red: [255, 0, 0],
  green: [0, 128, 0],
  blue: [0, 0, 255],
  yellow: [255, 255, 0],
  orange: [255, 165, 0],
  purple: [128, 0, 128],
  pink: [255, 192, 203],
  brown: [165, 42, 42],
  gray: [128, 128, 128],
  grey: [128, 128, 128],
  silver: [192, 192, 192],
  gold: [255, 215, 0],
  cyan: [0, 255, 255],
  aqua: [0, 255, 255],
  teal: [0, 128, 128],
  navy: [0, 0, 128],
  maroon: [128, 0, 0],
  olive: [128, 128, 0],
  lime: [0, 255, 0],
  coral: [255, 127, 80],
  crimson: [220, 20, 60],
  indigo: [75, 0, 130],
  violet: [238, 130, 238],
  beige: [245, 245, 220],
  ivory: [255, 255, 240],
  khaki: [240, 230, 140],
  lavender: [230, 230, 250],
  salmon: [250, 128, 114],
  tomato: [255, 99, 71]
}

function parseRgb(color: string): [number, number, number] | null {
  const c = normalizeColorKey(color)
  if (!c) return null
  if (c.startsWith('#') && (c.length === 7 || c.length === 9)) {
    return [
      parseInt(c.slice(1, 3), 16),
      parseInt(c.slice(3, 5), 16),
      parseInt(c.slice(5, 7), 16)
    ]
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(c)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3])]
  return NAMED_RGB[c] ?? null
}

/** 计算背景色极性：浅底 → 'light'（配深字），深底 → 'dark'（配浅字），
 *  使单元格填充色在深色主题/浅色主题与打印导出下都保持高对比度可读 */
export function colorTone(color: string | null | undefined): 'light' | 'dark' | null {
  if (!color) return null
  const rgb = parseRgb(color)
  if (!rgb) return null
  const lin = (v: number): number => {
    const s = Math.min(255, Math.max(0, v)) / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  const lum = 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2])
  return lum >= 0.36 ? 'light' : 'dark'
}

/** 转为 `<input type="color">` 接受的 #rrggbb（非 hex 时回退默认色） */
export function toHexInputValue(color: string | null | undefined, fallback: string): string {
  const k = normalizeColorKey(color)
  if (/^#[0-9a-f]{6}$/.test(k)) return k
  const rgb = color ? parseRgb(color) : null
  if (rgb) {
    const h = (n: number): string => Math.min(255, Math.max(0, Math.round(n))).toString(16).padStart(2, '0')
    return `#${h(rgb[0])}${h(rgb[1])}${h(rgb[2])}`
  }
  return fallback
}

/* ---------- HTML 标签属性净化（文字颜色） ---------- */

const ATTR_PAIR_RE = /([a-zA-Z_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g

/** 从 `<span ...>` 属性段提取唯一合法的 `style="color: ..."`（拒绝任意其他属性或 CSS 声明） */
export function extractSafeSpanColor(attrPart: string): string | null {
  if (!attrPart.trim()) return null
  let color: string | null = null
  let consumed = ''
  ATTR_PAIR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR_PAIR_RE.exec(attrPart))) {
    const name = m[1].toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    consumed += m[0]
    if (name === 'data-text-color') {
      const c = sanitizeCssColor(val)
      if (!c) return null
      color ??= c
      continue
    }
    if (name !== 'style') return null
    const decls = val
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
    if (decls.length === 0) return null
    for (const d of decls) {
      const colon = d.indexOf(':')
      if (colon < 0) return null
      const prop = d.slice(0, colon).trim().toLowerCase()
      const pv = d.slice(colon + 1).trim()
      if (prop !== 'color' && prop !== '--luci-fg') return null
      const c = sanitizeCssColor(pv)
      if (!c) return null
      if (prop === 'color' || !color) color = c
    }
  }
  // 确保属性段里没有被忽略的残留杂项（如无值布尔事件属性）
  if (attrPart.replace(/\s+/g, '') !== consumed.replace(/\s+/g, '')) return null
  return color
}

/** 兼容旧 Markdown 文档的 `<font color="...">`（只允许 color 属性） */
export function extractSafeFontColor(attrPart: string): string | null {
  if (!attrPart.trim()) return null
  let color: string | null = null
  let consumed = ''
  ATTR_PAIR_RE.lastIndex = 0
  let m: RegExpExecArray | null
  while ((m = ATTR_PAIR_RE.exec(attrPart))) {
    const name = m[1].toLowerCase()
    const val = m[2] ?? m[3] ?? m[4] ?? ''
    consumed += m[0]
    if (name !== 'color') return null
    color = sanitizeCssColor(val)
    if (!color) return null
  }
  if (attrPart.replace(/\s+/g, '') !== consumed.replace(/\s+/g, '')) return null
  return color
}

/** 识别完整的文字颜色开标签（`<span style="color: ...">` 或 `<font color="...">`），返回 `{ tag, color }` */
export function parseColorOpenTag(raw: string): { tag: 'span' | 'font'; color: string } | null {
  const m = /^<(span|font)(\s[^<>]+)>$/i.exec(raw.trim())
  if (!m) return null
  const tag = m[1].toLowerCase() as 'span' | 'font'
  const color = tag === 'span' ? extractSafeSpanColor(m[2]) : extractSafeFontColor(m[2])
  return color ? { tag, color } : null
}

/* ---------- 表格单元格填充注释（`<!-- bg:#xxxxxx -->`） ---------- */

export const CELL_BG_COMMENT_RE = /<!--\s*bg\s*:\s*([^<>]+?)\s*-->/i
const CELL_BG_COMMENT_GLOBAL_RE = /<!--\s*bg\s*:\s*([^<>]+?)\s*-->/gi

/** 单个注释节点是否为合法单元格填充标记，返回净化后的颜色 */
export function parseCellBgComment(raw: string): string | null {
  const m = /^<!--\s*bg\s*:\s*([^<>]+?)\s*-->$/i.exec(raw.trim())
  return m ? sanitizeCssColor(m[1]) : null
}

/** 从源码单元格文本提取填充色与正文内容 */
export function extractCellBg(rawCell: string): { bg: string | null; content: string } {
  let bg: string | null = null
  const content = rawCell
    .replace(CELL_BG_COMMENT_GLOBAL_RE, (whole, rawColor: string) => {
      const c = sanitizeCssColor(rawColor)
      if (!c) return whole
      bg = c
      return ''
    })
    .trim()
  return { bg, content }
}

/** 给源码单元格写入或清除填充色（不改动文字内容与文字颜色标记） */
export function applyCellBgToRaw(rawCell: string, bg: string | null): string {
  const { content } = extractCellBg(rawCell)
  const clean = bg ? sanitizeCssColor(bg) : null
  if (!clean) return content
  return content ? `<!-- bg:${clean} -->${content}` : `<!-- bg:${clean} -->`
}

/** 剥除单元格内的填充注释与文字颜色标签，返回纯文本（供源码侧排序与序号列识别） */
export function stripCellInlineMarkup(rawCell: string): string {
  const { content } = extractCellBg(rawCell)
  return content
    .replace(/<(?:span|font)(\s[^<>]+)>/gi, (whole) => (parseColorOpenTag(whole) ? '' : whole))
    .replace(/<\/(?:span|font)\s*>/gi, '')
    .trim()
}

/* ---------- 最近使用颜色（跨会话持久化，所有色板共享响应式状态） ---------- */

export type ColorKind = 'text' | 'cellBg'

const STORAGE_KEY: Record<ColorKind, string> = {
  text: 'inkbox:recent-text-colors',
  cellBg: 'inkbox:recent-cell-bg-colors'
}
const MAX_RECENT = 8

function loadRecent(kind: ColorKind): string[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY[kind])
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map((x) => sanitizeCssColor(typeof x === 'string' ? x : ''))
      .filter((x): x is string => Boolean(x))
      .slice(0, MAX_RECENT)
  } catch {
    return []
  }
}

export const recentTextColors = ref<string[]>(loadRecent('text'))
export const recentCellBgColors = ref<string[]>(loadRecent('cellBg'))
/** 上一次选用的颜色（供工具条按钮色带实时回显） */
export const lastTextColor = ref<string>(recentTextColors.value[0] ?? '#e5484d')
export const lastCellBgColor = ref<string>(recentCellBgColors.value[0] ?? '#fef3c7')

export function recentColorsOf(kind: ColorKind): string[] {
  return kind === 'text' ? recentTextColors.value : recentCellBgColors.value
}

export function recordRecentColor(kind: ColorKind, raw: string): void {
  const c = sanitizeCssColor(raw)
  if (!c) return
  if (kind === 'text') lastTextColor.value = c
  else lastCellBgColor.value = c
  const presets = kind === 'text' ? TEXT_COLOR_PRESETS : CELL_BG_PRESETS
  const norm = normalizeColorKey(c)
  // 仅自定义颜色记进「最近使用」，避免把已有预设重复排一排
  if (presets.some((p) => normalizeColorKey(p.color) === norm)) return
  const target = kind === 'text' ? recentTextColors : recentCellBgColors
  const next = [c, ...target.value.filter((x) => normalizeColorKey(x) !== norm)].slice(0, MAX_RECENT)
  target.value = next
  try {
    localStorage.setItem(STORAGE_KEY[kind], JSON.stringify(next))
  } catch {
    /* 隐私/配额受限时静默忽略 */
  }
}

/* ---------- 原生取色对话框护栏 ----------
 * Electron 下打开 `<input type="color">` 系统取色窗会触发 window blur，
 * 浮动格式条/右键菜单若在 blur 时立即关闭并卸载 DOM，change 事件将随元素销毁丢失。
 * 由 ColorPalettePanel 在打开前标记，取色完成/取消/窗口回焦后自动解除。 */
let customPicking = false
let customPickReleaseTimer = 0

export function isCustomColorPicking(): boolean {
  return customPicking
}

export function endCustomColorPick(): void {
  customPicking = false
  if (customPickReleaseTimer) {
    window.clearTimeout(customPickReleaseTimer)
    customPickReleaseTimer = 0
  }
}

export function beginCustomColorPick(): void {
  customPicking = true
  if (customPickReleaseTimer) {
    window.clearTimeout(customPickReleaseTimer)
    customPickReleaseTimer = 0
  }
  const onFocusBack = (): void => {
    window.removeEventListener('focus', onFocusBack)
    // 窗口回焦后给原生 input 的 change/cancel 事件留一个短窗口再解除护栏
    customPickReleaseTimer = window.setTimeout(() => {
      customPickReleaseTimer = 0
      customPicking = false
    }, 250)
  }
  window.addEventListener('focus', onFocusBack)
}
