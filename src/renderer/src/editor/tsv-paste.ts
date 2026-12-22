import { TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import { CellSelection, selectedRect } from '@milkdown/kit/prose/tables'
import { Fragment, type Node as PMNode, type Schema } from '@milkdown/kit/prose/model'
import type { EditorView as PMView } from '@milkdown/kit/prose/view'
import type { EditorView as CmView } from '@codemirror/view'
import { syntaxTree } from '@codemirror/language'
import type { SyntaxNode } from '@lezer/common'
import { cellStart, detectTable, joinCells, splitCells } from './table-utils'
import {
  applyPmSerialRenumber,
  detectPmSerialColumns,
  detectSourceSerialColumns,
  renumberSourceTableLines
} from './table-serial'
import { tableHasMergedCells } from './wysiwyg-table-merge'

/**
 * TSV 粘贴 → 表格（M6 6.4a，Typora 行为）：
 * - 剪贴板 text/plain 含制表符（多列）或带 text/html 表格载荷（单列/单格）即视为
 *   表格数据（Excel/网页表格/本应用单元格复制的两种形态）
 * - 表格内：从光标所在格（多选时取选区左上格）起逐格填充；越出的行加在表尾、
 *   越出的列补在右侧；光标在表头/分隔行时数据从首个数据行开始落（表头不长数据）
 * - 表格外：即显自动建 N×M 表插到光标所在文本块之后（空段落原地替换，仍在列表项/
 *   引用等容器内）；源码生成归一管道表文本（前后保证空行分隔）
 * - 单元格内 | 转义为 \|、换行拍平成空格，保证不破坏表格结构
 */

const HTML_TABLE_RE = /<table[\s>]/i

const escapeCell = (c: string): string => c.replace(/\|/g, '\\|').replace(/\n/g, ' ')

/** 剪贴板是否携带表格数据：多列 TSV 看制表符；单列/单格纯文本无区分度，
 *  必须由 HTML 表格载荷佐证（否则普通多行文本会被误当成表格） */
export function isTableClipboard(text: string, html?: string): boolean {
  if (text.includes('\t')) return true
  return !!html && HTML_TABLE_RE.test(html) && text.trim().length > 0
}

export function parseTsv(text: string, html?: string): string[][] | null {
  if (text.includes('\t')) {
    const rows = text
      .replace(/\r\n?/g, '\n')
      .replace(/\n+$/, '')
      .split('\n')
      .filter((line) => line.length > 0)
      .map((line) => line.split('\t').map(escapeCell))
    if (rows.length === 0 || rows[0].length < 2) return null
    return rows
  }
  // 单列（含单格）：靠 HTML 表格确认来源。结尾换行按 HTML 表格行数裁掉，
  // 避免把末尾「空单元格」误删（本应用 copy 输出不带结尾换行，Excel 常带）
  if (!html || !HTML_TABLE_RE.test(html) || !text.trim()) return null
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const htmlRows = (html.match(/<tr[\s>]/gi) ?? []).length
  if (htmlRows > 0) {
    while (lines.length > htmlRows && lines[lines.length - 1] === '') lines.pop()
  } else {
    while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  }
  if (!lines.length) return null
  return lines.map((line) => [escapeCell(line)])
}

/** TSV 行 → 归一形态管道表（首行表头 + 分隔行，无对齐标记） */
export function tsvToPipeTable(rows: string[][]): string {
  const w = Math.max(...rows.map((r) => r.length))
  const pad = (r: string[]): string[] => {
    const c = [...r]
    while (c.length < w) c.push('')
    return c
  }
  const lines = [joinCells(pad(rows[0])), joinCells(new Array(w).fill('---'))]
  for (let i = 1; i < rows.length; i++) lines.push(joinCells(pad(rows[i])))
  return lines.join('\n')
}

/* ---------- 即显侧 ---------- */

function cellOf(schema: Schema, name: string, text: string, bg: string | null = null): PMNode {
  const para = schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined)
  // alignment 必须显式置 null：gfm schema 默认 'left'，序列化会写出 ':---' 对齐
  // 标记，与磁盘上普通 '---' 表格不一致（null = 无对齐 → 序列化为 '---'）
  return schema.nodes[name].create({ alignment: null, bg }, para)
}

