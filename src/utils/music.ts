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
  const syncDir = getSyncLocalPath()
  const baseName = getBasename(decoded) || getBasename(filePath)

  // 候选优先级：干净（解码）形态优先——ExoPlayer 会对路径做 URI 解码，
  // 返回含 % 的路径会解码对不上真实文件名导致打开失败；
  // 遗留的编码形态（旧复制产物/旧条目）仅作兜底
  const candidates: string[] = []
  const push = (p: string) => { if (p && !candidates.includes(p)) candidates.push(p) }
  if (baseName) push(syncDir + '/' + baseName)
  push(decoded)
  const rawBase = getBasename(filePath)
  if (rawBase && rawBase != baseName) push(syncDir + '/' + rawBase)
  push(filePath)

  for (const candidate of candidates) {
    // eslint-disable-next-line no-await-in-loop
    if (await existsFile(candidate)) return candidate
  }
  // 直接从应用外 intent 调用打开的文件，ogg等类型无法判断文件是否存在，但这类文件路径为纯数字
  if (/\/\d+$/.test(filePath)) return filePath
  return ''
}
