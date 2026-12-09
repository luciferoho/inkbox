<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useUiStore } from '@/stores/ui'
import { useDocumentsStore } from '@/stores/documents'
import { buildExportHtml } from '@/services/exporter'
import { exportExtraCss } from '@/services/appearance'
import { mdToLaTeX } from '@/services/latex'
import { mdToOPML } from '@/services/opml'
import { buildEpubBase64 } from '@/services/epub'
import {
  loadMermaid,
  withMermaidLock,
  applyMermaidExportConfigInLock,
  configMermaidFor
} from '@/services/mermaid'
import { t } from '@/i18n'
// pdf.js 按需加载 + 独立 worker 资源（Electron iframe 内嵌 PDF 查看器不可靠，自渲染最稳）
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

/** 预览最多渲染的页数（完整内容以导出为准） */
const PREVIEW_MAX_PAGES = 5

/**
 * 导出对话框：左侧设置（文件名/格式/页边距/方向），右侧实时预览实际产物——
 * HTML 直接 srcdoc；PDF 走主进程 printToPDF 返回真实文件交给内置查看器。
 * 设置变化防抖 600ms 重新生成预览。
 */
const ui = useUiStore()
const docs = useDocumentsStore()

type ExportFmt = 'html' | 'pdf' | 'png' | 'latex' | 'opml' | 'epub'
const fmt = ref<ExportFmt>('html')
/** 按标签记忆导出格式：开关弹窗保留所选，关标签即清除（下方 watch 剪枝） */
const fmtByTab = new Map<number, ExportFmt>()
/** 新标签的默认格式 = 列表第一个 */
const FMT_DEFAULT: ExportFmt = 'png'
const margin = ref<'normal' | 'narrow' | 'none'>('normal')
const landscape = ref(false)
const pageNumbers = ref(false)
/** 导出主题（HTML/PNG）：默认跟随应用当前明暗，可手动切换；PDF 固定亮色 */
const exportTheme = ref<'light' | 'dark'>(ui.effectiveTheme)
const fileName = ref('')
const busy = ref(false)
const previewHtml = ref('')
const previewFailed = ref(false)
const generating = ref(false)
/** LaTeX 格式的实时转换预览（等宽文本展示） */
const texPreview = ref('')
const pdfHost = ref<HTMLElement | null>(null)
/** PDF 预览页数提示（超过上限时显示） */
const pdfPageHint = ref('')
/** 导出失败的真实原因（弹窗内醒目展示，不再只靠一闪而过的 Toast） */
const exportError = ref('')

/** 各格式的说明文案键 */
const HINT_KEYS: Record<ExportFmt, string> = {
  html: 'export.hintHtml',
  pdf: 'export.hintPdf',
  png: 'export.hintPng',
  latex: 'export.hintLaTeX',
  opml: 'export.hintOpml',
  epub: 'export.hintEpub'
}

const MARGINS: { key: 'normal' | 'narrow' | 'none'; labelKey: string }[] = [
  { key: 'normal', labelKey: 'export.mNormal' },
  { key: 'narrow', labelKey: 'export.mNarrow' },
  { key: 'none', labelKey: 'export.mNone' }
]

function baseName(name: string): string {
  return name.replace(/\.[^.]+$/, '')
}

function close(): void {
  if (busy.value) return
  ui.exportOpen = false
}

function onKeydown(e: KeyboardEvent): void {
  if (!ui.exportOpen) return
  if (e.key === 'Escape') close()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearPdfHost()
})

function clearPdfHost(): void {
  if (pdfHost.value) pdfHost.value.innerHTML = ''
  pdfPageHint.value = ''
}

/* ---------- 预览生成（防抖 + 序号防竞态） ---------- */
let genTimer: number | undefined
let genSeq = 0

function schedulePreview(): void {
  window.clearTimeout(genTimer)
  genTimer = window.setTimeout(() => void regenerate(), 600)
}

watch([fmt, margin, landscape, pageNumbers, exportTheme], schedulePreview)

