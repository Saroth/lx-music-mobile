import { existsFile } from './fs'
import { getSyncLocalPath } from '@/utils/syncLocalPath'

const getBasename = (filePath: string) => filePath.split(/\/|\\/).filter(Boolean).at(-1) ?? ''

/** 还原被百分号编码的路径（file:// URI 入参常见），非法编码原样返回 */
export const decodePath = (p: string): string => {
  if (!p.includes('%')) return p
  try {
    return decodeURIComponent(p)
  } catch {
    return p
  }
}

/**
 * 解析本地歌曲文件路径：
 * 1. 优先「同步目录 + 文件名」（跨端同步/手动拷入的文件，歌单里存的可能是别的设备的路径）
 * 2. 兜底原始路径（本机导入的文件；编码/解码变体都尝试）
 */
export const getLocalFilePath = async(musicInfo: LX.Music.MusicInfoLocal): Promise<string> => {
  const filePath = musicInfo.meta.filePath
  const decoded = decodePath(filePath)
  const variants = decoded == filePath ? [filePath] : [filePath, decoded]
  const syncDir = getSyncLocalPath()

  for (const variant of variants) {
    const baseName = getBasename(variant)
    if (!baseName) continue
    const syncPath = syncDir + '/' + baseName
    // eslint-disable-next-line no-await-in-loop
    if (await existsFile(syncPath)) return syncPath
  }
  for (const variant of variants) {
    // eslint-disable-next-line no-await-in-loop
    if (await existsFile(variant)) return variant
  }
  // 直接从应用外 intent 调用打开的文件，ogg等类型无法判断文件是否存在，但这类文件路径为纯数字
  if (/\/\d+$/.test(filePath)) return filePath
  return ''
}
