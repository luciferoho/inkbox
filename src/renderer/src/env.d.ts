/// <reference types="vite/client" />

declare module '*.vue' {  import type { DefineComponent } from 'vue'
  const component: DefineComponent<object, object, unknown>
  export default component
}

/** markdown-it-emoji 词表子路径（包主入口导出的是插件函数，类型未覆盖子路径） */
declare module 'markdown-it-emoji/lib/data/full.mjs' {
  const defs: Record<string, string>
  export default defs
}

/** nspell（hunspell 客户端）：无官方类型 */
declare module 'nspell' {
  interface NspellInstance {
    correct(word: string): boolean
    suggest(word: string): string[]
  }
  const Nspell: new (dictionary: { aff: string; dic: string }) => NspellInstance
  export default Nspell
}

// 与 src/preload/index.ts 暴露的 window.api 保持同步（M1 抽到 @shared 统一）
interface Window {
  api: {
    fs: {
      readFile(path: string): Promise<string>
      /** 文件修改时间（ms）；文件不存在返回 null */
      mtime(path: string): Promise<number | null>
      writeFile(path: string, content: string): Promise<void>
      writeFileBinary(path: string, base64: string): Promise<void>
      readBinary(path: string): Promise<string>
      create(path: string, isDir: boolean): Promise<void>
      rename(oldPath: string, newPath: string): Promise<void>
      delete(path: string): Promise<void>
      /** 资源管理器中打开并选中该文件/目录（标签右键等） */
      showInFolder(path: string): Promise<void>
      readDir(path: string): Promise<import('@shared/types').DirEntry[]>
      listFiles(root: string): Promise<string[]>
    }
    search: {
      run(root: string, query: string, opts: import('@shared/types').SearchOptions): Promise<import('@shared/types').SearchOutcome>
    }
    dialog: {
      openFile(): Promise<string | null>
      openFolder(): Promise<string | null>
      openImage(): Promise<string | null>
      saveFile(defaultName?: string, kind?: 'md' | 'html' | 'tex' | 'opml' | 'epub'): Promise<string | null>
    }
    export: {
      pdf(html: string, opts: import('@shared/types').PdfExportOptions, defaultName?: string): Promise<string | null>
      previewPdf(html: string, opts: import('@shared/types').PdfExportOptions): Promise<string>
      png(html: string, defaultName?: string): Promise<{ path: string; truncated: boolean } | null>
    }
    drafts: {
      save(key: string, payload: import('@shared/types').DraftPayload): Promise<void>
      list(): Promise<{ key: string; draft: import('@shared/types').DraftPayload }[]>
      clear(key: string): Promise<void>
      clearAll(): Promise<void>
    }
    clipboard: {
      readText(): Promise<string>
      readRich(): Promise<{ text: string; html: string }>
      writeText(text: string): Promise<void>
      writeRich(text: string, html?: string): Promise<void>
    }
    drag: {
      begin(doc: import('@shared/types').DetachDoc): void
      end(): void
      take(): Promise<import('@shared/types').DetachDoc | null>
      onConsumed(cb: () => void): () => void
    }
    doc: {
      tryOpen(path: string): Promise<'ok' | 'elsewhere'>
      acquire(path: string): void
      release(path: string): void
      onActivateTab(cb: (path: string) => void): () => void
    }
    session: {
      save(key: string, payload: import('@shared/types').SessionPayload): Promise<void>
      load(): Promise<{ key: string; session: import('@shared/types').SessionPayload }[]>
      clearOthers(keepKey: string): Promise<void>
    }
    watch: {
      watch(path: string): void
      unwatch(path: string): void
      onFileChanged(cb: (payload: { path: string }) => void): () => void
      watchWorkspace(root: string): void
      unwatchWorkspace(root: string): void
      onWsChanged(cb: (payload: { root: string }) => void): () => void
    }
    app: {
      getConfig(): Promise<import('@shared/types').AppConfig>
      setConfig(patch: Partial<import('@shared/types').AppConfig>): Promise<import('@shared/types').AppConfig>
      setLocale(locale: import('@shared/types').AppConfig['locale']): Promise<void>
      setShortcutsCapture(on: boolean): void
      setThemeBackground(color: string): void
      getInfo(): Promise<import('@shared/types').AppInfo>
      debugMenuAccels(): Promise<Record<string, string | null>>
      debugMenuInvoke(id: string): Promise<boolean>
      getWindowPrefs(key: string): Promise<import('@shared/types').WindowPrefs>
      setWindowPrefs(key: string, patch: Partial<import('@shared/types').WindowPrefs>): Promise<void>
      onConfigChanged(cb: (cfg: import('@shared/types').AppConfig) => void): () => void
      /** 命令行带起的待打开文件（右键/双击关联文件），启动时一次性取走 */
      takeLaunchFiles(): Promise<string[]>
      /** 二次启动（右键/双击）投递来的文件，请求本窗口打开 */
      onExternalOpen(cb: (files: string[]) => void): () => void
    }
    image: {
      upload(fileName: string, dataUrl: string): Promise<{ ok: boolean; url?: string; error?: string; code?: 'unreachable' }>
      onPicgoUploadRequest(cb: (payload: { src: string }) => void): () => void
      /** 复制图像数据到剪贴板（可粘贴进微信等任意应用） */
      copyImage(src: string): Promise<boolean>
      /** 资源管理器中打开本地图片所在目录并选中 */
      openDir(src: string): void
    }
    plugin: {
      list(): Promise<import('@shared/types').PluginInfo[]>
      readCode(id: string): Promise<string | null>
      openDir(): Promise<void>
    }
    theme: {
      list(): Promise<import('@shared/types').ThemeInfo[]>
      readCss(file: string): Promise<string | null>
      listFonts(): Promise<string[]>
      openDir(): Promise<void>
      /** 主题/字体目录（安装目录/themes） */
      dir(): Promise<string>
      /** 启动自动迁移结果（取一次即清）：null = 本次未迁移 */
      migrationReport(): Promise<{ moved: number; skipped: number; failed: number } | null>
      userCssPath(): Promise<string>
      readUserCss(): Promise<string>
      openUserCss(): Promise<void>
    }
    /** 系统文件关联（右键菜单 / 默认应用，注册表 HKCU，免管理员） */
    assoc: {
      status(): Promise<import('@shared/types').AssocStatus>
      /** 开/关「在 Inkbox 中打开」右键菜单 */
      setContextMenu(on: boolean): Promise<{ ok: boolean }>
      /** 把受支持文档类型设为默认用 Inkbox 打开 */
      setDefault(): Promise<{ ok: boolean }>
      /** 打开 Windows 设置→默认应用 */
      openDefaultSettings(): Promise<void>
    }
    win: {
      minimize(): void
      toggleMaximize(): void
      toggleAlwaysOnTop(): void
      close(): void
      openDoc(doc: import('@shared/types').DetachDoc): void
      /** 打开设置（独立窗口，全应用共用一个实例；已开则聚焦） */
      openSettings(): void
      takeInitialDoc(): Promise<import('@shared/types').InitialDoc>
      closeConfirmed(): Promise<void>
      onRequestClose(cb: () => void): () => void
      /** 拖入窗口的文件 → 绝对路径（Electron ≥32 移除 File.path） */
      pathsForFiles(files: File[]): string[]
    }
    update: {
      check(): Promise<void>
      download(): Promise<void>
      install(): Promise<void>
      state(): Promise<import('@shared/types').UpdateStatePayload>
      restartVersion(): Promise<string>
      onState(cb: (s: import('@shared/types').UpdateStatePayload) => void): () => void
    }
    onMenuCommand(cb: (cmd: import('@shared/types').MenuCommand) => void): () => void
    onWinState(cb: (state: { maximized: boolean; alwaysOnTop: boolean }) => void): () => void
  }
}
