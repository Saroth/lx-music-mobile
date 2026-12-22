import { useEffect, useState } from 'react'
import { LIST_IDS } from '@/config/constant'
import { getListMusics } from '@/core/list'
import { userLists } from '@/utils/listManage'
import { existsFile, mkdir, readFile, appendFile, moveFile, stat, unlink } from '@/utils/fs'
import { getSyncLocalPath } from '@/utils/syncLocalPath'
import { getLocalFilePath, decodePath } from '@/utils/music'
import { registerSyncFile } from '@/core/syncLocalMusic'
import log from '@/plugins/sync/log'

/**
 * 二期：同步文件传输（客户端侧）。
 * 连接且歌单同步完成后：
 * 1. 推送本机有、hub 没有的文件（按 key 差集）
 * 2. 下载歌单里需要但本机没有的文件到同步目录
 * 播放解析走「同步目录 + 文件名」（utils/music.ts），下载后注册 manifest 纳管。
 */

// 必须被 3 整除：推送时对整文件 base64 做定长切片，切片需 3 字节对齐
const CHUNK_RAW = 240 * 1024
const CHUNK_B64 = CHUNK_RAW / 3 * 4

export const fileKeyOf = (musicInfo: LX.Music.MusicInfo) => `${musicInfo.name}|${musicInfo.singer}|${musicInfo.interval}`

let socket: LX.Sync.Socket | null = null
let hooked = false
let unsupported = false

// 正在传输中的 key + 进度 + 可用性状态（提示"同步中"、列表置灰、拒播）
const syncingKeys = new Set<string>()
const syncProgress = new Map<string, number>()
let syncStateVersion = 0
const syncStateListeners = new Set<() => void>()
const bumpSyncState = () => {
  syncStateVersion++
  syncStateListeners.forEach(listener => { listener() })
}
const subscribeSyncState = (listener: () => void) => {
  syncStateListeners.add(listener)
  return () => { syncStateListeners.delete(listener) }
}
export const isFileSyncingLocal = (musicInfo: LX.Music.MusicInfo): boolean => {
  return musicInfo.source == 'local' && syncingKeys.has(fileKeyOf(musicInfo))
}
/** 同步进度（0-100），未在同步返回 null */
export const getFileSyncProgress = (musicInfo: LX.Music.MusicInfo): number | null => {
  if (musicInfo.source != 'local') return null
  const key = fileKeyOf(musicInfo)
  if (!syncingKeys.has(key)) return null
  return syncProgress.get(key) ?? 0
}
/** 本地歌文件是否可用（渲染钩子，同步状态变化时自动重查） */
export const useLocalFileAvailable = (musicInfo: LX.Music.MusicInfo): boolean => {
  const [version, setVersion] = useState(syncStateVersion)
  const [available, setAvailable] = useState(musicInfo.source != 'local')
  useEffect(() => subscribeSyncState(() => { setVersion(v => v + 1) }), [])
  useEffect(() => {
    if (musicInfo.source != 'local') {
      setAvailable(true)
      return
    }
    let alive = true
    void getLocalFilePath(musicInfo).then(path => {
      if (alive) setAvailable(!!path)
    })
    return () => { alive = false }
  }, [musicInfo, version])
  return available
}
let queue: Promise<void> = Promise.resolve()
const enqueue = (fn: () => Promise<void>) => {
  queue = queue.then(fn).catch(err => { log.error('[fileSync]', err) })
}

interface LocalEntry {
  musicInfo: LX.Music.MusicInfo
  key: string
  baseName: string
  syncPath: string
  readPath: string | null
}

const getBasename = (filePath: string) => filePath.split(/\/|\\/).filter(Boolean).at(-1) ?? ''

export const getEntries = async(): Promise<LocalEntry[]> => {
  const syncDir = getSyncLocalPath()
  const out: LocalEntry[] = []
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...userLists.map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musicInfos = await getListMusics(listId)
    for (const m of musicInfos) {
      if (m.source != 'local') continue
      const base = decodePath(getBasename(m.meta.filePath))
      if (!base) continue
      const syncPath = syncDir + '/' + base
      let readPath: string | null = null
      // eslint-disable-next-line no-await-in-loop
      if (await existsFile(m.meta.filePath)) readPath = m.meta.filePath
      // eslint-disable-next-line no-await-in-loop
      else if (await existsFile(syncPath)) readPath = syncPath
      out.push({ musicInfo: m, key: fileKeyOf(m), baseName: base, syncPath, readPath })
    }
  }
  return out
}

/**
 * 过程文件改名为正式文件。
 * 注意：fs.rename 第二参数是文件名（拼在源目录下）不是完整路径，
 * 传完整路径会拼出非法嵌套路径导致静默失败，这里用完整路径语义的 moveFile。
 */
const finalizePart = async(partPath: string, e: LocalEntry) => {
  await moveFile(partPath, e.syncPath)
  if (!await existsFile(e.syncPath)) throw new Error('finalize failed: ' + e.baseName)
  // 并发拷贝已生成正式文件时移动可能未生效，清掉残留过程文件
  if (await existsFile(partPath)) await unlink(partPath).catch(() => {})
}

