import { tableCellSchema, tableHeaderSchema } from '@milkdown/kit/preset/gfm'
import type { DOMOutputSpec, Node as PMNode } from '@milkdown/kit/prose/model'
import type { EditorState } from '@milkdown/kit/prose/state'
import { CellSelection } from '@milkdown/kit/prose/tables'
import type { EditorView } from '@milkdown/kit/prose/view'
import {
  colorTone,
  normalizeColorKey,
  parseCellBgComment,
  sanitizeCssColor
} from './color-palette'

/**
 * 即显表格单元格填充颜色（schema 扩展 + remark 插件 + 命令）：
 * - Markdown 持久化形态：单元格内 `<!-- bg:#xxxxxx -->` 注释，标准 GFM 表格完全
 *   保留，其他 Markdown 编辑器自动隐藏注释无杂讯；行列移动、排序、复制均随节点走
 * - PM schema：扩展 table_cell / table_header 增加 `bg` 属性，toDOM 直接渲染整格
 *   background-color + `--luci-cell-bg` + `data-cell-bg` + `data-cell-tone`（深浅
 *   主题自动匹配对比字色）
 * - 支持单格与 CellSelection 多选单元格批量填充，单事务一次 Ctrl+Z 撤销
 */

interface MdastNode {
  type?: string
  value?: unknown
  bg?: string
  children?: MdastNode[]
}

/** remark 解析后处理：从 tableCell 内的 HTML 注释 `<!-- bg:#xxxxxx -->` 提取单元格底色 */
export function extractTableCellBg(): (tree: MdastNode) => void {
  const walk = (node: MdastNode): void => {
    if (!node.children) return
    if (node.type === 'tableCell') {
      let bg: string | null = null
      const kept: MdastNode[] = []
      for (const child of node.children) {
        if (child.type === 'html') {
          const c = parseCellBgComment(String(child.value ?? ''))
          if (c) {
            bg = c
            continue
          }
        }
        kept.push(child)
      }
      if (bg) {
        node.bg = bg
        node.children = kept
      }
    }
    for (const c of node.children) walk(c)
  }
  return (tree) => walk(tree)
}

/** 与 @milkdown/preset-gfm 的 serializeCellContent 同逻辑：剥掉段尾冗余硬换行后输出行内内容 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function serializeCellInner(state: any, node: PMNode): void {
  const paragraph = node.content.firstChild
  if (node.childCount !== 1 || paragraph?.type.name !== 'paragraph') {
    state.next(node.content)
    return
  }
  const last = paragraph.lastChild
  const content =
    last?.type.name === 'hardbreak'
      ? paragraph.content.cut(0, paragraph.content.size - last.nodeSize)
      : paragraph.content
  state.next(content)
}

function readDomCellBg(dom: Node | string): string | null {
  if (!(dom instanceof HTMLElement)) return null
  const attr = dom.getAttribute('data-cell-bg')
  if (attr) return sanitizeCssColor(attr)
  const raw = dom.style?.backgroundColor
  if (!raw) return null
  const key = normalizeColorKey(raw)
  return sanitizeCssColor(key || raw)
}

function extendCellSchema(target: typeof tableCellSchema | typeof tableHeaderSchema, isHeader: boolean) {
  const nodeName = isHeader ? 'table_header' : 'table_cell'
  return target.extendSchema((prev) => (ctx) => {
    const base = prev(ctx)
    const baseParseDOM = (base.parseDOM ?? []).map((rule) => ({
      ...rule,
      getAttrs: (dom: Node | string) => {
        const orig = typeof rule.getAttrs === 'function' ? rule.getAttrs(dom as HTMLElement) : {}
        if (orig === false) return false
        return {
          ...(orig && typeof orig === 'object' ? orig : {}),
          bg: readDomCellBg(dom)
        }
      }
    }))
    return {
      ...base,
      attrs: {
        ...base.attrs,
        bg: { default: null }
      },
      parseDOM: baseParseDOM,
      toDOM: (node: PMNode): DOMOutputSpec => {
        const spec = base.toDOM ? base.toDOM(node) : ([isHeader ? 'th' : 'td', {}, 0] as DOMOutputSpec)
        const bg = sanitizeCssColor(typeof node.attrs.bg === 'string' ? node.attrs.bg : null)
        if (!bg || !Array.isArray(spec)) return spec
        const tag = String(spec[0])
        const hasAttrs = spec.length > 1 && typeof spec[1] === 'object' && spec[1] !== null && !Array.isArray(spec[1])
        const origAttrs = (hasAttrs ? spec[1] : {}) as Record<string, string>
        const rest = hasAttrs ? spec.slice(2) : spec.slice(1)
        const baseStyle = origAttrs.style ? `${origAttrs.style.replace(/;?\s*$/, '; ')}` : ''
        const tone = colorTone(bg)
        const nextAttrs: Record<string, string> = {
          ...origAttrs,
          'data-cell-bg': bg,
          style: `${baseStyle}background-color: ${bg}; --luci-cell-bg: ${bg}`
        }
        if (tone) nextAttrs['data-cell-tone'] = tone
        return [tag, nextAttrs, ...rest] as DOMOutputSpec
      },
      parseMarkdown: {
        match: (node) => node.type === 'tableCell' && (isHeader ? !!node.isHeader : !node.isHeader),
        runner: (state, node, type) => {
          const align = node.align
          const rawBg = (node as unknown as { bg?: string }).bg
          const bg = sanitizeCssColor(typeof rawBg === 'string' ? rawBg : null)
          state
            .openNode(type, { alignment: align, bg })
            .openNode(state.schema.nodes.paragraph)
            .next(node.children)
            .closeNode()
            .closeNode()
        }
      },
      toMarkdown: {
        match: (node) => node.type.name === nodeName,
        runner: (state, node) => {
          state.openNode('tableCell')
          const bg = sanitizeCssColor(typeof node.attrs.bg === 'string' ? node.attrs.bg : null)
          if (bg) state.addNode('html', undefined, `<!-- bg:${bg} -->`)
          serializeCellInner(state, node)
          state.closeNode()
        }
      }
    }
  })
}

export const styledTableCellSchema = extendCellSchema(tableCellSchema, false)
export const styledTableHeaderSchema = extendCellSchema(tableHeaderSchema, true)

/* ---------- 即显命令与状态查询 ---------- */

