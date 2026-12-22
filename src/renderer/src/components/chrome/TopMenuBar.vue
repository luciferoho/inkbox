<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useUiStore, type SidebarMode } from '@/stores/ui'
import { useDocumentsStore } from '@/stores/documents'
import { useWorkspaceStore } from '@/stores/workspace'
import { effectiveShortcuts, accelKeys } from '@shared/shortcuts'
import type { EditorMode, MenuCommand, ThemeInfo } from '@shared/types'
import type { EditorView as PMView } from '@milkdown/kit/prose/view'
import { undo as pmUndo, redo as pmRedo } from '@milkdown/kit/prose/history'
import { undo as cmUndo, redo as cmRedo } from '@codemirror/commands'
import { t } from '@/i18n'
import { detectInsertTarget, runInsertCommand } from '@/editor/insert-commands'
import { runFormatBarAction } from '@/editor/format-bar'
import { insertImageFromDisk, uploadAllLocalImages } from '@/editor/insert-image'
import { cmViews } from '@/editor/cm-registry'
import { pmViews } from '@/editor/pm-registry'
import { tryPmSmartPaste } from '@/editor/paste-smart'
import { cmPasteTsv } from '@/editor/tsv-paste'
import { readClipboardRich } from '@/services/clipboard'

type MenuId = 'file' | 'edit' | 'paragraph' | 'format' | 'view' | 'theme' | 'help'

interface MenuItem {
  type?: 'item' | 'sep'
  id?: string
  label?: string
  accel?: string
  checked?: boolean
  disabled?: boolean
  run?: () => void
}

const ui = useUiStore()
const docs = useDocumentsStore()
const ws = useWorkspaceStore()

const openId = ref<MenuId | null>(null)
const barRef = ref<HTMLElement | null>(null)
const popPos = ref({ left: 0, top: 0 })

const MENU_ORDER: MenuId[] = ['file', 'edit', 'paragraph', 'format', 'view', 'theme', 'help']

const topMenus = computed(() => [
  { id: 'file' as MenuId, label: t('menubar.file') },
  { id: 'edit' as MenuId, label: t('menubar.edit') },
  { id: 'paragraph' as MenuId, label: t('menubar.paragraph') },
  { id: 'format' as MenuId, label: t('menubar.format') },
  { id: 'view' as MenuId, label: t('menubar.view') },
  { id: 'theme' as MenuId, label: t('menubar.theme') },
  { id: 'help' as MenuId, label: t('menubar.help') }
])

const effAccels = computed(() => effectiveShortcuts(ui.shortcuts))
function accelOf(cmd: MenuCommand): string {
  const raw = effAccels.value[cmd]
  if (!raw) return ''
  return accelKeys(raw).join('+')
}

const hasDoc = computed(() => Boolean(docs.active && !docs.active.isHome))
const canEdit = computed(() => hasDoc.value && ui.editorMode !== 'preview')
const isWysiwyg = computed(() => hasDoc.value && ui.editorMode === 'wysiwyg')

function execInsert(id: string): void {
  const target = detectInsertTarget()
  if (target.kind === 'none') return
  runInsertCommand(id, target)
}

function execFormat(id: string): void {
  runFormatBarAction(id)
}

/* ---------- 编辑菜单的真实编辑命令（PM / CM 双端） ---------- */

type CMView = NonNullable<ReturnType<typeof cmViews>[number]>

function livePm(): PMView | null {
  const list = pmViews().filter((v) => v.dom && v.dom.isConnected)
  return list.find((v) => v.hasFocus()) ?? list.pop() ?? null
}

function liveCm(): CMView | null {
  const list = cmViews().filter((v) => v && v.dom && v.dom.isConnected)
  return list.find((v) => v.hasFocus) ?? list.pop() ?? null
}

function activeEditor(): 'pm' | 'cm' | null {
  if (livePm()) return 'pm'
  return liveCm() ? 'cm' : null
}