function makeRow(proto: PMNode, cells: PMNode[]): PMNode {
  return proto.copy(Fragment.fromArray(cells))
}

/** 重建填充后的表格节点（不改动原节点；扩行加在末尾、扩列补在右侧） */
function fillTable(table: PMNode, rows: string[][], r0: number, c0: number): PMNode {
  const schema = table.type.schema
  const rowCount = Math.max(table.childCount, r0 + rows.length)
  const colCount = Math.max(
    table.child(0).childCount,
    ...rows.map((r) => c0 + r.length)
  )
  // 单元格矩阵（已有行保留原格；新增行用空白新格，不复制末行旧文本/底色）
  const grid: PMNode[][] = []
  for (let r = 0; r < rowCount; r++) {
    const isNewRow = r >= table.childCount
    const src = isNewRow ? null : table.child(r)
    const line: PMNode[] = []
    for (let c = 0; c < colCount; c++) {
      line.push(
        src && c < src.childCount
          ? src.child(c)
          : cellOf(schema, r === 0 ? 'table_header' : 'table_cell', '')
      )
    }
    grid.push(line)
  }
  for (let i = 0; i < rows.length; i++) {
    for (let j = 0; j < rows[i].length; j++) {
      const prev = grid[r0 + i][c0 + j]
      const prevBg = typeof prev?.attrs.bg === 'string' ? prev.attrs.bg : null
      grid[r0 + i][c0 + j] = cellOf(schema, r0 + i === 0 ? 'table_header' : 'table_cell', rows[i][j], prevBg)
    }
  }
  const out = grid.map((line, r) => makeRow(table.child(Math.min(r, table.childCount - 1)), line))
  return table.copy(Fragment.fromArray(out))
}

/** 光标落表格 (row,col) 格内文本起点 */
function focusCell(tr: Transaction, tablePos: number, row: number, col: number): void {
  const t = tr.doc.nodeAt(tablePos)
  if (!t) return
  let p = tablePos + 1
  for (let i = 0; i < row; i++) p += t.child(i).nodeSize
  p += 1 // 进行
  for (let j = 0; j < col; j++) p += t.child(row).child(j).nodeSize
  p += 2 // 进格 + 进段
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(p), 1))
  } catch {
    /* 位置异常时保持原选区 */
  }
}