/** 对话框每次打开：重置文件名与预览 */
watch(
  () => ui.exportOpen,
  (open) => {
    if (!open) return
    const tab = docs.active
    fileName.value = tab && !tab.isHome ? baseName(tab.name) : ''
    previewHtml.value = ''
    clearPdfHost()
    previewFailed.value = false
    exportError.value = ''
    // 格式跟随当前标签的记忆；没导出过的标签用默认（列表第一个）
    fmt.value = (tab && fmtByTab.get(tab.id)) || FMT_DEFAULT
    window.clearTimeout(genTimer)
    genTimer = window.setTimeout(() => void regenerate(), 150)
  }
)

/* 用户切换格式：记到当前标签名下（关标签时由下面的剪枝清除） */
watch(fmt, (f) => {
  exportError.value = ''
  const tab = docs.active
  if (tab && !tab.isHome) fmtByTab.set(tab.id, f)
})

/* 标签关闭 → 清掉它的格式记忆 */
watch(
  () => docs.tabs.map((t) => t.id),
  (ids) => {
    const alive = new Set(ids)
    for (const key of [...fmtByTab.keys()]) {
      if (!alive.has(key)) fmtByTab.delete(key)
    }
  }
)

/** 导出极性（PDF 恒亮色；HTML/PNG 跟随所选主题） */
function exportIsDark(): boolean {
  return fmt.value !== 'pdf' && exportTheme.value === 'dark'
}

/** 导出排版偏好（设置 → 字号/行距）：与编辑器/预览同一来源，保证产物排版一致 */
function typographyOpts(): { fontSize: number; lineHeight: number } {
  return { fontSize: ui.editorPrefs.fontSize, lineHeight: ui.editorPrefs.lineHeight }
}

/** 导出与当前应用主题极性不一致时重渲染 mermaid：
 *  预览里的图是按应用当前主题渲染的（暗色图 = 深色节点 + 浅色文字），直接放进
 *  白底导出页会变成一坨深色块；且 PDF 打印净化（EXPORT_SANITIZE_PRINT）的
 *  !important 深色规则会命中 foreignObject 内的 HTML 标签，把浅色文字压成深色，
 *  整张图糊成黑块（用户实测）。这里按导出极性用 mermaid.render 重出图。 */
async function renderMermaidForExport(clone: HTMLElement, dark: boolean): Promise<void> {
  const nodes = [...clone.querySelectorAll<HTMLElement>('.mermaid')]
  if (!nodes.length) return
  if ((ui.effectiveTheme === 'dark') === dark) return // 极性一致，直接复用现有 SVG
  const inst = await loadMermaid(dark)
  if (!inst) return
  const jobs: { el: HTMLElement; code: string }[] = []
  for (const el of nodes) {
    // 已渲染节点的 textContent 是 SVG 文本，源码在 data-mermaid-src；未渲染的占位
    // textContent 本身就是源码
    const code = el.getAttribute('data-mermaid-src') || el.textContent || ''
    if (code.trim()) jobs.push({ el, code })
  }
  if (!jobs.length) return
  await withMermaidLock(async () => {
    // 导出专用色板（纯内置、不读应用令牌）：应用当前可能是暗色主题，
    // themeVars 会把暗色令牌盖到亮色板上，渲染出来仍是暗色图
    applyMermaidExportConfigInLock(dark)
    for (let i = 0; i < jobs.length; i++) {
      try {
        const { svg } = await inst.render(`luci-export-${Date.now()}-${i}`, jobs[i].code)
        if (svg && svg.includes('<svg')) jobs[i].el.innerHTML = svg
      } catch {
        /* 单图失败：保留原图，不阻断导出 */
      }
    }
  })
  // 恢复应用当前极性的配置（应用内 DOM 不重画；排串行链避免与渲染轮冲突）
  configMermaidFor(ui.effectiveTheme === 'dark')
}