/** 找到选区所在单元格的文档位置（单格光标用） */
export function findCurrentPmCellPos(state: EditorState): number | null {
  const $from = state.selection.$from
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d)
    if (n.type.name === 'table_cell' || n.type.name === 'table_header') return $from.before(d)
  }
  return null
}

/** 当前单元格的填充色（多选时取首格颜色） */
export function pmCurrentCellBg(state: EditorState): string | null {
  if (state.selection instanceof CellSelection) {
    let first: string | null = null
    state.selection.forEachCell((cell) => {
      if (first === null && typeof cell.attrs.bg === 'string') first = cell.attrs.bg
    })
    return first
  }
  const pos = findCurrentPmCellPos(state)
  if (pos == null) return null
  const cell = state.doc.nodeAt(pos)
  return typeof cell?.attrs.bg === 'string' ? cell.attrs.bg : null
}

/** 保存当前选中的单元格位置快照（供原生取色器打开导致失焦后还原目标） */
export function snapshotPmCellPositions(state: EditorState): number[] {
  if (state.selection instanceof CellSelection) {
    const list: number[] = []
    state.selection.forEachCell((_cell, pos) => list.push(pos))
    return list
  }
  const pos = findCurrentPmCellPos(state)
  return pos != null ? [pos] : []
}

/** 设置当前单元格（或多选单元格）的填充颜色；color = null 表示清除填充。单事务可撤销 */
export function setPmCellBg(
  view: EditorView,
  color: string | null,
  savedPositions?: number[] | null
): boolean {
  const clean = color ? sanitizeCssColor(color) : null
  const { state } = view
  const targets: { pos: number; node: PMNode }[] = []

  if (savedPositions && savedPositions.length > 0) {
    for (const pos of savedPositions) {
      if (pos < 0 || pos >= state.doc.content.size) continue
      const node = state.doc.nodeAt(pos)
      if (node && (node.type.name === 'table_cell' || node.type.name === 'table_header')) {
        targets.push({ pos, node })
      }
    }
  } else if (state.selection instanceof CellSelection) {
    state.selection.forEachCell((node, pos) => targets.push({ pos, node }))
  } else {
    const pos = findCurrentPmCellPos(state)
    const node = pos != null ? state.doc.nodeAt(pos) : null
    if (pos != null && node) targets.push({ pos, node })
  }

  if (targets.length === 0) return false
  const tr = state.tr
  let changed = false
  for (const { pos, node } of targets) {
    if ((node.attrs.bg ?? null) === clean) continue
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, bg: clean })
    changed = true
  }
  if (!changed) return false
  view.dispatch(tr.scrollIntoView())
  return true
}
