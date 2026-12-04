import { app, BrowserWindow, protocol, net, session } from 'electron'
import { pathToFileURL } from 'node:url'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createMainWindow, createSplashWindow } from './window'
import { createMenu, setShortcutOverrides } from './menu'
import { registerIpcHandlers } from './ipc'
import { migrateLegacyThemesDir, registerThemeResourceProtocol } from './ipc/themes'
import { deliverFiles, filesFromArgv, pushLaunchFiles } from './shellAssoc'
import { registerImageContextMenu } from './ipc/contextMenu'
import { createTray, markQuitting, resetQuitting, showMainWindow } from './tray'
import { initUpdateController } from './updater'
import { applyLocaleFromConfig } from './i18n'
import { getConfig, syncNativeTheme } from './ipc/config'
import { detectAbnormalExitAndMark, markCleanExit } from './session'

// 单实例：再次点击桌面图标/启动应用时，聚焦现有窗口而不是开新窗口
// INKBOX_TEST_UPDATE=1（更新链路诊断）：改用独立 userData，不与安装版抢单实例锁
// INKBOX_USER_DATA=<dir>：通用并行实例入口（如验证实例与日常实例共存）
if (process.env.INKBOX_TEST_UPDATE === '1') {
  const testDir = join(app.getPath('appData'), 'Inkbox-UpdaterTest')
  mkdirSync(testDir, { recursive: true })
  app.setPath('userData', testDir)
} else if (process.env.INKBOX_USER_DATA) {
  const dir = process.env.INKBOX_USER_DATA
  mkdirSync(dir, { recursive: true })
  app.setPath('userData', dir)
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  // 右键「在 Inkbox 中打开」/双击关联文件带起的命令行文件：冷启动暂存，
  // 渲染层就绪后经 app:takeLaunchFiles 取走打开
  pushLaunchFiles(filesFromArgv(process.argv))
  app.on('second-instance', (_e, argv: string[]) => {
    // 已有实例在跑：文件投递给唤起的编辑窗口打开
    deliverFiles(showMainWindow(), filesFromArgv(argv))
  })

  // 主题资源协议（M3）：standard + fetchable，CSS url()/导出管线 fetch 都能用；
  // 必须在 app ready 前注册
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'theme-resource',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ])

  // 禁用沙箱外的特权页面，收敛安全面
  app.enableSandbox()

  // 开发期固定调试端口：CDP 直连真实窗口排查渲染层问题（打包版不开启）
  if (!app.isPackaged) {
    app.commandLine.appendSwitch('remote-debugging-port', '9222')
  }

  // 拼写检查（4.2）：强制走 hunspell 引擎——Windows 上 Chromium 默认用系统
  // 拼写 API，系统语言不含英文时英文词不会被检查（实测无波浪线且词典不下载）；
  // 禁用 WinSpellChecker 特性回退 hunspell + bdic 词典路线
  app.commandLine.appendSwitch('disable-features', 'WinSpellChecker')

  /** 应用由 Luci 更名 Inkbox：迁移旧 userData 里的配置，避免主题/最近文件丢失 */
  function migrateLegacyConfig(): void {
    const cfg = join(app.getPath('userData'), 'config.json')
    if (existsSync(cfg)) return
    for (const legacyName of ['Luci', 'luci']) {
      const legacy = join(app.getPath('appData'), legacyName, 'config.json')
      if (existsSync(legacy)) {
        mkdirSync(app.getPath('userData'), { recursive: true })
        try {
          copyFileSync(legacy, cfg)
        } catch {
          /* 迁移失败不阻塞启动，用户只是丢了偏好设置 */
        }
        return
      }
    }
  }

  app.whenReady().then(async () => {
    // 开屏窗最先创建：应用就绪即有视觉反馈（主窗口要等渲染层整包加载）
    createSplashWindow()
    migrateLegacyConfig()
    // 主题/字体旧位置（C 盘 userData/themes）→ 安装目录/themes 自动迁移
    migrateLegacyThemesDir()
    // 拼写检查（4.2）：session 级开关与词典串行启用（两者相对顺序必须保持，
    // 乱序会让词典下载不被触发），但**不 await**——之前串行 await 在这里
    // 阻塞主窗口创建一秒以上（感知启动慢的主因）；编辑器挂载远晚于窗口
    // 创建，拼写会话在此之前就绪即可
    void (async () => {
      try {
        await session.defaultSession.setSpellCheckerEnabled(true)
        await session.defaultSession.setSpellCheckerLanguages(['en-US'])
      } catch {
        /* 拼写检查不可用不阻塞启动 */
      }
    })()
    // 先检测上次是否异常退出（崩溃/强杀），再留下本次运行锁
    detectAbnormalExitAndMark()
    // 语言偏好要在创建菜单/托盘之前生效
    applyLocaleFromConfig(() => getConfig().locale ?? 'system')
    // 明暗偏好同步 nativeTheme：窗口边框/DWM 明暗随应用主题（暗色主题不露浅色边框）
    syncNativeTheme(getConfig().theme)
    registerIpcHandlers()
    // 图片右键菜单（复制图像 / 打开目录 / 转 PicGo 上传）
    registerImageContextMenu()

    // 本地图片协议：预览里的相对路径图片映射为 luci-img://<绝对路径>
    protocol.handle('luci-img', (request) => {
      const filePath = decodeURIComponent(request.url.replace(/^luci-img:\/\//, ''))
      return net.fetch(pathToFileURL(filePath).toString())
    })

    // 主题资源协议（M3）：主题 CSS 里相对 url() 的字体/图片
    registerThemeResourceProtocol()

    const win = createMainWindow()
    // 快捷键覆盖表先于菜单注入（6.7 自定义加速键随启动生效）
    setShortcutOverrides(getConfig().shortcuts)
    createMenu(win)
    createTray()
    // 启动 10s 后检查更新（GitHub Releases 有新版本才提示，未配置/失败静默）
    initUpdateController()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        resetQuitting()
        const w = createMainWindow()
        createMenu(w)
      }
    })
  })

  app.on('before-quit', () => {
    // 置位后窗口 close/closed 钩子放行：托盘隐藏模式可真正退出，会话文件保留
    markQuitting()
    markCleanExit()
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })
}
