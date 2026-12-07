/**
 * 表格单元格合并（rowspan/colspan）：
 *
 * - PM 侧：prosemirror-tables 的 cell schema 自带 colspan/rowspan attrs（默认 1/1）
 *   与 mergeCells/splitCell 命令，tableEditing 插件（gfm 预设）提供框选与结构修复；
 *   这里只补 milkdown 的 mdast 往返与交互辅助
 * - 持久化：锚格 `<!-- span:CxR -->` 注释（见 table-span.ts），覆盖格序列化为空格，
 *   表格保持矩形——其他编辑器打开是正常扁平表
 * - 序列化必须表格级覆写（spanTableSchema）：覆盖位在 PM 里没有节点，行级 runner
 *   发不出占位格；且基础行 runner 会跳过零格空行，remark 对非矩形表格解析直接失败
 * - 解析：extractTableCellSpans（remark 后处理，仿 wysiwyg-table-style 的 bg 提取）
 *   按锚格标记模拟网格、剥离标记、标记覆盖位；行 schema 扩展负责过滤覆盖格并按
 *   网格列分配对齐（无标记表回退子节点下标，行为与原来逐字节一致）
 *
 * cell schema 扩展叠在 bg 扩展（styledTableCellSchema）之上：toMarkdown/parseMarkdown
 * 被整体替换，bg 注释的写入/读取在这里按 wysiwyg-table-style 的原样复刻（改动时
 * 两处必须同步）。
 */
import { tableHeaderRowSchema, tableRowSchema, tableSchema } from '@milkdown/kit/preset/gfm'
import { Fragment, type Node as PMNode } from '@milkdown/kit/prose/model'
import { Plugin, PluginKey, type EditorState } from '@milkdown/kit/prose/state'
import { Decoration, DecorationSet, type EditorView } from '@milkdown/kit/prose/view'
import {
  CellSelection,
  isInTable,
  selectedRect,
  selectionCell,
  splitCellWithType,
  tableNodeTypes
} from '@milkdown/kit/prose/tables'
import type { TableRect } from '@milkdown/kit/prose/tables'
import { sanitizeCssColor } from './color-palette'
import { buildSpanComment, parseSpanComment } from './table-span'
import { styledTableCellSchema, styledTableHeaderSchema } from './wysiwyg-table-style'

interface MdastNode {
  type?: string
  value?: unknown
  align?: unknown
  isHeader?: unknown
  bg?: unknown
  /** 本模块写入的解析产物（extractTableCellSpans） */
  colspan?: number
  rowspan?: number
  covered?: boolean
  gridCol?: number
  children?: MdastNode[]
}

/* ---------- remark 解析后处理：标记 → colspan/rowspan/covered/gridCol ---------- */

/** 从 mdast tableCell 子级剥离 `<!-- span:CxR -->` 注释，返回 span（无标记返回 null） */
function takeSpanComment(cell: MdastNode): { colspan: number; rowspan: number } | null {
  const children = cell.children
  if (!children) return null
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child.type !== 'html') continue
    const span = parseSpanComment(String(child.value ?? ''))
    if (!span) continue
    children.splice(i, 1)
    return span
  }
  return null
}

/** 提取单元格合并标记：在 mdast table 上模拟网格，给锚格设 colspan/rowspan，
 *  给覆盖位的占位格设 covered（由行 schema 过滤）；无标记的表零改动 */
export function extractTableCellSpans(): (tree: MdastNode) => void {
  const walk = (node: MdastNode): void => {
    if (!node.children) return
    if (node.type === 'table') processSpanTable(node)
    for (const c of node.children) walk(c)
  }
  return (tree) => walk(tree)
}

