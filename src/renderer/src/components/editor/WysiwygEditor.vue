<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch, nextTick, computed } from 'vue'
import {
  Editor,
  rootCtx,
  defaultValueCtx,
  editorViewOptionsCtx,
  editorViewCtx,
  serializerCtx,
  remarkCtx,
  parserCtx,
  remarkPluginsCtx,
  remarkStringifyOptionsCtx
} from '@milkdown/kit/core'
import {
  commonmark,
  imageSchema,
  wrapInHeadingCommand,
  turnIntoTextCommand,
  createCodeBlockCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInOrderedListCommand,
  toggleInlineCodeCommand,
  toggleStrongCommand,
  toggleEmphasisCommand
} from '@milkdown/kit/preset/commonmark'
import {
  gfm,
  toggleStrikethroughCommand,
  addColBeforeCommand,
  addColAfterCommand,
  selectColCommand,
  selectTableCommand,
  deleteSelectedCellsCommand,
  goToNextTableCellCommand,
  goToPrevTableCellCommand
} from '@milkdown/kit/preset/gfm'
import { listener, listenerCtx } from '@milkdown/kit/plugin/listener'
import { history } from '@milkdown/kit/plugin/history'
import { $prose, callCommand } from '@milkdown/kit/utils'
import { NodeSelection, TextSelection, type EditorState } from '@milkdown/kit/prose/state'
import { Fragment, Slice, type Node as PMNode } from '@milkdown/kit/prose/model'
import { addRowAfter, addRowBefore, deleteRow, CellSelection, TableMap } from '@milkdown/kit/prose/tables'
import type { EditorView } from '@milkdown/kit/prose/view'
import { lift } from '@milkdown/kit/prose/commands'
import { liftListItem, sinkListItem } from '@milkdown/kit/prose/schema-list'
import { useDocumentsStore } from '@/stores/documents'
import { useUiStore } from '@/stores/ui'
import {
  createFindPlugin,
  onFindStatus,
  findOpen as pmFindOpen,
  findClose as pmFindClose,
  findSetQuery,
  findGo as pmFindGo,
  findReplaceCurrent,
  findReplaceAll
} from '@/editor/pm-find'
import { createCenterPlugin } from '@/editor/pm-center'
import { curHeadingLevel, pmSetHeading as pmSetHeadingLine } from '@/editor/pm-heading'
import { createGhAlertsPlugin } from '@/editor/gh-alerts'
import { findState, sameQuery } from '@/editor/find-state'
import { saveViewProgress, loadView, clearViewAnchor } from '@/editor/tab-view-state'
import { applyCachedImageSizes, rememberImgSize } from '@/editor/img-size-cache'
import { createWysiwygImagePlugin } from '@/editor/pm-wysiwyg-image'
import { createPasteLinkPlugin } from '@/editor/paste-link'
import { openTableGrid } from '@/editor/table-grid'
import { pmMoveListItem, pmMoveBlock } from '@/editor/list-move'
import { isTableClipboard, pmPasteTsv } from '@/editor/tsv-paste'
import { pmViews } from '@/editor/pm-registry'
import { pmFormatCodeBlock } from '@/editor/code-format'
import { pmDuplicate } from '@/editor/duplicate'
import { createEmojiCompletionPlugin } from '@/editor/pm-emoji-completion'
import { createLinkHoverTipPlugin } from '@/editor/pm-link-hover-tip'
import { createHeadingFoldPlugin } from '@/editor/pm-heading-fold'
import {
  beginColResize,
  clearColWidths,
  colDragMaxTotal,
  createTableWidthsPlugin,
  domGridColCount,
  endColResize,
  firstRowCellAtCol,
  headerKeyOf,
  hideColBoundaryFeedback,
  hitColumnBoundaryAt,
  isColResizing,
  normalizeWidthsToTable,
  onColWidthsChanged,
  refreshTableWidths,
  resizeWidths,
  setColWidths,
  showColBoundaryFeedback,
  tableKey,
  widthsFromDom,
} from '@/editor/table-widths'
import { pmTableSpan, registerPmTableExecutor, type TableMenuAction } from '@/editor/table-context-menu'
import { pmRowMoveOk, pmRowMoveTarget, pmColMovePlan, pmColSwapOk } from '@/editor/pm-table-grid'
import { registerPmSmartPaste } from '@/editor/paste-smart'
import { cellSelectionClipboard } from '@/editor/table-cell-copy'
import { normalizeTables, cellSortCmp, gfmTable } from '@/editor/table-utils'
import { buildSpanComment } from '@/editor/table-span'
import {
  applyPmSerialRenumber,
  detectPmSerialColumns,
  insertPmSerialColumn,
  renumberPmColumn
} from '@/editor/table-serial'
import {
  pmCurrentCellBg,
  setPmCellBg,
  snapshotPmCellPositions
} from '@/editor/wysiwyg-table-style'
import {
  spanTableSchema,
  spanTableHeaderRowSchema,
  spanTableRowSchema,
  spanTableCellSchema,
  spanTableHeaderSchema,
  buildPmGrid,
  tableHasMergedCells,
  pmMergeCapabilities,
  splitCellHeaderAware,
  mergePmCells,
  createTableMergeMarkerPlugin
} from '@/editor/wysiwyg-table-merge'
import { isCustomColorPicking, lastCellBgColor } from '@/editor/color-palette'
import ColorPalettePanel from '@/components/chrome/ColorPalettePanel.vue'
import { writeClipboard } from '@/editor/code-copy'
import { createElementToolbar, findTableSelection, type ElToolbarState } from '@/editor/pm-element-toolbar'
import { createCodeblockChromePlugin, openLangEditorFor } from '@/editor/pm-codeblock-chrome'
import { createSpellcheckPlugin } from '@/editor/pm-spellcheck'
import { createCodeHighlightPlugin } from '@/editor/pm-code-highlight'
import { createQuoteEscapePlugin } from '@/editor/pm-quote-escape'
import { createLeafDeletePlugin } from '@/editor/pm-leaf-delete'
import { hrView } from '@/editor/pm-hr-view'
import { wrappedTableView } from '@/editor/pm-table-view'
import { createTaskTogglePlugin } from '@/editor/pm-task-toggle'
import { registerWysiwygFlush } from '@/editor/wysiwyg-flush'
import { parseAltMods, buildAltMods, stepWidth, luciToDisplaySrc, type ImageMods } from '@/editor/image-utils'
import { splitAdjacentOrderedLists, parseOutline } from '@/services/markdown'
// 单换行 → 硬换行：与预览管线 markdown-it 的 breaks:true 对齐（否则即显把
// 段内单换行折叠成空格，同一文档两种模式显示不一致）
import { t } from '@/i18n'
// 图片修饰符即显渲染:extendSchema 返回新 holder,须 .use 挂载生效
import { styledImageSchema } from '@/editor/wysiwyg-image-style'
// KaTeX 数学（ROADMAP 1.1）：remark-math 解析 + atom 节点嵌套视图编辑
import {
  mathInlineSchema,
  mathBlockSchema,
  mathInlineView,
  mathBlockView,
  inlineMathInputRule,
  blockMathInputRule
} from '@/editor/wysiwyg-math'
// Mermaid 图表（ROADMAP 1.2）：code_block 双模 nodeView（mermaid 渲染/其他语言原样）
import { mermaidCodeView, mermaidFocusPlugin, rethemeMermaidViews } from '@/editor/wysiwyg-mermaid'
// 扩展语法（ROADMAP 1.3/1.4/1.5）：==高亮== ^上标^ ~下标~、脚注、emoji 短代码
import {
  highlightSchema,
  superscriptSchema,
  subscriptSchema,
  highlightInputRule,
  superscriptInputRule,
  subscriptInputRule,
  inlineMarkStringifyHandlers,
  footnoteReferenceSchema,
  footnoteDefinitionSchema,
  footnoteReferenceInputRule,
  taskListBulletInputRule,
  imageInlineInputRule,
  inlineLinkInputRule,
  yamlSchema,
  tocSchema,
  tocView,
  tocUpdatePlugin,
  htmlSpanSchema,
  textColorSchema,
  htmlTableSchema,
  htmlTableView,
  htmlBlockSyncPlugin,
  createHtmlBlockKeyPlugin,
  setHtmlTableDocDir,
  createLinkClickPlugin,
  createLinkSourcePlugin,
  resetLinkSourceGate,
  requestLinkSourceFocus
} from '@/editor/wysiwyg-extensions'
import { footnoteRefView, createFootnoteJumpPlugin } from '@/editor/pm-footnote'
// remark 解析插件序列（单一来源；等价比较共用同一序列）
import { wysiwygRemarkPlugins } from '@/editor/wysiwyg-remark-pipeline'
// 专注/打字机（ROADMAP 1.8）：与源码侧共用 ui 开关
import { createWysiwygFocusPlugin, createWysiwygTypewriterPlugin } from '@/editor/pm-focus'
import type { FindQuery, FindStatus } from '@/find-shared'
import FindBar from './FindBar.vue'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/gapcursor/style/gapcursor.css'
import '@milkdown/kit/prose/tables/style/tables.css'
import '@/assets/wysiwyg.css'

/**
 * 即显（所见即所得）模式：Milkdown/ProseMirror 内核，vanilla API 手动挂载。
 * 与源码模式共用 documents store 作为唯一数据源：
 * - 编辑 → markdownUpdated → updateContent（标脏、走既有保存链路）
 * - 切标签 → replaceAll 整档替换（applying 护栏防误标脏）
 * 组件按需挂载（v-if），进入即显模式时天然读取最新内容。
 */
const docs = useDocumentsStore()
const ui = useUiStore()
const host = ref<HTMLElement | null>(null)

let editor: Editor | null = null
let tabId: number | null = docs.activeId
let applying = false
/** create 完成前收到替换请求时暂存 */
let pending: string | null = null

function applyReplace(markdown: string): void {
  applying = true
  try {
    resetLinkSourceGate() // 恢复的光标不自动展开链接（链接展开会锁列宽）
    // 整档替换不入撤销历史：外部重载/切标签是内容源切换，Ctrl+Z 应回退用户
    // 编辑而非把整档回退到替换前的过期内容（milkdown replaceAll 默认可撤销）
    editor?.action((ctx) => {
      const view = ctx.get(editorViewCtx)
      const doc = ctx.get(parserCtx)(toWysiwygSource(markdown))
      if (!doc) return
      const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc)
      tr.setMeta('addToHistory', false)
      view.dispatch(tr)
    })
  } finally {
    applying = false
  }
}

/* 保存前同步（P14）：markdownUpdated 有防抖，saveTab 直读 store 会截掉最后
   一段输入。组件跨标签复用（tabId 随 activeId watch 更新），注册跟随 tabId
   重挂，卸载时解绑 */
let unregisterFlush: (() => void) | null = null
function serializeNow(): string | null {
  if (!editor || tabId === null) return null
  return editor.action((ctx) => {
    const ser = ctx.get(serializerCtx)
    const view = ctx.get(editorViewCtx)
    return fromWysiwygSource(String(ser(view.state.doc)))
  })
}
function registerFlush(): void {
  unregisterFlush?.()
  unregisterFlush = tabId === null ? null : registerWysiwygFlush(tabId, serializeNow)
}

/* ---------- 代码块编辑体验 ---------- */

type MaybeNodeSelection = { node?: { type: { name: string; spec: { code?: boolean } } } }

function inCodeBlock(state: EditorState): boolean {
  const sel = state.selection as typeof state.selection & MaybeNodeSelection
  // 文本光标在代码块内，或整个代码块节点被选中（点击 pre 即节点选区）。
  // 按名判断而非 code 标记：math_block 也带 code:true（嵌套视图换行用），但非代码块语义
  return sel.$from.parent.type.name === 'code_block' || sel.node?.type.name === 'code_block'
}

/** 节点选区时先把文本光标放进代码块首行 */
function focusCodeStart(view: EditorView): boolean {
  const sel = view.state.selection as typeof view.state.selection & MaybeNodeSelection
  if (!sel.node?.type.spec.code) return false
  const $pos = view.state.doc.resolve(sel.from + 1)
  view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)))
  return true
}

/** 退出代码块：光标移到代码块之后（append = 先追加一个空段落） */
function exitCodeBlock(view: EditorView, append: boolean): void {
  const { state } = view
  const { $from } = state.selection
  const after = $from.after($from.depth)
  if (append) {
    const para = state.schema.nodes.paragraph.create()
    const tr = state.tr.insert(after, para)
    tr.setSelection(TextSelection.near(tr.doc.resolve(after)))
    view.dispatch(tr)
  } else {
    const pos = state.doc.resolve(Math.min(after, state.doc.content.size))
    view.dispatch(state.tr.setSelection(TextSelection.near(pos, 1)))
  }
}

/**
 * 按键拦截：
 * - 代码块内 Tab / Shift+Tab → 插入/删除缩进（否则浏览器会把焦点跳到状态栏）
 * - 列表项 Tab / Shift+Tab → 降一级 / 升一级，顶层再升即退出列表（Typora 语义）
 * - 普通段落 Tab → 插入/删除 2 空格（焦点留在编辑器）
 * - Esc → 退出代码块编辑（光标落到块后）；引用块的跳出在 pm-quote-escape 插件
 * - Ctrl/Cmd+Enter → 在代码块后新建段落继续写作
 * - 代码块内 Ctrl/Cmd+A → 只选块内内容，再按一次才全选整档
 * - 普通段落回车 → 软换行（对齐双栏源码的回车语义）；紧贴换行再回车 = 分段
 */
function inListItem(state: EditorState): boolean {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name
    if (name === 'list_item') return true
  }
  return false
}

function inTable(state: EditorState): boolean {
  const { $from } = state.selection
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name.startsWith('table')) return true
  }
  return false
}

/** 光标前一个内联节点是否为硬换行（连续回车升级为真实分段的判据） */
function afterHardbreak(state: EditorState): boolean {
  const { $from } = state.selection
  if ($from.parentOffset === 0) return false
  let found: string | null = null
  $from.parent.forEach((child, offset) => {
    if (offset + child.nodeSize === $from.parentOffset) found = child.type.name
  })
  return found === 'hardbreak'
}

/* ---------- 结构类格式化快捷键的数据层 ----------
   与源码/双栏的 formattingKeymap（cm-commands.ts）同一套键位语义。Milkdown
   预设自带的是 Mod-Alt-N 体系，与应用统一键位（Mod-1..6 / Ctrl+Shift+K /
   Ctrl+T…）不一致，即显此前全部无反应——这里补齐。 */

function milkCmd(action: Parameters<Editor['action']>[0]): boolean {
  if (!editor) return false
  try {
    return editor.action(action) === true
  } catch {
    return false
  }
}

/** 多软行块（段落/标题内含硬换行）按行拆成独立段落，返回是否拆过。
 *  markdown 标题是行级块，整块转标题会把软行全部卷进去（下面的文字样式
 *  跟着变，序列化还会吞行）；源码侧 Ctrl+N 是按行改写——拆齐语义 */
function splitHardbreakLines(view: EditorView): boolean {
  const { state } = view
  const { $from } = state.selection
  const parent = $from.parent
  if (parent.type.name !== 'paragraph' && parent.type.name !== 'heading') return false
  const start = $from.start()
  const hbs: number[] = []
  parent.forEach((child, offset) => {
    if (child.type.name === 'hardbreak') hbs.push(start + offset)
  })
  if (hbs.length === 0) return false
  const tr = state.tr
  // 从后往前：在硬换行处拆块，再删掉后块开头的硬换行（位置不受前序操作影响）
  for (let i = hbs.length - 1; i >= 0; i--) {
    const p = hbs[i]
    tr.split(p)
    tr.delete(p, p + 1)
  }
  view.dispatch(tr.scrollIntoView())
  return true
}

/** 设标题级别；同级再按退回正文（与源码 setHeading 的 toggle 语义一致）。
 *  实现收口在 pm-heading（快捷键与右键菜单同一条路径），这里只传
 *  milkdown 命令 fallback（列表项外等边界维持原行为） */
function pmSetHeading(view: EditorView, level: number): boolean {
  return pmSetHeadingLine(view, level, (st, lv) =>
    curHeadingLevel(st) === lv
      ? milkCmd(callCommand(turnIntoTextCommand.key))
      : milkCmd(callCommand(wrapInHeadingCommand.key, lv))
  )
}

/** 标题升级/降级：与源码 shiftHeading 同语义——
 *  delta<0 提升（h1 → 正文、正文 → h1、hN → h(N-1)）；delta>0 降级（正文 → h2、hN → h(N+1)，封顶 h6） */
function pmShiftHeading(view: EditorView, delta: number): boolean {
  const cur = curHeadingLevel(view.state)
  const level = cur === null ? (delta > 0 ? 2 : 1) : Math.min(6, Math.max(0, cur + delta))
  if (cur === level) return true // 已到边界：吞掉按键（拦住浏览器缩放），内容不动
  // level 0 = 正文（h1 再提升），与 Ctrl+0 同一实现
  return level === 0 ? milkCmd(callCommand(turnIntoTextCommand.key)) : pmSetHeading(view, level)
}

/** 切换引用块：在引用内 → 当前提出；不在 → 包一层 */
function pmToggleQuote(view: EditorView): boolean {
  const { $from } = view.state.selection
  for (let d = $from.depth; d >= 1; d--) {
    if ($from.node(d).type.name === 'blockquote') return lift(view.state, view.dispatch)
  }
  return milkCmd(callCommand(wrapInBlockquoteCommand.key))
}

/** 切换有序/无序列表：无列表 → 包一层；同类 → 当项退出；异类 → 整表转换 */
function pmToggleList(view: EditorView, ordered: boolean): boolean {
  const { state } = view
  const { $from } = state.selection
  let listDepth = -1
  for (let d = $from.depth; d >= 1; d--) {
    const name = $from.node(d).type.name
    if (name === 'bullet_list' || name === 'ordered_list') {
      listDepth = d
      break
    }
  }
  if (listDepth === -1) {
    return milkCmd(
      callCommand((ordered ? wrapInOrderedListCommand : wrapInBulletListCommand).key)
    )
  }
  const sameKind = ($from.node(listDepth).type.name === 'ordered_list') === ordered
  if (sameKind) {
    const itemType = state.schema.nodes.list_item
    return itemType ? liftListItem(itemType)(state, view.dispatch) : false
  }
  const otherType = state.schema.nodes[ordered ? 'ordered_list' : 'bullet_list']
  if (!otherType) return false
  view.dispatch(
    state.tr.setNodeMarkup($from.before(listDepth), undefined, ordered ? { order: 1 } : {})
  )
  return true
}


/** 插入块级公式：空段落原地替换、否则插到当前文本块之后；落 NodeSelection
 *  让 MathNodeView 进入嵌套源码编辑态（与 $$ 输入规则同款行为，Ctrl+Shift+M） */
function pmInsertMathBlock(view: EditorView): boolean {
  const { state } = view
  const mathT = state.schema.nodes.math_block
  if (!mathT || !(state.selection instanceof TextSelection)) return false
  const { $from } = state.selection
  const tr = state.tr
  let at: number
  if ($from.parent.type.name === 'paragraph' && $from.parent.content.size === 0) {
    at = $from.before()
    tr.replaceWith(at, $from.after(), mathT.create())
  } else {
    at = $from.after($from.depth)
    tr.insert(at, mathT.create())
  }
  tr.setSelection(NodeSelection.create(tr.doc, at))
  view.dispatch(tr.scrollIntoView())
  return true
}

/** 切换链接（Ctrl+K）：已有链接 → 去链；无选区 → 插入占位文字建链；
 *  有选区 → 选区转链接。两种创建路径都把 href 置空并就地展开地址输入框
 *  （复用 linkSource 装饰，autofocus 聚焦；空地址离开时自动去链兜底） */
function pmToggleLink(view: EditorView): boolean {
  const { state } = view
  const linkT = state.schema.marks.link
  if (!linkT || !(state.selection instanceof TextSelection)) return false
  const { from, to, empty } = state.selection
  const tr = state.tr
  if (state.doc.rangeHasMark(from, to, linkT)) {
    tr.removeMark(from, to, linkT)
    view.dispatch(tr.scrollIntoView())
    return true
  }
  if (empty) {
    const text = '链接'
    tr.insertText(text, from, to)
    tr.addMark(from, from + text.length, linkT.create({ href: '' }))
    // 光标落链接内最后一个字符后（to-1）：末尾边界 to 已归属「离开」不再展开
    tr.setSelection(TextSelection.create(tr.doc, Math.max(from, to - 1)))
  } else {
    tr.addMark(from, to, linkT.create({ href: '' }))
    tr.setSelection(TextSelection.create(tr.doc, Math.max(from, to - 1)))
  }
  requestLinkSourceFocus()
  view.dispatch(tr.scrollIntoView())
  return true
}


/**
 * 段落里只写了 ``` 或 ```lang（停顿/空格/回车触发）时就地换成代码块（Typora 语义）；
 * 未带语言时直接进入语言选择——与 Ctrl+Shift+K、插入面板建块后的行为一致。
 * preset 自带的输入规则只在敲空格时触发、且建块后不会唤起语言选择，这里统一接管。
 */