async function activePreviewHtml(): Promise<string | null> {
  const preview = document.querySelector('.md-preview')
  if (!preview || !preview.innerHTML.trim()) return null
  // 剥离预览专用的代码块 chrome（语言标签栏/复制按钮），导出产物保持纯净结构
  const clone = preview.cloneNode(true) as HTMLElement
  clone.querySelectorAll('.md-code-bar').forEach((el) => el.remove())
  clone.querySelectorAll('.md-code').forEach((el) => el.replaceWith(...el.childNodes))
  // 列宽拖拽是视图态（会话内记忆），不应固化进导出产物：清掉表格/单元格上的
  // 宽度与布局样式，导出页按内容自适应（超宽表格由导出 CSS 兜底换行）
  clone.querySelectorAll('table, th, td').forEach((el) => {
    const s = el as HTMLElement
    s.style.removeProperty('width')
    s.style.removeProperty('min-width')
    s.style.removeProperty('max-width')
    s.style.removeProperty('table-layout')
    if (!s.getAttribute('style')) s.removeAttribute('style')
  })
  // 任务复选框：input 在 PDF 打印路径里会被 Chromium 按原生控件绘制（appearance:none
  // 的自绘方框被丢弃 → 蓝色系统复选框，与主题不符）。导出统一替换成纯 CSS 绘制的
  // span（data-checked 标记状态），屏幕与打印完全一致
  clone.querySelectorAll('input.task-item-checkbox').forEach((el) => {
    const input = el as HTMLInputElement
    const span = document.createElement('span')
    span.className = 'task-item-checkbox'
    span.setAttribute('data-checked', input.checked ? '1' : '0')
    if (input.getAttribute('type')) span.setAttribute('role', 'img')
    span.setAttribute('aria-label', input.checked ? 'checked' : 'unchecked')
    input.replaceWith(span)
  })
  // 亮/暗极性不一致时按导出极性重出 mermaid 图
  await renderMermaidForExport(clone, exportIsDark())
  return clone.innerHTML
}

/* pdf.js 模块懒加载（约 400KB，导出对话框才用到） */
type PdfjsModule = typeof import('pdfjs-dist')
let pdfjsMod: PdfjsModule | null = null

async function loadPdfjs(): Promise<PdfjsModule> {
  pdfjsMod ??= await import('pdfjs-dist')
  pdfjsMod.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
  return pdfjsMod
}

/** 把 base64 PDF 渲染成 A4 页面卡片（canvas），宽自适应预览区。
 *  超采样 2×：按显示宽度 1:1 光栅化时 A4 缩到 ~0.72 倍，字面抗锯齿发糊
 *  （与 DOM 渲染的 PNG 预览并排对比尤其明显）——位图放大一倍再由 CSS 收回
 *  显示尺寸，字缘锐度接近矢量 */
async function renderPdfPreview(b64: string, seq: number): Promise<void> {
  const host = pdfHost.value
  if (!host) return
  const pdfjs = await loadPdfjs()
  if (seq !== genSeq) return
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const doc = await pdfjs.getDocument({ data: bytes }).promise
  if (seq !== genSeq) return
  host.innerHTML = ''
  const total = doc.numPages
  const count = Math.min(total, PREVIEW_MAX_PAGES)
  const width = Math.max(320, host.clientWidth - 56)
  const boost = Math.max(window.devicePixelRatio || 1, 2)
  for (let i = 1; i <= count; i++) {
    const page = await doc.getPage(i)
    const scale = (width / page.getViewport({ scale: 1 }).width) * boost
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    canvas.className = 'pdf-page'
    // 位图按 boost 放大，显示尺寸收回 1×（高由宽等比收敛）
    canvas.style.width = `${width}px`
    canvas.style.height = 'auto'
    // 量宽发生在对话框转场期间（clientWidth 偏大），转场后可能略超内容区——
    // 行内 max-width 收敛显示尺寸（scoped 样式对 JS 动态节点不生效）
    canvas.style.maxWidth = '100%'
    host.appendChild(canvas)
    await page.render({ canvas, viewport }).promise
    if (seq !== genSeq) {
      host.innerHTML = ''
      return
    }
  }
  pdfPageHint.value = total > count ? t('export.pagesHint', { n: count, total }) : ''
}

