import { useUiStore } from '@/stores/ui'
import { useDocumentsStore } from '@/stores/documents'
import { t } from '@/i18n'

/**
 * 图片粘贴/拖拽/插入的共享上传链路：
 * - 开启图床（PicGo server）先传图床，成功返回远端链接
 * - 未开启/失败回退文档旁 .assets 落盘
 * 供源码编辑器（CodeMirror）与即显编辑器（Milkdown）共用。
 */

export function fileExt(mime: string): string {
  const map: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/svg+xml': 'svg'
  }
  return map[mime] ?? 'png'
}

/** 文件名 → MIME（工具条插入本地图片用；未知扩展按 png） */
export function mimeFromName(name: string): string {
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml'
  }
  return map[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/png'
}

/** 文档旁的 .assets 目录信息：`dir` 为文档所在目录，`assetsDir` 为资源目录名 */
export function assetsDirFor(docPath: string): { dir: string; assetsDir: string } {
  const sepIdx = Math.max(docPath.lastIndexOf('/'), docPath.lastIndexOf('\\'))
  const dir = sepIdx > 0 ? docPath.slice(0, sepIdx) : '.'
  const base = (docPath.split(/[\\/]/).pop() ?? 'doc').replace(/\.[^.]+$/, '')
  return { dir, assetsDir: `${base}.assets` }
}

/** 图片落盘前确保文档有路径：未保存（含新文档）时自动走「另存为」，
 *  用户选定路径后返回 true（粘贴/插入随之继续，不再要求手动先保存再贴一遍）。
 *  取消另存为或主页态返回 false，由调用方维持「请先保存」提示 */
export async function ensureDocSaved(): Promise<boolean> {
  const docs = useDocumentsStore()
  const tab = docs.active
  if (!tab || tab.isHome) return false
  if (tab.path) return true
  await docs.save() // 无路径 → saveTab 弹另存为对话框
  return !!docs.active?.path
}

/** 相对图片路径 → luci-img:// 绝对协议（即显数据层约定,渲染才找得到本地文件） */
export function toLuciImgUrl(docPath: string, relative: string): string {
  const sepIdx = Math.max(docPath.lastIndexOf('/'), docPath.lastIndexOf('\\'))
  const dir = sepIdx > 0 ? docPath.slice(0, sepIdx).replace(/\\/g, '/') : null
  if (!dir) return relative
  const abs = `${dir}/${relative.replace(/^\.\//, '')}`
  return (
    'luci-img://' +
    encodeURIComponent(abs).replace(/%2F/gi, '/').replace(/\(/g, '%28').replace(/\)/g, '%29')
  )
}

/** Uint8Array → base64（分段避免 String.fromCharCode 展开上限） */
export function toBase64(buf: Uint8Array): string {
  let bin = ''
  for (let k = 0; k < buf.length; k += 0x8000) {
    bin += String.fromCharCode(...buf.subarray(k, k + 0x8000))
  }
  return btoa(bin)
}

/** 粘贴/拖拽/插入的图片文件抽象 */
export interface FileEntry {
  name: string
  type: string
}

/* ---------- base64 嵌入：大图压缩 ----------
 * 嵌入模式把图片字节直接写进文档，截图类 PNG 动辄数 MB。超过阈值的大图先
 * 解码重编成有损 WebP，仅当结果更小时才采用（绝不反向膨胀）；GIF 会丢动画、
 * SVG 是矢量文本，均跳过；小图保持原始字节不动。 */
const EMBED_COMPRESS_MIN_BYTES = 128 * 1024
const EMBED_COMPRESS_QUALITY = 0.85

function compressible(mime: string): boolean {
  return ['image/png', 'image/jpeg', 'image/webp', 'image/bmp'].includes(mime)
}