function fenceToCodeBlock(view: EditorView, state: EditorState): boolean {
  if (inCodeBlock(state) || inListItem(state) || inTable(state)) return false
  const { $from } = state.selection
  if ($from.parent.type.name !== 'paragraph' || $from.parent.content.size === 0) return false
  const fm = /^```([A-Za-z0-9+#._-]*)$/.exec($from.parent.textContent)
  const codeT = state.schema.nodes.code_block
  if (!fm || !codeT) return false
  const from = $from.before()
  const tr = state.tr.replaceWith(from, $from.after(), codeT.create({ language: fm[1] ?? '' }))
  tr.setSelection(TextSelection.near(tr.doc.resolve(from + 1)))
  view.dispatch(tr)
  // dispatch 已完成、块与 chrome 语言标签已挂载：没写语言就先进编辑态（已写语言会自行返回）
  openLangEditorFor(view, from)
  return true
}

/**
 * 敲完第三个反引号、停顿一下即建块并弹语言候选（不必等空格/回车）。
 * 停顿窗口内继续敲字（```js）则本次检查自然落空，仍由回车/空格带语言建块；
 * 若是停顿后才接着敲，焦点已在语言候选框里，打 js 就是过滤候选。
 */
const FENCE_PROBE_MS = 400
let fenceProbeTimer: ReturnType<typeof setTimeout> | null = null

function scheduleFenceProbe(view: EditorView): void {
  if (fenceProbeTimer) clearTimeout(fenceProbeTimer)
  fenceProbeTimer = setTimeout(() => {
    fenceProbeTimer = null
    if (!view.dom.isConnected) return
    // 只在「当前段落恰好就是 ``` / ```lang、光标紧随其后」时转换，避免误伤别处
    const { $from } = view.state.selection
    const text = $from.parent.type.name === 'paragraph' ? $from.parent.textContent : ''
    if (!/^```[A-Za-z0-9+#._-]*$/.test(text) || $from.parentOffset !== text.length) return
    fenceToCodeBlock(view, view.state)
  }, FENCE_PROBE_MS)
}

function handleKeys(view: EditorView, event: KeyboardEvent): boolean {
  const { state } = view

  // 反引号：计划一次「停顿即建块」检查（不拦按键，让它照常输入）
  if (event.key === '`' && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey) {
    scheduleFenceProbe(view)
  }

  /* 结构类格式化快捷键（键位与源码/双栏 formattingKeymap 完全一致，Typora 习惯）：
     Mod-1..6 标题（同级再按退回正文）/ Mod-0 正文 / Ctrl+= Ctrl+- 标题升降级 /
     Ctrl+Shift+K 代码块 / Ctrl+T 表格 / Ctrl+Shift+Q 引用 /
     Ctrl+Shift+{ } 有序/无序列表 / Ctrl+Shift+X 删除线 / Ctrl+Shift+C 行内码 /
     Ctrl+Shift+M 公式块 / Ctrl+K 链接。处理到的一律 preventDefault。 */
  const ctrl = event.ctrlKey || event.metaKey
  if (ctrl && !event.altKey && event.key !== 'Tab') {
    const key = event.key
    if (!event.shiftKey && key.toLowerCase() === 'k') {
      event.preventDefault()
      return pmToggleLink(view)
    }
    if (!event.shiftKey && /^[0-6]$/.test(key)) {
      event.preventDefault()
      const level = Number(key)
      return level === 0
        ? milkCmd(callCommand(turnIntoTextCommand.key))
        : pmSetHeading(view, level)
    }
    if (!event.shiftKey && (key === '=' || key === '+')) {
      event.preventDefault()
      // 与源码 cmdHeadingUp 一致：提升 = 标题级别变小（h2 → h1，h1 → 正文）
      return pmShiftHeading(view, -1)
    }
    if (!event.shiftKey && key === '-') {
      event.preventDefault()
      // 与源码 cmdHeadingDown 一致：降级 = 级别变大（h1 → h2，正文 → h2）
      return pmShiftHeading(view, 1)
    }
    if (event.shiftKey && key === 'K') {
      event.preventDefault()
      const ok = milkCmd(callCommand(createCodeBlockCommand.key))
      if (ok) {
        // 与插入面板同款：新代码块光标落块内后先选语言
        const { $from } = view.state.selection
        for (let d = $from.depth; d >= 0; d--) {
          const n = $from.node(d)
          if (n.type.name === 'code_block') {
            if (!String(n.attrs.language ?? '')) openLangEditorFor(view, $from.before(d))
            break
          }
        }
      }
      return ok
    }
    if (!event.shiftKey && key.toLowerCase() === 't') {
      event.preventDefault()
      // 5.6：弹 5×5 行列网格选择器（锚在光标处，落点即显）
      openTableGrid('pm', view)
      return true
    }
    if (event.shiftKey && key === 'Q') {
      event.preventDefault()
      return pmToggleQuote(view)
    }
    if (event.shiftKey && (key === '{' || key === '}')) {
      event.preventDefault()
      return pmToggleList(view, key === '{')
    }
    if (event.shiftKey && key === 'X') {
      event.preventDefault()
      return milkCmd(callCommand(toggleStrikethroughCommand.key))
    }
    if (event.shiftKey && key === 'C') {
      event.preventDefault()
      return milkCmd(callCommand(toggleInlineCodeCommand.key))
    }
    if (event.shiftKey && key === 'M') {
      event.preventDefault()
      return pmInsertMathBlock(view)
    }
  }

  /* 表格内 Alt+方向键：整行/整列移动（Typora 同键位，与右键菜单同语义）。
     行/列移动按交换边界智能放行（movePmRow/movePmColumn 内部自判：合并格
     不跨界就动，跨界就拒绝），此处无需按整表合并与否一刀切 */
  if (event.altKey && !event.ctrlKey && !event.metaKey && inTable(state)) {
    const meta = findTableSelection(view)
    if (meta) {
      let moved = false
      let toRow = meta.row
      if (event.key === 'ArrowUp' && meta.row >= 2) {
        // 移动目标取方向上最近的可铺排位置（可能跨过合并块一次到位）
        const tblNode = view.state.doc.nodeAt(meta.pos)
        const to = tblNode ? pmRowMoveTarget(TableMap.get(tblNode), meta.row, -1, 1) : null
        if (to != null) {
          toRow = to
          moved = movePmRow(view, meta.pos, meta.row, to)
        }
      } else if (event.key === 'ArrowDown') {
        const tblNode = view.state.doc.nodeAt(meta.pos)
        const to = tblNode ? pmRowMoveTarget(TableMap.get(tblNode), meta.row, 1, 1) : null
        if (to != null) {
          toRow = to
          moved = movePmRow(view, meta.pos, meta.row, to)
        }
      } else if (event.key === 'ArrowLeft' && meta.col > 0) {
        toRow = meta.row
        moved = movePmColumn(view, meta.pos, meta.col, meta.col - 1)
      } else if (event.key === 'ArrowRight') {
        toRow = meta.row
        moved = movePmColumn(view, meta.pos, meta.col, meta.col + 1)
      }
      if (moved) {
        event.preventDefault()
        const toCol =
          event.key === 'ArrowLeft' ? meta.col - 1 : event.key === 'ArrowRight' ? meta.col + 1 : meta.col
        // 行移动用带落点验证的精确定位（collapseTableSelection 的复合偏移在行交换后
        // 会滑出表格——连续 Alt+↑/↓ 就错行）；toRow 必须用真实落位（跨合并块
        // 的移动可能一次跳过多行，写死 ±1 会让光标留在别的行上）；列移动不改变
        // 行列地址，沿用原实现
        if (toRow !== meta.row) selectPmTableCell(view, meta.pos, toRow, toCol)
        else collapseTableSelection(view, toRow, toCol)
        return true
      }
    }
  }

  /* Ctrl+Shift+↑/↓：列表项内=整项移动（6.1）；表格内不接管；其余=顶层块移动（6.2） */
  if (
    event.ctrlKey &&
    event.shiftKey &&
    !event.altKey &&
    (event.key === 'ArrowUp' || event.key === 'ArrowDown')
  ) {
    const dir = event.key === 'ArrowUp' ? -1 : 1
    if (inListItem(state)) {
      event.preventDefault()
      return pmMoveListItem(view, dir)
    }
    if (!inTable(state)) {
      event.preventDefault()
      return pmMoveBlock(view, dir)
    }
  }

  /* 代码块内 Shift+Alt+F：就地格式化（6.3，与源码同键位；失败 toast 在模块内） */
  if (
    event.altKey &&
    event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    (event.key.toLowerCase() === 'f' || event.code === 'KeyF') &&
    inCodeBlock(state)
  ) {
    event.preventDefault()
    const v = getView()
    if (v) void pmFormatCodeBlock(v)
    return true
  }

  /* Ctrl+D：重复当前块/列表项（6.5，与源码同键位） */
  if (
    event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    (event.key.toLowerCase() === 'd' || event.code === 'KeyD')
  ) {
    event.preventDefault()
    return pmDuplicate(view)
  }

  /* 表格内 Ctrl+Enter：下方插入一行（Typora 同键位；序号列自动重排） */
  if (event.ctrlKey && !event.altKey && !event.shiftKey && event.key === 'Enter' && inTable(state)) {
    event.preventDefault()
    pmAddRowWithSerial(view, false)
    return true
  }

  /* 表格内 Ctrl+Shift+Backspace：删除当前行（Typora 同键位） */
  if (event.ctrlKey && event.shiftKey && event.key === 'Backspace' && inTable(state)) {
    event.preventDefault()
    return executeTableMenuAction('row-delete')
  }

  if (event.key === 'Tab') {
    // 始终拦截:普通段落放行 Tab 会被浏览器抢走焦点(跳到状态栏按钮)
    event.preventDefault()
    // 表格单元格：Tab/Shift+Tab 跳到下/上一个单元格（prosemirror-tables 命令）；
    // 跳不动（选区引用没变 = 命令没派发事务）即真尾格：追加一行并跳进新行首格
    //（6.4d，Typora 行为）。不按行列号预判——仅表头表/尾部空行这类退化结构里
    // 「当前格之后的行没有任何单元格」，按 childCount 判会同时卡死跳格与加行。
    if (inTable(state)) {
      if (editor) {
        if (event.shiftKey) {
          elTable(callCommand(goToPrevTableCellCommand.key))
          return true
        }
        const view = getView()
        const before = view ? view.state.selection : null
        const meta = view ? findTableSelection(view) : null
        elTable(callCommand(goToNextTableCellCommand.key))
        const view2 = getView()
        const moved = !!view2 && !!before && view2.state.selection !== before
        if (!moved && view2 && meta) {
          const added = pmAddRowWithSerial(view2, false)
          const v3 = getView() ?? view2
          const tbl = v3.state.doc.nodeAt(meta.pos)
          const colCount = tbl && tbl.childCount > 0 ? tbl.child(0).childCount : 1
          // 首列为自动序号列时自动填入新序号，并把光标直接落到第 2 列便于续写
          const targetCol = added.serialCols.has(0) && colCount >= 2 ? 1 : 0
          selectPmTableCell(v3, meta.pos, meta.row + 1, targetCol)
        }
      }
      return true
    }
    if (!inCodeBlock(state)) {
      const itemType = state.schema.nodes.list_item
      if (inListItem(state) && itemType) {
        // 列表项：Tab 降一级；Shift+Tab 升一级，顶层再升 = 整项提出列表（退出序号）
        if (!event.shiftKey && sinkListItem(itemType)(state, view.dispatch)) return true
        if (event.shiftKey) {
          if (liftListItem(itemType)(state, view.dispatch)) return true
          if (lift(state, view.dispatch)) return true
        }
        return true // 无法升降时也不放行（保持焦点，避免浏览器跳焦点）
      }
      // 普通段落:插入/删除 2 空格,焦点留在编辑器
      const { $from } = state.selection
      if (event.shiftKey) {
        const lineText = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼')
        const m = /^ {1,2}/.exec(lineText)
        if (m) view.dispatch(state.tr.delete($from.start(), $from.start() + m[0].length))
      } else {
        view.dispatch(state.tr.insertText('  '))
      }
      return true
    }
    if (event.shiftKey) {
      const { $from } = state.selection
      const lineText = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼')
      const m = /^ {1,2}/.exec(lineText)
      if (m) view.dispatch(state.tr.delete($from.start(), $from.start() + m[0].length))
    } else {
      focusCodeStart(view)
      view.dispatch(view.state.tr.insertText('  '))
    }
    return true
  }
  if (event.key === 'Escape' && inCodeBlock(state)) {
    exitCodeBlock(view, false)
    return true
  }
  // 表格单元格 Ctrl/Cmd+A → 只选当前单元格内容；已全选单元格则放行默认
  // （再按一次升级为整档全选，与代码块内同款两段式语义）
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'a' &&
    inTable(state)
  ) {
    const { $from } = state.selection
    for (let d = $from.depth; d >= 1; d--) {
      const cellNode = $from.node(d)
      if (cellNode.type.name === 'table_cell' || cellNode.type.name === 'table_header') {
        // 单元格内容 = 内层段落文本（去掉段落节点自身的开闭位置）
        const innerFrom = $from.start(d) + 1
        const innerTo = $from.start(d) + cellNode.content.size - 1
        if (innerTo > innerFrom && state.selection.from <= innerFrom && state.selection.to >= innerTo) {
          return false
        }
        view.dispatch(
          state.tr.setSelection(
            TextSelection.create(state.doc, innerFrom, Math.max(innerFrom, innerTo))
          )
        )
        return true
      }
    }
    return false
  }
  // 代码块内 Ctrl/Cmd+A → 只选块内内容（VS Code 语义）；已全选块时放行给
  // 默认行为（再按一次升级为全选整档）
  if (
    (event.ctrlKey || event.metaKey) &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === 'a' &&
    inCodeBlock(state)
  ) {
    const sel = state.selection as typeof state.selection & MaybeNodeSelection
    // 点选整块（节点选区）：转成块内文本全选
    if (sel.node?.type.spec.code) {
      view.dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, sel.from + 1, sel.to - 1))
      )
      return true
    }
    const { $from } = state.selection
    const start = $from.start()
    const end = start + $from.parent.content.size
    if (state.selection.from <= start && state.selection.to >= end) return false
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, start, end)))
    return true
  }
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && inCodeBlock(state)) {
    exitCodeBlock(view, true)
    return true
  }
  // 空段落输入 `$$` 后回车 → 空数学块（Typora 语义）；替换后即选中进入源码编辑
  if (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    state.schema.nodes.math_block
  ) {
    const { $from } = state.selection
    if ($from.parent.type.name === 'paragraph' && $from.parent.textContent.trim() === '$$') {
      const blockType = state.schema.nodes.math_block
      const from = $from.before()
      const tr = state.tr.replaceWith(from, $from.after(), blockType.create())
      tr.setSelection(NodeSelection.create(tr.doc, from))
      view.dispatch(tr)
      return true
    }
  }
  // 脚注定义内回车：提出到定义之后的正文（定义在文末则补一个空段落）。
  // 定义块不支持分割，默认回车会变成软换行——后续键入全部被吞进定义
  // （2026-11-20 F8：v1 产物三个章节被吞进定义实证）
  if (
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    const { $from } = state.selection
    for (let d = $from.depth; d > 0; d--) {
      if ($from.node(d).type.name === 'footnote_definition') {
        event.preventDefault()
        const after = $from.after(d)
        const tr = state.tr
        if (after >= state.doc.content.size) {
          tr.insert(after, state.schema.nodes.paragraph.create())
        }
        const $pos = tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))
        tr.setSelection(TextSelection.near($pos))
        view.dispatch(tr.scrollIntoView())
        return true
      }
    }
  }
  // 段落输入 ```lang 后回车 → 代码块（Typora 语义）。preset 的输入规则要求
  // 围栏后先敲一个空格才触发，` ```js` 直接回车命中不了，这里在 Enter 上补齐；
  // 空格（围栏 + 空格）两端都接管，建块后统一进入语言选择（未写语言时）
  if (
    (event.key === 'Enter' || event.key === ' ') &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    if (fenceToCodeBlock(view, state)) {
      event.preventDefault()
      return true
    }
  }
  // 回车 = 软换行（与双栏源码「回车只换一行」一致）；光标紧贴换行后再按回车
  // 升级为真实分段（对应双栏的「空行分段」）。列表/表格/标题/代码块保持默认。
  // 「回车即分段」（enterSplits，Typora 习惯）开启时不拦截，走分段的默认行为
  if (
    !ui.editorPrefs.enterSplits &&
    event.key === 'Enter' &&
    !event.shiftKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !inCodeBlock(state) &&
    !inListItem(state) &&
    !inTable(state)
  ) {
    const { $from } = state.selection
    if ($from.parent.type.name === 'paragraph' && $from.parent.content.size > 0 && !afterHardbreak(state)) {
      event.preventDefault()
      view.dispatch(state.tr.replaceSelectionWith(state.schema.nodes.hardbreak.create()))
      return true
    }
  }
  return false
}

/* ---------- 本地相对路径图片 ⇄ luci-img://（数据层改写） ---------- */

/**
 * Milkdown/ProseMirror 按 src 字面值渲染 <img>，相对路径相对应用源解析必裂图；
 * 在 DOM 层改写会被 ProseMirror 的 DOM 同步恢复（上一版方案无效的根因）。
 * 改在数据层：进入即显时把相对路径转为 luci-img:// 绝对协议（state 里显示正确），
 * markdownUpdated 序列化时转回相对路径（store/磁盘上永远是原始相对路径）。
 * 代码围栏内的伪图片文本不动（逐行 + 围栏状态扫描）。
 */
function buildLuciUrl(absPath: string): string {
  return (
    'luci-img://' +
    encodeURIComponent(absPath).replace(/%2F/gi, '/').replace(/\(/g, '%28').replace(/\)/g, '%29')
  )
}

function docDirOf(): string | null {
  const p = docs.active?.path
  if (!p) return null
  const sepIdx = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'))
  return sepIdx > 0 ? p.slice(0, sepIdx).replace(/\\/g, '/') : null
}

/** Ctrl+点击相对链接：.md 在应用内新标签打开，其他文件交系统默认应用 */
function onOpenRelativeLink(e: Event): void {
  const href = (e as CustomEvent<{ href?: string }>).detail?.href ?? ''
  const dir = docDirOf()
  if (!href || !dir) return
  const clean = href.split(/[?#]/)[0].replace(/^\.\//, '')
  let rel = clean
  try {
    rel = decodeURIComponent(clean)
  } catch {
    /* 游离 % 序列按原样 */
  }
  const abs = `${dir}/${rel}`
  if (/\.md$/i.test(rel)) {
    void docs.openPath(abs)
    return
  }
  window.open(`file:///${encodeURI(abs)}`, '_blank', 'noopener')
}

/** 相对路径图片 → luci-img://（跳过协议/绝对/锚点与代码围栏）；
 *  同时做相邻有序列表分隔（与 markdown-it 预览管线同一预处理，两模式渲染一致）：
 *  注入的空标题哨兵由 remark transformer dropSplitHeadings 在解析后移除 */
function toWysiwygSource(md: string): string {
  const docDir = docDirOf()
  setHtmlTableDocDir(docDir) // HTML 块渲染层的图片相对路径基准
  let src = splitAdjacentOrderedLists(md)
  // file:/// 与盘符绝对路径（![x](E:/x/y.png)）→ luci-img：不依赖 docDir。
  // dev 下渲染层是 http 源，file: 子资源被 webSecurity 拦截（CSP 放行也不够），
  // 统一走 luci 协议使 dev/prod 渲染一致；序列化还原见 fromWysiwygSource。
  // 只改图片语法：链接的 href 必须保持原样（相对链接被改成 luci-img 后会被
  // Milkdown 的 URL 白名单清空 → 链接变纯文本）
  src = src.replace(
    /(!\[[^\]]*\]\()((?:file:\/\/\/)?[a-zA-Z]:[\/\\][^)\s]*)(\))/g,
    (_whole, open: string, p: string, close: string) => {
      let abs = p.replace(/^file:\/\/\//i, '').replace(/\\/g, '/')
      try {
        abs = decodeURIComponent(abs)
      } catch {
        /* 游离 % 序列按原样 */
      }
      return `${open}${buildLuciUrl(abs)}${close}`
    }
  )
  if (!docDir) return src
  const lines = src.split('\n')
  let fence: string | null = null
  for (let i = 0; i < lines.length; i++) {
    const fm = /^(\s*)(`{3,}|~{3,})/.exec(lines[i])
    if (fm) {
      if (fence === null) fence = fm[2].slice(0, 1).repeat(3)
      else if (lines[i].trimStart().startsWith(fence)) fence = null
      continue
    }
    if (fence !== null) continue
    lines[i] = lines[i].replace(
      /(!\[[^\]]*\]\()([^)\s]+)(\))/g,
      (whole, open: string, src: string, close: string) => {
        if (/^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/|#)/.test(src)) return whole
        let rel = src.replace(/^\.\//, '')
        try {
          rel = decodeURIComponent(rel)
        } catch {
          /* 游离 % 序列按原样 */
        }
        return `${open}${buildLuciUrl(`${docDir}/${rel}`)}${close}`
      }
    )
  }
  return lines.join('\n')
}

/** luci-img:// → 原始相对路径（文档目录内的）；目录外的保留绝对路径。
 *  顺带归一化：milkdown 把空段落序列化为 `<br />` 行，转回空行——
 *  否则双栏源码里出现字面 `<br />`，预览因 html:false 转义后原样可见；
 *  milkdown 对重建后的有序列表会把分隔符写成 `)`，统一归一化回 `.`；
 *  remark-stringify 还会把正文 `$`/`~` 保守转义成 `\$`/`\~`——护栏与切分已保证
 *  裸字符不会再被配对成公式/下标，这里围栏/行内码感知地还原字面，不让文件积累反斜杠 */
function fromWysiwygSource(md: string): string {
  const docDir = docDirOf()
  const lines = md
    .split('\n')
    .map((l) =>
      /^[ \t]*<br\s*\/?>[ \t]*$/i.test(l)
        ? ''
        : // 列表项内空段落：`2. <br />` / `- <br />` / `- [ ] <br />` → 干净的空列表项
          // （只归一化有序项曾漏掉任务项，源码里留下字面 <br /> 标签占位）
          l.replace(/^([ \t]*(?:\d+[.)]|[-*+])[ \t]+(?:\[[ xX]\][ \t]+)?)<br\s*\/?>[ \t]*$/i, '$1')
    )
    .map((l) =>
      // 引用内空段落：`> <br />` → `>`。引用行的空段落不归一会落盘字面 <br />，
      // 重开解析不等价 → 打开即脏（2026-11-20 P15，与列表行同族）
      /^[ \t]*(?:>[ \t]*)+<br\s*\/?>[ \t]*$/i.test(l)
        ? l.replace(/^([ \t]*(?:>[ \t]*)+)<br\s*\/?>[ \t]*$/i, '$1').replace(/[ \t]+$/, '')
        : l
    )
    .join('\n')
    .replace(/^(\s*\d+)\)/gm, '$1.')
    .replace(/^([ \t]*)\*([ \t])/gm, '$1-$2')
    .split('\n')
  // \$ → $（跳过代码围栏、数学块与行内码段）
  let fence: string | null = null
  let inMath = false
  for (let i = 0; i < lines.length; i++) {
    const fm = /^(\s*)(`{3,}|~{3,})/.exec(lines[i])
    if (fm) {
      if (fence === null) fence = fm[2].slice(0, 1).repeat(3)
      else if (lines[i].trimStart().startsWith(fence)) fence = null
      continue
    }
    if (fence !== null) continue
    const t = lines[i].trim()
    if (!inMath && t.startsWith('$$')) {
      inMath = true
      continue
    }
    if (inMath) {
      if (t.includes('$$')) inMath = false
      continue
    }
    lines[i] = lines[i]
      .split(/(`[^`]*`)/)
      .map((seg) => (seg.startsWith('`') ? seg : seg.replace(/\\([$~])/g, '$1')))
      .join('')
  }
  // 表格源码归一化：milkdown 的 gfm 序列化器会把整表重排（按显示宽度补空格、
  // 分隔行缩到 1-2 个连字符 → 存盘后不再是合法 GFM 表格），写回前压回紧凑形态
  let out = normalizeTables(lines.join('\n'))
  if (!docDir) return out
  return out.replace(/\]\(luci-img:\/\/([^)\s]+)\)/g, (_whole, enc: string) => {
    let abs: string
    try {
      abs = decodeURIComponent(enc)
    } catch {
      return `](luci-img://${enc})`
    }
    const normDir = docDir.toLowerCase()
    const normAbs = abs.replace(/\\/g, '/')
    if (normAbs.toLowerCase().startsWith(normDir + '/')) {
      return `](./${normAbs.slice(normDir.length + 1)})`
    }
    // 目录外的本机绝对路径还原为 file:///（再进即显会转回 luci-img，往返稳定；
    // 裸 `](E:/x.png)` 无协议，浏览器当相对路径解析必裂图）
    return `](file:///${normAbs})`
  })
}