const pass = async() => {
  const sock = socket
  if (!sock || unsupported) return
  const entries = await getEntries()
  const available = entries.filter(e => e.readPath != null)
  const needs = entries.filter(e => e.readPath == null)

  let hub: LX.Sync.FileManifestEntry[]
  try {
    hub = await sock.remoteQueueFile.file_hub_manifest()
  } catch {
    // eslint-disable-next-line require-atomic-updates -- 单线程 JS，重复置位无害
    unsupported = true
    log.info('[fileSync] server does not support file sync, disabled')
    return
  }
  const hubMap = new Map(hub.map(e => [e.key, e]))
  const passKeys = needs.map(e => e.key)
  passKeys.forEach(k => {
    syncingKeys.add(k)
    syncProgress.delete(k)
  })
  bumpSyncState()

  try {
    for (const e of available) {
      if (hubMap.has(e.key)) continue
      // 断点续传：查服务端已接收字节，从该偏移继续推（省流量）
      let start = 0
      try {
        // eslint-disable-next-line no-await-in-loop
        const st = await sock.remoteQueueFile.file_hub_status(e.key, e.baseName)
        if (st.done) {
          hubMap.set(e.key, { key: e.key, fileName: e.baseName, size: 0 })
          continue
        }
        start = st.received
      } catch {
        // 老服务端不支持状态查询，从头推
      }
      if (start % 3) start -= start % 3
      // eslint-disable-next-line no-await-in-loop
      const b64 = await readFile(e.readPath!, 'base64')
      const totalSize = Math.floor(b64.length * 3 / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0)
      let i = start / 3 * 4
      for (;;) {
        const slice = b64.slice(i, i + CHUNK_B64)
        const isLast = i + CHUNK_B64 >= b64.length
        // eslint-disable-next-line no-await-in-loop
        await sock.remoteQueueFile.file_hub_write(e.key, e.baseName, i / 4 * 3, slice, isLast, totalSize)
        if (isLast) break
        i += CHUNK_B64
      }
      hubMap.set(e.key, { key: e.key, fileName: e.baseName, size: 0 })
      log.info(`[fileSync] pushed ${e.baseName}`)
    }

    for (const e of needs) {
      const h = hubMap.get(e.key)
      if (!h) continue
      // eslint-disable-next-line no-await-in-loop
      if (await existsFile(e.syncPath)) {
        registerSyncFile(e.musicInfo, e.baseName)
        continue
      }
      // eslint-disable-next-line no-await-in-loop
      await mkdir(getSyncLocalPath())
      // 断点续传：过程文件 .part 放同步目录，熄屏重连后从已有字节继续（省流量）
      const partPath = e.syncPath + '.part'
      let offset = 0
      // eslint-disable-next-line no-await-in-loop
      if (await existsFile(partPath)) {
        // eslint-disable-next-line no-await-in-loop
        const partStat = await stat(partPath)
        offset = partStat.size
        if (h.size > 0 && offset > h.size) {
          // eslint-disable-next-line no-await-in-loop
          await unlink(partPath)
          offset = 0
        } else if (h.size > 0 && offset == h.size) {
          // eslint-disable-next-line no-await-in-loop
          await finalizePart(partPath, e)
          registerSyncFile(e.musicInfo, e.baseName)
          log.info(`[fileSync] downloaded ${e.baseName} (resumed complete)`)
          continue
        }
      }
      if (h.size > 0) syncProgress.set(e.key, Math.min(99, Math.floor(offset / h.size * 100)))
      bumpSyncState()
      let completed = false
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { data, eof } = await sock.remoteQueueFile.file_hub_read(e.key, offset, CHUNK_RAW)
        if (!data) {
          completed = eof
          break
        }
        const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
        const consumed = data.length / 4 * 3 - pad
        if (!consumed) break
        // eslint-disable-next-line no-await-in-loop
        await appendFile(partPath, data, 'base64')
        offset += consumed
        if (h.size > 0) syncProgress.set(e.key, Math.min(99, Math.floor(offset / h.size * 100)))
        bumpSyncState()
        if (eof) {
          completed = true
          break
        }
      }
      if (!completed) {
        // 未收完（熄屏/断线）：保留 .part，下次续传
        log.info(`[fileSync] download interrupted ${e.baseName} at ${offset} bytes`)
        continue
      }
      syncProgress.set(e.key, 100)
      bumpSyncState()
      // eslint-disable-next-line no-await-in-loop
      await finalizePart(partPath, e)
      registerSyncFile(e.musicInfo, e.baseName)
      bumpSyncState()
      log.info(`[fileSync] downloaded ${e.baseName}`)
    }
  } finally {
    passKeys.forEach(k => {
      syncingKeys.delete(k)
      syncProgress.delete(k)
    })
    bumpSyncState()
  }
}

export const startFileSync = (sock: LX.Sync.Socket) => {
  socket = sock
  sock.onClose(() => {
    if (socket === sock) socket = null
  })
  if (!hooked) {
    hooked = true
    const onChange = async() => {
      if (socket) enqueue(pass)
    }
    global.list_event.on('list_music_add', onChange)
    global.list_event.on('list_music_overwrite', onChange)
    global.list_event.on('list_music_update', onChange)
    global.list_event.on('list_data_overwrite', onChange)
  }
  enqueue(pass)
}