async function regenerate(): Promise<void> {
  const tab = docs.active
  if (!tab || tab.isHome || !ui.exportOpen) return
  // LaTeX：不需要预览 DOM，直接转 markdown 源码
  if (fmt.value === 'latex') {
    const seq = ++genSeq
    generating.value = true
    clearPdfHost()
    previewHtml.value = ''
    texPreview.value = mdToLaTeX(tab.content)
    previewFailed.value = false
    if (seq === genSeq) generating.value = false
    return
  }
  // OPML：大纲 XML 纯文本预览
  if (fmt.value === 'opml') {
    const seq = ++genSeq
    generating.value = true
    clearPdfHost()
    previewHtml.value = ''
    texPreview.value = mdToOPML(tab.name, tab.content)
    previewFailed.value = false
    if (seq === genSeq) generating.value = false
    return
  }
  const body = await activePreviewHtml()
  if (body === null) {
    previewFailed.value = true
    return
  }
  const seq = ++genSeq
  generating.value = true
  try {
    const html = await buildExportHtml(tab.name, body, { forPrint: fmt.value === 'pdf', theme: exportTheme.value, extraCss: await exportExtraCss(fmt.value === 'pdf' ? 'light' : exportTheme.value), ...typographyOpts() })
    if (seq !== genSeq) return
    if (fmt.value === 'pdf') {
      const b64 = await window.api.export.previewPdf(html, {
        margin: margin.value,
        landscape: landscape.value,
        pageNumbers: pageNumbers.value
      })
      if (seq !== genSeq) return
      previewHtml.value = ''
      previewFailed.value = false
      await renderPdfPreview(b64, seq)
    } else {
      // HTML / PNG 预览直接展示 HTML 版式（PNG 截取的正是这份排版）
      clearPdfHost()
      previewHtml.value = html
      previewFailed.value = false
    }
  } catch (err) {
    if (seq === genSeq) {
      clearPdfHost()
      previewFailed.value = true
      // 预览失败的真实原因也展示出来（否则只剩一句"没有可预览的内容"无从排查）
      exportError.value = err instanceof Error ? err.message : String(err)
    }
    console.error('[export] preview failed:', err)
  } finally {
    if (seq === genSeq) generating.value = false
  }
}