/* ---------- 查找替换（Ctrl+F，ProseMirror 层实现见 editor/pm-find.ts） ---------- */

/** 查询状态是唯一真源：FindBar 编辑 → findQuery → watch 驱动插件 */
const findBarOpen = ref(false)
const findQuery = ref<FindQuery>({ text: '', caseSensitive: false, regexp: false, wholeWord: false })
const replaceText = ref('')
const findCount = ref(0)
const findActive = ref(-1)
const findError = ref(false)
const findBarRef = ref<InstanceType<typeof FindBar> | null>(null)

/** 查找状态按「标签」共享（同一文档四模式一份）：refs 当前属于哪个标签 */
const findTabId = ref<number | null>(null)
/** 拉回共享槽位期间抑制 findQuery watcher 的自动应用（拉回自己做显式处理，不跳转） */
let findSyncing = false

/** refs → 标签槽（值相同直接跳过；双栏另一侧同步读取） */
function pushFind(): void {
  const st = findState(findTabId.value)
  if (
    st.open === findBarOpen.value &&
    sameQuery(st.query, findQuery.value) &&
    st.replace === replaceText.value &&
    st.active === findActive.value
  ) {
    return
  }
  st.open = findBarOpen.value
  st.query = { ...findQuery.value }
  st.replace = replaceText.value
  st.active = findActive.value
}

/** 标签槽 → refs：切标签/挂载/双栏另一侧改了共享状态；开着时重新亮起但不动滚动 */
function pullFind(id: number | null, force = false): void {
  const st = findState(id)
  if (
    !force &&
    st.open === findBarOpen.value &&
    sameQuery(st.query, findQuery.value) &&
    st.replace === replaceText.value &&
    st.active === findActive.value
  ) {
    findTabId.value = id
    return
  }
  findTabId.value = id
  findSyncing = true
  findQuery.value = { ...st.query }
  replaceText.value = st.replace
  const view = getView()
  if (view) {
    if (st.open) pmFindOpen(view, { ...st.query }, { scroll: false, active: st.active })
    else if (findBarOpen.value) pmFindClose(view)
  } else {
    findBarOpen.value = st.open // 编辑器未就绪：仅同步条开关，插件状态就绪后再补
  }
  void nextTick(() => {
    findSyncing = false
  })
}

/** 插件状态 → Vue 回显（插件经 onFindStatus 推送） */
function syncFindStatus(s: FindStatus): void {
  findBarOpen.value = s.open
  findCount.value = s.count
  findActive.value = s.active
  findError.value = s.error
}

function getView(): EditorView | null {
  try {
    return editor?.action((ctx) => ctx.get(editorViewCtx)) ?? null
  } catch {
    return null
  }
}

/** 打开查找条：有非空单行选区时预填为搜索词（Typora 习惯） */
function openFind(): void {
  const view = getView()
  if (!view) return
  const { from, to, empty } = view.state.selection
  if (!empty && to - from <= 200) {
    const text = view.state.doc.textBetween(from, to, '\n', '')
    if (text && !text.includes('\n')) findQuery.value = { ...findQuery.value, text }
  }
  pmFindOpen(view, { ...findQuery.value })
  void nextTick(() => findBarRef.value?.focusInput())
}

function closeFind(): void {
  const view = getView()
  if (!view) return
  pmFindClose(view)
  view.focus()
}

function goFind(dir: 1 | -1): void {
  const view = getView()
  if (view) pmFindGo(view, dir)
}

function doReplace(): void {
  const view = getView()
  if (view) findReplaceCurrent(view, replaceText.value)
}

function doReplaceAll(): void {
  const view = getView()
  if (view) findReplaceAll(view, replaceText.value)
}

watch(findQuery, (q) => {
  if (findSyncing) return // 拉回共享状态不是一次新查询，不导航不跳转
  const view = getView()
  if (view && findBarOpen.value) findSetQuery(view, { ...q })
})

/* refs → 共享槽位：查找条任何状态变化即推送（双栏另一侧/其他模式同步读取） */
watch([findBarOpen, findQuery, replaceText, findActive], () => {
  if (findSyncing) return
  pushFind()
})

/* 共享槽位 → refs：切进本模式/双栏另一侧改了同一标签的查找状态 */
watch(
  () => {
    const st = findState(findTabId.value)
    return [st.open, st.query.text, st.query.caseSensitive, st.query.regexp, st.query.wholeWord, st.replace, st.active] as const
  },
  () => {
    if (findSyncing) return
    pullFind(findTabId.value)
  }
)

/* 菜单 Ctrl+F → 打开即显查找条（不再切回双栏） */
watch(
  () => ui.findRequest,
  () => {
    if (ui.editorMode === 'wysiwyg') openFind()
  }
)

/* 兜底：浏览器 mock 下没有 Electron 菜单，Ctrl+F 直接接管；
   Electron 下加速键由应用菜单统一接管（可改键），旧的硬编码键不再生效 */
function onWinKeydown(e: KeyboardEvent): void {
  if (navigator.userAgent.includes('Electron')) return
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    openFind()
  }
}

/* ---------- 生命周期 ---------- */

/* 查找插件：每次挂载都要一个全新 PM 插件实例（工厂在 Editor 创建时调用） */
const findProse = $prose(() => createFindPlugin())
// GitHub 居中块显示层（<div align="center">,详见 pm-center.ts）
const centerProsePlugin = $prose(() => createCenterPlugin())
// 图片粘贴/拖拽:占位图 → 上传 → 原地换链接（与源码模式共用上传链路）
const wysiwygImagePlugin = $prose(() => createWysiwygImagePlugin())
// 粘贴 http(s) URL 到选区 → 包成链接（无选区/非 URL 走默认粘贴）
const pasteLinkPlugin = $prose(() => createPasteLinkPlugin())
// 标题折叠（2.9）
const headingFoldPlugin = $prose(() => createHeadingFoldPlugin())
// 表格列宽记忆恢复（2.2）
const tableWidthsPlugin = $prose(() => createTableWidthsPlugin(() => tabId))
// GitHub / Typora 警告块（> [!NOTE] 等标记 → .md-alert 结构）
const ghAlertsPlugin = $prose(() => createGhAlertsPlugin())

/** 表格列边界按下（捕获阶段，先于 PM 自身的 mousedown 处理）：进入列宽拖拽。
 *  即显侧不能直接写表格 DOM（PM 的 DOM 观察器会把 style 变更当文档变更 →
 *  事务 → 重绘抹掉写入 → 恢复 → 死循环），所以实时宽度也走记忆 + 装饰器重绘。 */
function onHostMouseDownTableWidths(e: MouseEvent): void {
  if (e.button !== 0) return
  const el = e.target as HTMLElement | null
  const table = el?.closest?.('table')
  if (!(table instanceof HTMLTableElement)) return
  const view = getView()
  if (!view) return
  const hit = hitColumnBoundaryAt(table, e.clientX)
  if (!hit) return
  const col = hit.col
  const measured = widthsFromDom(table)
  if (!measured) return
  // 边界按下即进入拖拽态：阻止默认行为，避免拖动过程选中表格文字
  e.preventDefault()
  e.stopPropagation()
  const startWidths = normalizeWidthsToTable(table, measured)
  const startTotal = startWidths.reduce((a, b) => a + b, 0)
  const gridCount = domGridColCount(table)
  // 只有表格右缘（最后一列右边界）受内容列宽上限约束；内部列边界自由变宽
  const maxTotal = col === gridCount - 1 ? colDragMaxTotal(table, startTotal) : Number.POSITIVE_INFINITY
  const tableIndex = Array.from(view.dom.querySelectorAll('table')).indexOf(table)
  const key = tableKey(tabId ?? 'x', tableIndex, headerKeyOf(table))
  const startX = e.clientX
  // 高亮线纵向只画在编辑区可视范围内（滚动容器可能比表格矮）
  const hostRect = host.value?.getBoundingClientRect()
  const clip = hostRect ? { top: hostRect.top, bottom: hostRect.bottom } : null
  beginColResize()
  let active = false
  let latest: number[] = startWidths

  const onMove = (ev: MouseEvent): void => {
    // 拖拽全程禁默认行为 + 每次移动清一次选区：mousedown 后 PM 的拖选跟踪
    // 会在 mousemove 里重新扩展选区，只清一次压不住
    ev.preventDefault()
    const dx = ev.clientX - startX
    if (!active) {
      if (Math.abs(dx) < 3) return // 阈值内视为点击：不改布局
      active = true
    }
    window.getSelection()?.removeAllRanges()
    latest = resizeWidths(startWidths, col, dx, maxTotal)
    // 每个 mousemove 立即应用：不依赖 rAF（窗口不可见/后台时 rAF 会被暂停，
    // 拖拽会变成松手才生效）；PM 事务 + 装饰器重算在这个体量下足够轻
    setColWidths(key, latest, true) // 本侧自己刷新装饰器，不触发广播
    if (editor) refreshTableWidths(view)
    // 内容/CSS 最小宽会挡住「更窄」：把实际渲染宽度写回，否则存档是 24、渲染是 57，
    // 表格会比外壳(总宽=存档和)宽出一条，白出一根横向滚动条
    const hitCell = firstRowCellAtCol(table, col)
    const actual = hitCell?.getBoundingClientRect().width
    if (actual && actual - latest[col] >= 1) {
      latest = [...latest]
      // 合并格宽度均摊回它跨过的每一网格列
      const span = hitCell ? Math.max(1, hitCell.colSpan || 1) : 1
      const each = Math.max(1, Math.round(actual / span))
      for (let k = 0; k < span && col + k < latest.length; k++) latest[col + k] = each
      setColWidths(key, latest, true)
      if (editor) refreshTableWidths(view)
    }
    // 线按「实际渲染出来的边界」定位：列宽被内容最小宽 / 内容列宽上限钳住时，
    // 指针还会继续走，但线必须停在真正的分割线上
    const edge = hitCell?.getBoundingClientRect().right
    if (edge) showColBoundaryFeedback(table, edge, clip)
  }
  const onUp = (): void => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    endColResize()
    hideColBoundaryFeedback()
    if (!active) return // 纯点击：不提交、不广播
    setColWidths(key, latest) // 松手广播：预览侧同步
    if (editor) refreshTableWidths(view)
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

/** 表头拖拽把手：从第 startCol 列开始横向拖动 → 实时移动列（跨列时逐相邻步交换，跟手）。
 *  - 入口只有表头上方的把手按钮（不再拖表头单元格本身：避免与选中/编辑表头文字冲突）
 *  - 拖动超过阈值才启动；高亮是挂在 body 上的 overlay（fixed），完全不碰 PM 管理的
 *    表格 DOM（外部属性写入会被 DOM 观察器当成文档变更，实测会卡死渲染） */
function startColDrag(view: EditorView, table: HTMLTableElement, startCol: number, startX: number): void {
  const header = table.rows[0]
  if (!header || startCol < 0 || startCol >= header.cells.length) return
  // DOM 表头单元格 → PM 表格文档位置（交换事务按文档位置寻址）
  let tablePos = -1
  try {
    const $cell = view.state.doc.resolve(view.posAtDOM(header.cells[startCol], 0))
    for (let d = $cell.depth; d > 0; d--) {
      if ($cell.node(d).type.name === 'table') {
        tablePos = $cell.before(d)
        break
      }
    }
  } catch {
    /* DOM 与文档失配（重绘瞬间）：放弃本次拖拽 */
  }
  if (tablePos < 0) return
  // 拖拽前表格快照：松手时回滚逐帧交换（不入历史）后整体重放，
  // 让「拖一次」= 恰好一个撤销步（undo 回拖拽前、redo 恢复结果）
  const startNode = view.state.doc.nodeAt(tablePos)
  if (!startNode || startNode.type.name !== 'table') return
  // 合并格不再整表禁拖：movePmColumn 按交换边界判定（colspan 跨界处拖拽自然停住）
  tblDragging = true

  let active = false
  let moved = false
  let cur = startCol
  let indicator: HTMLDivElement | null = null

  /** 指针 x 落在哪一列（按表头实时 rects；交换后列位置已变，必须重算） */
  const colAtX = (x: number): number => {
    const cells = header.cells
    for (let i = 0; i < cells.length; i++) {
      if (x < cells[i].getBoundingClientRect().right) return i
    }
    return cells.length - 1
  }
  const moveIndicator = (): void => {
    if (!indicator) return
    const cell = header.cells[Math.min(cur, header.cells.length - 1)]
    if (!cell) return
    const r = cell.getBoundingClientRect()
    indicator.style.left = `${r.left}px`
    indicator.style.top = `${r.top}px`
    indicator.style.width = `${r.width}px`
    indicator.style.height = `${r.height}px`
  }
  const cleanup = (): void => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    document.body.classList.remove('inkbox-col-dragging')
    indicator?.remove()
    indicator = null
    tblDragging = false
  }
  const onMove = (ev: MouseEvent): void => {
    // PM 重绘制换了 table 节点（拖拽中标签切换等）：静默终止
    if (!table.isConnected) {
      cleanup()
      return
    }
    if (!active) {
      if (Math.abs(ev.clientX - startX) < 6) return
      active = true
      document.body.classList.add('inkbox-col-dragging')
      window.getSelection()?.removeAllRanges() // 清掉按住拖出的文字选区
      indicator = document.createElement('div')
      indicator.className = 'inkbox-col-drag-indicator'
      document.body.appendChild(indicator)
    }
    ev.preventDefault()
    // PM（prosemirror-tables）在 mousedown 后的拖选跟踪会随 mousemove 重新
    // 扩展单元格/文字选区，每次移动都清一次才压得住
    window.getSelection()?.removeAllRanges()
    const hover = colAtX(ev.clientX)
    if (hover < 0 || hover === cur) {
      moveIndicator()
      return
    }
    // 从当前位置向目标列逐相邻步交换（每帧事务不入历史，松手统一重放）
    while (cur !== hover && table.isConnected) {
      const dir: -1 | 1 = hover > cur ? 1 : -1
      if (!movePmColumn(view, tablePos, cur, cur + dir, { recordHistory: false })) break
      cur += dir
      moved = true
    }
    moveIndicator()
  }
  const onUp = (): void => {
    // 有过实际交换：回滚逐帧步（不入历史）→ 以单一历史项重放整段移动
    if (active && moved && cur !== startCol) {
      const curNode = view.state.doc.nodeAt(tablePos)
      if (curNode && curNode.type.name === 'table' && curNode.nodeSize === startNode.nodeSize) {
        const back = view.state.tr
        back.replaceWith(tablePos, tablePos + curNode.nodeSize, startNode)
        back.setMeta('addToHistory', false)
        view.dispatch(back)
        movePmColumn(view, tablePos, startCol, cur, { recordHistory: true, scroll: false })
      }
    }
    cleanup()
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

/** 表格按下：只管列宽拖拽（列序拖动由表头上方的把手触发，见 syncTableHandles） */
function onHostMouseDownTable(e: MouseEvent): void {
  // 右键按在多选单元格上：拦下 Chromium 的原生落光标，否则 DOM 选区变化会把
  // CellSelection 折叠成光标，菜单里的批量删除就丢了选区（contextmenu 不受影响）
  if (e.button === 2 && (e.target as HTMLElement).closest?.('.selectedCell')) {
    e.preventDefault()
    e.stopPropagation()
    return
  }
  onHostMouseDownTableWidths(e)
}

/** 从已高亮的多选单元格内起拖 = 重新框选。不拦的话 Chromium 会起原生拖拽：
 *  这次框选失败，松手还会把单元格内容拖走 */
function onHostDragStartTable(e: DragEvent): void {
  if (!host.value?.querySelector('.selectedCell')) return
  e.preventDefault()
  e.stopPropagation()
}

/* ---------- 表格行列拖拽把手（悬浮在单元格上方/左侧，单实例复用） ----------
 *  只显示「当前悬浮的那一列 / 那一行」的把手：多把手同时出现既干扰阅读，
 *  也让表头空间拥挤。把手是 body 层 fixed 元素，不碰 PM 管理的表格 DOM。 */

const TBL_HANDLE_W = 30
const TBL_HANDLE_H = 22

/** 列设置图标（表头左侧按钮：三列/滑块样式） */
const COL_SETTINGS_ICON =
  '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2.2" y="2.5" width="11.6" height="11" rx="1.6" />' +
  '<path d="M6.1 2.5v11M9.9 2.5v11" />' +
  '</svg>'
/** 列把手图标：精致六点，暗示上下拖拽排序 */
const GRIP_V =
  '<svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' +
  '<circle cx="4" cy="2.5" r="1.05" /><circle cx="8" cy="2.5" r="1.05" />' +
  '<circle cx="4" cy="6" r="1.05" /><circle cx="8" cy="6" r="1.05" />' +
  '<circle cx="4" cy="9.5" r="1.05" /><circle cx="8" cy="9.5" r="1.05" />' +
  '</svg>'
/** 行把手图标：两行点，暗示上下拖 */
const GRIP_H =
  '<svg viewBox="0 0 16 10" width="16" height="10" aria-hidden="true">' +
  '<circle cx="4" cy="3.5" r="1.2" /><circle cx="8" cy="3.5" r="1.2" /><circle cx="12" cy="3.5" r="1.2" />' +
  '<circle cx="4" cy="6.5" r="1.2" /><circle cx="8" cy="6.5" r="1.2" /><circle cx="12" cy="6.5" r="1.2" />' +
  '</svg>'

let colHandleLayer: HTMLDivElement | null = null
let colHandleBtn: HTMLButtonElement | null = null
let colHandleTable: HTMLTableElement | null = null

let rowHandleLayer: HTMLDivElement | null = null
let rowHandleBtn: HTMLButtonElement | null = null
let rowHandleTable: HTMLTableElement | null = null
let rowHandleIndex = -1
let rowHandleMovable = true

/** 列设置浮层状态（表头左侧按钮点击展开：展示所有列名与拖拽手柄） */
const colSettingsOpen = ref(false)
const colSettingsPop = ref<HTMLDivElement | null>(null)
const colSettingsPos = ref({ left: 0, top: 0 })
const colSettingsItems = ref<Array<{ index: number; label: string; movable: boolean }>>([])
const colSettingsDrag = ref<{ from: number; over: number; dy: number; itemH: number } | null>(null)
let colSettingsTable: HTMLTableElement | null = null

function readTableColItems(table: HTMLTableElement): Array<{ index: number; label: string; movable: boolean }> {
  const header = table.rows[0]
  if (!header) return []
  // 每个表头格的网格列与可交换性（与左右邻列任一交换铺排合法即可拖；
  // 解析失败按可拖处理，movePmColumn 内部仍会拦）
  const grid = headerGridCols(table)
  const items: Array<{ index: number; label: string; movable: boolean }> = []
  for (let i = 0; i < header.cells.length; i++) {
    const raw = (header.cells[i].textContent ?? '').replace(/s+/g, ' ').trim()
    const g = grid ? grid.lefts[i] : null
    const movable =
      !grid || g == null
        ? true
        : (g > 0 && pmColSwapOk(grid.map, g - 1)) || (g + 1 < grid.map.width && pmColSwapOk(grid.map, g))
    items.push({
      index: i,
      label: raw || t('table.colEmpty', { n: i + 1 }),
      movable
    })
  }
  return items
}

/** 表头各格的网格列与该表 TableMap（解析失败返回 null） */
function headerGridCols(table: HTMLTableElement): { map: TableMap; lefts: number[] } | null {
  const view = getView()
  const header = table.rows[0]
  if (!view || !header?.cells.length) return null
  try {
    const $c = view.state.doc.resolve(view.posAtDOM(header.cells[0], 0))
    let tablePos = -1
    for (let d = $c.depth; d > 0; d--) {
      if ($c.node(d).type.name === 'table') {
        tablePos = $c.before(d)
        break
      }
    }
    if (tablePos < 0) return null
    const node = view.state.doc.nodeAt(tablePos)
    if (!node) return null
    const map = TableMap.get(node)
    const lefts: number[] = []
    for (let i = 0; i < header.cells.length; i++) {
      const $cc = view.state.doc.resolve(view.posAtDOM(header.cells[i], 0))
      for (let dd = $cc.depth; dd > 0; dd--) {
        const role = $cc.node(dd).type.spec.tableRole
        if (role === 'cell' || role === 'header_cell') {
          lefts.push(map.findCell($cc.before(dd) - tablePos - 1).left)
          break
        }
      }
    }
    if (lefts.length !== header.cells.length) return null
    return { map, lefts }
  } catch {
    return null
  }
}

function colSettingsItemStyle(idx: number): Record<string, string> {
  const drag = colSettingsDrag.value
  if (!drag) return {}
  if (idx === drag.from) {
    return {
      transform: `translate3d(0, ${Math.round(drag.dy)}px, 0)`,
      zIndex: '2'
    }
  }
  if (drag.from < drag.over && idx > drag.from && idx <= drag.over) {
    return { transform: `translate3d(0, ${-drag.itemH}px, 0)` }
  }
  if (drag.from > drag.over && idx >= drag.over && idx < drag.from) {
    return { transform: `translate3d(0, ${drag.itemH}px, 0)` }
  }
  return { transform: 'translate3d(0, 0, 0)' }
}

function closeColSettings(): void {
  if (!colSettingsOpen.value) return
  colSettingsOpen.value = false
  colSettingsDrag.value = null
  colSettingsTable = null
  document.body.classList.remove('inkbox-col-settings-dragging')
  colHandleBtn?.classList.remove('is-active')
}

function toggleColSettings(table: HTMLTableElement, anchorBtn: HTMLButtonElement): void {
  if (colSettingsOpen.value && colSettingsTable === table) {
    closeColSettings()
    return
  }
  const items = readTableColItems(table)
  if (!items.length) return
  // 合并格不再整表禁开列设置：拖拽重排由 movePmColumn 按交换边界判定，
  // 跨界处拖拽自然停住（不产生错位）
  colSettingsTable = table
  colSettingsItems.value = items
  colSettingsDrag.value = null
  const r = anchorBtn.getBoundingClientRect()
  const estW = 216
  const estH = Math.min(320, 40 + items.length * 32)
  const left = Math.max(8, Math.min(r.left, window.innerWidth - estW - 8))
  const top =
    r.bottom + 6 + estH <= window.innerHeight - 8
      ? r.bottom + 6
      : Math.max(8, r.top - estH - 6)
  colSettingsPos.value = { left: Math.round(left), top: Math.round(top) }
  colSettingsOpen.value = true
  colHandleBtn?.classList.add('is-active')
  cancelHandleHide()
}

function onColSettingsItemMouseDown(fromIdx: number, e: MouseEvent): void {
  if (colSettingsItems.value[fromIdx]?.movable === false) return // 不可交换列：置灰即无操作
  if (e.button !== 0) return
  e.preventDefault()
  e.stopPropagation()
  const table = colSettingsTable
  const view = getView()
  if (!table || !table.isConnected || !view) return
  if (colSettingsItems.value.length <= 1) return
  const startY = e.clientY
  const itemH = 32
  const count = colSettingsItems.value.length
  const minDy = -fromIdx * itemH
  const maxDy = (count - 1 - fromIdx) * itemH
  let active = false

  const onMove = (ev: MouseEvent): void => {
    const rawDy = ev.clientY - startY
    if (!active) {
      if (Math.abs(rawDy) < 3) return
      active = true
      document.body.classList.add('inkbox-col-settings-dragging')
    }
    const dy = Math.max(minDy, Math.min(maxDy, rawDy))
    const deltaSlots = Math.round(dy / itemH)
    const overIdx = Math.max(0, Math.min(count - 1, fromIdx + deltaSlots))
    colSettingsDrag.value = { from: fromIdx, over: overIdx, dy, itemH }
  }

  const onUp = (): void => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    document.body.classList.remove('inkbox-col-settings-dragging')
    const drag = colSettingsDrag.value
    colSettingsDrag.value = null
    if (!active || !drag || drag.from === drag.over) return
    if (!table.isConnected) {
      closeColSettings()
      return
    }
    const header = table.rows[0]
    if (!header || !header.cells[drag.from]) return
    let tablePos = -1
    try {
      const $cell = view.state.doc.resolve(view.posAtDOM(header.cells[drag.from], 0))
      for (let d = $cell.depth; d > 0; d--) {
        if ($cell.node(d).type.name === 'table') {
          tablePos = $cell.before(d)
          break
        }
      }
    } catch {
      /* DOM 与文档失配 */
    }
    if (tablePos < 0) return
    movePmColumn(view, tablePos, drag.from, drag.over, { recordHistory: true, scroll: false })
    window.requestAnimationFrame(() => {
      if (colSettingsOpen.value && colSettingsTable?.isConnected) {
        colSettingsItems.value = readTableColItems(colSettingsTable)
      }
    })
  }

  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

function onDocMousedownColSettings(e: MouseEvent): void {
  if (!colSettingsOpen.value) return
  const target = e.target as Node | null
  if (target && (colSettingsPop.value?.contains(target) || colHandleLayer?.contains(target))) return
  closeColSettings()
}

function onWinKeydownColSettings(e: KeyboardEvent): void {
  if (e.key === 'Escape' && colSettingsOpen.value) closeColSettings()
}

function buildHandleLayer(cls: string, btnCls: string, icon: string, title: string): [HTMLDivElement, HTMLButtonElement] {
  const layer = document.createElement('div')
  layer.className = `luci-tbl-layer ${cls}`
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = `luci-tbl-handle ${btnCls}`
  btn.title = title
  btn.innerHTML = icon
  layer.appendChild(btn)
  // 指针进入把手：撤销「离开表格就收起」的待收定时器，否则刚移到手上就消失
  layer.addEventListener('mouseenter', cancelHandleHide)
  // 从把手回到编辑器时保留（位置由宿主 mousemove 接着维护），其余情况延迟收起
  layer.addEventListener('mouseleave', (e) => {
    if (colSettingsOpen.value && cls.includes('col')) return
    const rt = e.relatedTarget as Node | null
    if (rt && host.value?.contains(rt)) return
    scheduleHideTableHandles()
  })
  btn.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    cancelHandleHide()
    const view = getView()
    if (cls.includes('col') && colHandleTable) {
      toggleColSettings(colHandleTable, btn)
    } else if (rowHandleTable && rowHandleIndex >= 1) {
      if (!rowHandleMovable) return // 合并覆盖行等不可拖：把手置灰即无操作
      const table = rowHandleTable
      const row = rowHandleIndex
      hideTableHandles()
      if (view) startRowDrag(view, table, row, e.clientY)
    }
  })
  document.body.appendChild(layer)
  return [layer, btn]
}

