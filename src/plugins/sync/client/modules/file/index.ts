import { stat, readFile } from '@/utils/fs'
import { getEntries } from '@/core/syncFile'

/**
 * 暴露给服务端调用：本机可用文件清单与分块读取（互补同步，PC 服务端缺文件时来拉）
 */

// 读缓存：分块读取时避免每块整文件 base64 重读
let readCache: { key: string, b64: string, size: number, at: number } | null = null

const getReadCache = async(key: string) => {
  if (readCache && readCache.key == key && Date.now() - readCache.at < 5000) return readCache
  const entries = await getEntries()
  const entry = entries.find(e => e.key == key && e.readPath != null)
  if (!entry) return null
  const size = (await stat(entry.readPath!)).size
  const b64 = await readFile(entry.readPath!, 'base64')
  // eslint-disable-next-line require-atomic-updates -- 单线程 JS，最坏重复读一次
  readCache = { key, b64, size, at: Date.now() }
  return readCache
}

const handler: LX.Sync.ClientSyncHandlerFileActions<LX.Sync.Socket> = {
  async file_sync_manifest(socket) {
    const entries = await getEntries()
    const out: LX.Sync.FileManifestEntry[] = []
    for (const e of entries) {
      if (!e.readPath) continue
      // eslint-disable-next-line no-await-in-loop
      const st = await stat(e.readPath)
      out.push({ key: e.key, fileName: e.baseName, size: st.size })
    }
    return out
  },

  async file_sync_read(socket, key, offset, length) {
    const cache = await getReadCache(key)
    if (!cache) throw new Error('file not found: ' + key)
    const start = offset / 3 * 4
    const isLast = offset + length >= cache.size
    const end = isLast ? cache.b64.length : (offset + length) / 3 * 4
    return { data: cache.b64.slice(start, end), eof: isLast }
  },
}

export { handler }
