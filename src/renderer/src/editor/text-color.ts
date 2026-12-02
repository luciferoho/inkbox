import { EditorSelection } from '@codemirror/state'
import type { EditorView as CmView } from '@codemirror/view'
import type { Mark, Node as PMNode } from '@milkdown/kit/prose/model'
import { TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { CellSelection } from '@milkdown/kit/prose/tables'
import type { EditorView as PmView } from '@milkdown/kit/prose/view'
import { parseColorOpenTag, sanitizeCssColor } from './color-palette'

/**
 * 文字颜色操作（即显 PM + 源码 CM 双端共用）：
 * - Markdown 持久化形态：`<span style="color: #xxxxxx">...</span>`
 * - 即显支持：
 *   1. 非空文本选区 → 替换/清除选区内 text_color mark（保持选区）
 *   2. 单元格多选（CellSelection）→ 批量给选中所有单元格内文字上色/清除（WPS 语义）
 *   3. 折叠光标在已上色文字内 → 直接修改/清除该段颜色；否则写入 storedMarks 供后续输入
 * - 源码支持：
 *   1. 选中整段 `<span style="color: ...">...</span>` 或位于其内部 → 原地替换色值或解包
 *   2. 普通选区 → 包裹 `<span style="color: ...">...</span>`（选区停在内文，连点可切换色）
 *   3. 空选区 → 在颜色标签内则修改/解包，否则插入 `<span style="color: ..."></span>` 光标置中
 */

export interface PmColorTargetSnapshot {
  kind: 'range' | 'cells'
  from?: number
  to?: number
  cellPositions?: number[]
}

/** 查找光标所在连续 text_color mark 的范围（同色相邻文本合并） */
function findPmColorSpanAt(state: EditorState, pos: number): { from: number; to: number; color: string } | null {
  const markType = state.schema.marks.text_color
  if (!markType) return null
  const $pos = state.doc.resolve(pos)
  if (!$pos.parent.isTextblock) return null
  const children: { from: number; to: number; node: PMNode }[] = []
  let p = $pos.start()
  $pos.parent.forEach((child) => {
    children.push({ from: p, to: p + child.nodeSize, node: child })
    p += child.nodeSize
  })
  const idx = children.findIndex((c) => c.node.isText && pos >= c.from && pos <= c.to)
  if (idx < 0) return null
  const colorMark = (i: number): Mark | null =>
    children[i]?.node.marks.find((m) => m.type === markType) ?? null
  let active = idx
  if (!colorMark(active) && pos === children[active].to && active + 1 < children.length && colorMark(active + 1)) {
    active++
  }
  const mark = colorMark(active)
  if (!mark) return null
  let start = active
  while (start > 0 && colorMark(start - 1)?.eq(mark)) start--
  let end = active
  while (end < children.length - 1 && colorMark(end + 1)?.eq(mark)) end++
  return {
    from: children[start].from,
    to: children[end].to,
    color: String(mark.attrs.color ?? '')
  }
}

/** 读取即显当前选区/光标的文字颜色（供格式条/色板高亮活动色） */
export function pmCurrentTextColor(state: EditorState): string | null {
  const markType = state.schema.marks.text_color
  if (!markType) return null
  const sel = state.selection
  if (sel instanceof CellSelection) {
    let found: string | null = null
    sel.forEachCell((cell) => {
      if (found) return
      cell.descendants((n) => {
        if (found) return false
        const m = n.marks.find((mk) => mk.type === markType)
        if (m && typeof m.attrs.color === 'string') {
          found = m.attrs.color
          return false
        }
        return true
      })
    })
    return found
  }
  if (sel.empty) {
    const stored = state.storedMarks?.find((m) => m.type === markType)
    if (stored && typeof stored.attrs.color === 'string') return stored.attrs.color
    const span = findPmColorSpanAt(state, sel.from)
    return span?.color || null
  }
  let found: string | null = null
  state.doc.nodesBetween(sel.from, sel.to, (node) => {
    if (found) return false
    const m = node.marks.find((mk) => mk.type === markType)
    if (m && typeof m.attrs.color === 'string') {
      found = m.attrs.color
      return false
    }
    return true
  })
  return found
}

/** 快照即显当前文字颜色目标（打开原生取色器前调用，防失焦丢失选区） */
export function snapshotPmTextColorTarget(state: EditorState): PmColorTargetSnapshot | null {
  const sel = state.selection
  if (sel instanceof CellSelection) {
    const cellPositions: number[] = []
    sel.forEachCell((_cell, pos) => cellPositions.push(pos))
    return cellPositions.length ? { kind: 'cells', cellPositions } : null
  }
  if (sel instanceof TextSelection) {
    return { kind: 'range', from: sel.from, to: sel.to }
  }
  return null
}

/** 即显：设置或清除文字颜色（color = null 清除），单事务可撤销 */
export function pmApplyTextColor(
  view: PmView,
  color: string | null,
  snapshot?: PmColorTargetSnapshot | null
): boolean {
  const { state } = view
  const markType = state.schema.marks.text_color
  if (!markType) return false
  const clean = color ? sanitizeCssColor(color) : null

  // 单元格多选（或快照）：逐格给全部内文上色/清色
  if (snapshot?.kind === 'cells' && snapshot.cellPositions?.length) {
    const tr = state.tr
    for (const pos of snapshot.cellPositions) {
      if (pos < 0 || pos >= state.doc.content.size) continue
      const cell = state.doc.nodeAt(pos)
      if (!cell || (cell.type.name !== 'table_cell' && cell.type.name !== 'table_header')) continue
      const from = pos + 1
      const to = pos + cell.nodeSize - 1
      if (to <= from) continue
      tr.removeMark(from, to, markType)
      if (clean) tr.addMark(from, to, markType.create({ color: clean }))
    }
    view.dispatch(tr.scrollIntoView())
    return true
  }

  if (!snapshot && state.selection instanceof CellSelection) {
    const tr = state.tr
    state.selection.forEachCell((cell, pos) => {
      const from = pos + 1
      const to = pos + cell.nodeSize - 1
      if (to <= from) return
      tr.removeMark(from, to, markType)
      if (clean) tr.addMark(from, to, markType.create({ color: clean }))
    })
    view.dispatch(tr.scrollIntoView())
    return true
  }

  const from = snapshot?.kind === 'range' && snapshot.from != null ? snapshot.from : state.selection.from
  const to = snapshot?.kind === 'range' && snapshot.to != null ? snapshot.to : state.selection.to
  const max = state.doc.content.size
  const a = Math.max(0, Math.min(from, max))
  const b = Math.max(a, Math.min(to, max))

  const tr = state.tr
  if (b > a) {
    tr.removeMark(a, b, markType)
    if (clean) tr.addMark(a, b, markType.create({ color: clean }))
    view.dispatch(tr.scrollIntoView())
    return true
  }

  // 折叠光标：若处在已有颜色段内直接改整段，否则设置 storedMarks 供后续键入
  const span = findPmColorSpanAt(state, a)
  if (span) {
    tr.removeMark(span.from, span.to, markType)
    if (clean) tr.addMark(span.from, span.to, markType.create({ color: clean }))
    view.dispatch(tr.scrollIntoView())
    return true
  }
  if (clean) tr.addStoredMark(markType.create({ color: clean }))
  else tr.removeStoredMark(markType)
  view.dispatch(tr)
  return true
}

/* ---------- 源码（CodeMirror）侧 ---------- */

interface LineColorSpan {
  openFrom: number
  openTo: number
  closeFrom: number
  closeTo: number
  color: string
}

/** 扫描单行内的合法 `<span style="color: ...">...</span>` 与 `<font color="...">...</font>` */
function findColorSpansInLine(lineText: string, lineFrom: number): LineColorSpan[] {
  const tagRe = /<\/?(?:span|font)(?:\s[^<>]+)?>/gi
  const stack: { tag: 'span' | 'font'; from: number; to: number; color: string }[] = []
  const spans: LineColorSpan[] = []
  let m: RegExpExecArray | null
  while ((m = tagRe.exec(lineText))) {
    const raw = m[0]
    const from = lineFrom + m.index
    const to = from + raw.length
    if (raw.startsWith('</')) {
      const closeTag = raw.slice(2, -1).trim().toLowerCase()
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].tag === closeTag) {
          const open = stack.splice(i, 1)[0]
          spans.push({
            openFrom: open.from,
            openTo: open.to,
            closeFrom: from,
            closeTo: to,
            color: open.color
          })
          break
        }
      }
    } else {
      const parsed = parseColorOpenTag(raw)
      if (parsed) stack.push({ tag: parsed.tag, from, to, color: parsed.color })
    }
  }
  return spans
}