function hideColHandle(force = false): void {
  if (colSettingsOpen.value && !force) return
  colHandleTable = null
  if (colHandleLayer) colHandleLayer.style.display = 'none'
}

function hideRowHandle(): void {
  rowHandleTable = null
  rowHandleIndex = -1
  if (rowHandleLayer) rowHandleLayer.style.display = 'none'
}

function hideTableHandles(): void {
  hideColHandle()
  hideRowHandle()
}

/* 把手与表头之间有几像素空隙，指针从表格移向把手时必然先「离开单元格」。
 * 立即收起会让把手在指尖前消失（用户反馈「太难选中」），改为延迟收起 +
 * 指针进入把手即取消；拖拽进行中一律不显示把手。 */
let handleHideTimer = 0
let tblDragging = false

function cancelHandleHide(): void {
  if (!handleHideTimer) return
  window.clearTimeout(handleHideTimer)
  handleHideTimer = 0
}

function scheduleHideTableHandles(): void {
  if (handleHideTimer) return
  handleHideTimer = window.setTimeout(() => {
    handleHideTimer = 0
    hideTableHandles()
  }, 350)
}

/** 指针离开编辑器：移向把手时保留，否则延迟收起（顺手收起列边界反馈） */
function onHostLeaveForHandles(e: MouseEvent): void {
  hideColBoundaryFeedback()
  const rt = e.relatedTarget as Node | null
  if (rt && (colHandleLayer?.contains(rt) || rowHandleLayer?.contains(rt))) {
    cancelHandleHide()
    return
  }
  scheduleHideTableHandles()
}

/** 滚动：表格跟着位移，把手、列设置面板与边界高亮线立即收起避免残影 */
function onHostScrollTables(): void {
  closeColSettings()
  hideTableHandles()
  hideColBoundaryFeedback()
}

/** 在表头行左侧显示「列设置」按钮（与数据行把手垂直对齐，避免与表头上方工具条重叠） */
function showColHandle(table: HTMLTableElement): void {
  const header = table.rows[0]
  if (!header) {
    hideColHandle()
    return
  }
  const r = header.getBoundingClientRect()
  const tableRect = table.getBoundingClientRect()
  const hostRect = host.value?.getBoundingClientRect()
  if (hostRect && (r.bottom <= hostRect.top + 2 || r.top >= hostRect.bottom - 2)) {
    hideColHandle()
    return
  }
  if (!colHandleLayer || !colHandleBtn) {
    const [layer, btn] = buildHandleLayer('luci-col-handles', 'luci-col-handle', COL_SETTINGS_ICON, t('table.colSettings'))
    colHandleLayer = layer
    colHandleBtn = btn
  }
  colHandleTable = table
  colHandleLayer.style.display = ''
  const left = tableRect.left - TBL_HANDLE_W - 6
  colHandleBtn.style.left = `${Math.round(hostRect ? Math.max(hostRect.left + 2, left) : left)}px`
  colHandleBtn.style.top = `${Math.round(r.top + r.height / 2 - TBL_HANDLE_H / 2)}px`
}

/** 只在「当前行」左侧显示行把手（表头行 0 不给：表头不可移动） */
function showRowHandle(table: HTMLTableElement, index: number): void {
  const row = table.rows[index]
  if (!row || index < 1) {
    hideRowHandle()
    return
  }
  const r = row.getBoundingClientRect()
  const tableRect = table.getBoundingClientRect()
  const hostRect = host.value?.getBoundingClientRect()
  if (hostRect && (r.bottom <= hostRect.top + 2 || r.top >= hostRect.bottom - 2)) {
    hideRowHandle()
    return
  }
  if (!rowHandleLayer || !rowHandleBtn) {
    const [layer, btn] = buildHandleLayer('luci-row-handles', 'luci-row-handle', GRIP_H, t('table.dragRow'))
    rowHandleLayer = layer
    rowHandleBtn = btn
  }
  rowHandleTable = table
  rowHandleIndex = index
  rowHandleLayer.style.display = ''
  rowHandleBtn.dataset.row = String(index)
  // 可拖性：与上/下相邻行任一交换铺排合法即可拖；都不合法（合并覆盖行等）
  // 把手置灰占位，按下不启动拖拽
  rowHandleMovable = rowHandleMovableAt(getView(), table, index)
  rowHandleBtn.classList.toggle('is-disabled', !rowHandleMovable)
  // 贴表格左侧，空间不足时钳在编辑区内侧（不越出内容区）
  const left = tableRect.left - TBL_HANDLE_W - 6
  rowHandleBtn.style.left = `${Math.round(hostRect ? Math.max(hostRect.left + 2, left) : left)}px`
  rowHandleBtn.style.top = `${Math.round(r.top + r.height / 2 - TBL_HANDLE_H / 2)}px`
}

/** 当前行能否移动（与上/下相邻行任一交换铺排合法）；表头行恒不可拖 */
function rowHandleMovableAt(view: ReturnType<typeof getView>, table: HTMLTableElement, index: number): boolean {
  if (!view || index < 1) return false
  try {
    const $cell = view.state.doc.resolve(view.posAtDOM(table.rows[index].cells[0] ?? table.rows[index], 0))
    for (let d = $cell.depth; d > 0; d--) {
      if ($cell.node(d).type.name === 'table') {
        const tp = $cell.before(d)
        const node = view.state.doc.nodeAt(tp)
        if (!node) return true
        const map = TableMap.get(node)
        return pmRowMoveTarget(map, index, -1, 1) != null || pmRowMoveTarget(map, index, 1, 1) != null
      }
    }
  } catch {
    /* DOM 与文档失配：按可拖处理（movePmRow 内部仍会拦） */
    return true
  }
  return true
}

/** 宿主 mousemove：按当前悬浮单元格刷新列/行把手（各只保留一个） */
function syncTableHandles(target: HTMLElement | null): void {
  // 拖拽过程中不显示把手（指针扫过单元格会不断触发本函数）
  if (tblDragging) {
    hideTableHandles()
    return
  }
  const table = target?.closest?.('table')
  const cell = target?.closest?.('td, th')
  if (!(table instanceof HTMLTableElement) || !(cell instanceof HTMLTableCellElement)) {
    // 延迟收起：指针走向把手时要路过表格外的一小段空白
    scheduleHideTableHandles()
    return
  }
  cancelHandleHide()
  showColHandle(table)
  const rowEl = cell.parentElement
  showRowHandle(table, rowEl instanceof HTMLTableRowElement ? rowEl.rowIndex : -1)
}

/** 表头列边界 hover：光标变 col-resize + 分割线高亮（el-table 手感）；rAF 节流避免每次移动查布局 */
let cursorRaf = 0
function onHostMouseMoveTableCursor(e: MouseEvent): void {
  const x = e.clientX
  const target = e.target as HTMLElement | null
  const table = target?.closest?.('table')
  // 把手同步：不挂 rAF——窗口被遮挡/后台时 rAF 会暂停，把手就永远不出现
  syncTableHandles(target)
  // 列宽拖拽期间由拖拽逻辑自己维护高亮线，悬浮反馈让位
  if (isColResizing()) return
  if (!(table instanceof HTMLTableElement)) {
    hideColBoundaryFeedback()
    return
  }
  if (cursorRaf) return
  cursorRaf = window.requestAnimationFrame(() => {
    cursorRaf = 0
    if (isColResizing()) return
    const hit = hitColumnBoundaryAt(table, x)
    if (!hit) {
      hideColBoundaryFeedback()
      return
    }
    const hostRect = host.value?.getBoundingClientRect()
    showColBoundaryFeedback(table, hit.edgeX, hostRect ? { top: hostRect.top, bottom: hostRect.bottom } : null)
  })
}

/** 右键「自适应宽度」：清记忆并刷新装饰器（标签 + 表格序号 + 表头定位） */
function resetWysiwygTableWidths(): void {
  const view = getView()
  if (!view) return
  const $h = view.state.selection.$head
  for (let d = $h.depth; d > 0; d--) {
    if ($h.node(d).type.name !== 'table') continue
    const tablePos = $h.before(d)
    const firstRow = $h.node(d).firstChild
    const parts: string[] = []
    firstRow?.forEach((cell) => parts.push(cell.textContent.trim()))
    let idx = -1
    let found = -1
    view.state.doc.descendants((node, pos) => {
      if (node.type.name !== 'table') return true
      idx++
      if (pos === tablePos) found = idx
      return false
    })
    if (found >= 0) clearColWidths(tableKey(tabId ?? 'x', found, parts.join('\u0001')))
    break
  }
  refreshTableWidths(view)
}
// 图片/表格点击 → 元素工具条(浮层数据源)
const elToolbar = ref<ElToolbarState | null>(null)
const elToolbarPlugin = $prose(() =>
  createElementToolbar((state) => {
    elToolbar.value = state
  })
)
  // 代码块 chrome：语言标签栏 + 复制按钮（每块上方 widget 栏）
// 即显分割线 nodeView（wrap 点击热区 + 主题线保留）
const hrNodeView = hrView
// 即显表格 nodeView（横向滚动外壳，宽表格不再顶破内容列）
const tableNodeView = wrappedTableView
  const codeblockChromePlugin = $prose(() => createCodeblockChromePlugin())
  const leafDeletePlugin = $prose(() => createLeafDeletePlugin())
  const spellcheckPlugin = $prose(() => createSpellcheckPlugin())
  // 代码块语法高亮（hljs，与预览同一语言注册表与配色令牌）
  const codeHighlightPlugin = $prose(() => createCodeHighlightPlugin())
// Esc 跳出引用块（列表 Tab/Shift+Tab 在视图级 handleKeys，优先级更高）
const quoteEscapePlugin = $prose(() => createQuoteEscapePlugin())
// 任务列表点击切换复选框（milkdown 无内置交互）
const taskTogglePlugin = $prose(() => createTaskTogglePlugin())
// 专注/打字机（F8/F9 与状态栏按钮，开关经 watch 派发空事务驱动重算）
const wysiwygFocusPlugin = $prose(() => createWysiwygFocusPlugin())
const wysiwygTypewriterPlugin = $prose(() => createWysiwygTypewriterPlugin())
// 链接交互：普通点击落光标、Ctrl/Cmd+点击系统浏览器打开（阻断 Electron 页内导航）
const linkClickPlugin = $prose(() => createLinkClickPlugin())
// 链接源码：光标进入链接时就地展开 [文字](地址)（Typora 行内编辑）
const linkSourcePlugin = $prose(() => createLinkSourcePlugin())

/* ---------- 元素工具条:图片/表格操作 ---------- */

function withView(fn: (view: EditorView) => void): void {
  if (!editor) return
  editor.action((ctx) => fn(ctx.get(editorViewCtx)))
}

/* ---------- 即显滚动 → 大纲高亮跟随 ----------
   host 是即显的滚动容器（jumpLine 跳转同款参照系）。视口顶所在的标题
   （PM 位置序）映射回源码大纲行写入 ui.viewLine
   （第 N 个标题 = parseOutline 第 N 项，与 jumpLine 跳转同约定） */
let wysiwygScrollRaf = 0
function onWysiwygFollow(): void {
  if (!editor || wysiwygScrollRaf) return
  wysiwygScrollRaf = window.requestAnimationFrame(() => {
    wysiwygScrollRaf = 0
    // 跳转动画期间不抢 viewLine（jumpTo 已即时高亮目标，动画逐段上报会拽回旧章节）
    if (Date.now() < ui.viewLineLockUntil) return
    if (!editor) return
    const hostEl = host.value
    if (!hostEl) return
    withView((view) => {
      const rect = hostEl.getBoundingClientRect()
      // 自定义主题按 Typora 惯例给内容根加 max-width + auto 边距（可达数百 px），
      // host 左缘 +24 的固定采样点会落在内容区外的空边上（posAtCoords 返回 null，
      // 跟随静默失效）——采样点先钳进 PM 内容盒再解析
      const box = view.dom.getBoundingClientRect()
      const x = Math.min(Math.max(rect.left + 24, box.left + 4), box.right - 4)
      const y = Math.min(Math.max(rect.top + 8, box.top + 4), box.bottom - 4)
      const coords = view.posAtCoords({ left: x, top: y })
      if (!coords) return
      const headings: number[] = []
      view.state.doc.descendants((n, pos) => {
        if (n.type.name === 'heading') {
          headings.push(pos)
          return false
        }
        return true
      })
      if (headings.length === 0) return
      const outline = parseOutline(docs.active?.content ?? '')
      let idx = -1
      for (let k = 0; k < headings.length; k++) {
        if (headings[k] <= coords.pos) idx = k
        else break
      }
      // 视口顶落在首个标题之前（文档开头的横幅/引言区）：高亮清空，
      // 置到首标题前一行的判定带外，不能卡在上一节
      if (idx < 0) {
        ui.viewLine = Math.max(1, (outline[0]?.line ?? 1) - 1)
        return
      }
      if (outline[idx]) ui.viewLine = outline[idx].line
    })
  })
}

/** 选中图片的展示地址（工具条地址行;luci-img:// 已解回用户写的路径）。
 *  嵌入图（data:）是几 MB 的 base64：地址行显示友好文案，不回传巨串 */
const elImgSrcFull = computed(() => {
  const tb = elToolbar.value
  if (!tb || tb.kind !== 'image') return ''
  let raw = ''
  withView((view) => {
    raw = String(view.state.doc.nodeAt(tb.pos)?.attrs.src ?? '')
  })
  if (raw.startsWith('data:')) return t('img.embeddedSrc')
  return luciToDisplaySrc(raw, docDirOf())
})

async function copyImgSrc(): Promise<void> {
  const tb = elToolbar.value
  let raw = ''
  withView((view) => {
    raw = String(view.state.doc.nodeAt(tb?.pos ?? 0)?.attrs.src ?? '')
  })
  if (raw.startsWith('data:')) {
    ui.showToast(t('img.embeddedNoLink'))
    return
  }
  const text = elImgSrcFull.value
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // 剪贴板 API 被拒（失焦等）→ execCommand 兜底
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.cssText = 'position:fixed;opacity:0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
  ui.showToast(t('img.srcCopied'))
}

/* ---------- 图片放大查看（工具条按钮）：复用全局 ImageViewer（与预览模式点图同款，
 * 滚轮锚点缩放/拖拽平移/双击复位/Esc 关闭）。src 用节点原始属性
 * （luci-img://、data:、https 都能直接喂 img） */
function elImageZoom(): void {
  const tb = elToolbar.value
  let src = ''
  withView((view) => {
    src = String(view.state.doc.nodeAt(tb?.pos ?? 0)?.attrs.src ?? '')
  })
  if (!src) return
  ui.viewerImage = src
}

/* ---------- 图片悬浮地址提示：贴图片下缘内侧,不遮挡正文 ---------- */

const imgTip = ref<{ x: number; y: number; w: number; text: string } | null>(null)

/** TSV 粘贴建表/填格（6.4a）：剪贴板带制表符（多列）或 HTML 表格载荷（单列/单格）
 *  即视为表格数据——表格内从落点格起填充、表格外自动建表。代码块内不接管（原样文本） */
function onHostPasteTsv(e: ClipboardEvent): void {
  const view = getView()
  if (!view || !e.clipboardData) return
  const el = e.target as HTMLElement | null
  if (!el || !view.dom.contains(el)) return
  if (inCodeBlock(view.state)) return
  const text = e.clipboardData.getData('text/plain')
  const html = e.clipboardData.getData('text/html')
  if (!isTableClipboard(text, html)) return
  if (pmPasteTsv(view, text, html)) {
    e.preventDefault()
    e.stopPropagation()
  }
}

/** 纯文本 Markdown 粘贴（P4）：剪贴板是多行 Markdown（围栏/标题/列表/引用/
 *  表格/强调/链接等结构语法）时按 Markdown 解析成节点插入，与 Typora 一致。
 *  普通纯文本、代码块内、单行文本不接管，仍走默认粘贴（逐字/纯文本段落）。 */
const MD_PASTE_PAT = /^\s*(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~|\|.*\|)|\*\*[^*\n]+\*\*|__[^_\n]+__|!\[[^\]]*\]\([^)]+\)|\[[^\]\n]+\]\([^)]+\)/m

/** 多行 Markdown → 文档片段插入（DOM paste 与右键「粘贴」共用）。
 *  返回 true 表示已按 Markdown 解析并插入。 */
function pasteMarkdownStructured(view: EditorView, text: string): boolean {
  if (!text || text.includes('\t')) return false
  if (!text.includes('\n') || !MD_PASTE_PAT.test(text)) return false
  if (inCodeBlock(view.state)) return false
  // 表格单元格只能放行内内容。剪贴板本身是表格时，用户要的是「粘出这张表」——
  // 插到当前表格之后（正文级）；其余多行文本仍按纯文本插进单元格（换行折成空格），
  // 否则默认粘贴会再按 Markdown 解析，把整表拆成多列。
  if (inTable(view.state)) {
    if (!(view.state.selection instanceof TextSelection)) return false
    let slice: Slice | null = null
    editor?.action((ctx) => {
      try {
        const doc = ctx.get(parserCtx)(text)
        slice = new Slice(doc.content, 0, 0)
      } catch {
        slice = null
      }
    })
    const parsed = slice as Slice | null
    if (parsed) {
      let hasTable = false
      parsed.content.descendants((n) => {
        if (n.type.name === 'table') hasTable = true
        return !hasTable
      })
      if (hasTable) {
        const { $from } = view.state.selection
        let depth = -1
        for (let d = $from.depth; d > 0; d--) {
          if ($from.node(d).type.name === 'table') {
            depth = d
            break
          }
        }
        if (depth > 0) {
          const after = $from.after(depth)
          // 注意用 replace 而不是 insert：insert 只接受 Node/Fragment，传 Slice 会
          // 抛 RangeError（Can not convert … to a Fragment），事件回落到默认粘贴会拆表
          view.dispatch(view.state.tr.replace(after, after, parsed).scrollIntoView())
          return true
        }
      }
    }
    const { from, to } = view.state.selection
    view.dispatch(view.state.tr.insertText(text.replace(/\r?\n/g, ' '), from, to))
    return true
  }
  let ok = false
  editor?.action((ctx) => {
    try {
      const parser = ctx.get(parserCtx)
      const doc = parser(text)
      // 整段文档内容作为片段插入（replaceSelection 保留前后文）
      view.dispatch(view.state.tr.replaceSelection(new Slice(doc.content, 0, 0)).scrollIntoView())
      ok = true
    } catch {
      ok = false
    }
  })
  return ok
}

