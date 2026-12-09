/**
 * 表格单元格合并的 Markdown 持久化标记（单一来源）。
 *
 * GFM 管道表格表达不了 rowspan/colspan。约定（与 `<!-- bg:-->` 填充色同一哲学）：
 * - 锚格（跨行/跨列的起始格）内容前写 `<!-- span:CxR -->`（C=colspan、R=rowspan，
 *   均 ≥1，仅当 >1 时才写入；如 `<!-- span:2x1 -->` 跨 2 列、`<!-- span:1x3 -->` 跨 3 行）
 * - 被覆盖的格子在源码里序列化为空格；解析时按锚格的 span 计算覆盖网格并丢弃
 *   覆盖位上的格子（其内容在合并时已并入锚格）
 * - 表格保持矩形（每行管道数一致）：其他 Markdown 编辑器打开是正常扁平表，
 *   注释按 HTML 注释不渲染；两条管线（remark/milkdown 与 markdown-it）都识别，
 *   识别不了的形态按字面保留——不产生「打开即未保存」
 */

export interface CellSpan {
  colspan: number
  rowspan: number
}

/** `<!-- span:CxR -->`（容忍注释内空白差异；x 亦容忍全角 ×） */
export const CELL_SPAN_COMMENT_RE = /^<!--\s*span\s*:\s*(\d+)\s*[x×]\s*(\d+)\s*-->/i

/** 源码层扫描用（表格块内是否带合并标记，含在行中任意位置的情形） */
export const CELL_SPAN_ANYWHERE_RE = /<!--\s*span\s*:\s*\d+\s*[x×]\s*\d+\s*-->/i

export function parseSpanComment(text: string): CellSpan | null {
  const m = CELL_SPAN_COMMENT_RE.exec(text.trim())
  if (!m) return null
  const colspan = Number(m[1])
  const rowspan = Number(m[2])
  // 1x1 无意义：不是标记，按字面保留
  if (!(colspan >= 1 && rowspan >= 1 && (colspan > 1 || rowspan > 1))) return null
  return { colspan, rowspan }
}

/** 生成锚格注释；span 均 >1 时才需要标记（返回 null 表示无需标记） */
export function buildSpanComment(colspan: number, rowspan: number): string | null {
  colspan = Math.max(1, Math.round(colspan))
  rowspan = Math.max(1, Math.round(rowspan))
  if (!(colspan > 1 || rowspan > 1)) return null
  return `<!-- span:${colspan}x${rowspan} -->`
}
