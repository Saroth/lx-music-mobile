import { LIST_IDS, storageDataPrefix } from '@/config/constant'
import { getListMusics } from '@/core/list'
import { userLists } from '@/utils/listManage'
import { filterFileName } from '@/utils/common'
import { formatMusicName } from '@/utils/tools'
import { copyFile, existsFile, extname, mkdir, moveFile, unlink } from '@/utils/fs'
import { getData, saveData } from '@/plugins/storage'
import settingState from '@/store/setting/state'
import { bootLog } from '@/utils/bootLog'

/**
 * 本地歌曲同步目录：将歌单中的本地歌曲（source == 'local'）复制到配置的目录，
 * 供多端同步/外部同步工具使用。manifest 记录 songId -> 已复制文件名，用于去重与目录迁移。
 */

import { getSyncLocalPath } from '@/utils/syncLocalPath'
import { decodePath } from '@/utils/music'

export { getSyncLocalPath }

let manifest: Record<string, string> = {}
let currentPath = ''
// ponytail: 单条任务队列，避免复制/迁移并发交错
let queue: Promise<void> = Promise.resolve()

const enqueue = (fn: () => Promise<void>) => {
  queue = queue.then(fn).catch(err => { bootLog('[syncLocalMusic]', err) })
}

const flush = () => {
  void saveData(storageDataPrefix.syncLocalManifest, manifest)
}

/** 清理未收藏：按文件名从 manifest 摘除登记 */
export const removeSyncFileByName = (fileName: string) => {
  let changed = false
  for (const key of Object.keys(manifest)) {
    if (manifest[key] == fileName) {
      delete manifest[key]
      changed = true
    }
  }
  if (changed) flush()
}

/** 供二期文件同步登记托管文件（下载/接收后），目录迁移时一并迁移 */
export const registerSyncFile = (musicInfo: LX.Music.MusicInfo, fileName: string) => {
  fileName = decodePath(fileName)
  if (manifest[musicInfo.id] == fileName) return
  manifest[musicInfo.id] = fileName
  flush()
}

const getLocalMeta = (musicInfo: LX.Music.MusicInfo): LX.Music.MusicInfoMeta_local | null => {
  return musicInfo.source == 'local' ? musicInfo.meta : null
}

const buildFileName = (musicInfo: LX.Music.MusicInfo, meta: LX.Music.MusicInfoMeta_local): string => {
  // 优先用源文件原始文件名：与歌单条目 meta.filePath 的 basename 一致，
  // 跨端同步后「配置目录 + 文件名」解析才能对上；还原百分号编码（file:// URI 入参）
  const rawName = meta.filePath.split(/\/|\\/).filter(Boolean).at(-1)
  const origName = rawName ? decodePath(rawName) : rawName
  if (origName) return origName
  const ext = meta.ext || extname(meta.filePath) || 'mp3'
  let base = filterFileName(formatMusicName(settingState.setting['download.fileName'], musicInfo.name, musicInfo.singer))
  if (base.length > 80) base = base.substring(0, 80)
  return `${base || musicInfo.id || 'unknown'}.${ext}`
}

const ensureDir = async(path: string) => {
  if (!await existsFile(path)) await mkdir(path)
}

const copyOne = async(musicInfo: LX.Music.MusicInfo) => {
  const meta = getLocalMeta(musicInfo)
  if (!meta) return
  const syncPath = getSyncLocalPath()
  const id = musicInfo.id
  const sourcePath = meta.filePath
  if (!sourcePath) return

  const savedName = manifest[id]
  if (savedName) {
    // 遗留的百分号编码文件名迁移为解码名（ExoPlayer 解码后才对得上）
    const decodedName = decodePath(savedName)
    if (decodedName != savedName) {
      const encodedPath = syncPath + '/' + savedName
      const decodedPath = syncPath + '/' + decodedName
      if (await existsFile(encodedPath)) {
        if (!await existsFile(decodedPath)) {
          await ensureDir(syncPath)
          await moveFile(encodedPath, decodedPath)
        }
        manifest[id] = decodedName
        flush()
        return
      }
    }
    const baseName = decodePath(sourcePath.split(/\/|\\/).filter(Boolean).at(-1) ?? '')
    // 老模板命名/百分号编码名迁移为解码后的源文件 basename：播放按「同步目录+basename」匹配
    if (baseName && savedName != baseName) {
      const savedPath = syncPath + '/' + savedName
      const targetPath = syncPath + '/' + baseName
      if (await existsFile(savedPath)) {
        if (!await existsFile(targetPath)) {
          await ensureDir(syncPath)
          await moveFile(savedPath, targetPath)
        }
        manifest[id] = baseName
        flush()
        return
      }
    }
    const dest = syncPath + '/' + savedName
    if (await existsFile(dest) || !await existsFile(sourcePath)) return
    await ensureDir(syncPath)
    await copyFile(sourcePath, dest)
    return
  }

  // 源文件已在同步目录内，只需登记
  if (sourcePath == syncPath || sourcePath.startsWith(syncPath + '/')) {
    manifest[id] = decodePath(sourcePath.substring(sourcePath.lastIndexOf('/') + 1))
    return
  }
  if (!await existsFile(sourcePath)) return

  // 文件名即身份：同名视为同一首，直接覆盖
  const fileName = buildFileName(musicInfo, meta)
  await ensureDir(syncPath)
  await copyFile(sourcePath, syncPath + '/' + fileName)
  manifest[id] = fileName
}

