import { Fragment, type Node as PMNode, type Schema } from '@milkdown/kit/prose/model'
import { TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { currentLocale } from '@/i18n'
import {
  applyCellBgToRaw,
  extractCellBg,
  parseColorOpenTag,
  stripCellInlineMarkup
} from './color-palette'
import { tableHasMergedCells } from './wysiwyg-table-merge'

/**
 * 表格序号列自动识别与重排（即显 PM / 源码 CM 双端共用）：
 * - 明确序号表头（序号/行号/次序/序/#/No./S/N/Seq/Index/Idx）：非空数据格均为纯整数即自动维护
 * - 泛用表头（编号/ID/Num/Number）：仅当变更前已为 1..N（或 0..N-1）连续序列时才自动维护，
 *   避免误伤业务编号（如 1001、1005 或 A001）
 * - 其他表头（如 数量/价格/年份）：永不静默改写；用户可通过右键「填充/重排序号」手动触发
 * - 重排保留单元格填充色（bg）与文字样式（颜色/加粗等），且与行结构操作合在同一事务内，
 *   一次 Ctrl+Z 完整撤销。
 */

export interface SerialColSpec {
  /** 起始值（默认 1；原序列严格为 0,1,2... 时保持 0） */
  start: number
  /** 零填充宽度（0 = 不补零；原序列全为等宽前导零如 01,02,03 时保留宽度） */
  pad: number
}

const STRICT_SERIAL_HEADER_RE = /^(?:序号|行号|次序|序|#|no\.?|s\/?n|s\.n\.?|seq\.?|index|idx)$/i
const AMBIGUOUS_SERIAL_HEADER_RE = /^(?:编号|id|num|number)$/i
const PLAIN_INT_RE = /^\d+$/

export function defaultSerialHeader(): string {
  return currentLocale() === 'en' ? '#' : '序号'
}

export function formatSerial(index0: number, spec: SerialColSpec): string {
  const num = String(spec.start + index0)
  return spec.pad > 1 ? num.padStart(spec.pad, '0') : num
}

function inferSpec(nonEmpty: string[]): SerialColSpec {
  let pad = 0
  if (
    nonEmpty.length >= 2 &&
    nonEmpty.every((s) => s.length >= 2 && s.startsWith('0')) &&
    nonEmpty.every((s) => s.length === nonEmpty[0].length)
  ) {
    pad = nonEmpty[0].length
  }
  let start = 1
  if (nonEmpty.length >= 2) {
    const nums = nonEmpty.map((s) => Number(s))
    if (nums[0] === 0 && nums.every((n, i) => n === i)) start = 0
  }
  return { start, pad }
}

/** 从变更前的表头与各列数据文本中识别需要自动维护序号的列 */
export function detectSerialColumns(
  headers: string[],
  dataCols: string[][]
): Map<number, SerialColSpec> {
  const found = new Map<number, SerialColSpec>()
  for (let c = 0; c < headers.length; c++) {
    const h = headers[c].trim()
    if (!h) continue
    const cells = (dataCols[c] ?? []).map((s) => s.trim())
    const nonEmpty = cells.filter((s) => s.length > 0)

    if (STRICT_SERIAL_HEADER_RE.test(h)) {
      if (!nonEmpty.every((s) => PLAIN_INT_RE.test(s))) continue
      found.set(c, inferSpec(nonEmpty))
      continue
    }

    if (AMBIGUOUS_SERIAL_HEADER_RE.test(h)) {
      if (cells.length === 0 || nonEmpty.length !== cells.length) continue
      if (!nonEmpty.every((s) => PLAIN_INT_RE.test(s))) continue
      const nums = nonEmpty.map((s) => Number(s))
      const isFromOne = nums[0] === 1 && nums.every((n, i) => n === i + 1)
      const isFromZero = nums.length >= 2 && nums[0] === 0 && nums.every((n, i) => n === i)
      if (!isFromOne && !isFromZero) continue
      found.set(c, inferSpec(nonEmpty))
    }
  }
  return found
}

/* ---------- 源码（Markdown 管道行）侧 ---------- */

function splitLineCells(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  return t.split(/(?<!\\)\|/).map((c) => c.trim())
}

function joinLineCells(cells: string[], indent = ''): string {
  return `${indent}| ${cells.join(' | ')} |`
}

/** 重写源码单元格数字，保留填充注释（<!-- bg:... -->）与单一文字颜色包裹 */
function replaceRawCellNumber(rawCell: string, numStr: string): string {
  const { bg, content } = extractCellBg(rawCell)
  const colorWrap = /^<(span|font)(\s[^<>]+)>([\s\S]*)<\/\1>$/i.exec(content)
  let nextContent = numStr
  if (colorWrap && parseColorOpenTag(`<${colorWrap[1]}${colorWrap[2]}>`)) {
    nextContent = `<${colorWrap[1]}${colorWrap[2]}>${numStr}</${colorWrap[1]}>`
  }
  return applyCellBgToRaw(nextContent, bg)
}

/** 源码表格块：在变更前识别序号列 */
export function detectSourceSerialColumns(lines: string[]): Map<number, SerialColSpec> {
  if (lines.length < 2) return new Map()
  const headers = splitLineCells(lines[0]).map(stripCellInlineMarkup)
  const dataCols: string[][] = headers.map(() => [])
  for (let r = 2; r < lines.length; r++) {
    const cells = splitLineCells(lines[r])
    for (let c = 0; c < headers.length; c++) {
      dataCols[c].push(stripCellInlineMarkup(cells[c] ?? ''))
    }
  }
  return detectSerialColumns(headers, dataCols)
}

/** 源码表格块：按已识别序号列重排所有数据行（保留行首缩进、填充色与文字色） */
export function renumberSourceTableLines(
  lines: string[],
  serialCols: Map<number, SerialColSpec>,
  skipCol?: number
): boolean {
  if (serialCols.size === 0 || lines.length < 3) return false
  const colCount = splitLineCells(lines[0]).length
  let changed = false
  for (let r = 2; r < lines.length; r++) {
    const indent = /^[ \t]*/.exec(lines[r])?.[0] ?? ''
    const cells = splitLineCells(lines[r])
    while (cells.length < colCount) cells.push('')
    let rowChanged = false
    for (const [col, spec] of serialCols) {
      if (col === skipCol || col < 0 || col >= cells.length) continue
      const next = replaceRawCellNumber(cells[col], formatSerial(r - 2, spec))
      if (next !== cells[col]) {
        cells[col] = next
        rowChanged = true
      }
    }
    if (rowChanged) {
      lines[r] = joinLineCells(cells, indent)
      changed = true
    }
  }
  return changed
}

/** 源码表格块：手动将指定列重排为 1, 2, 3… */
export function renumberSourceColumn(lines: string[], col: number): boolean {
  return renumberSourceTableLines(lines, new Map([[col, { start: 1, pad: 0 }]]))
}

/* ---------- 即显（ProseMirror）侧 ---------- */

/** 在变更前识别 PM 表格的序号列 */
export function detectPmSerialColumns(table: PMNode): Map<number, SerialColSpec> {
  if (table.type.name !== 'table' || table.childCount < 1) return new Map()
  // 含合并格的表跳过：按子节点下标摆列的模型在合并表上得到的是错位噪声
  if (tableHasMergedCells(table)) return new Map()
  const headerRow = table.child(0)
  const headers: string[] = []
  headerRow.forEach((cell) => headers.push(cell.textContent.trim()))
  const dataCols: string[][] = headers.map(() => [])
  for (let r = 1; r < table.childCount; r++) {
    const row = table.child(r)
    for (let c = 0; c < headers.length; c++) {
      dataCols[c].push(c < row.childCount ? row.child(c).textContent.trim() : '')
    }
  }
  return detectSerialColumns(headers, dataCols)
}

/** 在既有事务中对更新后的 PM 表格重排序号列（倒序修改防偏移漂移，保留 cell.attrs 与文字 marks）。
 *  返回是否产生了实际改动。 */
export function applyPmSerialRenumber(
  tr: Transaction,
  tablePos: number,
  serialCols: Map<number, SerialColSpec>,
  skipCol?: number
): boolean {
  if (serialCols.size === 0) return false
  const table = tr.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table' || table.childCount < 2) return false
  const schema = table.type.schema

  // 预计算每行/每格在当前 tr.doc 中的绝对起点，再倒序替换（后方改动不影响前方坐标）
  const rowStarts: number[] = []
  table.forEach((_row, rowOffset) => rowStarts.push(tablePos + 1 + rowOffset))

  let changed = false
  for (let r = table.childCount - 1; r >= 1; r--) {
    const row = table.child(r)
    const cellStarts: number[] = []
    row.forEach((_cell, cellOffset) => cellStarts.push(rowStarts[r] + 1 + cellOffset))

    for (let c = row.childCount - 1; c >= 0; c--) {
      if (c === skipCol) continue
      const spec = serialCols.get(c)
      if (!spec) continue
      const cell = row.child(c)
      const next = formatSerial(r - 1, spec)
      if (cell.textContent === next) continue
      const para = cell.firstChild
      if (!para || !para.isTextblock) continue
      // 保留该格首段文字已有的行内样式（如文字颜色、加粗）
      const marks = para.firstChild?.isText ? para.firstChild.marks : undefined
      const contentFrom = cellStarts[c] + 2 // cell开口(+1) + paragraph开口(+1)
      const contentTo = contentFrom + para.content.size
      tr.replaceWith(contentFrom, contentTo, schema.text(next, marks))
      changed = true
    }
  }
  return changed
}

/** 即显：手动将指定列重排为 1, 2, 3…（单事务可撤销） */
export function renumberPmColumn(view: EditorView, tablePos: number, col: number): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table' || table.childCount < 2) return false
  if (tableHasMergedCells(table)) return false
  const tr = view.state.tr
  const changed = applyPmSerialRenumber(tr, tablePos, new Map([[col, { start: 1, pad: 0 }]]))
  if (!changed) return false
  view.dispatch(tr.scrollIntoView())
  return true
}

function makeCell(schema: Schema, isHeader: boolean, text: string): PMNode {
  const para = schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined)
  const cellType = schema.nodes[isHeader ? 'table_header' : 'table_cell']
  // alignment 显式置 null：保持标准 '---' 分隔行，不意外写出 ':---'
  return cellType.create({ alignment: null, bg: null }, para)
}

/** 即显：在表格首列插入序号列（表头「序号/#」，数据行 1..N），单事务可撤销 */
export function insertPmSerialColumn(view: EditorView, tablePos: number): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table' || table.childCount < 1) return false
  // 合并表插列会把新列塞进每行开头、覆盖格错位——禁用
  if (tableHasMergedCells(table)) return false
  const schema = view.state.schema
  const headerText = defaultSerialHeader()
  const newRows: PMNode[] = []
  table.forEach((row, _off, rIdx) => {
    const first = makeCell(schema, rIdx === 0, rIdx === 0 ? headerText : String(rIdx))
    const cells: PMNode[] = [first]
    row.forEach((cell) => cells.push(cell))
    newRows.push(row.copy(Fragment.fromArray(cells)))
  })
  const tr = view.state.tr
  tr.replaceWith(tablePos, tablePos + table.nodeSize, table.copy(Fragment.fromArray(newRows)))
  // 光标落到新插入的表头格内，方便用户如需改名直接编辑
  try {
    tr.setSelection(TextSelection.near(tr.doc.resolve(tablePos + 4)))
  } catch {
    /* 保持默认选区 */
  }
  view.dispatch(tr.scrollIntoView())
  return true
}
