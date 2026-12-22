import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppConfig,
  AppInfo,
  AssocStatus,
  DetachDoc,
  DirEntry,
  DraftPayload,
  InitialDoc,
  MenuCommand,
  PdfExportOptions,
  SearchOptions,
  SearchOutcome,
  SessionPayload,
  UpdateStatePayload,
  WindowPrefs
} from '@shared/types'

/**
 * 原生对话框调用带超时兜底：系统对话框在极端环境（安全软件按路径拦截、
 * 无桌面会话等）可能永不返回，渲染层 await 会永久挂起、连同整条调用链
 * （打开文件/另存为）一起卡死且无任何提示。超时按「取消」处理（null）。
 */
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000

function dialogInvoke<T>(channel: string, timeoutMs: number, ...args: unknown[]): Promise<T | null> {
  const call = ipcRenderer.invoke(channel, ...args) as Promise<T | null>
  return Promise.race([
    call,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs))
  ])
}

/**
 * 渲染进程唯一入口 API。全部走 invoke/on 白名单频道，
 * 不暴露 ipcRenderer 本体、不暴露任意频道字符串拼接调用。
 */
const api = {
  fs: {
    readFile: (path: string): Promise<string> => ipcRenderer.invoke('fs:readFile', path),
    /** 文件修改时间（ms）；文件不存在返回 null */
    mtime: (path: string): Promise<number | null> => ipcRenderer.invoke('fs:mtime', path),
    writeFile: (path: string, content: string): Promise<void> =>
      ipcRenderer.invoke('fs:writeFile', path, content),
    writeFileBinary: (path: string, base64: string): Promise<void> =>
      ipcRenderer.invoke('fs:writeBinary', path, base64),
    readBinary: (path: string): Promise<string> => ipcRenderer.invoke('fs:readBinary', path),
    create: (path: string, isDir: boolean): Promise<void> =>
      ipcRenderer.invoke('fs:create', path, isDir),
    rename: (oldPath: string, newPath: string): Promise<void> =>
      ipcRenderer.invoke('fs:rename', oldPath, newPath),
    delete: (path: string): Promise<void> => ipcRenderer.invoke('fs:delete', path),
    /** 资源管理器中打开并选中该文件/目录（标签右键等） */
    showInFolder: (path: string): Promise<void> => ipcRenderer.invoke('fs:showInFolder', path),
    readDir: (path: string): Promise<DirEntry[]> => ipcRenderer.invoke('fs:readDir', path),
    /** 递归列出工作区全部文件路径（文件树按名筛选用） */
    listFiles: (root: string): Promise<string[]> => ipcRenderer.invoke('fs:listFiles', root)
  },
  /** 工作区跨文件搜索（递归文本文件，限流） */
  search: {
    run: (root: string, query: string, opts: SearchOptions): Promise<SearchOutcome> =>
      ipcRenderer.invoke('search:run', root, query, opts)
  },
  dialog: {
    // 5 分钟：正常用户操作（找文件/输入文件名）远小于该值，超时只兜「对话框没弹出来」的僵死
    openFile: (): Promise<string | null> => dialogInvoke('dialog:openFile', DIALOG_TIMEOUT_MS),
    openFolder: (): Promise<string | null> => dialogInvoke('dialog:openFolder', DIALOG_TIMEOUT_MS),
    /** 块工具栏「插入图片」：选择本地图片文件 */
    openImage: (): Promise<string | null> => dialogInvoke('dialog:openImage', DIALOG_TIMEOUT_MS),
    saveFile: (defaultName?: string, kind: 'md' | 'html' | 'tex' | 'opml' | 'epub' = 'md'): Promise<string | null> =>
      dialogInvoke('dialog:saveFile', DIALOG_TIMEOUT_MS, defaultName, kind)
  },
  export: {
    pdf: (html: string, opts: PdfExportOptions, defaultName?: string): Promise<string | null> =>
      ipcRenderer.invoke('export:pdf', html, opts, defaultName),
    previewPdf: (html: string, opts: PdfExportOptions): Promise<string> =>
      ipcRenderer.invoke('export:previewPdf', html, opts),
    png: (
      html: string,
      defaultName?: string
    ): Promise<{ path: string; truncated: boolean } | null> =>
      ipcRenderer.invoke('export:png', html, defaultName)
  },
  drafts: {
    save: (key: string, payload: DraftPayload): Promise<void> =>
      ipcRenderer.invoke('drafts:save', key, payload),
    list: (): Promise<{ key: string; draft: DraftPayload }[]> => ipcRenderer.invoke('drafts:list'),
    clear: (key: string): Promise<void> => ipcRenderer.invoke('drafts:clear', key),
    clearAll: (): Promise<void> => ipcRenderer.invoke('drafts:clearAll')
  },
  /** 剪贴板（主进程实现）：渲染层 navigator.clipboard 受用户激活/权限限制，
   *  右键菜单这类路径会写不进去或读到旧内容，统一走这里 */
  clipboard: {
    readText: (): Promise<string> => ipcRenderer.invoke('clipboard:read-text'),
    readRich: (): Promise<{ text: string; html: string }> =>
      ipcRenderer.invoke('clipboard:read-rich'),
    writeText: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write-text', text),
    writeRich: (text: string, html?: string): Promise<void> =>
      ipcRenderer.invoke('clipboard:write-rich', text, html)
  },
  /** 跨窗口标签拖拽：主进程登记中转（dataTransfer 跨窗口不可靠） */
  drag: {
    begin: (doc: DetachDoc): void => ipcRenderer.send('drag:begin', doc),
    end: (): void => ipcRenderer.send('drag:end'),
    take: (): Promise<DetachDoc | null> => ipcRenderer.invoke('drag:take'),
    onConsumed: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('drag:consumed', listener)
      return () => ipcRenderer.removeListener('drag:consumed', listener)
    }
  },
  /** 跨窗口文件打开去重：同一文件只允许在一个窗口打开 */
  doc: {
    /** 尝试独占打开：被其他窗口占用时通知对方激活并返回 'elsewhere' */
    tryOpen: (path: string): Promise<'ok' | 'elsewhere'> =>
      ipcRenderer.invoke('doc:tryOpen', path),
    acquire: (path: string): void => ipcRenderer.send('doc:acquire', path),
    release: (path: string): void => ipcRenderer.send('doc:release', path),
    /** 其他窗口请求激活本窗口中该文件的标签 */
    onActivateTab: (cb: (path: string) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, path: string): void => cb(path)
      ipcRenderer.on('doc:activateTab', listener)
      return () => ipcRenderer.removeListener('doc:activateTab', listener)
    }
  },
  /** 窗口会话快照（启动恢复上次打开的文件标签） */
  session: {
    save: (key: string, payload: SessionPayload): Promise<void> =>
      ipcRenderer.invoke('session:save', key, payload),
    load: (): Promise<{ key: string; session: SessionPayload }[]> =>
      ipcRenderer.invoke('session:load'),
    clearOthers: (keepKey: string): Promise<void> =>
      ipcRenderer.invoke('session:clearOthers', keepKey)
  },
  /** 打开文档的外部修改监听（fire-and-forget 注册，变更经 fs:fileChanged 广播） */
  watch: {
    watch: (path: string): void => ipcRenderer.send('fs:watch', path),
    unwatch: (path: string): void => ipcRenderer.send('fs:unwatch', path),
    onFileChanged: (cb: (payload: { path: string }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { path: string }): void =>
        cb(payload)
      ipcRenderer.on('fs:fileChanged', listener)
      return () => ipcRenderer.removeListener('fs:fileChanged', listener)
    },
    /** 工作区目录递归监听：外部增删改后经 fs:wsChanged 广播，文件树据此刷新 */
    watchWorkspace: (root: string): void => ipcRenderer.send('ws:watch', root),
    unwatchWorkspace: (root: string): void => ipcRenderer.send('ws:unwatch', root),
    onWsChanged: (cb: (payload: { root: string }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { root: string }): void =>
        cb(payload)
      ipcRenderer.on('fs:wsChanged', listener)
      return () => ipcRenderer.removeListener('fs:wsChanged', listener)
    }
  },
  app: {
    getConfig: (): Promise<AppConfig> => ipcRenderer.invoke('app:getConfig'),
    setConfig: (patch: Partial<AppConfig>): Promise<AppConfig> =>
      ipcRenderer.invoke('app:setConfig', patch),
    /** 命令行带起的待打开文件（右键/双击关联文件，冷启动暂存），启动时一次性取走 */
    takeLaunchFiles: (): Promise<string[]> => ipcRenderer.invoke('app:takeLaunchFiles'),
    /** 二次启动（右键/双击）投递来的文件，请求本窗口打开 */
    onExternalOpen: (cb: (files: string[]) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, files: string[]): void => cb(files)
      ipcRenderer.on('app:externalOpen', listener)
      return () => ipcRenderer.removeListener('app:externalOpen', listener)
    },
    /** 切换界面语言：主进程同步重建菜单/托盘文案 */
    setLocale: (locale: AppConfig['locale']): Promise<void> =>
      ipcRenderer.invoke('app:setLocale', locale),
    /** 改键录制期间挂起应用菜单（加速器会抢在渲染层之前消费按键） */
    setShortcutsCapture: (on: boolean): void => ipcRenderer.send('app:shortcutsCapture', on),
    /** 主题应用后回写窗口底色：窗口背景与主题内容一致，resize/切换不闪默认色 */
    setThemeBackground: (color: string): void => ipcRenderer.send('app:themeBackground', color),
    /** 关于页：应用版本与运行环境 */
    getInfo: (): Promise<AppInfo> => ipcRenderer.invoke('app:getInfo'),
    /** dev-only：活体菜单加速器快照 / 按命令 id 触发菜单项（真窗口注入不了 OS 键击时验证用） */
    debugMenuAccels: (): Promise<Record<string, string | null>> =>
      ipcRenderer.invoke('app:debugMenuAccels'),
    debugMenuInvoke: (id: string): Promise<boolean> => ipcRenderer.invoke('app:debugMenuInvoke', id),
    /** 窗口私有偏好（纸宽/侧栏宽）：按窗口键存取，不跨窗口同步 */
    getWindowPrefs: (key: string): Promise<WindowPrefs> =>
      ipcRenderer.invoke('app:getWindowPrefs', key),
    setWindowPrefs: (key: string, patch: Partial<WindowPrefs>): Promise<void> =>
      ipcRenderer.invoke('app:setWindowPrefs', key, patch),
    /** 任一窗口改了全局配置后，这里收到最新完整配置（纸宽/侧栏宽不在其中） */
    onConfigChanged: (cb: (cfg: AppConfig) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, cfg: AppConfig): void => cb(cfg)
      ipcRenderer.on('app:configChanged', listener)
      return () => ipcRenderer.removeListener('app:configChanged', listener)
    }
  },
  /** 更新流程：状态单源在主进程，渲染层经 onState 订阅全量快照 */
  update: {
    check: (): Promise<void> => ipcRenderer.invoke('update:check'),
    download: (): Promise<void> => ipcRenderer.invoke('update:download'),
    install: (): Promise<void> => ipcRenderer.invoke('update:install'),
    state: (): Promise<UpdateStatePayload> => ipcRenderer.invoke('update:state'),
    /** 本次启动消费到的更新重启版本号（'' = 非更新重启） */
    restartVersion: (): Promise<string> => ipcRenderer.invoke('update:restartVersion'),
    onState: (cb: (s: UpdateStatePayload) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, s: UpdateStatePayload): void => cb(s)
      ipcRenderer.on('update:state', listener)
      return () => ipcRenderer.removeListener('update:state', listener)
    }
  },
  image: {
    /** 图床上传（PicGo server 协议）：返回 {ok, url} 或 {ok:false, error, code?}，code='unreachable' 表示服务端连不上（PicGo 未启动等）；失败由调用方回退本地 */
    upload: (
      fileName: string,
      dataUrl: string
    ): Promise<{ ok: boolean; url?: string; error?: string; code?: 'unreachable' }> =>
      ipcRenderer.invoke('image:upload', fileName, dataUrl),
    /** 图片右键菜单「转 PicGo 上传」：主进程菜单点击后通知渲染层执行上传+文档替换 */
    onPicgoUploadRequest: (cb: (payload: { src: string }) => void): (() => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { src: string }): void => cb(payload)
      ipcRenderer.on('image:picgo-upload', listener)
      return () => ipcRenderer.removeListener('image:picgo-upload', listener)
    },
    /** 复制图像数据到剪贴板（nativeImage 在主进程），可粘贴进微信等任意应用 */
    copyImage: (src: string): Promise<boolean> => ipcRenderer.invoke('image:copy-image', src),
    /** 资源管理器中打开本地图片所在目录并选中（主进程解 luci-img://） */
    openDir: (src: string): void => ipcRenderer.send('image:open-dir', src)
  },
  plugin: {
    /** 扫描插件目录（清单校验在主进程），返回全部发现的插件（含 error 项） */
    list: (): Promise<import('@shared/types').PluginInfo[]> => ipcRenderer.invoke('plugin:list'),
    /** 读取插件入口源码（字符串）。渲染层 pluginHost 在受控 inkbox API 下执行 */
    readCode: (id: string): Promise<string | null> => ipcRenderer.invoke('plugin:readCode', id),
    /** 打开（不存在则创建）插件目录 */
    openDir: (): Promise<void> => ipcRenderer.invoke('plugin:openDir')
  },
  /** 外部 CSS 主题与全局自定义样式（M3） */
  theme: {
    list: (): Promise<import('@shared/types').ThemeInfo[]> => ipcRenderer.invoke('theme:list'),
    /** 读取主题 CSS 内容（文件名限 themes 目录内白名单名） */
    readCss: (file: string): Promise<string | null> => ipcRenderer.invoke('theme:readCss', file),
    /** 扫描 themes 目录下的字体文件（相对路径列表，设置里下拉选自定义字体） */
    listFonts: (): Promise<string[]> => ipcRenderer.invoke('theme:listFonts'),
    /** 打开（不存在则创建）主题目录 */
    openDir: (): Promise<void> => ipcRenderer.invoke('theme:openDir'),
    /** 主题/字体目录（安装目录/themes） */
    dir: (): Promise<string> => ipcRenderer.invoke('theme:dir'),
    /** 启动自动迁移结果（取一次即清）：null = 本次未迁移 */
    migrationReport: (): Promise<{ moved: number; skipped: number; failed: number } | null> =>
      ipcRenderer.invoke('theme:migrationReport'),
    /** 用户自定义样式表绝对路径（userData/base.user.css） */
    userCssPath: (): Promise<string> => ipcRenderer.invoke('userCss:path'),
    readUserCss: (): Promise<string> => ipcRenderer.invoke('userCss:read'),
    /** 打开（不存在则创建）用户样式表 */
    openUserCss: (): Promise<void> => ipcRenderer.invoke('userCss:open')
  },
  /** 系统文件关联（右键菜单 / 默认应用，注册表 HKCU，免管理员） */
  assoc: {
    status: (): Promise<AssocStatus> => ipcRenderer.invoke('assoc:status'),
    /** 开/关「在 Inkbox 中打开」右键菜单 */
    setContextMenu: (on: boolean): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('assoc:setContextMenu', on),
    /** 把受支持文档类型设为默认用 Inkbox 打开 */
    setDefault: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('assoc:setDefault'),
    /** 打开 Windows 设置→默认应用 */
    openDefaultSettings: (): Promise<void> => ipcRenderer.invoke('assoc:openDefaultSettings')
  },
  win: {
    minimize: (): void => ipcRenderer.send('win:minimize'),
    toggleMaximize: (): void => ipcRenderer.send('win:toggleMaximize'),
    close: (): void => ipcRenderer.send('win:close'),
    /** 固定窗口（始终置顶） */
    toggleAlwaysOnTop: (): void => ipcRenderer.send('win:toggleAlwaysOnTop'),
    /** 拖出标签到新窗口 */
    openDoc: (doc: DetachDoc): void => ipcRenderer.send('win:openDoc', doc),
    /** 打开设置（独立窗口，全应用共用一个实例；已开则聚焦） */
    openSettings: (): void => ipcRenderer.send('win:openSettings'),
    /** 拖入窗口的文件 → 绝对路径（Electron ≥32 移除 File.path，webUtils 仅 preload 侧可用） */
    pathsForFiles: (files: File[]): string[] => files.map((f) => webUtils.getPathForFile(f)),
    /** 启动时一次性取走初始文档与窗口键 */
    takeInitialDoc: (): Promise<InitialDoc> => ipcRenderer.invoke('win:takeInitialDoc'),
    /** 手动关闭握手：未保存检查完成后确认关闭 */
    closeConfirmed: (): Promise<void> => ipcRenderer.invoke('win:closeConfirmed'),
    /** 主进程请求渲染层执行关闭前检查（点标题栏 X） */
    onRequestClose: (cb: () => void): (() => void) => {
      const listener = (): void => cb()
      ipcRenderer.on('app:requestClose', listener)
      return () => ipcRenderer.removeListener('app:requestClose', listener)
    }
  },
  /** 订阅主进程菜单/快捷键命令；返回取消订阅函数 */
  onMenuCommand: (cb: (cmd: MenuCommand) => void): (() => void) => {
    const listener = (_e: Electron.IpcRendererEvent, cmd: MenuCommand): void => cb(cmd)
    ipcRenderer.on('menu:command', listener)
    return () => ipcRenderer.removeListener('menu:command', listener)
  },
  /** 订阅窗口状态（最大化/置顶，自绘标题栏需要） */
  onWinState: (cb: (state: { maximized: boolean; alwaysOnTop: boolean }) => void): (() => void) => {
    const listener = (
      _e: Electron.IpcRendererEvent,
      state: { maximized: boolean; alwaysOnTop: boolean }
    ): void => cb(state)
    ipcRenderer.on('win:state', listener)
    return () => ipcRenderer.removeListener('win:state', listener)
  }
}

export type LuciApi = typeof api
contextBridge.exposeInMainWorld('api', api)
