import settingState from '@/store/setting/state'
import { privateStorageDirectoryPath } from '@/utils/fs'

/**
 * 本地歌曲同步目录解析（独立小模块，避免 utils/music 与 core/syncLocalMusic 循环依赖）
 */

export const SYNC_LOCAL_DIR_NAME = 'lx-music-sync'
// 存储根目录（SAF 授权通常只能选到这一级）：视为未指定具体子目录，自动补默认子目录
const STORAGE_ROOT_RXp = /^(\/storage\/emulated\/\d+|\/sdcard|\/storage\/self\/primary)$/

export const getSyncLocalPath = () => {
  const p = settingState.setting['syncLocal.path']
  // 空字符串表示使用默认目录（?? 不能处理空串）
  if (!p) return privateStorageDirectoryPath + '/' + SYNC_LOCAL_DIR_NAME
  const norm = p.replace(/\/+$/, '')
  if (STORAGE_ROOT_RXp.test(norm)) return norm + '/' + SYNC_LOCAL_DIR_NAME
  return norm
}