function processSpanTable(table: MdastNode): void {
  const rows = (table.children ?? []).filter((r) => r.type === 'tableRow')
  if (rows.length === 0) return
  const n0 = rows[0].children?.length ?? 0
  const rect = rows.every((r) => (r.children?.length ?? 0) === n0)

  if (!rect) {
    // 非矩形（外来手写、无占位格）：光标跳过覆盖位依次摆格
    const coveredRow = new Map<number, Set<number>>()
    for (let r = 0; r < rows.length; r++) {
      const cs = coveredRow.get(r) ?? new Set<number>()
      coveredRow.set(r, cs)
      let cursor = 0
      for (const cell of rows[r].children ?? []) {
        while (cs.has(cursor)) cursor++
        const gridCol = cursor
        const span = takeSpanComment(cell)
        cell.gridCol = gridCol
        if (span) {
          cell.colspan = span.colspan
          cell.rowspan = span.rowspan
          for (let rr = r; rr < r + span.rowspan; rr++) {
            let set = coveredRow.get(rr)
            if (!set) {
              set = new Set<number>()
              coveredRow.set(rr, set)
            }
            for (let cc = gridCol; cc < gridCol + span.colspan; cc++) {
              if (!(rr === r && cc === gridCol)) set.add(cc)
            }
          }
        }
        cursor += span ? span.colspan : 1
      }
    }
    return
  }

  // 矩形（本应用序列化形态：每行 n0 个格子，覆盖位是占位空格）
  // 先求表宽（锚格 span 可能声明越界，统一 clamp）
  let colCount = n0
  const spansByCell = new Map<MdastNode, { colspan: number; rowspan: number }>()
  for (const row of rows) {
    const cells = row.children ?? []
    for (let c = 0; c < cells.length; c++) {
      const span = takeSpanComment(cells[c])
      if (span) {
        spansByCell.set(cells[c], span)
        colCount = Math.max(colCount, c + span.colspan)
      }
    }
  }
  const covered = new Set<string>() // `${r}:${c}`
  for (let r = 0; r < rows.length; r++) {
    const cells = rows[r].children ?? []
    const kept: MdastNode[] = []
    for (let c = 0; c < cells.length; c++) {
      const cell = cells[c]
      if (covered.has(`${r}:${c}`)) continue // 覆盖位占位格：内容已并入锚格，丢弃
      const span = spansByCell.get(cell)
      if (span) {
        const colspan = Math.min(span.colspan, colCount - c)
        const rowspan = Math.min(span.rowspan, rows.length - r)
        if (colspan > 1 || rowspan > 1) {
          cell.colspan = colspan
          cell.rowspan = rowspan
          for (let rr = r; rr < r + rowspan; rr++) {
            for (let cc = c; cc < c + colspan; cc++) {
              if (!(rr === r && cc === c)) covered.add(`${rr}:${cc}`)
            }
          }
        }
      }
      cell.gridCol = c
      kept.push(cell)
    }
    rows[r].children = kept
  }
}

/* ---------- schema 扩展 ---------- */

/** 与 @milkdown/preset-gfm 的 serializeCellContent 同逻辑（未导出，复刻）：
 *  剥掉段尾冗余硬换行后输出行内内容 */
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