function selNonEmpty(): boolean {
  const kind = activeEditor()
  if (kind === 'pm') {
    const v = livePm()
    return v ? !v.state.selection.empty : false
  }
  if (kind === 'cm') {
    const v = liveCm()
    return v ? !v.state.selection.main.empty : false
  }
  return false
}

function canUndo(): boolean {
  const kind = activeEditor()
  if (kind === 'pm') {
    const v = livePm()
    return v ? pmUndo(v.state) : false
  }
  if (kind === 'cm') {
    const v = liveCm()
    return v ? cmUndo({ state: v.state }) : false
  }
  return false
}

function canRedo(): boolean {
  const kind = activeEditor()
  if (kind === 'pm') {
    const v = livePm()
    return v ? pmRedo(v.state) : false
  }
  if (kind === 'cm') {
    const v = liveCm()
    return v ? cmRedo({ state: v.state }) : false
  }
  return false
}

function execUndo(): void {
  if (activeEditor() === 'pm') {
    const v = livePm()
    if (v) pmUndo(v.state, v.dispatch)
  } else {
    const v = liveCm()
    if (v) cmUndo(v)
  }
}

function execRedo(): void {
  if (activeEditor() === 'pm') {
    const v = livePm()
    if (v) pmRedo(v.state, v.dispatch)
  } else {
    const v = liveCm()
    if (v) cmRedo(v)
  }
}

function execClipboard(kind: 'cut' | 'copy' | 'selectAll'): void {
  // execCommand 需要在可编辑元素持焦时才生效；菜单栏 mousedown.prevent 已保住编辑器焦点
  try {
    document.execCommand(kind)
  } catch {
    /* ignore */
  }
}

async function execPaste(): Promise<void> {
  const kind = activeEditor()
  if (!kind) return
  try {
    const { text, html } = await readClipboardRich()
    if (!text) return
    if (kind === 'pm') {
      const view = livePm()
      if (!view) return
      if (tryPmSmartPaste(view, text, html)) return
      const { from, to } = view.state.selection
      view.dispatch(view.state.tr.insertText(text, from, to))
    } else {
      const view = liveCm()
      if (!view) return
      if (cmPasteTsv(view, text, html)) return
      const head = view.state.selection.main.head
      view.dispatch(
        view.state.update({
          changes: { from: head, insert: text },
          selection: { anchor: head + text.length }
        })
      )
    }
  } catch {
    /* 剪贴板不可用：静默 */
  }
}

function setMode(mode: EditorMode): void {
  ui.setEditorMode(mode)
}

function openSidebarTab(mode: SidebarMode): void {
  // 与状态栏/快捷键同语义：已在目标面板且侧栏展开 = 折叠；否则切换并确保展开
  if (mode === 'search') {
    ui.toggleSearchPanel()
    return
  }
  if (ui.sidebarOpen && ui.sidebarMode === mode) {
    ui.toggleSidebar()
    return
  }
  ui.setSidebarMode(mode)
  if (!ui.sidebarOpen) ui.toggleSidebar()
}

/** 已安装主题（打开主题菜单时从主进程扫描），按 family 聚合 */
const themeList = ref<ThemeInfo[]>([])

const themeFamilies = computed(() => {
  const map = new Map<string, ThemeInfo[]>()
  for (const x of themeList.value) {
    const arr = map.get(x.family)
    if (arr) arr.push(x)
    else map.set(x.family, [x])
  }
  return [...map.values()]
})

