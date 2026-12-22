import { TableMap } from '@milkdown/kit/prose/tables'

/**
 * 即显表格「合并格感知的行列移动」合法性判定（智能禁用的核心）：
 * 不按「整表是否含合并格」一刀切，而是**模拟移动后的网格铺排**（标准表格
 * 放置算法：跳过上方/左侧覆盖、按孩子顺序落位）——
 * ①铺排恰好覆盖每个网格位一次（无重叠、无空洞）且
 * ②被移动行/列自身的格子落在与原来相同的网格列/行（覆盖剖面一致，
 *   否则结构合法但内容横向/纵向错位，视觉上就是「错乱」）
 * 两条同时成立才放行。锚格随所在行列整体移动、覆盖位自动跟随，
 * 天然支持「干净行跨过合并块移到另一侧」这类形态。
 */

interface CellInfo {
  rs: number
  cs: number
}

/** 从 TableMap 提取每行孩子序（仅锚格行等于本行的格子，按列序；被上方
 *  rowspan 覆盖的槽位属于锚格所在行，不是本行孩子）与每格跨数 */
function extract(map: TableMap): { rows: number[][]; info: Map<number, CellInfo> } {
  const info = new Map<number, CellInfo>()
  const rows: number[][] = []
  for (let r = 0; r < map.height; r++) {
    const list: number[] = []
    for (let c = 0; c < map.width; c++) {
      const pos = map.map[r * map.width + c]
      const rect = map.findCell(pos)
      if (!info.has(pos)) {
        info.set(pos, { rs: rect.bottom - rect.top, cs: rect.right - rect.left })
      }
      // 覆盖位（锚格在其上方）不是本行孩子：排除，铺排时由锚格的 rowspan 覆盖
      if (rect.top !== r) continue
      if (list.length === 0 || list[list.length - 1] !== pos) list.push(pos)
    }
    rows.push(list)
  }
  return { rows, info }
}

/** 标准放置：按行序把孩子铺进网格（跳过上方已覆盖槽位），返回每行
 *  各孩子实际落位的起始列；任一步重叠/越界返回 null */
function place(
  rows: number[][],
  info: Map<number, CellInfo>,
  height: number,
  width: number
): number[][] | null {
  const occ: Set<number>[] = Array.from({ length: height }, () => new Set<number>())
  const placed: number[][] = []
  for (let r = 0; r < height; r++) {
    let cursor = 0
    const cols: number[] = []
    for (const pos of rows[r]) {
      while (occ[r].has(cursor)) cursor++
      const { rs, cs } = info.get(pos)!
      if (cursor + cs > width) return null
      for (let dr = 0; dr < rs; dr++) {
        const rr = r + dr
        if (rr >= height) return null
        if (!occ[rr]) return null
        for (let dc = 0; dc < cs; dc++) {
          if (occ[rr].has(cursor + dc)) return null
          occ[rr].add(cursor + dc)
        }
      }
      cols.push(cursor)
      cursor += cs
    }
    placed.push(cols)
  }
  // 每行必须恰好铺满
  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      if (!occ[r].has(c)) return null
    }
  }
  return placed
}

/** 相邻列 c、c+1 交换是否安全：逐行交换覆盖 c / c+1 的孩子（一侧被上方
 *  锚格覆盖的行自然跳过——覆盖位随锚格移动），再整表铺排校验 */
/** 列移动计划（from → to，可为任意距离）：按「移动后每格应落的新列位」
 *  重排各行孩子，再整表铺排校验。返回校验通过后的每行孩子 pos 序（moved）
 *  与每格新列位（newCols），失败 ok=false。
 *  - 覆盖位随锚格移动：锚格（rs/cs>1）所在行的孩子交换时，其覆盖槽位在
 *    其他行自然跟随（放置算法按覆盖跳过），行内其余格子由放置算法补位。
 *  - 语义门：铺排结果的每格列位必须与计划一致——不一致即覆盖位挤偏
 *    （内容横向错乱），拒绝整次移动。 */
export function pmColMovePlan(map: TableMap, from: number, to: number): {
  ok: boolean
  rows: number[][]
  newCols: number[][]
} {
  const fail = { ok: false, rows: [] as number[][], newCols: [] as number[][] }
  if (from < 0 || to < 0 || from >= map.width || to >= map.width || from === to) return fail
  const { rows, info } = extract(map)
  const pre = place(rows, info, map.height, map.width)
  if (!pre) return fail
  const shift = (p: number): number =>
    p === from ? to : from < to ? (p > from && p <= to ? p - 1 : p) : (p >= to && p < from ? p + 1 : p)
  const newCols = pre.map((cols) => cols.map(shift))
  const moved = rows.map((list, r) => {
    const pairs = list.map((pos, i) => ({ pos, nc: newCols[r][i] }))
    pairs.sort((x, y) => x.nc - y.nc)
    return pairs.map((x) => x.pos)
  })
  const post = place(moved, info, map.height, map.width)
  if (!post) return fail
  // 语义门（按 pos 身份对比）：moved 行的孩子已按新列位重排，不能用下标对齐
  for (let r = 0; r < map.height; r++) {
    const expect = new Map<number, number>()
    rows[r].forEach((pos, i) => expect.set(pos, newCols[r][i]))
    for (let i = 0; i < moved[r].length; i++) {
      if (post[r][i] !== expect.get(moved[r][i])) return fail
    }
  }
  return { ok: true, rows: moved, newCols }
}