const copyMusicInfos = (musicInfos: LX.Music.MusicInfo[]) => {
  if (!settingState.setting['syncLocal.enable']) return
  const locals = musicInfos.filter(m => getLocalMeta(m) != null)
  if (!locals.length) return
  enqueue(async() => {
    for (const musicInfo of locals) {
      try {
        await copyOne(musicInfo)
      } catch (err) {
        bootLog('[syncLocalMusic] copyOne failed:', String(err))
      }
    }
    flush()
  })
}

const backfill = () => {
  if (!settingState.setting['syncLocal.enable']) return
  enqueue(async() => {
    const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...userLists.map(l => l.id)]
    for (const listId of ids) {
      if (listId == LIST_IDS.TEMP) continue
      // eslint-disable-next-line no-await-in-loop
      const musicInfos = await getListMusics(listId)
      for (const musicInfo of musicInfos) {
        try {
          // eslint-disable-next-line no-await-in-loop
          await copyOne(musicInfo)
        } catch (err) {
          bootLog('[syncLocalMusic] copyOne failed:', listId, String(err))
        }
      }
    }
    flush()
  })
}

/**
 * 跨端同步会把同一首歌（同文件名）在各端的路径都落成条目：
 * 按文件名去重，确定性保留 filePath 字典序最小的一条——
 * 双端计算结果一致，删除互相收敛，不会互删成空。
 */
const getBasename = (p: string) => p.split(/\/|\\/).filter(Boolean).at(-1) ?? ''

const normalizeLocalDuplicates = async() => {
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...userLists.map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musicInfos = await getListMusics(listId)
    const groups = new Map<string, LX.Music.MusicInfoLocal[]>()
    for (const m of musicInfos) {
      if (m.source != 'local') continue
      const base = getBasename(m.meta.filePath)
      if (!base) continue
      const group = groups.get(base)
      if (group) group.push(m)
      else groups.set(base, [m])
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue
      group.sort((a, b) => a.meta.filePath < b.meta.filePath ? -1 : a.meta.filePath > b.meta.filePath ? 1 : 0)
      const removeIds = group.slice(1).map(m => m.id)
      // eslint-disable-next-line no-await-in-loop
      await global.list_event.list_music_remove(listId, removeIds)
    }
  }
}

let normalizeTimer: ReturnType<typeof setTimeout> | null = null
const scheduleNormalize = () => {
  if (normalizeTimer) clearTimeout(normalizeTimer)
  normalizeTimer = setTimeout(() => {
    normalizeTimer = null
    enqueue(normalizeLocalDuplicates)
  }, 1500)
}

/** manifest 里遗留的百分号编码文件名：rename 磁盘文件并规范登记（不依赖歌单条目还在不在） */
const migrateEncodedNames = () => {
  enqueue(async() => {
    const syncPath = getSyncLocalPath()
    let changed = false
    for (const key of Object.keys(manifest)) {
      const name = manifest[key]
      const decoded = decodePath(name)
      if (decoded == name) continue
      try {
        const from = syncPath + '/' + name
        const to = syncPath + '/' + decoded
        if (await existsFile(from)) {
          if (!await existsFile(to)) {
            await ensureDir(syncPath)
            await moveFile(from, to)
          }
        }
        manifest[key] = decoded
        changed = true
      } catch (err) {
        bootLog('[syncLocalMusic] migrate encoded failed:', String(err))
      }
    }
    if (changed) flush()
  })
}

const migratePath = (oldPath: string, newPath: string) => {
  enqueue(async() => {
    if (!oldPath || oldPath == newPath) return
    await ensureDir(newPath)
    const names = [...new Set(Object.values(manifest))]
    if (names.length) {
      for (const name of names) {
        const from = oldPath + '/' + name
        const to = newPath + '/' + name
        // eslint-disable-next-line no-await-in-loop
        if (!await existsFile(from) || await existsFile(to)) continue
        try {
          // eslint-disable-next-line no-await-in-loop
          await moveFile(from, to)
        } catch {
          // eslint-disable-next-line no-await-in-loop
          await copyFile(from, to)
          // eslint-disable-next-line no-await-in-loop
          await unlink(from).catch(() => {})
        }
      }
    }
    currentPath = newPath
  })
}

const handleConfigUpdate: typeof global.state_event.configUpdated = (keys) => {
  if (keys.includes('syncLocal.path')) {
    const newPath = getSyncLocalPath()
    if (newPath != currentPath) {
      const oldPath = currentPath
      currentPath = newPath
      migratePath(oldPath, newPath)
    }
  }
  if (keys.includes('syncLocal.enable') && settingState.setting['syncLocal.enable']) backfill()
}

export default async() => {
  try {
    manifest = await getData<Record<string, string>>(storageDataPrefix.syncLocalManifest) ?? {}
  } catch {
    manifest = {}
  }
  currentPath = getSyncLocalPath()

  global.list_event.on('list_music_add', async(id, musicInfos) => { copyMusicInfos(musicInfos) })
  global.list_event.on('list_music_overwrite', async(listId, musicInfos) => { copyMusicInfos(musicInfos) })
  global.list_event.on('list_data_overwrite', async() => { backfill() })
  global.list_event.on('list_music_add', async() => { scheduleNormalize() })
  global.list_event.on('list_music_update', async() => { scheduleNormalize() })
  global.state_event.on('configUpdated', handleConfigUpdate)

  migrateEncodedNames()
  backfill()
  scheduleNormalize()
}