const currentItems = computed<MenuItem[]>(() => {
  const id = openId.value
  if (!id) return []
  const sep: MenuItem = { type: 'sep' }

  if (id === 'file') {
    return [
      { label: t('sc.newDoc'), accel: accelOf('file:new'), run: () => docs.newDoc() },
      { label: t('sc.openFile'), accel: accelOf('file:open'), run: () => void docs.openFile() },
      { label: t('sc.openFolder'), accel: accelOf('file:openFolder'), run: () => void ws.openFolder() },
      { label: t('sc.quickOpen'), accel: accelOf('file:quickOpen'), run: () => ui.toggleQuickOpen() },
      sep,
      { label: t('sc.save'), accel: accelOf('file:save'), disabled: !hasDoc.value, run: () => void docs.save() },
      { label: t('sc.saveAs'), accel: accelOf('file:saveAs'), disabled: !hasDoc.value, run: () => void docs.save(true) },
      { label: t('sc.export'), accel: accelOf('file:export'), disabled: !hasDoc.value, run: () => ui.openExport() }
    ]
  }

  if (id === 'edit') {
    const editCtx = canEdit.value && activeEditor() !== null
    const hasSel = editCtx && selNonEmpty()
    return [
      { label: t('menubar.undo'), accel: 'Ctrl+Z', disabled: !editCtx || !canUndo(), run: () => execUndo() },
      { label: t('menubar.redo'), accel: 'Ctrl+Y', disabled: !editCtx || !canRedo(), run: () => execRedo() },
      sep,
      { label: t('menubar.cut'), accel: 'Ctrl+X', disabled: !hasSel, run: () => execClipboard('cut') },
      { label: t('menubar.copy'), accel: 'Ctrl+C', disabled: !hasSel, run: () => execClipboard('copy') },
      { label: t('menubar.paste'), accel: 'Ctrl+V', disabled: !editCtx, run: () => void execPaste() },
      { label: t('menubar.selectAll'), accel: 'Ctrl+A', disabled: !editCtx, run: () => execClipboard('selectAll') },
      sep,
      { label: t('sc.find'), accel: accelOf('edit:find'), disabled: !hasDoc.value, run: () => ui.requestFind() },
      // 侧栏关闭时也要能拉起搜索面板（toggleSearchPanel 在收起状态下只切模式不开侧栏）
      { label: t('sc.workspaceSearch'), accel: accelOf('view:toggleSearch'), run: () => openSidebarTab('search') }
    ]
  }

  if (id === 'paragraph') {
    // 与右键「插入」子菜单/插入面板同源同序（INSERT_COMMANDS 同一词条 ip.*），方便形成肌肉记忆
    return [
      { label: t('menubar.heading', { n: 1 }), accel: 'Ctrl+1', disabled: !isWysiwyg.value, run: () => execFormat('h1') },
      { label: t('menubar.heading', { n: 2 }), accel: 'Ctrl+2', disabled: !isWysiwyg.value, run: () => execFormat('h2') },
      { label: t('menubar.heading', { n: 3 }), accel: 'Ctrl+3', disabled: !isWysiwyg.value, run: () => execFormat('h3') },
      { label: t('menubar.heading', { n: 4 }), accel: 'Ctrl+4', disabled: !isWysiwyg.value, run: () => execFormat('h4') },
      { label: t('menubar.heading', { n: 5 }), accel: 'Ctrl+5', disabled: !isWysiwyg.value, run: () => execFormat('h5') },
      { label: t('menubar.heading', { n: 6 }), accel: 'Ctrl+6', disabled: !isWysiwyg.value, run: () => execFormat('h6') },
      { label: t('menubar.paragraphBody'), accel: 'Ctrl+0', disabled: !isWysiwyg.value, run: () => execFormat('p') },
      sep,
      { label: t('ip.table'), accel: 'Ctrl+T', disabled: !canEdit.value, run: () => execInsert('table') },
      { label: t('ip.codeBlock'), accel: 'Ctrl+Shift+K', disabled: !canEdit.value, run: () => execInsert('codeBlock') },
      { label: t('ip.math'), accel: 'Ctrl+Shift+M', disabled: !canEdit.value, run: () => execInsert('math') },
      { label: t('ip.mermaid'), disabled: !canEdit.value, run: () => execInsert('mermaid') },
      { label: t('ip.image'), accel: accelOf('file:insertImage'), disabled: !canEdit.value, run: () => void insertImageFromDisk() },
      { label: t('ip.link'), accel: 'Ctrl+K', disabled: !canEdit.value, run: () => execInsert('link') },
      { label: t('ip.quote'), disabled: !canEdit.value, run: () => execInsert('quote') },
      { label: t('ip.olList'), disabled: !canEdit.value, run: () => execInsert('olList') },
      { label: t('ip.ulList'), disabled: !canEdit.value, run: () => execInsert('ulList') },
      { label: t('ip.taskList'), disabled: !canEdit.value, run: () => execInsert('taskList') },
      { label: t('ip.toc'), disabled: !canEdit.value, run: () => execInsert('toc') },
      { label: t('ip.footnote'), disabled: !canEdit.value, run: () => execInsert('footnote') },
      { label: t('ip.hr'), disabled: !canEdit.value, run: () => execInsert('hr') },
      { label: t('ip.emoji'), disabled: !canEdit.value, run: () => execInsert('emoji') },
      { label: t('ip.date'), disabled: !canEdit.value, run: () => execInsert('date') },
      sep,
      { label: t('sc.insertPanel'), accel: accelOf('file:insertPanel'), disabled: !canEdit.value, run: () => ui.toggleInsertPanel() },
      { label: t('sc.uploadImages'), accel: accelOf('file:uploadImages'), disabled: !hasDoc.value, run: () => void uploadAllLocalImages() }
    ]
  }

  if (id === 'format') {
    // action id 与 format-bar.ts 的 mark 名一致（strong/emphasis/strike_through/inlineCode/mark）
    return [
      { label: t('menubar.bold'), accel: 'Ctrl+B', disabled: !isWysiwyg.value, run: () => execFormat('strong') },
      { label: t('menubar.italic'), accel: 'Ctrl+I', disabled: !isWysiwyg.value, run: () => execFormat('emphasis') },
      { label: t('menubar.strike'), accel: 'Ctrl+Shift+X', disabled: !isWysiwyg.value, run: () => execFormat('strike_through') },
      { label: t('menubar.inlineCode'), accel: 'Ctrl+Shift+C', disabled: !isWysiwyg.value, run: () => execFormat('inlineCode') },
      { label: t('menubar.highlight'), disabled: !isWysiwyg.value, run: () => execFormat('mark') }
    ]
  }

  if (id === 'view') {
    return [
      { label: t('menubar.modeWysiwyg'), checked: ui.editorMode === 'wysiwyg', run: () => setMode('wysiwyg') },
      { label: t('menubar.modeEdit'), checked: ui.editorMode === 'edit', run: () => setMode('edit') },
      { label: t('menubar.modeSplit'), checked: ui.editorMode === 'split', run: () => setMode('split') },
      { label: t('menubar.modePreview'), checked: ui.editorMode === 'preview', run: () => setMode('preview') },
      sep,
      { label: t('sc.toggleSidebar'), accel: accelOf('view:toggleSidebar'), checked: ui.sidebarOpen, run: () => ui.toggleSidebar() },
      { label: t('menubar.panelOutline'), checked: ui.sidebarOpen && ui.sidebarMode === 'outline', run: () => openSidebarTab('outline') },
      { label: t('menubar.panelWorkspace'), checked: ui.sidebarOpen && ui.sidebarMode === 'files', run: () => openSidebarTab('files') },
      { label: t('menubar.panelSearch'), checked: ui.sidebarOpen && ui.sidebarMode === 'search', run: () => openSidebarTab('search') },
      sep,
      { label: t('sc.focus'), accel: accelOf('view:toggleFocus'), checked: ui.focusMode, run: () => ui.toggleFocus() },
      { label: t('sc.typewriter'), accel: accelOf('view:toggleTypewriter'), checked: ui.typewriterMode, run: () => ui.toggleTypewriter() },
      { label: t('sc.zen'), accel: accelOf('view:toggleZen'), checked: ui.zenMode, run: () => ui.toggleZen() },
      sep,
      {
        label: t('sc.toggleTheme'),
        accel: accelOf('view:toggleTheme'),
        disabled: ui.themeSwitchLocked,
        run: () => void ui.toggleTheme()
      },
      { label: t('sc.shortcutPanel'), accel: accelOf('view:toggleShortcuts'), checked: ui.shortcutPanelOpen, run: () => ui.toggleShortcutPanel() }
    ]
  }

  if (id === 'theme') {
    const applyFamily = (key: string): void => {
      const fam = themeList.value.filter((x) => x.family === key)
      const hasPair = fam.some((x) => x.variant === 'light') && fam.some((x) => x.variant === 'dark')
      // 有浅/深成对跟随明暗；单变体/配色族先取 auto，配色族进入设置钉颜色
      const variant = key && !hasPair && !fam.some((x) => x.colorFamily) ? (fam[0]?.variantKey ?? 'auto') : 'auto'
      void ui.setAppearance({ themeCss: key, themeVariant: variant })
    }
    const items: MenuItem[] = [
      {
        label: t('menubar.themeBuiltin'),
        checked: !ui.appearance.themeCss,
        run: () => applyFamily('')
      }
    ]
    if (themeFamilies.value.length > 0) {
      items.push(sep)
      for (const files of themeFamilies.value) {
        const key = files[0].family
        const active = ui.appearance.themeCss === key
        items.push({
          label: key,
          checked: active,
          disabled: active && files.length === 1,
          run: () => applyFamily(key)
        })
      }
    }
    items.push(
      sep,
      { label: t('menubar.openThemesDir'), run: () => void window.api.theme.openDir() },
      { label: t('menubar.moreThemes'), run: () => ui.openSettings() }
    )
    return items
  }

  if (id === 'help') {
    return [
      { label: t('sc.markdownHelp'), accel: accelOf('help:markdown'), run: () => docs.openMarkdownHelp() },
      { label: t('menubar.sampleDoc'), run: () => docs.openSample() },
      { label: t('sc.shortcutPanel'), accel: accelOf('view:toggleShortcuts'), run: () => ui.toggleShortcutPanel() },
      sep,
      {
        label: t('menubar.checkUpdate'),
        run: () => {
          ui.updateCheckByUser = true
          void window.api.update.check()
        }
      }
    ]
  }

  return []
})

