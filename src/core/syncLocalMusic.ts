import { LIST_IDS, storageDataPrefix } from '@/config/constant'
import { getListMusics } from '@/core/list'
import { userLists } from '@/utils/listManage'
import { filterFileName } from '@/utils/common'
import { formatMusicName } from '@/utils/tools'
import { copyFile, existsFile, extname, mkdir, moveFile, privateStorageDirectoryPath, unlink } from '@/utils/fs'
import { getData, saveData } from '@/plugins/storage'
import settingState from '@/store/setting/state'
import { bootLog } from '@/utils/bootLog'

/**
 * 本地歌曲同步目录：将歌单中的本地歌曲（source == 'local'）复制到配置的目录，
 * 供多端同步/外部同步工具使用。manifest 记录 songId -> 已复制文件名，用于去重与目录迁移。
 */

const DEFAULT_DIR_NAME = 'lx-music-sync'
// 存储根目录（SAF 授权通常只能选到这一级）：视为未指定具体子目录，自动补默认子目录
const STORAGE_ROOT_RXp = /^(\/storage\/emulated\/\d+|\/sdcard|\/storage\/self\/primary)$/

export const getSyncLocalPath = () => {
  const p = settingState.setting['syncLocal.path']
  // 空字符串表示使用默认目录（?? 不能处理空串）
  if (!p) return privateStorageDirectoryPath + '/' + DEFAULT_DIR_NAME
  const norm = p.replace(/\/+$/, '')
  if (STORAGE_ROOT_RXp.test(norm)) return norm + '/' + DEFAULT_DIR_NAME
  return norm
}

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

const getLocalMeta = (musicInfo: LX.Music.MusicInfo): LX.Music.MusicInfoMeta_local | null => {
  return musicInfo.source == 'local' ? musicInfo.meta : null
}

const buildFileName = (musicInfo: LX.Music.MusicInfo, meta: LX.Music.MusicInfoMeta_local): string => {
  const ext = meta.ext || extname(meta.filePath) || 'mp3'
  let base = filterFileName(formatMusicName(settingState.setting['download.fileName'], musicInfo.name, musicInfo.singer))
  if (base.length > 80) base = base.substring(0, 80)
  return `${base || musicInfo.id || 'unknown'}.${ext}`
}

const isNameTaken = async(syncPath: string, fileName: string) => {
  if (Object.values(manifest).includes(fileName)) return true
  return existsFile(syncPath + '/' + fileName)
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
    const dest = syncPath + '/' + savedName
    if (await existsFile(dest) || !await existsFile(sourcePath)) return
    await ensureDir(syncPath)
    await copyFile(sourcePath, dest)
    return
  }

  // 源文件已在同步目录内，只需登记
  if (sourcePath == syncPath || sourcePath.startsWith(syncPath + '/')) {
    manifest[id] = sourcePath.substring(sourcePath.lastIndexOf('/') + 1)
    return
  }
  if (!await existsFile(sourcePath)) return

  let fileName = buildFileName(musicInfo, meta)
  if (await isNameTaken(syncPath, fileName)) {
    const dotIndex = fileName.lastIndexOf('.')
    const base = fileName.substring(0, dotIndex)
    const ext = fileName.substring(dotIndex)
    let i = 1
    // eslint-disable-next-line no-await-in-loop
    while (await isNameTaken(syncPath, `${base} (${i})${ext}`)) i++
    fileName = `${base} (${i})${ext}`
  }
  await ensureDir(syncPath)
  await copyFile(sourcePath, syncPath + '/' + fileName)
  manifest[id] = fileName
}

const copyMusicInfos = (musicInfos: LX.Music.MusicInfo[]) => {
  if (!settingState.setting['syncLocal.enable']) return
  const locals = musicInfos.filter(m => getLocalMeta(m) != null)
  if (!locals.length) return
  enqueue(async() => {
    for (const musicInfo of locals) await copyOne(musicInfo)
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
      // eslint-disable-next-line no-await-in-loop
      for (const musicInfo of musicInfos) await copyOne(musicInfo)
    }
    flush()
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
  global.state_event.on('configUpdated', handleConfigUpdate)

  backfill()
}