export function pmPasteTsv(view: PMView, text: string, html?: string): boolean {
  const rows = parseTsv(text, html)
  if (!rows) return false
  const { state } = view
  const { $from } = state.selection
  const schema = state.schema

  // 目标表格与落点格：
  // - 单元格多选按选区左上格（CellSelection 的 $from 指向 head 格，即最后点到/
  //   拖到的末格，直接拿 $from 会从选区右下角起填）
  // - 否则取光标所在格（不在表格内 → 建表插入）
  let table: PMNode | null = null
  let tablePos = -1
  let r0 = 0
  let c0 = 0
  if (state.selection instanceof CellSelection) {
    const rect = selectedRect(state)
    tablePos = rect.tableStart - 1
    table = state.doc.nodeAt(tablePos)
    if (!table) return false
    r0 = rect.top
    c0 = rect.left
  } else {
    let tableDepth = -1
    let cellDepth = -1
    for (let d = $from.depth; d > 0; d--) {
      const n = $from.node(d)
      if (cellDepth < 0 && (n.type.name === 'table_cell' || n.type.name === 'table_header'))
        cellDepth = d
      if (n.type.name === 'table') {
        tableDepth = d
        break
      }
    }
    if (tableDepth >= 0) {
      table = $from.node(tableDepth)
      tablePos = $from.before(tableDepth)
      // index(d) 是「node(d) 内容里的序号」：表格内容里是行号、行内容里是格号。
      // 原先写成 index(cellDepth)/index(cellDepth-1) 取到的是段落号与格号，
      // 导致无论光标在哪都从第 0 行第 0 格开始填（覆盖表头）。
      r0 = $from.index(tableDepth)
      c0 = $from.index(cellDepth - 1)
    }
  }
  // 含合并格的表不接管：fillTable 按矩形网格重建整表，会拆掉已有合并
  if (table && tableHasMergedCells(table)) return false
  if (!table) {
    // 表格外：建表插到光标所在文本块之后（空段落原地替换；空文档插在 0）
    const tableNode = (() => {
      const w = Math.max(...rows.map((r) => r.length))
      const pad = (r: string[]): string[] => {
        const c = [...r]
        while (c.length < w) c.push('')
        return c
      }
      const mkRow = (cells: string[], header: boolean): PMNode =>
        header
          ? // 首行必须是 table_header_row：table 内容为 "table_header_row table_row+"，
            // 用 table_row 装表头单元格会建出非法节点，随后加行列全抛 contentMatchAt（P13）
            schema.nodes.table_header_row.create(
              null,
              pad(cells).map((c) => cellOf(schema, 'table_header', c))
            )
          : schema.nodes.table_row.create(
              null,
              pad(cells).map((c) => cellOf(schema, 'table_cell', c))
            )
      // cellOf 已把 alignment 置 null，序列化保持 '---' 分隔行
      const out = [mkRow(rows[0], true)]
      for (let i = 1; i < rows.length; i++) out.push(mkRow(rows[i], false))
      return schema.nodes.table.create(null, out)
    })()
    const tr = state.tr
    let pos: number
    if ($from.depth === 0) {
      tr.insert(0, tableNode)
      pos = 0
    } else {
      // 找光标所在文本块（段落/标题），块级粘贴落在该块之后、所属容器之内
      let tbDepth = -1
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).isTextblock) {
          tbDepth = d
          break
        }
      }
      if (tbDepth > 0) {
        const container = $from.node(tbDepth - 1)
        const idx = $from.index(tbDepth - 1)
        const block = $from.node(tbDepth)
        const replaceEmpty =
          block.type.name === 'paragraph' &&
          !block.textContent.trim() &&
          container.canReplaceWith(idx, idx + 1, tableNode.type)
        if (replaceEmpty) {
          pos = $from.before(tbDepth)
          tr.replaceWith(pos, $from.after(tbDepth), tableNode)
        } else if (container.canReplaceWith(idx + 1, idx + 1, tableNode.type)) {
          pos = $from.after(tbDepth)
          tr.insert(pos, tableNode)
        } else {
          // 极端结构放不下表：退回顶层、当前顶层块之后
          pos = $from.after(1)
          tr.insert(pos, tableNode)
        }
      } else {
        pos = $from.after(1)
        tr.insert(pos, tableNode)
      }
    }
    focusCell(tr, pos, 0, 0)
    view.dispatch(tr.scrollIntoView())
    return true
  }

  // 表格内：从落到格起填充（PM 无分隔行，表头行粘贴即填表头格）
  const serialCols = detectPmSerialColumns(table)
  const nextTable = fillTable(table, rows, r0, c0)
  const tr = state.tr
  tr.replaceWith(tablePos, tablePos + table.nodeSize, nextTable)
  // 粘贴扩行且未覆盖序号列时自动补全序号
  if (nextTable.childCount > table.childCount && serialCols.size > 0) {
    const untouched = new Map([...serialCols].filter(([col]) => col < c0))
    if (untouched.size > 0) applyPmSerialRenumber(tr, tablePos, untouched)
  }
  const nb = tr.doc.nodeAt(tablePos)
  if (nb) {
    const lr = Math.min(r0 + rows.length - 1, nb.childCount - 1)
    // 粘贴区域右下列：取所有行最大宽度（TSV 各行可不等长），并 clamp 到表列数
    const maxW = Math.max(...rows.map((r) => r.length))
    const lc = Math.min(c0 + maxW - 1, nb.child(lr).childCount - 1)
    // Excel 语义：粘贴后选中整个粘贴区域（原先是光标停在区域末格）。
    // 区域坐标 → 文档位置后直接构造 CellSelection；位置异常退回光标定位
    const rowStarts: number[] = []
    let off = tablePos + 1
    for (let i = 0; i < nb.childCount; i++) {
      rowStarts.push(off)
      off += nb.child(i).nodeSize
    }
    const cellPosOf = (r: number, c: number): number => {
      const row = nb.child(r)
      let p = rowStarts[r] + 1
      for (let i = 0; i < c && i < row.childCount; i++) p += row.child(i).nodeSize
      return p
    }
    let selected = false
    try {
      tr.setSelection(
        new CellSelection(tr.doc.resolve(cellPosOf(r0, c0)), tr.doc.resolve(cellPosOf(lr, Math.max(c0, lc))))
      )
      selected = true
    } catch {
      selected = false
    }
    if (!selected) focusCell(tr, tablePos, lr, lc)
  }
  view.dispatch(tr.scrollIntoView())
  return true
}