/** 右键「粘贴」的智能路径：与 Ctrl+V 同一套规则（TSV 建表 / Markdown 结构）。
 *  返回 false 时调用方退回纯文本插入。 */
function pasteSmartText(view: EditorView, text: string, html?: string): boolean {
  if (!text || inCodeBlock(view.state)) return false
  if (isTableClipboard(text, html)) return pmPasteTsv(view, text, html)
  return pasteMarkdownStructured(view, text)
}

function onHostPasteMarkdown(e: ClipboardEvent): void {
  const view = getView()
  if (!view || !e.clipboardData) return
  const el = e.target as HTMLElement | null
  if (!el || !view.dom.contains(el)) return
  if (e.clipboardData.getData('text/html')) return // 富文本来源（浏览器复制）交给默认/TSV 逻辑
  const text = e.clipboardData.getData('text/plain')
  if (!text || text.includes('\t')) return // TSV 由表格粘贴逻辑接管
  if (pasteMarkdownStructured(view, text)) {
    e.preventDefault()
    e.stopPropagation()
  }
}

/** 单元格多选复制：写 TSV（逐格）+ HTML 表格。粘贴时按区域从落点格填充
 *  （WPS/Excel 语义）；单元格内的文字选区不接管，仍按普通文本复制。 */
function onHostCopy(e: ClipboardEvent): void {
  const view = getView()
  if (!view || !e.clipboardData) return
  const data = cellSelectionClipboard(view.state)
  if (!data) return
  e.clipboardData.setData('text/plain', data.tsv)
  e.clipboardData.setData('text/html', data.html)
  e.preventDefault()
  e.stopPropagation()
}

function onHostOver(e: MouseEvent): void {
  const target = e.target
  if (!(target instanceof HTMLImageElement) || !target.closest('.luci-prose')) return
  if (elToolbar.value) return // 图片已选中时工具条上有完整地址,不重复提示
  const text = luciToDisplaySrc(target.getAttribute('src') ?? '', docDirOf())
  if (!text) return // 上传占位图（data:）不提示
  const h = host.value
  if (!h) return
  const ir = target.getBoundingClientRect()
  const hr = h.getBoundingClientRect()
  imgTip.value = {
    x: ir.left - hr.left + h.scrollLeft,
    y: ir.top - hr.top + h.scrollTop + ir.height,
    w: ir.width,
    text
  }
}

function onHostOut(e: MouseEvent): void {
  if (!imgTip.value) return
  if (e.target === e.relatedTarget) return
  imgTip.value = null
}

const imgTipStyle = computed(() => {
  const t = imgTip.value
  if (!t) return {}
  return { left: `${t.x + 8}px`, top: `${t.y - 8}px`, maxWidth: `${Math.max(60, t.w - 16)}px` }
})

/* 图片被选中（工具条出现）时收起悬浮地址:工具条上有完整地址,提示就多余了 */
watch(elToolbar, (t) => {
  if (t) imgTip.value = null
})

/* ---------- 切签/切模式滚动恢复（共享浏览进度） ----------
 * 进度 = 垂直滚动比例（scrollTop / 可滚动高度），同一文档所有模式共享一份：
 * 模式互切保持同一位置，切签恢复该文档的进度。图片加载改变高度的窗口期，
 * onHostImgLoad 反复按进度重新落位钉住；用户滚轮即接管停用 */
let pendingFrac: number | null = null
let wysiwygAlignScheduled = false
let wysiwygAlignTimer: number | undefined

/** 按共享进度落位 */
function applyWysiwygProgress(): void {
  const hostEl = host.value
  if (!hostEl || pendingFrac === null) return
  hostEl.scrollTop = pendingFrac * Math.max(0, hostEl.scrollHeight - hostEl.clientHeight)
}

/** 图片加载：记录固有尺寸（供重进首帧占位）+ 批量按进度重新落位；
 *  最后一次加载 200ms 后再补一次（布局完全收敛后的终落位） */
/** 破图标记：加载失败的图片打上 img-broken（样式给占位框 + alt 文案可见）。
 *  error 不冒泡，捕获委托覆盖 PM 重绘出的新 img 元素 */
function onHostImgError(e: Event): void {
  const img = e.target as HTMLImageElement | null
  if (img && img.tagName === 'IMG') img.classList.add('img-broken')
}

function onHostImgLoad(e: Event): void {
  const img = e.target as HTMLImageElement | null
  if (img && img.tagName === 'IMG') img.classList.remove('img-broken')
  if (img && img.naturalWidth > 0 && img.naturalHeight > 0) {
    rememberImgSize(img.src, img.naturalWidth, img.naturalHeight)
  }
  if (wysiwygAlignScheduled) return
  wysiwygAlignScheduled = true
  requestAnimationFrame(() => {
    wysiwygAlignScheduled = false
    if (!host.value) return
    applyCachedImageSizes(host.value)
    applyWysiwygProgress()
    window.clearTimeout(wysiwygAlignTimer)
    wysiwygAlignTimer = window.setTimeout(applyWysiwygProgress, 200)
  })
}

/** 保存当前浏览进度（切签与切模式离开时共用） */
function saveWysiwygProgress(id: number | null): void {
  if (id === null || !host.value || host.value.offsetParent === null) return
  const hostEl = host.value
  saveViewProgress(id, hostEl.scrollTop / Math.max(1, hostEl.scrollHeight - hostEl.clientHeight))
  // 即显滚走后预览的旧内容锚过期（即显不写锚），清掉防后续按旧锚落位
  clearViewAnchor(id)
}

/** 恢复浏览进度（切签与重挂载共用）。多阶段补拍（nextTick/60ms/250ms）
 *  覆盖面板可见性与 PM 渲染的时序竞态；图片加载期间另有逐张重钉。
 *  新标签无记录时按 0 落位（host 是复用的滚动容器，scrollTop 会残留
 *  上一标签的位置——置 null 会让 apply 早退、永不归零） */
function restoreWysiwygScroll(): void {
  pendingFrac = loadView(tabId)?.frac ?? 0
  const apply = (): void => {
    if (!host.value) return
    applyCachedImageSizes(host.value)
    applyWysiwygProgress()
  }
  void nextTick(apply)
  window.setTimeout(apply, 60)
  window.setTimeout(apply, 250)
}

/** 图片:改 alt 修饰符(setNodeMarkup 单事务,可撤销) */
function elImageMods(next: ImageMods | ((cur: ImageMods) => ImageMods)): void {
  const t = elToolbar.value
  if (!t || t.kind !== 'image') return
  withView((view) => {
    const node = view.state.doc.nodeAt(t.pos)
    if (!node || node.type.name !== 'image') return
    const { mods, clean } = parseAltMods(String(node.attrs.alt ?? ''))
    const alt = buildAltMods(clean, typeof next === 'function' ? next(mods) : next)
    if (alt === String(node.attrs.alt)) return
    const tr = view.state.tr.setNodeMarkup(t.pos, undefined, { ...node.attrs, alt })
    // 操作后保持图片选中:setNodeMarkup 会把 NodeSelection 归一为 TextSelection,
    // 工具条会因失配而闪没,这里显式恢复
    tr.setSelection(NodeSelection.create(tr.doc, t.pos))
    view.dispatch(tr)
  })
}

/* ---------- 图片拖拽缩放（ROADMAP 2.4）----------
   手柄贴图片右下角；拖动期间直接改 img style 实时预览（等比：只改宽度），
   松手一次性提交 |WxH| 修饰符（宽=拖动宽度，高=按当前渲染比例），单事务可撤销 */
/** 拖拽中的实时矩形（手柄跟随；松手清空，回到工具条数据源） */
const resizeRect = ref<{ x: number; y: number; w: number; h: number } | null>(null)

const resizeHandleStyle = computed(() => {
  const r = resizeRect.value ?? (elToolbar.value?.kind === 'image' ? elToolbar.value.rect : null)
  if (!r) return {}
  return { left: `${r.x + r.w - 5}px`, top: `${r.y + r.h - 5}px` }
})

interface ResizeCtx {
  startX: number
  startW: number
  ratio: number
  imgEl: HTMLImageElement
  pos: number
  clean: string
  mods: ImageMods
}
let resizeCtx: ResizeCtx | null = null
let offTableWidths: (() => void) | null = null

function onImageResizeStart(e: MouseEvent): void {
  const t = elToolbar.value
  if (!t || t.kind !== 'image') return
  const view = getView()
  const node = view?.state.doc.nodeAt(t.pos)
  const imgEl = view?.nodeDOM(t.pos)
  if (!view || !node || !(imgEl instanceof HTMLImageElement)) return
  const rect = imgEl.getBoundingClientRect()
  if (rect.width < 1) return
  const { mods, clean } = parseAltMods(String(node.attrs.alt ?? ''))
  resizeCtx = {
    startX: e.clientX,
    startW: rect.width,
    ratio: rect.height / rect.width,
    imgEl,
    pos: t.pos,
    clean,
    mods,
  }
  resizeRect.value = { ...t.rect }
  window.addEventListener('mousemove', onImageResizeMove)
  window.addEventListener('mouseup', onImageResizeEnd)
}

function onImageResizeMove(e: MouseEvent): void {
  const ctx = resizeCtx
  if (!ctx) return
  const w = Math.min(4000, Math.max(24, Math.round(ctx.startW + (e.clientX - ctx.startX))))
  ctx.imgEl.style.width = `${w}px`
  ctx.imgEl.style.height = 'auto' // 等比：高度交给图片自身比例
  // 手柄跟随：拖动期间工具条数据不会更新（无事务），按图片当前视口矩形
  // 重算内容坐标——居中/右对齐图片放大时左缘会移动，不能沿用按下时的 x/y
  const hostEl = host.value
  if (hostEl) {
    const ir = ctx.imgEl.getBoundingClientRect()
    const hr = hostEl.getBoundingClientRect()
    resizeRect.value = {
      x: ir.left - hr.left + hostEl.scrollLeft,
      y: ir.top - hr.top + hostEl.scrollTop,
      w: ir.width,
      h: ir.height,
    }
  }
}

function onImageResizeEnd(): void {
  window.removeEventListener('mousemove', onImageResizeMove)
  window.removeEventListener('mouseup', onImageResizeEnd)
  const ctx = resizeCtx
  resizeCtx = null
  resizeRect.value = null
  if (!ctx) return
  const w = Math.round(parseFloat(ctx.imgEl.style.width) || 0)
  if (w < 24) return
  const h = Math.max(1, Math.round(w * ctx.ratio))
  const next: ImageMods = { ...ctx.mods, width: `${w}px`, height: `${h}px` }
  withView((view) => {
    const node = view.state.doc.nodeAt(ctx.pos)
    if (!node || node.type.name !== 'image') return
    const alt = buildAltMods(ctx.clean, next)
    if (alt === String(node.attrs.alt)) return
    const tr = view.state.tr.setNodeMarkup(ctx.pos, undefined, { ...node.attrs, alt })
    // 与工具条同款：保持图片选中，防工具条闪没
    tr.setSelection(NodeSelection.create(tr.doc, ctx.pos))
    view.dispatch(tr)
  })
}

function elImageDelete(): void {  const t = elToolbar.value
  if (!t || t.kind !== 'image') return
  withView((view) => {
    const node = view.state.doc.nodeAt(t.pos)
    if (!node) return
    view.dispatch(view.state.tr.delete(t.pos, t.pos + node.nodeSize))
  })
}

/* 表格:走 prosemirror-tables 原语 + 序号列单事务自动重排 */
function elTable(action: Parameters<Editor['action']>[0]): void {
  if (editor) editor.action(action)
}

/** 表格上方/下方插行 + 序号列自动重排（合在同一事务，一次 Ctrl+Z 完整撤销） */
function pmAddRowWithSerial(
  view: EditorView,
  before: boolean
): { ok: boolean; serialCols: ReturnType<typeof detectPmSerialColumns> } {
  const meta = findTableSelection(view)
  const table = meta ? view.state.doc.nodeAt(meta.pos) : null
  if (!meta || !table || table.type.name !== 'table') return { ok: false, serialCols: new Map() }
  if (before && meta.row === 0) return { ok: false, serialCols: new Map() }
  const serialCols = detectPmSerialColumns(table)
  const cmd = before ? addRowBefore : addRowAfter
  const ok = cmd(view.state, (tr) => {
    applyPmSerialRenumber(tr, meta.pos, serialCols)
    view.dispatch(tr.scrollIntoView())
  })
  return { ok, serialCols }
}

/** 合并格表的删列（网格感知，单事务）：不走选区矩形——selectCol 的列选区在
 *  「跨列格覆盖目标列」时矩形会扩到覆盖格起点（positionAt 返回覆盖锚格），
 *  deleteColumn 按矩形整块删就会连相邻列一起删（实测多删）。算法与
 *  prosemirror-tables removeColumn 一致：删除列上的格子若同时覆盖相邻列
 *  （colspan 跨越删除边界）只收缩 colspan，否则整格删除；rowspan 覆盖的行
 *  由 row += rowspan 跳过。从右往左逐列删避免位置漂移，一次 Ctrl+Z 完整撤销 */
function removeColSpanAttrs(attrs: Record<string, unknown>, pos: number): Record<string, unknown> {
  const colspan = Number(attrs.colspan ?? 1)
  const result: Record<string, unknown> = { ...attrs, colspan: colspan - 1 }
  const colwidth = attrs.colwidth as number[] | null | undefined
  if (Array.isArray(colwidth)) {
    const next = colwidth.slice()
    next.splice(pos, 1)
    result.colwidth = next.some((w) => w > 0) ? next : null
  }
  return result
}

function deletePmColsGrid(view: EditorView, tablePos: number, left: number, right: number): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table') return false
  const map = TableMap.get(table)
  if (right <= left || left < 0 || right > map.width || right - left >= map.width) return false
  const tableStart = tablePos + 1
  const tr = view.state.tr
  for (let c = right - 1; c >= left; c--) {
    const cur = tr.doc.nodeAt(tablePos)
    if (!cur || cur.type.name !== 'table') return false
    const curMap = TableMap.get(cur)
    const mapStart = tr.mapping.maps.length
    for (let row = 0; row < curMap.height; ) {
      const index = row * curMap.width + c
      const pos = curMap.map[index]
      const cell = cur.nodeAt(pos)
      if (!cell) {
        row++
        continue
      }
      const rowspan = Number(cell.attrs.rowspan ?? 1) || 1
      // 横向跨越删除边界（colspan 盖到相邻列）只收缩跨度，不删格
      const straddle =
        (c > 0 && curMap.map[index - 1] === pos) || (c < curMap.width - 1 && curMap.map[index + 1] === pos)
      if (straddle) {
        tr.setNodeMarkup(
          tr.mapping.slice(mapStart).map(tableStart + pos),
          null,
          removeColSpanAttrs(cell.attrs, c - curMap.colCount(pos))
        )
      } else {
        const start = tr.mapping.slice(mapStart).map(tableStart + pos)
        tr.delete(start, start + cell.nodeSize)
      }
      row += rowspan
    }
  }
  view.dispatch(tr.scrollIntoView())
  return true
}

/** 删除当前行 + 序号列自动重排（合在同一事务，一次 Ctrl+Z 完整撤销） */
function pmDeleteRowWithSerial(view: EditorView): boolean {
  const meta = findTableSelection(view)
  const table = meta ? view.state.doc.nodeAt(meta.pos) : null
  if (!meta || !table || table.type.name !== 'table' || !meta.canDeleteRow) return false
  const serialCols = detectPmSerialColumns(table)
  const ok = deleteRow(view.state, (tr) => {
    applyPmSerialRenumber(tr, meta.pos, serialCols)
    view.dispatch(tr.scrollIntoView())
  })
  if (ok) collapseTableSelection(view, meta.row, meta.col)
  return ok
}

function elTableAddRow(before: boolean): void {
  const view = getView()
  if (!view) return
  pmAddRowWithSerial(view, before)
}
function elTableAddCol(left: boolean): void {
  elTable(callCommand((left ? addColBeforeCommand : addColAfterCommand).key))
}
function elTableDeleteTable(): void {
  const t = elToolbar.value
  if (!t) return
  elTable(callCommand(selectTableCommand.key))
  elTable(callCommand(deleteSelectedCellsCommand.key))
}
/** 删除行/列后把残留的 CellSelection 折叠成光标：prosemirror-tables 会把旧
 *  选区按位置映射到新行/列上，表现为删除后另一行/列整块处于选中态 */
function collapseTableSelection(view: EditorView, row: number, col: number): void {
  const t = findTableSelection(view)
  if (!t) return
  const table = view.state.doc.nodeAt(t.pos)
  if (!table) return
  const r = Math.min(Math.max(0, row), table.childCount - 1)
  const rowNode = table.child(r)
  // col 按网格列解析（colspan 游标找覆盖格；被覆盖的行落到前一格）
  const c = Math.min(Math.max(0, col), Math.max(0, rowNode.childCount - 1))
  let rowOffset = 0
  let cellOffset = 0
  table.forEach((rNode, rOff, rIdx) => {
    if (rIdx !== r) return
    rowOffset = rOff
    let cursor = 0
    rNode.forEach((cell, cOff, cIdx) => {
      const span = Number(cell.attrs.colspan ?? 1) || 1
      if (cursor <= c && c < cursor + span) cellOffset = cOff
      if (cIdx === rowNode.childCount - 1 && cursor + span <= c) cellOffset = cOff
      cursor += span
    })
  })
  const $pos = view.state.doc.resolve(t.pos + 1 + rowOffset + 1 + cellOffset + 1)
  view.dispatch(view.state.tr.setSelection(TextSelection.near($pos)).scrollIntoView())
}
function elTableDeleteRow(): void {
  const view = getView()
  if (!view) return
  pmDeleteRowWithSerial(view)
}
function elTableDeleteCol(): void {
  const t = elToolbar.value
  const view = getView()
  if (!t || !view) return
  elTable(callCommand(selectColCommand.key, { index: t.col, pos: view.state.selection.from }))
  elTable(callCommand(deleteSelectedCellsCommand.key))
  collapseTableSelection(view, t.row, t.col)
}
function elTableRenumberCol(): void {
  const t = elToolbar.value
  const view = getView()
  if (!t || !view) return
  renumberPmColumn(view, t.pos, t.col)
}

/* 表格浮层工具条的单元格填充色弹层 */
const elCellBgOpen = ref(false)
const elCellBgPos = ref({ left: 0, top: 0 })
const elCellBgPop = ref<HTMLElement | null>(null)
const elCellBgActive = ref<string | null>(null)
let elCellBgSnap: number[] | null = null

watch(elToolbar, (st) => {
  if (!st || st.kind !== 'table') {
    if (!isCustomColorPicking()) elCellBgOpen.value = false
    return
  }
  const view = getView()
  elCellBgActive.value = view ? pmCurrentCellBg(view.state) : null
})

async function toggleElCellBgMenu(evt: MouseEvent): Promise<void> {
  if (elCellBgOpen.value) {
    elCellBgOpen.value = false
    return
  }
  const view = getView()
  elCellBgActive.value = view ? pmCurrentCellBg(view.state) : null
  const btn = evt.currentTarget as HTMLElement | null
  const r = btn?.getBoundingClientRect()
  const left = r ? r.left : evt.clientX
  let top = r ? r.bottom + 4 : evt.clientY
  elCellBgPos.value = { left, top }
  elCellBgOpen.value = true
  await nextTick()
  const pop = elCellBgPop.value
  if (!pop) return
  const pr = pop.getBoundingClientRect()
  const PAD = 8
  const finalLeft = Math.max(PAD, Math.min(left, window.innerWidth - pr.width - PAD))
  if (top + pr.height > window.innerHeight - PAD) {
    top = Math.max(PAD, (r ? r.top : top) - 4 - pr.height)
  }
  elCellBgPos.value = { left: finalLeft, top }
}

function onElCellBgCustomOpen(): void {
  const view = getView()
  elCellBgSnap = view ? snapshotPmCellPositions(view.state) : null
}

function onElCellBgSelect(color: string | null): void {
  const snap = elCellBgSnap
  elCellBgSnap = null
  elCellBgOpen.value = false
  const view = getView()
  if (!view) return
  setPmCellBg(view, color, snap)
  elCellBgActive.value = pmCurrentCellBg(view.state)
  view.focus()
}

function onDocMousedownElCellBg(e: MouseEvent): void {
  if (!elCellBgOpen.value || isCustomColorPicking()) return
  const target = e.target as HTMLElement | null
  if (target?.closest?.('.el-cell-bg-pop, .el-cell-bg-btn')) return
  elCellBgOpen.value = false
}

function onWinBlurElCellBg(): void {
  if (!isCustomColorPicking()) elCellBgOpen.value = false
}
/* gfm 的 setAlignCommand 在本 schema 下返回成功但属性不落盘，
   这里直接给整列逐格 setNodeMarkup（markdown 分隔行读表头 alignment） */
function setColumnAlign(
  view: EditorView,
  tablePos: number,
  col: number,
  value: 'left' | 'center' | 'right' | null
): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table') return false
  // 网格感知：凡矩形覆盖目标网格列的格子都设置对齐（合并格在其覆盖列上
  // 一并对齐）；子元素下标在合并行会错位，不能按 childIndex 取列
  const map = TableMap.get(table)
  const tableStart = tablePos + 1
  const tr = view.state.tr
  let changed = false
  const seen = new Set<number>()
  for (let i = 0; i < map.map.length; i++) {
    const pos = map.map[i]
    if (seen.has(pos)) continue
    seen.add(pos)
    const rect = map.findCell(pos)
    if (rect.left > col || rect.right - 1 < col) continue
    const cell = table.nodeAt(pos)
    if (!cell || cell.attrs.alignment === value) continue
    tr.setNodeMarkup(tableStart + pos, null, { ...cell.attrs, alignment: value })
    changed = true
  }
  if (!changed) return false
  view.dispatch(tr.scrollIntoView())
  return true
}
function elTableAlign(how: 'left' | 'center' | 'right' | 'none'): void {
  const t = elToolbar.value
  const view = getView()
  if (!t || !view) return
  setColumnAlign(view, t.pos, t.col, how === 'none' ? null : how)
}

/** 列移动（网格感知，计划+铺排双重校验）：
 *  ①pmColMovePlan 模拟 from→to 后每格的新列位并整表铺排校验（覆盖位随锚格
 *    移动、放置算法把行内其余格子补到正确列位；铺排不齐/挤偏即拒绝）；
 *  ②按计划把每行孩子按新列位排序后写回（单事务可撤销）。
 *  右键「左移/右移此列」、Alt+←/→、列设置拖拽与表头拖拽共用。 */