/* ---------- 导出 ---------- */
async function doExport(): Promise<void> {
  const tab = docs.active
  if (!tab || tab.isHome) return
  const name = fileName.value.trim()
  if (!name) {
    ui.showToast(t('export.nameRequired'))
    return
  }
  // LaTeX 直接转 markdown 源码：不依赖预览 DOM（单栏/即显模式也能导出）
  if (fmt.value === 'latex') {
    busy.value = true
    try {
      const tex = mdToLaTeX(tab.content)
      const path = await window.api.dialog.saveFile(`${name}.tex`, 'tex')
      if (!path) return
      await window.api.fs.writeFile(path, tex)
      ui.showToast(t('export.savedLaTeX', { name: path.split(/[\\/]/).pop() }))
      ui.exportOpen = false
    } catch (err) {
      exportError.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
    return
  }
  // OPML：大纲 XML，同样不依赖预览 DOM
  if (fmt.value === 'opml') {
    busy.value = true
    try {
      const xml = mdToOPML(tab.name, tab.content)
      const path = await window.api.dialog.saveFile(`${name}.opml`, 'opml')
      if (!path) return
      await window.api.fs.writeFile(path, xml)
      ui.showToast(t('export.savedOpml', { name: path.split(/[\\/]/).pop() }))
      ui.exportOpen = false
    } catch (err) {
      exportError.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
    return
  }
  // ePub：整档渲染按 H1 分章打成 ZIP 包（二进制 base64 落盘）
  if (fmt.value === 'epub') {
    busy.value = true
    try {
      const sepIdx = Math.max(tab.path?.lastIndexOf('/') ?? -1, tab.path?.lastIndexOf('\\') ?? -1)
      const docDir = sepIdx > 0 && tab.path ? tab.path.slice(0, sepIdx) : null
      const b64 = await buildEpubBase64(tab.name, tab.content, docDir)
      const path = await window.api.dialog.saveFile(`${name}.epub`, 'epub')
      if (!path) return
      await window.api.fs.writeFileBinary(path, b64)
      ui.showToast(t('export.savedEpub', { name: path.split(/[\\/]/).pop() }))
      ui.exportOpen = false
    } catch (err) {
      exportError.value = err instanceof Error ? err.message : String(err)
    } finally {
      busy.value = false
    }
    return
  }
  const body = await activePreviewHtml()
  if (body === null) {
    ui.showToast(t('export.emptyDoc'))
    return
  }
  busy.value = true
  try {
    const html = await buildExportHtml(tab.name, body, { forPrint: fmt.value === 'pdf', theme: exportTheme.value, extraCss: await exportExtraCss(fmt.value === 'pdf' ? 'light' : exportTheme.value), ...typographyOpts() })
    if (fmt.value === 'html') {
      const path = await window.api.dialog.saveFile(`${name}.html`, 'html')
      if (!path) return
      await window.api.fs.writeFile(path, html)
      ui.showToast(t('export.savedHtml', { name: path.split(/[\\/]/).pop() }))
    } else if (fmt.value === 'pdf') {
      const saved = await window.api.export.pdf(
        html,
        { margin: margin.value, landscape: landscape.value, pageNumbers: pageNumbers.value },
        `${name}.pdf`
      )
      if (!saved) return
      ui.showToast(t('export.savedPdf', { name: saved.split(/[\\/]/).pop() }))
    } else {
      const saved = await window.api.export.png(html, `${name}.png`)
      if (!saved) return
      ui.showToast(
        saved.truncated
          ? t('export.pngTruncated')
          : t('export.savedPng', { name: saved.path.split(/[\\/]/).pop() })
      )
    }
    ui.exportOpen = false
  } catch (err) {
    console.error('[export] failed:', err)
    // 弹窗内醒目展示真实原因（此前仅 Toast，还被遮罩盖住）；不再自动关闭弹窗
    exportError.value = err instanceof Error ? err.message : String(err)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="export-dialog">
      <div v-if="ui.exportOpen" class="mask" @click.self="close">
        <section class="dialog" role="dialog" :aria-label="$t('export.title')">
          <!-- 左列：设置 -->
          <div class="settings">
            <h2 class="title">{{ $t('export.title') }}</h2>
            <p class="doc-name" :title="docs.active?.name">{{ docs.active?.name }}</p>

            <label class="field">
              <span class="label">{{ $t('export.fileName') }}</span>
              <input v-model="fileName" class="text-input" spellcheck="false" />
            </label>

            <div class="field">
              <span class="label">{{ $t('export.format') }}</span>
              <div class="seg seg-fmt">
                <button :class="{ on: fmt === 'png' }" @click="fmt = 'png'">PNG</button>
                <button :class="{ on: fmt === 'pdf' }" @click="fmt = 'pdf'">PDF</button>
                <button :class="{ on: fmt === 'html' }" @click="fmt = 'html'">HTML</button>
                <button :class="{ on: fmt === 'latex' }" @click="fmt = 'latex'">LaTeX</button>
                <button :class="{ on: fmt === 'opml' }" @click="fmt = 'opml'">OPML</button>
                <button :class="{ on: fmt === 'epub' }" @click="fmt = 'epub'">ePub</button>
              </div>
            </div>

            <div v-if="fmt === 'png' || fmt === 'html'" class="field">
              <span class="label">{{ $t('export.theme') }}</span>
              <div class="seg">
                <button :class="{ on: exportTheme === 'light' }" @click="exportTheme = 'light'">
                  {{ $t('export.themeLight') }}
                </button>
                <button :class="{ on: exportTheme === 'dark' }" @click="exportTheme = 'dark'">
                  {{ $t('export.themeDark') }}
                </button>
              </div>
            </div>

            <template v-if="fmt === 'pdf'">
              <div class="field">
                <span class="label">{{ $t('export.margin') }}</span>
                <div class="seg">
                  <button
                    v-for="m in MARGINS"
                    :key="m.key"
                    :class="{ on: margin === m.key }"
                    @click="margin = m.key"
                  >
                    {{ $t(m.labelKey) }}
                  </button>
                </div>
              </div>
              <div class="field">
                <span class="label">{{ $t('export.orient') }}</span>
                <div class="seg">
                  <button :class="{ on: !landscape }" @click="landscape = false">{{ $t('export.portrait') }}</button>
                  <button :class="{ on: landscape }" @click="landscape = true">{{ $t('export.landscape') }}</button>
                </div>
              </div>
              <div class="field">
                <span class="label">{{ $t('export.pageNumbers') }}</span>
                <div class="seg">
                  <button :class="{ on: !pageNumbers }" @click="pageNumbers = false">{{ $t('common.off') }}</button>
                  <button :class="{ on: pageNumbers }" @click="pageNumbers = true">{{ $t('common.on') }}</button>
                </div>
              </div>
            </template>

            <p class="hint">{{ $t(HINT_KEYS[fmt]) }}</p>

            <p v-if="exportError" class="error-banner" role="alert">
              {{ $t('export.errorPrefix') }}：{{ exportError }}
            </p>

            <div class="actions">
              <button class="btn cancel" :disabled="busy" @click="close">{{ $t('common.cancel') }}</button>
              <button class="btn ok" :disabled="busy" @click="doExport">
                {{ busy ? $t('export.doing') : $t('export.do') }}
              </button>
            </div>
          </div>

          <!-- 右列：实际产物预览 -->
          <div class="preview">
            <div v-if="generating" class="preview-mask"><span>{{ $t('export.generating') }}</span></div>
            <div v-if="previewFailed" class="preview-mask">
              <span>{{ fmt === 'pdf' ? $t('export.previewFailed') : $t('export.nothingToPreview') }}</span>
            </div>
            <iframe
              v-if="fmt !== 'pdf' && previewHtml"
              class="preview-frame"
              :srcdoc="previewHtml"
              sandbox=""
              :title="$t('export.title')"
            />
            <div v-else-if="fmt === 'pdf'" ref="pdfHost" class="pdf-host">
              <p v-if="pdfPageHint" class="pdf-hint">{{ pdfPageHint }}</p>
            </div>
            <pre v-else-if="fmt === 'latex' || fmt === 'opml'" class="tex-view">{{ texPreview }}</pre>
            <div v-else-if="!generating && !previewFailed" class="preview-empty">{{ $t('export.preparing') }}</div>
          </div>
        </section>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  z-index: 110;
  background: rgba(20, 16, 12, 0.42);
  display: grid;
  place-items: center;
}

.dialog {
  width: min(980px, calc(100vw - 72px));
  height: min(660px, calc(100vh - 96px));
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-l);
  box-shadow: var(--shadow-pop);
  display: flex;
  overflow: hidden;
}

/* ---------- 左列 ---------- */
.settings {
  width: 252px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--surface-2);
  padding: 20px 18px 16px;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
}

.title {
  font-size: 14.5px;
  font-weight: 700;
  margin-bottom: 4px;
}

.doc-name {
  font-size: 11.5px;
  color: var(--text-2);
  margin-bottom: 16px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}

.label {
  font-size: 11.5px;
  color: var(--text-2);
}

.text-input {
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-s);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12.5px;
  width: 100%;
}

