import { existsFile } from './fs'
import { getSyncLocalPath } from './syncLocalPath'

const getBasename = (filePath: string) => filePath.split(/\/|\\/).filter(Boolean).at(-1) ?? ''

/**
 * 解析本地歌曲文件路径：
 * 1. 优先「同步目录 + 文件名」（跨端同步/手动拷入的文件，歌单里存的可能是别的设备的路径）
 * 2. 兜底原始路径（本机导入的文件）
 */
export const getLocalFilePath = async(musicInfo: LX.Music.MusicInfoLocal): Promise<string> => {
  const baseName = getBasename(musicInfo.meta.filePath)
  if (baseName) {
    const syncPath = getSyncLocalPath() + '/' + baseName
    if (await existsFile(syncPath)) return syncPath
  }
  if (await existsFile(musicInfo.meta.filePath)) return musicInfo.meta.filePath
  // 直接从应用外 intent 调用打开的文件，ogg等类型无法判断文件是否存在，但这类文件路径为纯数字
  return /\/\d+$/.test(musicInfo.meta.filePath) ? musicInfo.meta.filePath : ''
}