/** 行 schema：过滤覆盖占位格、按网格列分配对齐、透传 colspan/rowspan。
 *  无标记表（covered/gridCol 均未设置）退化为基础行为：align 按子节点下标 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extendRowParse(target: any, withHeader: boolean) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return target.extendSchema((prev: any) => (ctx: any) => {
    const base = prev(ctx)
    return {
      ...base,
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state: any, node: MdastNode, type: unknown) => {
          const align = node.align as (string | null)[] | undefined
          const children = (node.children ?? []) as MdastNode[]
          const kept = children
            .filter((c) => !c.covered)
            .map((c, i) => {
              const idx = c.gridCol ?? i
              const out: MdastNode = {
                ...c,
                align: align ? (align[idx] ?? null) : undefined
              }
              if (c.colspan !== undefined) out.colspan = c.colspan
              if (c.rowspan !== undefined) out.rowspan = c.rowspan
              if (withHeader) out.isHeader = node.isHeader
              return out
            })
          state.openNode(type)
          state.next(kept)
          state.closeNode()
        }
      }
    }
  })
}

/** cell schema：mdast colspan/rowspan → PM attrs；序列化写 span 注释 + bg 注释
 *  （bg 逻辑自 styled 基座复刻——本 runner 整体替换了 styled 的 toMarkdown） */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function extendCellSpan(target: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return target.extendSchema((prev: any) => (ctx: any) => {
    const base = prev(ctx)
    return {
      ...base,
      parseMarkdown: {
        match: base.parseMarkdown.match,
        runner: (state: any, node: MdastNode, type: unknown) => {
          const bg = sanitizeCssColor(typeof node.bg === 'string' ? node.bg : null)
          const colspan = Math.max(1, Number(node.colspan ?? 1) || 1)
          const rowspan = Math.max(1, Number(node.rowspan ?? 1) || 1)
          state
            .openNode(type, { alignment: node.align, bg, colspan, rowspan })
            .openNode(state.schema.nodes.paragraph)
            .next(node.children)
            .closeNode()
            .closeNode()
        }
      },
      toMarkdown: {
        match: base.toMarkdown.match,
        runner: (state: any, node: PMNode) => {
          state.openNode('tableCell')
          const colspan = Math.max(1, Number(node.attrs?.colspan ?? 1) || 1)
          const rowspan = Math.max(1, Number(node.attrs?.rowspan ?? 1) || 1)
          const spanComment = buildSpanComment(colspan, rowspan)
          if (spanComment) state.addNode('html', undefined, spanComment)
          const bg = sanitizeCssColor(typeof node.attrs?.bg === 'string' ? node.attrs.bg : null)
          if (bg) state.addNode('html', undefined, `<!-- bg:${bg} -->`)
          serializeCellInner(state, node)
          state.closeNode()
        }
      }
    }
  })
}

/** 表格级网格感知序列化：覆盖位补占位空格、锚格由 cell runner 自写标记 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const spanTableSchema = tableSchema.extendSchema((prev: any) => (ctx: any) => {
  const base = prev(ctx)
  return {
    ...base,
    toMarkdown: {
      match: base.toMarkdown.match,
      runner: (state: any, node: PMNode) => {
        const grid = buildPmGrid(node)
        if (!grid) return
        const { rows, colCount } = grid
        // 对齐数组：表头锚格对齐按跨列重复（mdast 的 align 是逐网格列）
        const align: (string | null)[] = []
        for (const item of rows[0].items) {
          const a = (item.cell?.attrs?.alignment as string | null) ?? null
          for (let k = 0; k < item.colspan; k++) align.push(a)
        }
        while (align.length < colCount) align.push(null)
        state.openNode('table', undefined, { align })
        for (const row of rows) {
          state.openNode('tableRow', undefined, row.header ? { isHeader: true } : undefined)
          for (const item of row.items) {
            if (item.cell) state.next(item.cell)
            else state.addNode('tableCell', [], undefined, undefined, row.header ? { isHeader: true } : undefined)
          }
          state.closeNode()
        }
        state.closeNode()
      }
    }
  }
})

export const spanTableRowSchema = extendRowParse(tableRowSchema, false)
export const spanTableHeaderRowSchema = extendRowParse(tableHeaderRowSchema, true)
export const spanTableCellSchema = extendCellSpan(styledTableCellSchema)
export const spanTableHeaderSchema = extendCellSpan(styledTableHeaderSchema)

/* ---------- PM 网格模型 ---------- */

export interface GridItem {
  /** 锚格节点；覆盖位为 null */
  cell: PMNode | null
  colspan: number
  rowspan: number
}

export interface GridRow {
  header: boolean
  items: GridItem[]
}

export interface TableGrid {
  rows: GridRow[]
  colCount: number
}

function cellSpans(cell: PMNode): { colspan: number; rowspan: number } {
  return {
    colspan: Math.max(1, Number(cell.attrs?.colspan ?? 1) || 1),
    rowspan: Math.max(1, Number(cell.attrs?.rowspan ?? 1) || 1)
  }
}