/* ---------- 源码侧 ---------- */

export function cmPasteTsv(view: CmView, text: string, html?: string): boolean {
  const rows = parseTsv(text, html)
  if (!rows) return false
  const { state } = view
  const head = state.selection.main.head
  const headLine = state.doc.lineAt(head)
  // 围栏代码/前置元数据/HTML 块内不接管（原样文本粘贴）
  let nd: SyntaxNode | null = syntaxTree(state).resolveInner(head, -1)
  while (nd) {
    if (nd.name === 'FencedCode' || nd.name === 'FrontMatter' || nd.name === 'HTMLBlock') return false
    nd = nd.parent
  }
  const info = detectTable(
    state.doc.lines,
    (n) => state.doc.line(n).text,
    headLine.number,
    head - headLine.from
  )

  if (info) {
    // 表格内：整块重写为填充后的网格（表头/分隔行上粘贴从首个数据行落）
    const blockFrom = state.doc.line(info.startLine).from
    const blockTo = state.doc.line(info.endLine).to
    const lines: string[] = []
    for (let n = info.startLine; n <= info.endLine; n++) lines.push(state.doc.line(n).text)
    const serialCols = detectSourceSerialColumns(lines)
    const origRowCount = lines.length
    const grid = lines.map((l) => splitCells(l))
    const r0 = Math.max(2, info.cursorLine - info.startLine)
    const c0 = info.colIndex
    const rowCount = Math.max(grid.length, r0 + rows.length)
    const colCount = Math.max(
      info.colCount,
      ...grid.map((g) => g.length),
      ...rows.map((r) => c0 + r.length)
    )
    while (grid.length < rowCount) grid.push([])
    for (let r = 0; r < rowCount; r++) {
      const isSep = r === 1
      while (grid[r].length < colCount) grid[r].push(isSep ? '---' : '')
    }
    for (let i = 0; i < rows.length; i++) {
      for (let j = 0; j < rows[i].length; j++) {
        grid[r0 + i][c0 + j] = rows[i][j]
      }
    }
    const out = grid.map((cells) => joinCells(cells))
    if (out.length > origRowCount && serialCols.size > 0) {
      const untouched = new Map([...serialCols].filter(([col]) => col < c0))
      if (untouched.size > 0) renumberSourceTableLines(out, untouched)
    }
    const lastRow = Math.min(r0 + rows.length - 1, grid.length - 1)
    view.dispatch({
      changes: { from: blockFrom, to: blockTo, insert: out.join('\n') },
      selection: {
        anchor:
          blockFrom +
          out.slice(0, lastRow).reduce((acc, text) => acc + text.length + 1, 0) +
          cellStart(out[lastRow], Math.min(c0 + rows[0].length - 1, info.colCount - 1))
      },
      scrollIntoView: true
    })
    return true
  }

  // 表格外：生成管道表插入（前后保证空行分隔）
  const insert = tsvToPipeTable(rows)
  const { from, to } = state.selection.main
  const beforeChar = from > 0 ? state.doc.sliceString(from - 1, from) : '\n'
  const afterChar = to < state.doc.length ? state.doc.sliceString(to, to + 1) : '\n'
  const blankAbove = from >= 2 && state.doc.sliceString(from - 2, from) === '\n\n'
  const lead = beforeChar !== '\n' ? '\n\n' : blankAbove ? '' : '\n'
  const tail = afterChar === '\n' ? '\n' : '\n\n'
  const full = lead + insert + tail
  view.dispatch({
    changes: { from, to, insert: full },
    selection: { anchor: from + full.length },
    scrollIntoView: true
  })
  return true
}