/** 相邻列 c、c+1 交换是否安全 */
/** 相邻列 c、c+1 交换计划：按「覆盖位忽略的孩子定位」（孩子的落位列由
 *  place 计算，c 列与 c+1 列各有一个自有孩子的行参与交换；一侧是覆盖位的行
 *  保持原序——其格子由放置算法自动补到交换后的正确列位，覆盖跟随锚格），
 *  交换后整表铺排 + 镜像语义门（每个孩子的落位列 = 原列位的镜像）校验。
 *  返回交换后的每行孩子 pos 序（table 内相对位置，供调用方重排行节点）。 */
export function pmColSwapPlan(map: TableMap, c: number): { ok: boolean; rows?: number[][] } {
  const { rows, info } = extract(map)
  const pre = place(rows, info, map.height, map.width)
  if (!pre) return { ok: false }
  const swapped = rows.map((list, r) => {
    let iC = -1
    let iD = -1
    for (let i = 0; i < list.length; i++) {
      if (pre[r][i] === c) iC = i
      if (pre[r][i] === c + 1) iD = i
    }
    if (iC < 0 || iD < 0) return list // 该行有一列是覆盖位：孩子保持原序
    const next = [...list]
    ;[next[iC], next[iD]] = [next[iD], next[iC]]
    return next
  })
  const post = place(swapped, info, map.height, map.width)
  if (!post) return { ok: false }
  // 镜像语义门（按 pos 身份对比）：每个孩子的落位列 = 它原列位的镜像
  // （c↔c+1 互换、其余不变）。未参与交换的行其孩子经放置算法自动落位。
  // 注意不能按下标对比：交换后 index i 上是另一个孩子。
  const preColOf = new Map<number, number>()
  rows.forEach((list, r) => list.forEach((pos, i) => preColOf.set(pos, pre[r][i])))
  for (let r = 0; r < map.height; r++) {
    for (let i = 0; i < swapped[r].length; i++) {
      const preCol = preColOf.get(swapped[r][i])!
      const expect = preCol === c ? c + 1 : preCol === c + 1 ? c : preCol
      if (post[r][i] !== expect) return { ok: false }
    }
  }
  return { ok: true, rows: swapped }
}

/** 相邻列 c、c+1 交换是否安全 */
export function pmColSwapOk(map: TableMap, c: number): boolean {
  return pmColSwapPlan(map, c).ok
}

/** 把行 from 移动到行 to（抽出再插入，to 为移动后的可视行位）是否安全：
 *  ①移动后整表铺排恰好铺满；②被移动行自身各格的网格列保持不变。
 *  可跨过合并块一次到位（目标=方向上最近的可铺排位由 pmRowMoveTarget 给出） */
export function pmRowMoveOk(map: TableMap, from: number, to: number): boolean {
  if (from < 1 || to < 1 || from >= map.height || to >= map.height || from === to) return false
  const { rows, info } = extract(map)
  const moved = [...rows]
  const [node] = moved.splice(from, 1)
  moved.splice(to, 0, node)
  const pre = place(rows, info, map.height, map.width)
  const post = place(moved, info, map.height, map.width)
  if (!pre || !post) return false
  // 语义门（按行孩子序身份比较）：每一行的格子落位列都必须与移动前一致
  // （行移动=只改行序；任何行的内容列位变化——如覆盖位挤偏——都是错乱）。
  // 注意不能按行号比较：移动后同一位子上是另一行，列结构本就可以不同。
  const preCols = new Map<string, number[]>()
  rows.forEach((list, r) => preCols.set(list.join(','), pre[r]))
  for (let r = 0; r < map.height; r++) {
    const key = moved[r].join(',')
    const expect = preCols.get(key)
    if (!expect || post[r].join('|') !== expect.join('|')) return false
  }
  return true
}

/** 行 from 在 dir 方向（-1 上 / 1 下）最近的可移动目标行；minRow 为下界
 *  （表头行 0 不可作为来源与目标）。无可达目标返回 null */
export function pmRowMoveTarget(map: TableMap, from: number, dir: -1 | 1, minRow: number): number | null {
  let to = from + dir
  while (to >= minRow && to < map.height) {
    if (pmRowMoveOk(map, from, to)) return to
    to += dir
  }
  return null
}