/** 大图 → WebP 重编码；不足阈值、结果没变小或解码失败时返回 null（维持原图） */
async function compressForEmbed(
  buf: Uint8Array,
  mime: string
): Promise<{ buf: Uint8Array; mime: string } | null> {
  if (buf.length <= EMBED_COMPRESS_MIN_BYTES || !compressible(mime)) return null
  try {
    const bmp = await createImageBitmap(new Blob([buf.slice()], { type: mime }))
    const canvas = document.createElement('canvas')
    canvas.width = bmp.width
    canvas.height = bmp.height
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bmp, 0, 0)
    bmp.close()
    const out = await new Promise<Blob | null>((res) =>
      canvas.toBlob(res, 'image/webp', EMBED_COMPRESS_QUALITY)
    )
    if (!out || out.size >= buf.length) return null
    return { buf: new Uint8Array(await out.arrayBuffer()), mime: 'image/webp' }
  } catch (err) {
    console.warn('[editor] embed compress failed, keep original:', err)
    return null
  }
}

/**
 * 单张图片落点：base64 嵌入模式优先（data: 链接直接进文档，大图自动转 WebP 压缩）；
 * 否则开启图床上传先传 PicGo server（成功返回远端链接）；
 * 未开启/失败回退本地 .assets 落盘。null = 后两条路都失败（调用方跳过该图）。
 * 失败/成功均以 toast 呈现（imageEmbedded/imageUploaded/imageUploadFailed/picgoUnreachable/imageSaveFailed）。
 * 本函数不 reject：上传链路的任何异常都归一化为回退本地,调用方的占位符/遮罩总能收尾。
 */
export async function persistImage(
  file: FileEntry,
  buf: Uint8Array,
  docPath: string
): Promise<string | null> {
  const ui = useUiStore()
  const { dir, assetsDir } = assetsDirFor(docPath)
  // base64 嵌入模式：不落盘、不传图床，data: 链接直接写进 markdown（自包含、可随文档走）
  if (ui.upload.embedBase64) {
    const comp = await compressForEmbed(buf, file.type)
    const name = comp ? file.name.replace(/\.[^.]+$/, '.webp') : file.name
    const type = comp ? comp.mime : file.type
    const data = comp ? comp.buf : buf
    ui.showToast(t('editor.imageEmbedded', { name }))
    return `![${name}|center](data:${type || 'image/png'};base64,${toBase64(data)})`
  }
  const name = file.name
  if (ui.upload.enabled) {
    let res: { ok: boolean; url?: string; error?: string; code?: 'unreachable' }
    try {
      res = await window.api.image.upload(name, `data:${file.type};base64,${toBase64(buf)}`)
    } catch (err) {
      // IPC reject 兜底（正常失败已在主进程归一化为 {ok:false}）
      console.warn('[editor] image upload ipc rejected:', err)
      res = { ok: false, error: String(err) }
    }
    // 双保险：主进程未升级时拿不到 code,从错误串里识别连接拒绝/超时
    if (!res.ok && res.code !== 'unreachable' && res.error) {
      const e = res.error
      if (/ERR_CONNECTION_REFUSED|ECONNREFUSED/i.test(e)) res = { ...res, code: 'unreachable' }
    }
    if (res.ok && res.url) {
      ui.showToast(t('editor.imageUploaded', { name }))
      return `![${name}|center](${res.url})`
    }
    console.warn('[editor] image upload failed, fallback to .assets:', res.error)
    // 服务端连不上（典型：设置了图床但本地 PicGo 没启动）→ 点名提示;其余失败走通用文案
    ui.showToast(
      res.code === 'unreachable' ? t('editor.picgoUnreachable') : t('editor.imageUploadFailed')
    )
  }
  try {
    await window.api.fs.writeFileBinary(`${dir}/${assetsDir}/${name}`, toBase64(buf))
    return `![${name}|center](./${assetsDir}/${name})`
  } catch (err) {
    console.error('[editor] image save failed:', err)
    ui.showToast(t('editor.imageSaveFailed', { name }))
    return null
  }
}