.text-input:focus {
  outline: none;
  border-color: var(--accent);
}

.seg {
  display: flex;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  background: var(--bg);
  border: 1px solid var(--border);
}

/* 格式六选一：2×3 网格，按钮多不溢出（图二反馈） */
.seg-fmt {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
}

.seg button {
  flex: 1;
  padding: 5px 8px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  transition: background 0.12s, color 0.12s;
}

.seg button.on {
  background: var(--surface);
  color: var(--accent-strong);
  font-weight: 600;
}

.hint {
  font-size: 11px;
  color: var(--text-2);
  line-height: 1.7;
  background: var(--surface);
  border-radius: var(--radius-s);
  padding: 8px 10px;
  margin-top: auto;
}

/* 导出失败：醒目错误条（Toast 会被遮罩盖住且一闪而过，这里常驻到下次尝试） */
.error-banner {
  margin-top: 12px;
  padding: 9px 11px;
  border-radius: var(--radius-s);
  border: 1px solid color-mix(in srgb, var(--danger) 45%, transparent);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  color: var(--danger);
  font-size: 11.5px;
  line-height: 1.6;
  word-break: break-all;
}

.actions {
  display: flex;
  gap: 10px;
  margin-top: 14px;
}

.btn {
  flex: 1 1 auto;
  min-width: 0;
  height: 34px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  line-height: 1.2;
  border-radius: var(--radius-s);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}