/** 列移动（网格感知，计划+铺排双重校验）：
 *  ①pmColMovePlan 模拟 from→to 后每格的新列位并整表铺排校验（覆盖位随锚格
 *    移动、放置算法把行内其余格子补到正确列位；铺排不齐/挤偏即拒绝）；
 *  ②按计划把每行孩子按新列位排序后写回（单事务可撤销）。
 *  右键「左移/右移此列」、Alt+←/→、列设置拖拽与表头拖拽共用。 */
function movePmColumn(
  view: EditorView,
  tablePos: number,
  from: number,
  to: number,
  opts: { scroll?: boolean; recordHistory?: boolean } = {}
): boolean {
  const { scroll = true, recordHistory = true } = opts
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table') return false
  const map = TableMap.get(table)
  const plan = pmColMovePlan(map, from, to)
  if (!plan.ok) return false
  const tr = view.state.tr
  // 注意 table.forEach 第二参是累计内容偏移、第三参才是行号：plan 按行号索引
  table.forEach((row, rowOffset, rowIndex) => {
    const newCols = plan.newCols[rowIndex]
    if (!newCols || newCols.length !== row.childCount) return
    const pairs: Array<{ newCol: number; node: PMNode }> = []
    row.forEach((cell) => {
      pairs.push({ newCol: newCols[pairs.length], node: cell })
    })
    const reordered = [...pairs].sort((x, y) => x.newCol - y.newCol).map((x) => x.node)
    const changed = reordered.some((n, i) => n !== row.child(i))
    if (!changed) return
    const rowPos = tablePos + 1 + rowOffset
    tr.replaceWith(rowPos, rowPos + row.nodeSize, row.copy(Fragment.fromArray(reordered)))
  })
  if (!recordHistory) tr.setMeta('addToHistory', false)
  view.dispatch(scroll ? tr.scrollIntoView() : tr)
  return true
}

function deletePmRows(view: EditorView, tablePos: number, top: number, bottom: number): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table') return false
  const first = Math.max(top, 1)
  const last = Math.min(bottom, table.childCount)
  if (first >= last || last - first >= table.childCount - 1) return false
  const serialCols = detectPmSerialColumns(table)
  let from = tablePos + 1
  for (let i = 0; i < first; i++) from += table.child(i).nodeSize
  let to = from
  for (let i = first; i < last; i++) to += table.child(i).nodeSize
  const tr = view.state.tr.delete(from, to)
  applyPmSerialRenumber(tr, tablePos, serialCols)
  view.dispatch(tr.scrollIntoView())
  selectPmTableCell(view, tablePos, Math.min(first, table.childCount - (last - first) - 1), 0)
  return true
}

/** 批量删列（多选矩形覆盖的列）：至少留一列；从末行往前删，前面的位置不受影响 */
function deletePmCols(
  view: EditorView,
  tablePos: number,
  top: number,
  left: number,
  right: number
): boolean {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table' || table.childCount < 1) return false
  const colCount = table.child(0).childCount
  const end = Math.min(right, colCount)
  if (left >= end || end - left >= colCount) return false
  const tr = view.state.tr
  const rowStarts: number[] = []
  table.forEach((_row, rowOffset) => rowStarts.push(tablePos + 1 + rowOffset + 1))
  for (let r = table.childCount - 1; r >= 0; r--) {
    const row = table.child(r)
    let from = rowStarts[r]
    for (let c = 0; c < left && c < row.childCount; c++) from += row.child(c).nodeSize
    let to = from
    for (let c = left; c < end && c < row.childCount; c++) to += row.child(c).nodeSize
    if (to > from) tr.delete(from, to)
  }
  view.dispatch(tr.scrollIntoView())
  selectPmTableCell(view, tablePos, top, Math.min(left, colCount - (end - left) - 1))
  return true
}

/** 整行交换（行 0 是表头行，from/to 必须 ≥1；从远端往近端替换防位置漂移）。
 *  Typora「上移/下移该行」同语义，Alt+↑/↓ 与右键菜单共用 */
function movePmRow(
  view: EditorView,
  tablePos: number,
  from: number,
  to: number,
  opts: { scroll?: boolean; recordHistory?: boolean } = {}
): boolean {
  const { scroll = true, recordHistory = true } = opts
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || table.type.name !== 'table') return false
  if (from < 1 || to < 1 || from === to || from >= table.childCount || to >= table.childCount) {
    return false
  }
  // 行移动按交换铺排感知放行（pmRowMoveOk）：合并格不波及移动行就放行，
  // 覆盖错位才拒绝；支持跨过合并块的非相邻移动（拖拽/Alt+方向/右键菜单
  // 共用本函数，一处判定全覆盖）
  if (!pmRowMoveOk(TableMap.get(table), from, to)) return false
  const serialCols = detectPmSerialColumns(table)
  const rows: PMNode[] = []
  table.forEach((row) => rows.push(row))
  const movedRow = rows.splice(from, 1)[0]
  rows.splice(to, 0, movedRow)
  const tr = view.state.tr
  tr.replaceWith(tablePos, tablePos + table.nodeSize, table.copy(Fragment.fromArray(rows)))
  applyPmSerialRenumber(tr, tablePos, serialCols)
  if (!recordHistory) tr.setMeta('addToHistory', false)
  view.dispatch(scroll ? tr.scrollIntoView() : tr)
  return true
}

/** 行序拖拽（行把手）：从第 startRow 行开始上下拖动，跨行时逐相邻步交换。
 *  与列拖拽同语义——逐帧交换不入历史，松手回滚后以单一历史项重放。
 *  动画与占位全在 body 层浮层（ghost 克隆行滑行 + 虚线占位框），不写 PM 管的
 *  表格 DOM——外部属性写入会被 PM DOMObserver 当成文档变更，触发行重建把
 *  动画样式瞬间抹掉（startColDrag 注释里同款教训，实测复现）。 */
function startRowDrag(view: EditorView, table: HTMLTableElement, startRow: number, startY: number): void {
  const rows = table.rows
  if (!rows[startRow] || startRow < 1 || startRow >= rows.length) return
  let tablePos = -1
  try {
    const $cell = view.state.doc.resolve(view.posAtDOM(rows[startRow].cells[0] ?? rows[startRow], 0))
    for (let d = $cell.depth; d > 0; d--) {
      if ($cell.node(d).type.name === 'table') {
        tablePos = $cell.before(d)
        break
      }
    }
  } catch {
    /* DOM 与文档失配：放弃本次拖拽 */
  }
  if (tablePos < 0) return
  const startNode = view.state.doc.nodeAt(tablePos)
  if (!startNode || startNode.type.name !== 'table') return
  // 合并格不再整表禁拖：movePmRow 按交换边界判定（rowspan 跨界处拖拽自然停住）
  tblDragging = true

  let active = false
  let moved = false
  let cur = startRow
  let indicator: HTMLDivElement | null = null
  let ghost: HTMLDivElement | null = null
  let ghostPlaced = false

  /** 指针 y 落在哪一行（按实时 rects；交换后行位置已变，必须重算） */
  const rowAtY = (y: number): number => {
    const trs = table.rows
    for (let i = 1; i < trs.length; i++) {
      if (y < trs[i].getBoundingClientRect().bottom) return i
    }
    return trs.length - 1
  }
  const moveIndicator = (): void => {
    if (!indicator) return
    const row = table.rows[Math.min(cur, table.rows.length - 1)]
    if (!row) return
    const r = row.getBoundingClientRect()
    indicator.style.left = `${r.left}px`
    indicator.style.top = `${r.top}px`
    indicator.style.width = `${r.width}px`
    indicator.style.height = `${r.height}px`
  }
  /** ghost 克隆行：拖拽行的样式克隆进 body 层浮层（补齐 .luci-prose 祖先链让
   *  主题表格规则照常命中），每次交换后 transform 过渡滑到当前槽位——内容
   *  即时交换（PM），视觉行平滑跟手 */
  const buildGhost = (): void => {
    const row = table.rows[startRow]
    if (!row) return
    const tableRect = table.getBoundingClientRect()
    const trRect = row.getBoundingClientRect()
    // 克隆环境的纵向 padding/行高与原表有出入：显式钉住原行高，内容按既有
    // vertical-align 对齐，保证占位与原行等高（用户反馈：高度尽量一致）
    const rowH = Math.round(trRect.height)
    const widths = Array.from(row.cells).map((c) => c.getBoundingClientRect().width)
    ghost = document.createElement('div')
    ghost.className = 'inkbox-row-drag-ghost'
    const prose = document.createElement('div')
    prose.className = 'luci-prose'
    prose.style.padding = '0'
    prose.style.margin = '0'
    const wrap = document.createElement('div')
    wrap.className = 'luci-table-wrap'
    const gt = document.createElement('table')
    gt.style.width = `${Math.round(tableRect.width)}px`
    gt.style.tableLayout = 'fixed'
    gt.style.height = `${rowH}px`
    const tbodyEl = document.createElement('tbody')
    const clone = row.cloneNode(true) as HTMLTableRowElement
    clone.style.height = `${rowH}px`
    Array.from(clone.cells).forEach((c, i) => {
      ;(c as HTMLElement).style.width = `${Math.round(widths[i] ?? 0)}px`
    })
    tbodyEl.appendChild(clone)
    gt.appendChild(tbodyEl)
    wrap.appendChild(gt)
    prose.appendChild(wrap)
    ghost.appendChild(prose)
    ghost.style.left = `${tableRect.left}px`
    ghost.style.width = `${tableRect.width}px`
    document.body.appendChild(ghost)
    // 首次定位无过渡直接落位（避免从 0,0 飞入），下一帧起才启用滑行
    ghost.style.transition = 'none'
    ghost.style.transform = `translate3d(0, ${Math.round(trRect.top)}px, 0)`
    void ghost.offsetHeight
    ghost.style.transition = ''
    ghostPlaced = true
  }
  const moveGhost = (): void => {
    if (!ghost || !ghostPlaced) return
    const row = table.rows[Math.min(cur, table.rows.length - 1)]
    if (!row) return
    const r = row.getBoundingClientRect()
    ghost.style.transform = `translate3d(0, ${Math.round(r.top)}px, 0)`
  }
  const cleanup = (): void => {
    window.removeEventListener('mousemove', onMove)
    window.removeEventListener('mouseup', onUp)
    document.body.classList.remove('inkbox-col-dragging')
    indicator?.remove()
    indicator = null
    ghost?.remove()
    ghost = null
    ghostPlaced = false
    tblDragging = false
  }
  const onMove = (ev: MouseEvent): void => {
    if (!table.isConnected) {
      cleanup()
      return
    }
    if (!active) {
      if (Math.abs(ev.clientY - startY) < 6) return
      active = true
      document.body.classList.add('inkbox-col-dragging')
      window.getSelection()?.removeAllRanges()
      indicator = document.createElement('div')
      indicator.className = 'inkbox-row-drag-indicator'
      document.body.appendChild(indicator)
      buildGhost()
      moveIndicator()
    }
    ev.preventDefault()
    window.getSelection()?.removeAllRanges()
    const hover = rowAtY(ev.clientY)
    if (hover < 1 || hover === cur) {
      moveIndicator()
      moveGhost()
      return
    }
    // 目标行一次到位（movePmRow 内部铺排校验：跨界/覆盖错位自动拒绝，
    // 拖拽在最近合法位置停住；支持隔着合并块直接跳到目标行）
    if (movePmRow(view, tablePos, cur, hover, { recordHistory: false, scroll: false })) {
      cur = hover
      moved = true
    }
    moveIndicator()
    moveGhost()
  }
  const onUp = (): void => {
    if (active && moved && cur !== startRow) {
      const curNode = view.state.doc.nodeAt(tablePos)
      if (curNode && curNode.type.name === 'table' && curNode.childCount === startNode.childCount) {
        // 先无历史回滚到拖拽前快照，再将拖拽结果（含重排后的序号）作为单一历史项提交
        const back = view.state.tr
        back.replaceWith(tablePos, tablePos + curNode.nodeSize, startNode)
        back.setMeta('addToHistory', false)
        view.dispatch(back)
        view.dispatch(view.state.tr.replaceWith(tablePos, tablePos + startNode.nodeSize, curNode))
      }
    }
    cleanup()
  }
  window.addEventListener('mousemove', onMove)
  window.addEventListener('mouseup', onUp)
}

/** 行移动后把光标精确放进目标行/列的单元格（带落点验证：near 若滑出该表格
 *  则不动光标——collapseTableSelection 的复合偏移在行交换后实测会落到表外，
 *  连续快捷键移动就错行） */
function selectPmTableCell(
  view: EditorView,
  tablePos: number,
  row: number,
  col: number
): void {
  const table = view.state.doc.nodeAt(tablePos)
  if (!table || row < 0 || row >= table.childCount) return
  const rowNode = table.child(row)
  // col 是网格列：按 colspan 游标找覆盖该列的子节点（合并行子元素下标错位）
  let cellOff = -1
  let cursor = 0
  rowNode.forEach((cell, cOff2) => {
    const span = Number(cell.attrs.colspan ?? 1) || 1
    if (cellOff < 0 && col >= cursor && col < cursor + span) cellOff = cOff2
    cursor += span
  })
  if (cellOff < 0) return
  let rowOff = -1
  table.forEach((rNode, rOff2, rIdx) => {
    if (rIdx === row) rowOff = rOff2
  })
  if (rowOff < 0) return
  // table开口 → 行开口 → 单元格开口 → 段落内容
  const $pos = view.state.doc.resolve(tablePos + 1 + rowOff + 1 + cellOff + 2)
  if (!$pos.parent.isTextblock) return
  const sel = TextSelection.near($pos)
  // 落点验证：必须在同一张表内（near 滑出则放弃，保持原光标）
  let inside = false
  for (let d = sel.$from.depth; d > 0; d--) {
    if (sel.$from.node(d).type.name === 'table' && sel.$from.before(d) === tablePos) {
      inside = true
      break
    }
  }
  if (!inside) return
  view.dispatch(view.state.tr.setSelection(sel).scrollIntoView())
}

/* ---------- 表格右键菜单（2.3）：菜单动作 → Milkdown gfm 命令 ----------
   contextmenu 已把光标落到点击单元格（Chromium 原生行为），行列定位用
   findTableSelection 按当前选区复算，不依赖浮层工具条的状态。
   tablePos：右键时锁定的表格位置（复制/转文本用它，避免落点未落光标时复制错表）。 */

function executeTableMenuAction(action: TableMenuAction, tablePos?: number, cellPos?: number): boolean {
  if (!editor) return false
  const run = (fn: () => void): boolean => {
    fn()
    return true
  }
  // 合并格智能判定（按操作是否被 span 波及，不再整表一刀切）：
  // 加列/删列/对齐/行列移动走 TableMap 感知或边界判定路径，安全放行；
  // 排序/重编号/序号列是整表矩形语义，仍由 mergedGuard 拦下
  const mergedGuard = (view: ReturnType<typeof getView>): boolean => {
    if (!view) return false
    const pos = tablePos ?? findTableSelection(view)?.pos
    if (pos == null) return false
    const node = view.state.doc.nodeAt(pos)
    return !!node && node.type.name === 'table' && tableHasMergedCells(node)
  }
  // 右键锁定的是「被点表格的文档位置」：多实例并存（重挂载竞态）时本实例的文档
  // 可能不含它——按 tablePos 反查持有该表的视图：优先可见实例（用户点的就是它），
  // 其次任意持有该表的实例，最后回退本实例视图
  const viewForTable = (): ReturnType<typeof getView> => {
    if (tablePos != null) {
      let fallback: ReturnType<typeof getView> = null
      for (const v of pmViews()) {
        try {
          const n = v.state.doc.nodeAt(tablePos)
          if (!(n && n.type.name === 'table')) continue
          if (v.dom.clientHeight > 0) return v
          fallback ??= v
        } catch {
          /* 位置超出该实例文档：下一个 */
        }
      }
      if (fallback) return fallback
    }
    return getView()
  }
  switch (action) {
    /* 常用格式（Typora 表格右键同样提供；表格单元格内也能就地加粗/链接） */
    case 'cut':
    case 'copy':
    case 'paste':
      return false // 剪贴板走 table-context-menu 的通用路径
    case 'bold':
      return milkCmd(callCommand(toggleStrongCommand.key))
    case 'italic':
      return milkCmd(callCommand(toggleEmphasisCommand.key))
    case 'inline-code':
      return milkCmd(callCommand(toggleInlineCodeCommand.key))
    case 'strike':
      return milkCmd(callCommand(toggleStrikethroughCommand.key))
    case 'link': {
      const v = getView()
      return v ? pmToggleLink(v) : false
    }
    case 'row-above': {
      const view = getView()
      return view ? pmAddRowWithSerial(view, true).ok : false
    }
    case 'row-below': {
      const view = getView()
      return view ? pmAddRowWithSerial(view, false).ok : false
    }
    case 'col-left':
      return run(() => elTable(callCommand(addColBeforeCommand.key)))
    case 'col-right':
      return run(() => elTable(callCommand(addColAfterCommand.key)))
    case 'row-delete':
    case 'col-delete':
    case 'table-delete': {
      const view = getView()
      const t = view ? findTableSelection(view) : null
      if (!view || !t) return false
      // 合并表删列改走 prosemirror-tables 原生逐列删除（TableMap 感知 rowspan，
      // 跨行/跨列格自动收缩）：框选多列从右往左逐列删避免索引漂移；普通表继续走
      // deletePmCols 矩形直删
      if (action === 'col-delete' && mergedGuard(view)) {
        const table = view.state.doc.nodeAt(t.pos)
        if (!table || table.type.name !== 'table') return false
        const map = TableMap.get(table)
        const span = pmTableSpan(view.state)
        let left: number
        let right: number
        if (span && span.right - span.left > 1) {
          left = span.left
          right = span.right
        } else {
          // 单列：取光标所在格的网格列（合并格的子元素下标 ≠ 网格列）
          const { $from } = view.state.selection
          let cellDepth = -1
          for (let d = $from.depth; d > 0; d--) {
            const role = $from.node(d).type.spec.tableRole
            if (role === 'cell' || role === 'header_cell') {
              cellDepth = d
              break
            }
          }
          if (cellDepth < 0) return false
          // TableMap 以表内相对位置建图：绝对文档位置要先减去表格开口
          const cellPos = $from.before(cellDepth) - (t.pos + 1)
          const rect = map.findCell(cellPos)
          left = rect.left
          right = rect.right
        }
        if (right - left >= map.width) return false
        if (!deletePmColsGrid(view, t.pos, left, right)) return false
        const after = view.state.doc.nodeAt(t.pos)
        selectPmTableCell(
          view,
          t.pos,
          Math.max(0, Math.min(t.row, after ? after.childCount - 1 : 0)),
          Math.max(0, Math.min(left, after ? after.child(0).childCount - 1 : 0))
        )
        return true
      }
      // 合并表批量删行改走原生 deleteRow 逐行删（TableMap 感知 rowspan，
      // 锚格自动收缩覆盖），从下往上避免位置漂移；deletePmRows 是纯矩形
      // 直删，对 rowspan 不安全。普通表继续走 deletePmRows（含序号重排）
      if (action === 'row-delete' && mergedGuard(view)) {
        const spanRows = pmTableSpan(view.state)
        const top = spanRows ? Math.max(spanRows.top, 1) : Math.max(t.row, 1)
        const bottom = spanRows ? spanRows.bottom : t.row + 1
        const tbl = view.state.doc.nodeAt(t.pos)
        if (!tbl || bottom - top >= tbl.childCount) return false
        for (let r = bottom - 1; r >= top; r--) {
          const m = TableMap.get(view.state.doc.nodeAt(t.pos)!)
          const a = view.state.doc.resolve(t.pos + 1 + m.positionAt(r, 0, view.state.doc.nodeAt(t.pos)!))
          const b = view.state.doc.resolve(t.pos + 1 + m.positionAt(r, m.width - 1, view.state.doc.nodeAt(t.pos)!))
          view.dispatch(view.state.tr.setSelection(CellSelection.rowSelection(b, a)))
          const okDel = deleteRow(view.state, (tr2) => view.dispatch(tr2))
          if (!okDel) return false
        }
        return true
      }
      const span = pmTableSpan(view.state)
      if (span && action === 'row-delete' && span.bottom - span.top > 1) {
        return deletePmRows(view, span.pos, span.top, span.bottom)
      }
      if (span && action === 'col-delete' && span.right - span.left > 1) {
        return deletePmCols(view, span.pos, span.top, span.left, span.right)
      }
      if (action === 'row-delete') {
        return pmDeleteRowWithSerial(view)
      }
      if (action === 'table-delete') elTable(callCommand(selectTableCommand.key))
      else elTable(callCommand(selectColCommand.key, { index: t.col, pos: view.state.selection.from }))
      elTable(callCommand(deleteSelectedCellsCommand.key))
      if (action !== 'table-delete') collapseTableSelection(view, t.row, t.col)
      return true
    }
    case 'col-move-left':
    case 'col-move-right': {
      // 菜单动作不依赖工具条状态：按落位选区重新定位表格与列
      const view = getView()
      const meta = view ? findTableSelection(view) : null
      if (!view || !meta) return false
      // movePmColumn 按交换边界自判（跨界返回 false），无需整表合并守卫
      const to = meta.col + (action === 'col-move-left' ? -1 : 1)
      return movePmColumn(view, meta.pos, meta.col, to)
    }
    case 'row-move-up':
    case 'row-move-down': {
      const view = getView()
      const meta = view ? findTableSelection(view) : null
      if (!view || !meta) return false
      // 目标取方向上最近的可铺排位置（可能跨过合并块一次到位）
      const tblNode = view.state.doc.nodeAt(meta.pos)
      const dir = action === 'row-move-up' ? -1 : 1
      const to = tblNode ? pmRowMoveTarget(TableMap.get(tblNode), meta.row, dir, 1) : null
      if (to == null) return false
      const ok = movePmRow(view, meta.pos, meta.row, to)
      if (ok) selectPmTableCell(view, meta.pos, to, meta.col)
      return ok
    }
    case 'align-left':
    case 'align-center':
    case 'align-right':
    case 'align-none': {
      // 菜单动作不依赖工具条状态：按落位选区重新定位表格与列
      const view = getView()
      const meta = view ? findTableSelection(view) : null
      if (!view || !meta) return false
      // setColumnAlign 网格感知（覆盖目标列的格子一并设置），合并格无需拦
      const how = action === 'align-none' ? null : (action.slice(6) as 'left' | 'center' | 'right')
      return setColumnAlign(view, meta.pos, meta.col, how)
    }
    case 'auto-width':
      return run(() => resetWysiwygTableWidths())
    case 'copy-tsv': {
      // 复制为 TSV（6.4b）：单元格文本逐行制表符连接，Excel 可直接贴。
      // 网格感知：合并格的覆盖位输出空串（矩形输出，Excel 直接可用）
      const view = getView()
      if (!view) return false
      const pos = tablePos ?? findTableSelection(view)?.pos
      if (pos == null) return false
      const node = view.state.doc.nodeAt(pos)
      if (!node || node.type.name !== 'table') return false
      const grid = buildPmGrid(node)
      if (!grid) return false
      const lines = grid.rows.map((row) =>
        row.items.map((item) => (item.cell ? item.cell.textContent.trim() : '')).join('\t')
      )
      void writeClipboard(lines.join('\n'))
      return true
    }
    case 'col-sort-asc':
    case 'col-sort-desc': {
      // 按列排序（6.4c）：数据行按右键列单元格文本重排（数值感知），表头不动，
      // 光标/选区跟随；整表节点一次替换 = 单事务可撤销（自动重排序号列，但对
      // 序号列自身显式降序时尊重降序意图）
      const view = getView()
      const meta = view ? findTableSelection(view) : null
      if (!view || !meta) return false
      if (mergedGuard(view)) return false
      const table = view.state.doc.nodeAt(meta.pos)
      if (!table || table.childCount < 2) return false
      const serialCols = detectPmSerialColumns(table)
      const col = Math.min(meta.col, table.child(0).childCount - 1)
      const text = (row: PMNode, c: number): string =>
        row.child(Math.min(c, row.childCount - 1))?.textContent.trim() ?? ''
      const data: PMNode[] = []
      table.forEach((row, _off, i) => {
        if (i > 0) data.push(row)
      })
      const mul = action === 'col-sort-asc' ? 1 : -1
      data.sort((a, b) => mul * cellSortCmp(text(a, col), text(b, col)))
      const tr = view.state.tr
      tr.replaceWith(
        meta.pos,
        meta.pos + table.nodeSize,
        table.copy(Fragment.fromArray([table.child(0), ...data]))
      )
      applyPmSerialRenumber(tr, meta.pos, serialCols, action === 'col-sort-desc' ? col : undefined)
      view.dispatch(tr.scrollIntoView())
      return true
    }
    case 'col-renumber': {
      const view = getView()
      const meta = view ? findTableSelection(view) : null
      if (!view || !meta || mergedGuard(view)) return false
      return renumberPmColumn(view, meta.pos, meta.col)
    }
    case 'col-add-serial': {
      const view = getView()
      const pos = tablePos ?? (view ? findTableSelection(view)?.pos : undefined)
      if (!view || pos == null || mergedGuard(view)) return false
      return insertPmSerialColumn(view, pos)
    }
    case 'merge-cells': {
      const view = viewForTable()
      if (!view) return false
      return mergePmCells(view)
    }
    case 'split-cell': {
      const view = viewForTable()
      if (!view) return false
      // 光标可能不在要拆的合并格内（右键点在格子空白处被 posAtCoords 解析到邻格、
      // 点击被浮层拦截等）：优先用 onContext 钉下的 cellPos，其次扫目标表的锚格
      let inSpannedCell = false
      try {
        const { $from } = view.state.selection
        for (let d = $from.depth; d > 0; d--) {
          const n = $from.node(d)
          const role = n.type.spec.tableRole
          if (role === 'cell' || role === 'header_cell') {
            inSpannedCell = Number(n.attrs.colspan ?? 1) > 1 || Number(n.attrs.rowspan ?? 1) > 1
            break
          }
        }
      } catch {
        inSpannedCell = false
      }
      if (!inSpannedCell) {
        // 优先级：右键落点格 cellPos > 目标表内第一个带 span 的锚格
        const relocateTo = (cellDocPos: number): boolean => {
          try {
            const node = view.state.doc.nodeAt(cellDocPos)
            if (
              !node ||
              (node.type.name !== 'table_cell' && node.type.name !== 'table_header') ||
              (Number(node.attrs.colspan ?? 1) <= 1 && Number(node.attrs.rowspan ?? 1) <= 1)
            ) {
              return false
            }
            view.dispatch(
              view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(cellDocPos + 1)))
            )
            return true
          } catch {
            return false
          }
        }
        let relocated = false
        if (cellPos != null) relocated = relocateTo(cellPos)
        if (!relocated) {
          const pos = tablePos ?? findTableSelection(view)?.pos
          if (pos != null) {
            const node = view.state.doc.nodeAt(pos)
            if (node && node.type.name === 'table') {
              let anchorPos = -1
              node.descendants((child, childPos) => {
                if (
                  anchorPos < 0 &&
                  (child.type.name === 'table_cell' || child.type.name === 'table_header') &&
                  (Number(child.attrs.colspan ?? 1) > 1 || Number(child.attrs.rowspan ?? 1) > 1)
                ) {
                  anchorPos = pos + 1 + childPos
                }
                return anchorPos < 0
              })
              if (anchorPos >= 0) relocated = relocateTo(anchorPos)
            }
          }
        }
      }
      return splitCellHeaderAware(view.state, (tr) => view.dispatch(tr.scrollIntoView()))
    }
    case 'copy-table':
    case 'to-text': {
      const view = getView()
      if (!view) return false
      // 以右键时锁定的表格位置为准；没有（键盘路径）才回退当前选区
      const pos = tablePos ?? findTableSelection(view)?.pos
      if (pos == null) return false
      const node = view.state.doc.nodeAt(pos)
      if (!node || node.type.name !== 'table') return false
      // 网格感知：合并表输出矩形（锚格带 span/bg 标记、覆盖位空串），普通表与原行为一致
      const grid = buildPmGrid(node)
      if (!grid) return false
      const rows: string[][] = []
      const plainRows: string[][] = []
      let aligns: (string | null)[] = []
      grid.rows.forEach((row, rowIndex) => {
        const cells: string[] = []
        const plains: string[] = []
        const rowAligns: (string | null)[] = []
        for (const item of row.items) {
          const cell = item.cell
          if (!cell) {
            cells.push('')
            plains.push('')
            rowAligns.push(null)
            continue
          }
          const txt = cell.textContent.trim()
          const bg = typeof cell.attrs.bg === 'string' && cell.attrs.bg ? cell.attrs.bg : null
          const spanComment = buildSpanComment(
            Math.max(1, Number(cell.attrs.colspan ?? 1) || 1),
            Math.max(1, Number(cell.attrs.rowspan ?? 1) || 1)
          )
          const marked = bg ? (txt ? `<!-- bg:${bg} -->${txt}` : `<!-- bg:${bg} -->`) : txt
          plains.push(txt)
          cells.push(spanComment ? `${spanComment}${marked}` : marked)
          rowAligns.push((cell.attrs.alignment as string | null) ?? null)
        }
        if (rowIndex === 0) aligns = rowAligns
        rows.push(cells)
        plainRows.push(plains)
      })
      if (action === 'copy-table') {
        // 必须带表头分隔行，否则粘回去只是带竖线的普通段落（不是表格）；同时保留单元格填充色
        void writeClipboard(gfmTable(rows, aligns))
        return true
      }
      // 转文本：表格 → 每行一段、制表符分隔单元格（不可逆，输出纯文本）
      const schema = view.state.schema
      const paras = plainRows.map((cells) => {
        const text = cells.join('\t')
        return schema.nodes.paragraph.create(null, text ? schema.text(text) : undefined)
      })
      const tr = view.state.tr
      tr.replaceWith(pos, pos + node.nodeSize, paras)
      view.dispatch(tr)
      return true
    }
    case 'format-table':
      // 源码层面的排版（对齐源码列宽），即显/预览没有源码可排版——菜单只发给 CM
      return false
  }
}
registerPmTableExecutor(executeTableMenuAction)
// 右键「粘贴」与 Ctrl+V 同一套解析（TSV 建表 / Markdown 结构），而非裸 insertText
registerPmSmartPaste(pasteSmartText)