function positionFor(id: MenuId): void {
  const btn = barRef.value?.querySelector<HTMLElement>(`[data-menu="${id}"]`)
  if (!btn) return
  const r = btn.getBoundingClientRect()
  const left = Math.max(6, Math.min(r.left, window.innerWidth - 240))
  popPos.value = { left: Math.round(left), top: Math.round(r.bottom + 2) }
}

function toggleMenu(id: MenuId): void {
  if (openId.value === id) {
    openId.value = null
    return
  }
  if (id === 'theme') {
    void window.api.theme.list().then((list) => {
      themeList.value = list
    })
  }
  openId.value = id
  positionFor(id)
}

function onTriggerEnter(id: MenuId): void {
  if (!openId.value || openId.value === id) return
  if (id === 'theme') {
    void window.api.theme.list().then((list) => {
      themeList.value = list
    })
  }
  openId.value = id
  positionFor(id)
}

function runItem(item: MenuItem): void {
  if (item.disabled || !item.run) return
  openId.value = null
  item.run()
}

function onDocMousedown(e: MouseEvent): void {
  if (!openId.value) return
  const target = e.target as HTMLElement | null
  if (target?.closest('.top-menubar, .top-menu-pop')) return
  openId.value = null
}

function onWinKeydown(e: KeyboardEvent): void {
  if (!openId.value) return
  if (e.key === 'Escape') {
    e.preventDefault()
    openId.value = null
    return
  }
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    e.preventDefault()
    const idx = MENU_ORDER.indexOf(openId.value)
    const next = MENU_ORDER[(idx + (e.key === 'ArrowRight' ? 1 : -1) + MENU_ORDER.length) % MENU_ORDER.length]
    openId.value = next
    positionFor(next)
  }
}