.btn:disabled {
  opacity: 0.55;
  cursor: default;
}

.cancel {
  border: 1px solid var(--border);
  color: var(--text-2);
  background: transparent;
}

.cancel:hover:not(:disabled) {
  border-color: var(--text-2);
  color: var(--text);
}

.ok {
  background: var(--accent);
  color: #fff;
  flex-grow: 1.4;
}

.ok:hover:not(:disabled) {
  background: var(--accent-strong);
}

/* ---------- 右列：预览 ---------- */
.preview {
  flex: 1;
  min-width: 0;
  position: relative;
  background: var(--bg);
  display: flex;
}

.preview-frame {
  flex: 1;
  border: none;
  background: var(--bg);
}

/* PDF 预览：A4 页面卡片纵向排布；灰底 + 页间间隔（WPS 视图风格，
   一眼可辨分页边界，也缓解"页面之间贴在一起显空"的观感） */
.pdf-host {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden; /* 生成期量宽与转场后实际宽度差几 px 时不再出横向滚动条 */
  padding: 24px 28px 32px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 18px;
  background: color-mix(in srgb, var(--text-2) 10%, var(--bg));
  align-items: center;
  gap: 16px;
}

.pdf-host .pdf-page {
  background: #fff;
  border-radius: 2px;
  box-shadow: 0 2px 14px rgba(20, 16, 12, 0.28);
  flex-shrink: 0;
  max-width: 100%; /* 量宽误差兜底：canvas 位图宽略超内容区时按容器收敛 */
  height: auto;
}

/* LaTeX 预览：等宽源码全文 */
.tex-view {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow: auto;
  padding: 20px 24px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

.pdf-hint {
  font-size: 11px;
  color: var(--text-2);
  letter-spacing: 0.5px;
}

.preview-mask {
  position: absolute;
  inset: 0;
  z-index: 2;
  background: color-mix(in srgb, var(--bg) 72%, transparent);
  display: grid;
  place-items: center;
  font-size: 12.5px;
  color: var(--text-2);
}

.preview-empty {
  flex: 1;
  display: grid;
  place-items: center;
  font-size: 12.5px;
  color: var(--text-2);
}

.export-dialog-enter-active,
.export-dialog-leave-active {
  transition: opacity 0.14s ease;
}

.export-dialog-enter-active .dialog,
.export-dialog-leave-active .dialog {
  transition: transform 0.14s ease;
}

.export-dialog-enter-from,
.export-dialog-leave-to {
  opacity: 0;
}

.export-dialog-enter-from .dialog,
.export-dialog-leave-to .dialog {
  transform: translateY(6px) scale(0.97);
}
</style>