/** PM 表格 → 网格（覆盖位补 null 占位）；空表返回 null */
export function buildPmGrid(table: PMNode): TableGrid | null {
  if (table.childCount === 0) return null
  const grid: (GridItem | null)[][] = []
  table.forEach((row, _off, r) => {
    while (grid.length <= r) grid.push([])
    const line = grid[r]
    let cursor = 0
    row.forEach((cell) => {
      while (line[cursor]) cursor++
      const { colspan, rowspan } = cellSpans(cell)
      for (let rr = r; rr < Math.min(r + rowspan, table.childCount); rr++) {
        while (grid.length <= rr) grid.push([])
        for (let cc = cursor; cc < cursor + colspan; cc++) {
          grid[rr][cc] = rr === r ? { cell, colspan, rowspan } : { cell: null, colspan: 1, rowspan: 1 }
        }
      }
      cursor += colspan
    })
  })
  const colCount = grid.reduce((m, line) => Math.max(m, line.length), 0)
  if (colCount === 0) return null
  const rows: GridRow[] = grid.map((line, r) => ({
    header: table.child(r)?.type.name === 'table_header_row',
    items: Array.from({ length: colCount }, (_v, c) => line[c] ?? { cell: null, colspan: 1, rowspan: 1 })
  }))
  return { rows, colCount }
}

/** 表格是否含合并格（列结构类操作在合并表上全部禁用） */
export function tableHasMergedCells(table: PMNode): boolean {
  let found = false
  table.forEach((row) => {
    row.forEach((cell) => {
      const { colspan, rowspan } = cellSpans(cell)
      if (colspan > 1 || rowspan > 1) found = true
    })
  })
  return found
}

/* ---------- 合并表布局标记（CSS 让合并表退回常规换行布局） ---------- */

const mergeMarkKey = new PluginKey('luci-table-merge-mark')

/** 给含合并格的表打 data-has-merge 装饰：milkdown 内置 .ProseMirror table 是
 *  table-layout:fixed，配合项目的 width:max-content，合并后的长文本（两格并一格）
 *  会把列首选宽撑爆（实测整表 1560px 横向滚动）。CSS 对 table[data-has-merge]
 *  改回 table-layout:auto + width:auto，文本正常换行、表格不撑破内容列。 */
export function createTableMergeMarkerPlugin(): Plugin<null> {
  return new Plugin<null>({
    key: mergeMarkKey,
    props: {
      decorations(state): DecorationSet {
        const decos: Decoration[] = []
        state.doc.descendants((node, pos) => {
          if (node.type.name !== 'table') return true
          if (tableHasMergedCells(node)) {
            decos.push(Decoration.node(pos, pos + node.nodeSize, { 'data-has-merge': '' }))
          }
          return false
        })
        return DecorationSet.create(state.doc, decos)
      }
    }
  })
}

/* ---------- 合并/拆分能力查询（右键菜单置灰） ---------- */

export interface PmMergeCaps {
  /** 框选矩形可以合并（>1 格、矩形干净、不跨表头边界） */
  canMerge: boolean
  /** 落点格可拆分（colspan/rowspan > 1） */
  canSplit: boolean
  /** 该表已含合并格（列结构操作置灰） */
  hasMerged: boolean
}

/** 复刻 prosemirror-tables 的 cellsOverlapRectangle（内部函数未导出）：
 *  选区矩形是否骑在已有合并格上（横向/纵向撞到同格延伸） */