function onWinBlur(): void {
  openId.value = null
}

onMounted(() => {
  document.addEventListener('mousedown', onDocMousedown, true)
  window.addEventListener('keydown', onWinKeydown)
  window.addEventListener('blur', onWinBlur)
})

onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocMousedown, true)
  window.removeEventListener('keydown', onWinKeydown)
  window.removeEventListener('blur', onWinBlur)
})
</script>

<template>
  <nav ref="barRef" class="top-menubar" @mousedown.prevent @dblclick.stop>
    <button
      v-for="m in topMenus"
      :key="m.id"
      type="button"
      class="top-menu-trigger"
      :class="{ active: openId === m.id }"
      :data-menu="m.id"
      @click="toggleMenu(m.id)"
      @mouseenter="onTriggerEnter(m.id)"
    >
      {{ m.label }}
    </button>

    <Teleport to="body">
      <div
        v-if="openId"
        class="top-menu-pop"
        :style="{ left: `${popPos.left}px`, top: `${popPos.top}px` }"
        @mousedown.prevent
        @contextmenu.prevent
      >
        <template v-for="(item, idx) in currentItems" :key="idx">
          <div v-if="item.type === 'sep'" class="top-menu-sep" />
          <button
            v-else
            type="button"
            class="top-menu-item"
            :class="{ disabled: item.disabled }"
            :disabled="item.disabled"
            @click="runItem(item)"
          >
            <span class="top-menu-check">
              <svg v-if="item.checked" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path d="M2.2 6.2 4.8 8.8 9.8 3.4" />
              </svg>
            </span>
            <span class="top-menu-label">{{ item.label }}</span>
            <span v-if="item.accel" class="top-menu-accel">{{ item.accel }}</span>
          </button>
        </template>
      </div>
    </Teleport>
  </nav>