/** 浮层定位(贴元素上方,顶到可视区时钳在可见范围内) */
const elToolbarStyle = computed(() => {
  const t = elToolbar.value
  if (!t) return {}
  const top = Math.max(t.rect.y - 40, t.minY)
  return { left: `${t.rect.x + t.rect.w / 2}px`, top: `${top}px` }
})

onMounted(() => {
  if (!host.value) return
  // 主题令牌落定 → 图表按新配色重绘（换主题但明暗不变时 effectiveTheme 不触发）
  window.addEventListener('inkbox:theme-applied', onThemeApplied)
  // 拼写检查开关（4.2）：设置切换/重挂载后同步宿主属性
  window.addEventListener('inkbox:spellcheck', onSpellcheckBroadcast)
  // Ctrl+点击相对链接（扩展层只做协议判断，打开动作留在渲染层）
  window.addEventListener('luci:open-relative-link', onOpenRelativeLink)
  // 预览侧拖列宽（广播）→ 本侧装饰器重算
  offTableWidths = onColWidthsChanged(() => {
    const v = getView()
    if (v) refreshTableWidths(v)
  })
  // 点击即显区域任意位置都要让编辑器拿到焦点，避免"点了但打不了字"
  host.value.addEventListener('mousedown', onHostMousedown)
  // 表格列边界 hover 光标（el-table 手感）+ 表头上方列序把手
  host.value.addEventListener('mousemove', onHostMouseMoveTableCursor, { passive: true })
  host.value.addEventListener('mouseleave', onHostLeaveForHandles)
  host.value.addEventListener('scroll', onHostScrollTables, { passive: true })
  // 图片悬浮地址提示（mouseover/out 冒泡委托）;滚动即收起避免提示漂移
  host.value.addEventListener('mouseover', onHostOver)
  host.value.addEventListener('mouseout', onHostOut)
  host.value.addEventListener('scroll', onHostScroll, { passive: true })
  // 图片加载：记录尺寸 + 切签锚点重对齐（load 不冒泡，捕获委托）
  host.value.addEventListener('load', onHostImgLoad, { capture: true, passive: true })
  // 图片加载失败：标记破图占位（缺文件时 0×0 隐身，用户无从察觉），成功后由 load 摘除
  host.value.addEventListener('error', onHostImgError, { capture: true })
  // TSV 粘贴建表/填格（6.4a）：捕获层先于 milkdown 剪贴板插件接管
  host.value.addEventListener('paste', onHostPasteTsv, { capture: true })
  // 单元格多选复制 → TSV/HTML（须在 PM 序列化前拦截）
  host.value.addEventListener('copy', onHostCopy, { capture: true })
  host.value.addEventListener('paste', onHostPasteMarkdown, { capture: true })
  // 用户滚轮即接管：停用切签锚点的自动重对齐
  host.value.addEventListener(
    'wheel',
    () => {
      pendingFrac = null
    },
    { passive: true, capture: true }
  )
  window.addEventListener('keydown', onWinKeydown)
  document.addEventListener('mousedown', onDocMousedownElCellBg, true)
  window.addEventListener('blur', onWinBlurElCellBg)
  document.addEventListener('mousedown', onDocMousedownColSettings, true)
  window.addEventListener('keydown', onWinKeydownColSettings)
  onFindStatus(syncFindStatus)
  // 重挂载（从其它模式切回）恢复：锚先置 pending（初始图片加载期间即可钉住），
  // create 完成后精确对齐
  restoreWysiwygScroll()
  const instance = Editor.make()
    .config((ctx) => {
      ctx.set(rootCtx, host.value!)
      ctx.set(defaultValueCtx, toWysiwygSource(docs.active?.content ?? ''))
      // remarkPluginsCtx 元素格式为 { plugin, options }（core 按 plug.plugin 取值 use）。
      // 插件序列在 editor/wysiwyg-remark-pipeline.ts 单一来源维护，
      // services/content-equivalence 的等价比较共用同一序列
      ctx.update(remarkPluginsCtx, (ps) => [...ps, ...wysiwygRemarkPlugins])
      // 序列化：mark 系列自定义节点还原为 ==/^/~ 语法
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        handlers: { ...prev.handlers, ...inlineMarkStringifyHandlers }
      }))
      // 段内换行序列化为纯换行（remark-stringify 默认输出 `\`+换行 的显式硬换行，
      // 会把反斜杠污染进用户文件；本应用两条管线都把裸换行当硬换行，等价且无损）
      ctx.update(remarkStringifyOptionsCtx, (prev) => ({
        ...prev,
        handlers: { ...prev.handlers, break: () => '\n' }
      }))
      ctx.get(listenerCtx).markdownUpdated((_ctx, markdown) => {
        if (applying || tabId === null) return
        docs.updateContent(tabId, fromWysiwygSource(markdown))
      })
      ctx.update(editorViewOptionsCtx, (prev) => ({
        ...prev,
        // spellcheck 初始值按设置（4.2）；切换广播见 onSpellcheckBroadcast
        attributes: { class: 'luci-prose', spellcheck: ui.editorPrefs.spellcheck ? 'true' : 'false' },
        handleKeyDown: (view, event) => handleKeys(view, event),
        // 多行（块级）粘贴后光标会停在粘贴内容末尾的开放容器里，紧接着敲的
        // 正文被吞进引用/脚注定义（2026-11-20 P16）。放行默认粘贴，异步把
        // 光标提出这两类容器；列表项不逃逸（粘贴列表后续打字续写是预期行为）
        handlePaste: (view, event) => {
          const text = event.clipboardData?.getData('text/plain') ?? ''
          if (!text.trim() || !text.trimEnd().includes('\n')) return false
          requestAnimationFrame(() => {
            // 重读 view.state：默认粘贴在返回 false 后才完成，此刻才是插入后的状态
            const st = view.state
            const { $from } = st.selection
            for (let d = $from.depth; d > 0; d--) {
              const name = $from.node(d).type.name
              if (name === 'blockquote' || name === 'footnote_definition') {
                const after = $from.after(d)
                const tr = st.tr
                if (after >= st.doc.content.size) {
                  tr.insert(after, st.schema.nodes.paragraph.create())
                }
                const $pos = tr.doc.resolve(Math.min(after + 1, tr.doc.content.size))
                tr.setSelection(TextSelection.near($pos))
                view.dispatch(tr)
                return
              }
            }
          })
          return false
        }
      }))
    })
    .use(commonmark)
    .use(styledImageSchema)
    .use(gfm)
    // 表格单元格填充颜色（<!-- bg:#xxxxxx --> 持久化，扩展 table_cell / table_header）；
    // 单元格合并（<!-- span:CxR --> 持久化 + 网格感知序列化）叠加在 bg 扩展之上
    .use(spanTableCellSchema)
    .use(spanTableHeaderSchema)
    .use(spanTableSchema)
    .use(spanTableRowSchema)
    .use(spanTableHeaderRowSchema)
    // KaTeX 数学：schema → 视图 → 输入规则（顺序无强约束，均需 .use 挂载）
    .use(mathInlineSchema)
    .use(mathBlockSchema)
    .use(mathInlineView)
    .use(mathBlockView)
    .use(inlineMathInputRule)
    .use(blockMathInputRule)
    // Mermaid：code_block nodeView + 焦点追踪（收起源码态）
    .use(mermaidCodeView)
    .use(mermaidFocusPlugin)
    // 高亮/上下标 marks + 脚注节点 + 各输入规则
    .use(highlightSchema)
    .use(superscriptSchema)
    .use(subscriptSchema)
    .use(highlightInputRule)
    .use(superscriptInputRule)
    .use(subscriptInputRule)
    .use(footnoteReferenceSchema)
    .use(footnoteDefinitionSchema)
    .use(footnoteReferenceInputRule)
    // 任务列表 `- [ ] `、图片 `![alt](src)`、链接 `[text](href)` 键入即转换
    .use(taskListBulletInputRule)
    .use(imageInlineInputRule)
    .use(inlineLinkInputRule)
    .use(footnoteRefView)
    .use(createFootnoteJumpPlugin)
    // front matter + [TOC]
    .use(yamlSchema)
    .use(tocSchema)
    .use(tocView)
    .use(tocUpdatePlugin)
    // 块级 HTML 表格：Typora 语义——默认渲染，光标进入才显示源码
    .use(htmlTableSchema)
    .use(htmlTableView)
    .use(htmlBlockSyncPlugin)
    .use($prose(() => createHtmlBlockKeyPlugin()))
    // 链接：普通点击落光标（便于就地改），Ctrl/Cmd+点击走系统浏览器
    .use(linkClickPlugin)
    // 链接：光标进入就地展开 [文字](地址)（Typora 行内源码）
    .use(linkSourcePlugin)
    // 行内 HTML 白名单 mark + 文字颜色 mark
    .use(htmlSpanSchema)
    .use(textColorSchema)
    .use(listener)
    // 撤销/重做（1.7 P0）：commonmark 预设不含 history，不挂载即显模式 Ctrl+Z 完全失效
    .use(history)
    .use(findProse)
    .use(centerProsePlugin)
    .use(wysiwygImagePlugin)
    .use(pasteLinkPlugin)
    // emoji 短代码补全（5.9）：`:smi` 弹候选，对齐源码模式 2.11
    .use($prose(() => createEmojiCompletionPlugin()))
    // 链接悬浮提示条（5.10）：hover 显示地址 + 复制/打开
    .use($prose(() => createLinkHoverTipPlugin()))
    // 标题折叠箭头（2.9）：纯装饰器，折叠区段不影响序列化
    .use(headingFoldPlugin)
    // 表格列宽记忆恢复（2.2）
    .use(tableWidthsPlugin)
    // GitHub / Typora 警告块（> [!NOTE] 等标记 → .md-alert）
    .use(ghAlertsPlugin)
    .use(elToolbarPlugin)
    .use(codeblockChromePlugin)
    .use(codeHighlightPlugin)
    .use(quoteEscapePlugin)
    .use(leafDeletePlugin)
    .use(hrNodeView)
    .use(tableNodeView)
    // 合并表布局标记（table[data-has-merge] → CSS 退回 auto 布局，防长文本撑爆）
    .use($prose(() => createTableMergeMarkerPlugin()))
    .use(taskTogglePlugin)
    .use(spellcheckPlugin)
    .use(wysiwygFocusPlugin)
    .use(wysiwygTypewriterPlugin)
  void instance.create().then((e) => {
    editor = e

    // 挂载即聚焦（源码侧点击/快捷键路径同款语义）：新文档、空文档下
    // 格式化快捷键直达编辑器，不必先点一下编辑区
    void nextTick(() => {
      try {
        e.action((ctx) => ctx.get(editorViewCtx)).focus()
      } catch {
        /* 视图未就绪（极端竞态）忽略 */
      }
    })

    // 开发期调试钩子：CDP 查 PM 文档 JSON / 序列化输出 / 内部 remark mdast
    // （定位解析/序列化丢失层）
    if (!import.meta.env.PROD) {
      ;(window as unknown as Record<string, unknown>).__milkDebug = {
        doc: () =>
          editor?.action((ctx) => ctx.get(editorViewCtx).state.doc.toJSON()),
        md: () =>
          editor?.action((ctx) => {
            const ser = ctx.get(serializerCtx)
            const view = ctx.get(editorViewCtx)
            return String(ser(view.state.doc))
          }),
        remark: (src: string) =>
          editor?.action((ctx) => {
            const proc = ctx.get(remarkCtx)
            interface DebugMdastNode {
              type?: string
              alt?: unknown
              title?: unknown
              checked?: unknown
              children?: DebugMdastNode[]
            }
            const tree = proc.runSync(proc.parse(src)) as unknown as DebugMdastNode
            // 保留全部属性（checked/ordered/url…），只剥掉 position——定位解析层丢字段的场景
            const walk = (n: DebugMdastNode): unknown => {
              const plain = JSON.parse(
                JSON.stringify(n, (k, v) => (k === 'position' ? undefined : v))
              ) as Record<string, unknown>
              if (Array.isArray(plain.children)) {
                plain.kids = (plain.children as DebugMdastNode[]).map(walk)
                delete plain.children
              }
              return plain
            }
            return JSON.stringify(walk(tree))
          }),
        contentInfo: () =>
          editor?.action((ctx) => {
            const v = ctx.get(editorViewCtx)
            const hostEl = host.value
            if (!hostEl) return null
            const hostRect = hostEl.getBoundingClientRect()
            const scan: { tag: string; top: number; pos: number }[] = []
            let anchor: number | undefined
            for (const child of v.dom.children) {
              const r = child.getBoundingClientRect()
              scan.push({ tag: child.tagName, top: Math.round(r.top), pos: v.posAtDOM(child, 0) })
              if (anchor === undefined && r.bottom > hostRect.top + 4) anchor = v.posAtDOM(child, 0)
            }
            return {
              anchor,
              scrollTop: Math.round(hostEl.scrollTop),
              scrollHeight: Math.round(hostEl.scrollHeight),
              domTop: Math.round(v.dom.getBoundingClientRect().top),
              first3: scan.slice(0, 3),
              around: scan.filter((s) => s.top > -100 && s.top < 200)
            }
          })
      }
    }
    if (pending !== null) {
      const md = pending
      pending = null
      applyReplace(md)
    }
    // 重挂载恢复的精确落位：PM DOM 就绪后按锚对齐（图片加载期间仍由
    // onHostImgLoad 持续钉住）
    void nextTick(() => {
      const hostEl = host.value
      if (!hostEl) return
      applyCachedImageSizes(hostEl)
      applyWysiwygProgress()
    })
    registerFlush()
    pullFind(tabId, true) // 编辑器就绪后恢复当前标签共享的查找条状态
  })
})

onBeforeUnmount(() => {
  if (fenceProbeTimer) {
    clearTimeout(fenceProbeTimer)
    fenceProbeTimer = null
  }
  unregisterFlush?.()
  offTableWidths?.()
  window.removeEventListener('inkbox:theme-applied', onThemeApplied)
  window.removeEventListener('inkbox:spellcheck', onSpellcheckBroadcast)
  window.removeEventListener('luci:open-relative-link', onOpenRelativeLink)
  // 滚动锚落袋必须在这里：模式切换/跨模式切签都会 v-if 卸载本组件，
  // 卸载会跳过排队的 pre-watcher（切签的保存已由 activeId watch 完成，
  // 这里 tabId 与视图内容恒一致，重复保存无害）
  saveWysiwygProgress(tabId)
  ;(window as unknown as Record<string, unknown>).__vpUnmount = {
    tabId,
    scrollTop: host.value?.scrollTop,
    scrollHeight: host.value?.scrollHeight
  }
  pushFind() // 兜底推送（正常情况下每次变化都已实时推送）
  host.value?.removeEventListener('mousedown', onHostMousedown)
  host.value?.removeEventListener('mousemove', onHostMouseMoveTableCursor)
  host.value?.removeEventListener('mouseleave', onHostLeaveForHandles)
  host.value?.removeEventListener('scroll', onHostScrollTables)
  closeColSettings()
  document.removeEventListener('mousedown', onDocMousedownColSettings, true)
  window.removeEventListener('keydown', onWinKeydownColSettings)
  colHandleLayer?.remove()
  colHandleLayer = null
  colHandleTable = null
  hideColBoundaryFeedback()
  host.value?.removeEventListener('mouseover', onHostOver)
  host.value?.removeEventListener('mouseout', onHostOut)
  host.value?.removeEventListener('scroll', onHostScroll)
  host.value?.removeEventListener('paste', onHostPasteTsv, { capture: true })
  host.value?.removeEventListener('copy', onHostCopy, { capture: true })
  host.value?.removeEventListener('paste', onHostPasteMarkdown, { capture: true })
  host.value?.removeEventListener('load', onHostImgLoad, { capture: true })
  host.value?.removeEventListener('error', onHostImgError, { capture: true })
  host.value?.removeEventListener(
    'wheel',
    () => {
      pendingFrac = null
    },
    { capture: true }
  )
  window.removeEventListener('keydown', onWinKeydown)
  document.removeEventListener('mousedown', onDocMousedownElCellBg, true)
  window.removeEventListener('blur', onWinBlurElCellBg)
  window.clearTimeout(wysiwygAlignTimer)
  onFindStatus(null)
  try {
    editor?.destroy()
  } catch {
    /* destroy 期间文档已切换时可能抛错，忽略 */
  }
  editor = null
})