function selectionOverlapsMerge(rect: TableRect): boolean {
  const { map } = rect
  const width = map.width
  const cells = map.map
  let indexTop = rect.top * width + rect.left
  let indexLeft = indexTop
  let indexBottom = (rect.bottom - 1) * width + rect.left
  let indexRight = indexTop + (rect.right - rect.left - 1)
  for (let i = rect.top; i < rect.bottom; i++) {
    if (
      (rect.left > 0 && cells[indexLeft] === cells[indexLeft - 1]) ||
      (rect.right < width && cells[indexRight] === cells[indexRight + 1])
    ) {
      return true
    }
    indexLeft += width
    indexRight += width
  }
  for (let i = rect.left; i < rect.right; i++) {
    if (
      (rect.top > 0 && cells[indexTop] === cells[indexTop - width]) ||
      (rect.bottom < map.height && cells[indexBottom] === cells[indexBottom + width])
    ) {
      return true
    }
    indexTop++
    indexBottom++
  }
  return false
}

export function pmMergeCapabilities(state: EditorState): PmMergeCaps {
  const caps: PmMergeCaps = { canMerge: false, canSplit: false, hasMerged: false }
  if (!isInTable(state)) return caps
  try {
    // 表（选区可能在覆盖位上，selectionCell 会落在锚格）
    const $cell = selectionCell(state)
    for (let d = $cell.depth; d >= 0; d--) {
      const n = $cell.node(d)
      if (n.type.spec.tableRole === 'table') {
        caps.hasMerged = tableHasMergedCells(n)
        break
      }
    }
    // 落点格可拆分性
    const cellNode = $cell.nodeAfter
    if (cellNode) {
      const { colspan, rowspan } = cellSpans(cellNode)
      caps.canSplit = colspan > 1 || rowspan > 1
    }
    // 框选合并：>1 格、矩形干净（不骑在已有合并上）、不跨表头/表体边界
    const sel = state.selection
    if (sel instanceof CellSelection && sel.$anchorCell.pos !== sel.$headCell.pos) {
      const rect = selectedRect(state)
      const area = (rect.right - rect.left) * (rect.bottom - rect.top)
      const crossHeader = rect.top === 0 && rect.bottom > 1
      caps.canMerge = area > 1 && !crossHeader && !selectionOverlapsMerge(rect)
    }
  } catch {
    /* 选区不在表格内/位置异常：保持全 false */
  }
  return caps
}

/** 表头感知拆分：rowspan 的表头拆分时，落到非首行的格必须是 table_cell
 *  （table_row 的 content 不收 table_header，直接用 splitCell 会产非法结构） */
export const splitCellHeaderAware = splitCellWithType(({ node, row }) => {
  const types = tableNodeTypes(node.type.schema)
  return row === 0 ? types.header_cell : types.cell
})

/* ---------- 合并命令（整表原子替换实现） ----------
 * 不用 prosemirror-tables 的 mergeCells：其增量事务（逐格 delete + setNodeMarkup
 * + 内容追加）在本机环境下 rowspan 会被吞（实测 colspan 生效、rowspan 归 1、
 * 被覆盖格残留，且选区内第二行完全未被处理——rect 语义在增量事务里不可靠）。
 * 这里按 rect 一次性重建整表再 replaceWith，与 col-sort 的整表替换同一模式：
 * fixTables 看到的直接是合法终态，序列化往返（span:2x2）已验证稳定。 */