</template>

<style scoped>
.top-menubar {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  margin-left: 6px;
  -webkit-app-region: no-drag;
}

.top-menu-trigger {
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-2);
  font-size: 12px;
  line-height: 24px;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}

.top-menu-trigger:hover,
.top-menu-trigger.active {
  background: var(--bg-soft);
  color: var(--text);
}

.top-menu-trigger.active {
  background: var(--accent-soft);
  color: var(--accent);
}
</style>

<style>
.top-menu-pop {
  position: fixed;
  z-index: 220;
  min-width: 216px;
  max-height: calc(100vh - 52px);
  overflow-y: auto;
  padding: 5px;
  background: var(--surface, var(--bg));
  border: 1px solid var(--border);
  border-radius: 8px;
  box-shadow: 0 10px 28px rgba(15, 12, 9, 0.22), 0 2px 6px rgba(15, 12, 9, 0.1);
  user-select: none;
}

.top-menu-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
  opacity: 0.7;
}

.top-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 8px 0 6px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
  transition: background 0.1s ease, color 0.1s ease;
}

.top-menu-item:hover:not(:disabled) {
  background: var(--accent-soft);
  color: var(--accent);
}

.top-menu-item.disabled,
.top-menu-item:disabled {
  opacity: 0.42;
  cursor: default;
}

.top-menu-check {
  width: 14px;
  height: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  color: var(--accent);
}

.top-menu-label {
  flex: 1;
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.top-menu-accel {
  margin-left: 16px;
  font-size: 11px;
  color: var(--text-3);
  font-family: ui-monospace, Consolas, 'Cascadia Mono', monospace;
  flex-shrink: 0;
}

.top-menu-item:hover:not(:disabled) .top-menu-accel {
  color: var(--accent);
  opacity: 0.85;
}
</style>