/** 文档尾部聚焦（Typora 语义，2026-10-31 反馈）：点击最后一块下方的空白
 *  （luci-prose 40vh 底部 padding）也要能落下光标。尾部是代码块/图表/公式/
 *  表格这类块时先补一个空段落再落进去——否则从图表编辑态点下方退不出去，
 *  只有点图表上方才有效 */
function focusDocEnd(view: EditorView, clientY: number): boolean {
  let endBottom: number
  try {
    endBottom = view.coordsAtPos(view.state.doc.content.size).bottom
  } catch {
    return false
  }
  if (clientY <= endBottom) return false
  const { state } = view
  const tr = state.tr
  const last = state.doc.lastChild
  // 尾部非段落/标题块：没有可直接落光标的位置，补空段落（near() 只会落回块内）
  if (last && last.type.name !== 'paragraph' && last.type.name !== 'heading') {
    const paraT = state.schema.nodes.paragraph
    if (!paraT) return false
    tr.insert(state.doc.content.size, paraT.create())
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(tr.doc.content.size), -1))
  view.dispatch(tr)
  view.focus()
  return true
}

function onHostMousedown(e: MouseEvent): void {
  const target = e.target as HTMLElement | null
  // 仅内容区下方空白（点击落在 .luci-prose/.wysiwyg-host 自身，不在任何子元素上）；
  // 其余点击交给 PM 常规定位。顶部/两侧 padding 由 clientY 阈值排除
  if (target && (target.classList.contains('luci-prose') || target === host.value)) {
    try {
      const view = editor?.action((ctx) => ctx.get(editorViewCtx))
      if (view && focusDocEnd(view, e.clientY)) {
        e.preventDefault()
        return
      }
    } catch {
      /* 编辑器未就绪时忽略 */
    }
  }
  try {
    const view = editor?.action((ctx) => ctx.get(editorViewCtx))
    if (view && !view.hasFocus) view.focus()
  } catch {
    /* 编辑器未就绪时忽略 */
  }
}

function onHostScroll(): void {
  imgTip.value = null
  onWysiwygFollow() // 大纲高亮跟随滚动
  saveWysiwygProgress(tabId) // 浏览进度随滚动持续写入（切模式/切签用它恢复）
}

/* 切换标签：整档替换（编辑器未就绪时暂存，create 完成后应用），
   并恢复该标签的滚动位置（新标签无记录 → 默认顶部）。
   恢复用内容锚（视口顶的文档位置）而非 scroll 比例：图片加载会持续
   改变 scrollHeight，比例落位后随加载漂移；锚点在图片加载期间被
   onHostImgLoad 反复钉住，落位稳定。旧版比例字段保留作兜底 */
watch(
  () => docs.activeId,
  (id, old) => {
    saveWysiwygProgress(old)
    tabId = id
    registerFlush() // flush 注册跟随当前标签（保存前同步按 tabId 寻址）
    const markdown = docs.active?.content ?? ''
    if (editor) applyReplace(markdown)
    else pending = markdown
    restoreWysiwygScroll()
    pullFind(id, true)
  }
)

/* 切走即显模式（组件将随 v-if 卸载）：滚动锚的落袋放在 onBeforeUnmount——
   Vue 调度中父组件（EditorArea）的重渲染先于子组件的 pre-watcher 执行，
   v-if 卸载会把子组件排队的 watcher 一并移除，watcher 里保存不可靠 */

/* 外部修改重载：store 内容已被写回，即显面板整档替换 */
watch(
  () => ui.extReloadSeq,
  () => {
    const markdown = docs.active?.content ?? ''
    if (editor) applyReplace(markdown)
    else pending = markdown
  }
)

/* 主题切换 → 重配置 mermaid 并重画图表（图表色是渲染时内联的，CSS 变量跟不了） */
watch(
  () => ui.effectiveTheme,
  (t) => rethemeMermaidViews(t === 'dark')
)

/* 主题令牌落定（换主题/改变体）→ 图表按新配色重绘：同明暗换主题时
   effectiveTheme 的 watch 不触发，配色会停在旧主题上 */
function onThemeApplied(): void {
  rethemeMermaidViews(ui.effectiveTheme === 'dark')
}

function onSpellcheckBroadcast(e: Event): void {
  const v = (e as CustomEvent<string>).detail ?? 'false'
  // 自研拼写装饰（引擎侧不再依赖原生 spellcheck 属性，属性仅保留语义）
  document.querySelector('.ProseMirror')?.setAttribute('spellcheck', v)
  editor?.action((ctx) => {
    const view = ctx.get(editorViewCtx)
    view.dispatch(view.state.tr.setMeta('spellcheck-rescan', true))
  })
}

/* 专注/打字机开关 → 派发空事务，驱动装饰器重算（开关本身不产生事务） */
watch([() => ui.focusMode, () => ui.typewriterMode], () => {
  withView((view) => {
    view.dispatch(view.state.tr)
  })
})

/* 大纲/搜索跳转：源码行号 → PM 文档定位。
   标题行精确跳转（parseOutline 第 N 个标题 = PM 第 N 个 heading，同序）；
   非标题行（搜索结果命中）按所在标题区段的源码行数比例映射到 PM 位置 */
watch(
  () => ui.jumpLine,
  (j) => {
    if (!j) return
    withView((view) => {
      const pmHeadings: { pos: number }[] = []
      view.state.doc.descendants((node, pos) => {
        if (node.type.name === 'heading') {
          pmHeadings.push({ pos })
          return false
        }
        return true
      })
      const content = docs.active?.content ?? ''
      const outline = parseOutline(content)
      const totalLines = content.split('\n').length
      let targetPos: number | null = null
      const idx = outline.findIndex((it) => it.line === j.line)
      if (idx >= 0) {
        // 标题行：按序对应，越界夹取（front matter 等源码有而 PM 无标题的容差）
        if (pmHeadings.length > 0) targetPos = pmHeadings[Math.min(idx, pmHeadings.length - 1)].pos
      } else if (pmHeadings.length > 0) {
        let seg = -1
        for (let i = 0; i < outline.length; i++) if (outline[i].line <= j.line) seg = i
        const srcStart = seg >= 0 ? outline[seg].line : 1
        const srcEnd = seg >= 0 && seg + 1 < outline.length ? outline[seg + 1].line : totalLines + 1
        const pmStart = seg >= 0 ? pmHeadings[Math.min(seg, pmHeadings.length - 1)].pos : 0
        const pmEnd = seg >= 0 && seg + 1 < pmHeadings.length ? pmHeadings[seg + 1].pos : view.state.doc.content.size
        const ratio = srcEnd > srcStart ? (j.line - srcStart) / (srcEnd - srcStart) : 0
        targetPos = Math.round(pmStart + (pmEnd - pmStart) * Math.min(1, Math.max(0, ratio)))
      }
      if (targetPos === null) return
      view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(targetPos))))
      // domAtPos 返回容器+偏移（可能是文本节点），收敛到最近的元素再滚
      const at = view.domAtPos(targetPos)
      const coerceEl = (n: Node | null | undefined): Element | null => {
        let cur: Node | null = n ?? null
        while (cur && !(cur instanceof Element)) cur = cur.parentNode
        return cur instanceof Element ? cur : null
      }
      const child = at.node instanceof Element ? ((at.node.childNodes[at.offset] as Node | undefined) ?? null) : null
      const el = coerceEl(child ?? at.node)
      const hostEl = host.value
      if (el && hostEl) {
        const top = el.getBoundingClientRect().top - hostEl.getBoundingClientRect().top + hostEl.scrollTop - 80
        hostEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
      }
    })
  }
)
</script>

<template>
  <div class="wysiwyg-wrap">
    <!-- 查找条：停靠在面板顶部，不遮挡正文（Esc 关闭后完全移除） -->
    <FindBar
      v-if="findBarOpen"
      ref="findBarRef"
      :query="findQuery"
      :replace="replaceText"
      :count="findCount"
      :active="findActive"
      :error="findError"
      @update:query="findQuery = $event"
      @update:replace="replaceText = $event"
      @nav="goFind"
      @replace="doReplace"
      @replace-all="doReplaceAll"
      @close="closeFind"
    />
    <div ref="host" class="wysiwyg-host" @mousedown.capture="onHostMouseDownTable" @dragstart.capture="onHostDragStartTable">
      <!-- 图片悬浮地址:贴图片下缘内侧的轻提示,pointer-events 不挡交互 -->
      <div v-if="imgTip" class="img-src-tip" :style="imgTipStyle">{{ imgTip.text }}</div>
      <!-- 元素工具条:点击图片/表格时的浮动操作条(与源码模式工具条同按钮集) -->
      <div v-if="elToolbar" class="el-toolbar" :class="{ col: elToolbar.kind === 'image' }" :style="elToolbarStyle" @mousedown.prevent>
        <template v-if="elToolbar.kind === 'image'">
          <div class="et-src">
            <span class="et-src-text" :title="elImgSrcFull">{{ elImgSrcFull }}</span>
            <button class="et-src-copy" :title="$t('img.copySrc')" @click="copyImgSrc">
              <svg viewBox="0 0 14 14" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><rect x="4.5" y="4.5" width="8" height="8" rx="1.5"/><path d="M9.5 4.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>
            </button>
          </div>
          <div class="et-row">
            <button :title="$t('img.zoom')" @click="elImageZoom">
              <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><circle cx="6" cy="6" r="4"/><path d="M9.2 9.2 12.5 12.5M6 4.2v3.6M4.2 6h3.6"/></svg>
            </button>
            <i class="et-sep" />
            <button :title="$t('img.wider')" @click="elImageMods((c) => stepWidth(c, 1))">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="3" width="11" height="8" rx="1.5"/><path d="M7 5.5v3M5.75 6.75 7 5.5l1.25 1.25"/></svg>
          </button>
          <button :title="$t('img.narrower')" @click="elImageMods((c) => stepWidth(c, -1))">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><rect x="1.5" y="3" width="11" height="8" rx="1.5"/><path d="M7 5.5v3M5.75 7.25 7 8.5l1.25-1.25"/></svg>
          </button>
          <i class="et-sep" />
          <button :title="$t('img.alignLeft')" @click="elImageMods((c) => ({ ...c, align: 'left' }))">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="1.5" y="3.5" width="7" height="7" rx="1"/><path d="M1.5 1.5h11M1.5 12.5h11"/></svg>
          </button>
          <button :title="$t('img.alignCenter')" @click="elImageMods((c) => ({ ...c, align: 'center' }))">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="3.5" y="3.5" width="7" height="7" rx="1"/><path d="M1.5 1.5h11M1.5 12.5h11"/></svg>
          </button>
          <button :title="$t('img.alignRight')" @click="elImageMods((c) => ({ ...c, align: 'right' }))">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><rect x="5.5" y="3.5" width="7" height="7" rx="1"/><path d="M1.5 1.5h11M1.5 12.5h11"/></svg>
          </button>
          <i class="et-sep" />
          <button :title="$t('img.resetMods')" @click="elImageMods({})">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M2 7a5 5 0 1 1 1.5 3.5M2 7V4m0 3h3"/></svg>
          </button>
          <i class="et-sep" />
          <button class="danger" :title="$t('img.delete')" @click="elImageDelete()">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h8M5.5 4V2.5h3V4M4 4l.5 7.5h5L10 4M6 6.5v3M8 6.5v3"/></svg>
          </button>
          </div>
        </template>
        <template v-else>
          <button :title="$t('table.addRowAbove')" @click="elTableAddRow(true)">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 8.5h10M2 11.5h10M7 1.5v3M5.5 3h3" /></svg>
          </button>
          <button :title="$t('table.addRowBelow')" @click="elTableAddRow(false)">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 2.5h10M2 5.5h10M7 9.5v3M5.5 11h3" /></svg>
          </button>
          <button :title="$t('table.deleteRow')" :disabled="!elToolbar.canDeleteRow" class="danger" @click="elTableDeleteRow()">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 2.5h10M2 5.5h10M2 11h6M9.5 9.5l3.5 3.5M13 9.5l-3.5 3.5" /></svg>
          </button>
          <i class="et-sep" />
          <button :title="$t('table.addColLeft')" @click="elTableAddCol(true)">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M6.5 2v10M10 2v10M1.5 7h3M3 5.5v3" /></svg>
          </button>
          <button :title="$t('table.addColRight')" @click="elTableAddCol(false)">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M4 2v10M7.5 2v10M9.5 7h3M11 5.5v3" /></svg>
          </button>
          <button :title="$t('table.deleteCol')" :disabled="!elToolbar.canDeleteCol" class="danger" @click="elTableDeleteCol()">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M4 2v10M7.5 2v10M9.5 5.5l4 4M13.5 5.5l-4 4" /></svg>
          </button>
          <i class="et-sep" />
          <button :title="$t('table.alignLeft')" @click="elTableAlign('left')">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 3.5h10M2 7h6M2 10.5h10" /></svg>
          </button>
          <button :title="$t('table.alignCenter')" @click="elTableAlign('center')">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 3.5h10M4 7h6M2 10.5h10" /></svg>
          </button>
          <button :title="$t('table.alignRight')" @click="elTableAlign('right')">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 3.5h10M6 7h6M2 10.5h10" /></svg>
          </button>
          <button :title="$t('table.alignNone')" @click="elTableAlign('none')">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"><path d="M2 3.5h10M2 7h10M2 10.5h10" /></svg>
          </button>
          <i class="et-sep" />
          <button
            class="el-cell-bg-btn"
            :class="{ on: !!elCellBgActive || elCellBgOpen }"
            :title="$t('table.cellBg')"
            @click="toggleElCellBgMenu"
          >
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2.5 7.2 6.8 2.9 10.8 6.9 6.5 11.2z" />
              <path d="M5.4 2.2 7.2 4" />
              <path d="M11.6 8.3c.7.9.9 1.6.9 2a1 1 0 0 1-2 0c0-.4.2-1.1 1.1-2z" />
            </svg>
            <span class="el-color-bar" :style="{ background: elCellBgActive ?? lastCellBgColor }" />
          </button>
          <button :title="$t('table.renumberCol')" @click="elTableRenumberCol()">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round">
              <path d="M2.5 3.2h1v3M2.5 6.2h2M2.3 9.2h2.2l-2.2 2.4h2.2M7 4.7h5M7 10.4h5" />
            </svg>
          </button>
          <i class="et-sep" />
          <button :title="$t('table.deleteTable')" class="danger" @click="elTableDeleteTable()">
            <svg viewBox="0 0 14 14" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h8M5.5 4V2.5h3V4M4 4l.5 7.5h5L10 4M6 6.5v3M8 6.5v3" /></svg>
          </button>
        </template>
      </div>
      <!-- 图片拖拽缩放手柄（2.4）：贴图片右下角，拖动等比缩放，松手落 |WxH| 修饰符 -->
      <div
        v-if="elToolbar?.kind === 'image'"
        class="et-resize-handle"
        :style="resizeHandleStyle"
        :title="$t('img.resize')"
        @mousedown.prevent="onImageResizeStart"
      />
      <Teleport to="body">
        <div
          v-if="elCellBgOpen"
          ref="elCellBgPop"
          class="el-cell-bg-pop"
          :style="{ left: `${elCellBgPos.left}px`, top: `${elCellBgPos.top}px` }"
          @mousedown.prevent
          @contextmenu.prevent
        >
          <ColorPalettePanel
            kind="cellBg"
            :active-color="elCellBgActive"
            @custom-open="onElCellBgCustomOpen"
            @select="onElCellBgSelect"
          />
        </div>
        <div
          v-if="colSettingsOpen"
          ref="colSettingsPop"
          class="col-settings-pop"
          :style="{ left: `${colSettingsPos.left}px`, top: `${colSettingsPos.top}px` }"
          @mousedown.prevent
          @contextmenu.prevent
        >
          <div class="col-settings-head">
            <span class="col-settings-title">{{ $t('table.colSettings') }}</span>
            <span class="col-settings-count">{{ colSettingsItems.length }}</span>
          </div>
          <div class="col-settings-list" :class="{ 'is-reordering': !!colSettingsDrag }">
            <div
              v-for="item in colSettingsItems"
              :key="item.index"
              class="col-settings-item"
              :class="{ 'is-dragging': colSettingsDrag?.from === item.index, 'is-disabled': item.movable === false }"
              :style="colSettingsItemStyle(item.index)"
              :title="$t('table.dragCol')"
              @mousedown="onColSettingsItemMouseDown(item.index, $event)"
            >
              <span class="col-settings-grip" v-html="GRIP_V" />
              <span class="col-settings-name">{{ item.label }}</span>
            </div>
          </div>
        </div>
      </Teleport>
    </div>
  </div>
</template>

<style scoped>
.wysiwyg-wrap {
  height: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.wysiwyg-host {
  flex: 1;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: auto; /* 超宽表格横向滚动，不压扁列 */
  position: relative;
}

/* 元素工具条:贴目标浮动操作条(图片/表格) */
.el-toolbar {
  position: absolute;
  transform: translateX(-50%);
  z-index: 6;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 4px 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 8px 24px rgba(15, 12, 9, 0.28);
}

/* 图片工具条带地址行 → 纵向两行(地址行 + 按钮行);表格仍是单行按钮 */
.el-toolbar.col {
  flex-direction: column;
  align-items: stretch;
  gap: 4px;
  padding: 6px;
}

.et-src {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 2px 4px;
  border-bottom: 1px solid var(--border);
}

.et-src-text {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, Consolas, 'Cascadia Mono', monospace;
  font-size: 11px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: rtl; /* 长路径截头保留尾段(文件名是关键信息) */
  text-align: left;
}

.et-src-copy {
  width: 22px !important;
  height: 22px !important;
  flex-shrink: 0;
}

.et-row {
  display: flex;
  align-items: center;
  gap: 2px;
}

.el-toolbar button {
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  transition: background 0.12s, color 0.12s;
}

.el-toolbar button:hover {
  background: var(--surface-2);
  color: var(--text);
}

.el-toolbar button.danger:hover {
  background: var(--danger);
  color: #fff;
}

.el-toolbar button:disabled {
  opacity: 0.35;
  cursor: default;
}

.el-toolbar button:disabled:hover {
  background: transparent;
  color: var(--text-2);
}

.el-cell-bg-btn {
  position: relative;
}

.el-cell-bg-btn.on {
  background: var(--accent-soft);
  color: var(--accent-strong);
}

.el-color-bar {
  position: absolute;
  left: 5px;
  right: 5px;
  bottom: 2px;
  height: 2.5px;
  border-radius: 2px;
  border: 0.5px solid rgba(0, 0, 0, 0.16);
}

.el-cell-bg-pop {
  position: fixed;
  z-index: 134;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(15, 12, 9, 0.28);
}

.col-settings-pop {
  position: fixed;
  z-index: 134;
  min-width: 196px;
  max-width: 260px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: 0 8px 24px rgba(15, 12, 9, 0.28);
  padding: 6px;
  user-select: none;
}

.col-settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 6px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 4px;
}

.col-settings-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

.col-settings-count {
  font-size: 11px;
  color: var(--text-3);
  padding: 0 5px;
  border-radius: 99px;
  background: var(--bg-soft);
}

.col-settings-list {
  max-height: 260px;
  overflow-y: auto;
  overflow-x: hidden;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 2px 3px;
}

.col-settings-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  height: 30px;
  padding: 0 8px 0 6px;
  border-radius: 7px;
  border: 1px solid transparent;
  color: var(--text);
  font-size: 12.5px;
  cursor: grab;
  will-change: transform;
  transition: background 0.14s ease, color 0.14s ease, border-color 0.14s ease, box-shadow 0.14s ease;
}

.col-settings-list.is-reordering .col-settings-item:not(.is-dragging) {
  opacity: 0.72;
  transition: transform 0.18s cubic-bezier(0.2, 0, 0, 1), opacity 0.14s ease, background 0.14s ease;
}

.col-settings-item:hover {
  background: var(--bg-soft);
}

.col-settings-item.is-disabled {
  opacity: 0.4;
  cursor: default;
}

.col-settings-item.is-disabled .col-settings-grip {
  color: var(--text-2);
  cursor: default;
}

.col-settings-item:hover .col-settings-grip {
  color: var(--text-2);
}

.col-settings-item.is-dragging {
  background: var(--accent-soft);
  border-color: color-mix(in srgb, var(--accent) 28%, transparent);
  color: var(--accent);
  font-weight: 500;
  box-shadow: 0 4px 12px rgba(15, 12, 9, 0.10), 0 1px 3px rgba(15, 12, 9, 0.06);
  cursor: grabbing;
  pointer-events: none;
}

.col-settings-item.is-dragging .col-settings-grip {
  color: var(--accent);
}

.col-settings-grip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--text-3);
  flex-shrink: 0;
  transition: color 0.12s ease;
}

.col-settings-grip :deep(svg) {
  fill: currentColor;
}

.col-settings-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.et-sep {
  width: 1px;
  height: 15px;
  background: var(--border);
  margin: 0 4px;
  flex-shrink: 0;
}

/* 图片悬浮地址:半透明深色 pill 贴图片下缘内侧（压图不压正文,双主题都可读） */
.img-src-tip {
  position: absolute;
  z-index: 5;
  transform: translateY(-100%);
  padding: 3px 9px;
  border-radius: 6px;
  background: rgba(22, 18, 14, 0.82);
  color: #f3ede4;
  border: 1px solid rgba(255, 255, 255, 0.14);
  font-family: ui-monospace, Consolas, 'Cascadia Mono', monospace;
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
  box-shadow: 0 3px 10px rgba(15, 12, 9, 0.25);
}
</style>
