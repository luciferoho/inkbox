import { clipboard, ClipboardItem, ipcMain } from 'electron'

/**
 * 剪贴板读写（主进程权威实现）。
 *
 * 渲染层的 navigator.clipboard 在 Electron 里受用户激活/权限约束：
 * 右键菜单这类路径没有真实键盘激活，write 会被拒绝（剪贴板保留上一次的旧内容，
 * 粘出来就是无关的东西），read 也可能读到过期值。统一走这里。
 *
 * 注意：Electron 44 起主进程 clipboard 已是异步 W3C 风格 API
 * （readText/writeText 返回 Promise，富内容用 write([ClipboardItem])）。
 */
export function registerClipboardIpc(): void {
  ipcMain.handle('clipboard:read-text', async (): Promise<string> => clipboard.readText())
  // 读文本 + HTML：单列/单格单元格复制没有制表符，需要 HTML 表格载荷确认来源
  ipcMain.handle(
    'clipboard:read-rich',
    async (): Promise<{ text: string; html: string }> => {
      let text = ''
      let html = ''
      try {
        const items = await clipboard.read()
        const read = async (item: (typeof items)[number], mime: string): Promise<string> => {
          if (!item.types.includes(mime)) return ''
          try {
            const data: unknown = await item.getType(mime)
            if (typeof data === 'string') return data
            if (data && typeof (data as Blob).text === 'function') {
              return await (data as Blob).text()
            }
          } catch {
            /* 该格式读取失败按空处理 */
          }
          return ''
        }
        for (const item of items) {
          if (!text) text = await read(item, 'text/plain')
          if (!html) html = await read(item, 'text/html')
        }
      } catch {
        /* 富读取失败退回纯文本 */
      }
      if (!text) {
        try {
          text = await clipboard.readText()
        } catch {
          /* ignore */
        }
      }
      return { text, html }
    }
  )
  ipcMain.handle('clipboard:write-text', async (_e, text: string): Promise<void> => {
    await clipboard.writeText(text)
  })
  ipcMain.handle('clipboard:write-rich', async (_e, text: string, html?: string): Promise<void> => {
    if (html) {
      await clipboard.write([
        new ClipboardItem({
          'text/plain': text,
          'text/html': html
        })
      ])
    } else {
      await clipboard.writeText(text)
    }
  })
}