export function mergePmCells(view: EditorView): boolean {
  const state = view.state
  const sel = state.selection
  if (!(sel instanceof CellSelection) || sel.$anchorCell.pos === sel.$headCell.pos) return false
  const rect = selectedRect(state)
  const { map, table, tableStart } = rect
  // 跨表头边界禁止（mdast 首行 = 表头语义）；矩形必须干净（不骑在已有合并上）
  if (rect.top === 0 && rect.bottom > 1) return false
  if (selectionOverlapsMerge(rect)) return false
  const rectW = rect.right - rect.left
  const rectH = rect.bottom - rect.top
  if (rectW < 1 || rectH < 1) return false

  // 矩形内的去重格（row-major，首个 = 锚格）；覆盖位与锚格同 rel 的重复自然去重
  const seen = new Set<number>()
  const cells: { rel: number; node: PMNode }[] = []
  for (let row = rect.top; row < rect.bottom; row++) {
    for (let col = rect.left; col < rect.right; col++) {
      const rel = map.map[row * map.width + col]
      if (seen.has(rel)) continue
      seen.add(rel)
      const node = table.nodeAt(rel)
      if (node) cells.push({ rel, node })
    }
  }
  // 矩形干净时每格独立；不足说明选区与网格不符（异常态，保守拒绝）
  if (cells.length !== rectW * rectH || cells.length <= 1) return false
  const anchor = cells[0]

  // 内容合并：cell 的 content 是单段落（milkdown gfm `content: 'paragraph'`），
  // 不能追加成多段落（非法内容会让 fixTables 抛 Invalid content）——把其余格
  // 段落的行内内容并入锚格段落，段落间用空格分隔（空段落跳过）。不能用硬换行：
  // remark-stringify 的 break 处理器输出字面换行，管道单元格内出现换行会把
  // 表格行撕成多行，重解析直接碎片化（实测 3 行表变 9 行）
  const schema = anchor.node.type.schema
  const anchorPara =
    anchor.node.childCount === 1 && anchor.node.child(0).type.name === 'paragraph'
      ? anchor.node.child(0)
      : null
  let mergedContent = anchor.node.content
  if (anchorPara) {
    let inline = anchorPara.content
    for (const c of cells.slice(1)) {
      const para = c.node.childCount === 1 && c.node.child(0).type.name === 'paragraph' ? c.node.child(0) : null
      if (!para || para.content.size === 0) continue
      if (inline.size > 0) inline = inline.append(Fragment.fromArray([schema.text(' ')]))
      inline = inline.append(para.content)
    }
    mergedContent = Fragment.from([anchorPara.copy(inline)])
  }
  const newAnchor = anchor.node.type.create(
    { ...anchor.node.attrs, colspan: rectW, rowspan: rectH },
    mergedContent
  )

  // 逐行重建：矩形外原样保留；矩形内锚格位放新锚格、其余格删除。
  // selectionOverlapsMerge 保证矩形内不存在外来覆盖位
  const grid = buildPmGrid(table)
  if (!grid) return false
  let anchorRow = -1
  let anchorOffsetInRow = -1
  const newRows: PMNode[] = []
  table.forEach((row, _off, r) => {
    if (r < rect.top || r >= rect.bottom) {
      newRows.push(row)
      return
    }
    if (anchorRow < 0) anchorRow = r
    const kids: PMNode[] = []
    let offset = 0
    const items = grid.rows[r]?.items ?? []
    for (let c = 0; c < items.length; c++) {
      const item = items[c]
      const inRect = c >= rect.left && c < rect.right
      if (!inRect) {
        // 矩形外原格保留；必须同步累计 offset，否则锚格列前有格子时
        // anchorOffsetInRow 漏算、选区落到行首的其他格（实测第二次合并命中）
        if (item.cell) {
          kids.push(item.cell)
          offset += item.cell.nodeSize
        }
        continue
      }
      // 锚格只在锚行落位；其余矩形行/列都是被覆盖位——格并入锚格后删除
      if (r === anchorRow && c === rect.left) {
        anchorOffsetInRow = offset
        kids.push(newAnchor)
        offset += newAnchor.nodeSize
        continue
      }
      if (item.cell) offset += item.cell.nodeSize
    }
    newRows.push(row.copy(Fragment.fromArray(kids)))
  })

  const tablePos = tableStart - 1
  const newTable = table.copy(Fragment.fromArray(newRows))
  const tr = state.tr
  tr.replaceWith(tablePos, tablePos + table.nodeSize, newTable)
  // 新锚格绝对位置：表内逐行累加
  let pos = tablePos + 1
  for (let r = 0; r < anchorRow; r++) pos += newRows[r].nodeSize
  pos += 1 + anchorOffsetInRow
  try {
    tr.setSelection(new CellSelection(tr.doc.resolve(pos)))
  } catch {
    /* 选区落点异常：保持默认 */
  }
  view.dispatch(tr.scrollIntoView())
  return true
}