/** 剥除一段文本内的所有合法文字颜色包裹标签 */
function stripColorTags(text: string): string {
  return text
    .replace(/<(?:span|font)(\s[^<>]+)>/gi, (whole) => (parseColorOpenTag(whole) ? '' : whole))
    .replace(/<\/(?:span|font)\s*>/gi, '')
}

/** 读取源码侧光标/选区所在的文字颜色 */
export function cmCurrentTextColor(view: CmView): string | null {
  const { state } = view
  const main = state.selection.main
  const line = state.doc.lineAt(main.from)
  if (state.doc.lineAt(main.to).number !== line.number) return null
  const spans = findColorSpansInLine(line.text, line.from)
  const hit = spans.find(
    (s) =>
      (main.from >= s.openFrom && main.to <= s.closeTo) ||
      (main.from === s.openTo && main.to === s.closeFrom)
  )
  return hit?.color ?? null
}

/** 源码：给当前选区/光标应用或清除文字颜色（`<span style="color: #xxxxxx">...</span>`） */
export function cmApplyTextColor(view: CmView, color: string | null): boolean {
  const clean = color ? sanitizeCssColor(color) : null
  const { state } = view
  const main = state.selection.main
  const openTag = clean ? `<span style="color: ${clean}">` : ''
  const closeTag = clean ? '</span>' : ''

  // 先检查是否恰好命中或位于同行已有颜色标签内
  const firstLine = state.doc.lineAt(main.from)
  const lastLine = state.doc.lineAt(main.to)
  if (firstLine.number === lastLine.number) {
    const spans = findColorSpansInLine(firstLine.text, firstLine.from)
    const enclosing = spans.find(
      (s) =>
        (main.from === s.openFrom && main.to === s.closeTo) ||
        (main.from === s.openTo && main.to === s.closeFrom) ||
        (main.empty && main.from >= s.openFrom && main.from <= s.closeTo)
    )
    if (enclosing) {
      const inner = state.sliceDoc(enclosing.openTo, enclosing.closeFrom)
      const replacement = clean ? `${openTag}${inner}${closeTag}` : inner
      const selAnchor = enclosing.openFrom + openTag.length
      const selHead = main.empty ? selAnchor + inner.length : selAnchor + inner.length
      view.dispatch({
        changes: { from: enclosing.openFrom, to: enclosing.closeTo, insert: replacement },
        selection: main.empty
          ? EditorSelection.cursor(selAnchor + Math.min(inner.length, Math.max(0, main.from - enclosing.openTo)))
          : EditorSelection.range(selAnchor, selHead)
      })
      return true
    }
  }

  if (main.empty) {
    if (!clean) return false
    view.dispatch({
      changes: { from: main.from, to: main.to, insert: `${openTag}${closeTag}` },
      selection: EditorSelection.cursor(main.from + openTag.length)
    })
    return true
  }

  const raw = state.sliceDoc(main.from, main.to)
  const stripped = stripColorTags(raw)
  if (!clean) {
    if (stripped === raw) return false
    view.dispatch({
      changes: { from: main.from, to: main.to, insert: stripped },
      selection: EditorSelection.range(main.from, main.from + stripped.length)
    })
    return true
  }

  const replacement = `${openTag}${stripped}${closeTag}`
  view.dispatch({
    changes: { from: main.from, to: main.to, insert: replacement },
    // 选区落在内文上：连续换色时会命中上面的 enclosing 分支直接替换色值而不套娃
    selection: EditorSelection.range(main.from + openTag.length, main.from + openTag.length + stripped.length)
  })
  return true
}
