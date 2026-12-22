import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { FlatList, TouchableOpacity, View } from 'react-native'

import Dialog, { type DialogType } from '@/components/common/Dialog'
import Text from '@/components/common/Text'
import Button from '@/components/common/Button'
import { Icon } from '@/components/common/Icon'
import { useI18n } from '@/lang'
import { createStyle, confirmDialog, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { readDir, unlink, type FileType } from '@/utils/fs'
import { getSyncLocalPath, removeSyncFileByName } from '@/core/syncLocalMusic'
import { decodePath } from '@/utils/music'
import { addListMusics, getListMusics, setTempList } from '@/core/list'
import { userLists } from '@/utils/listManage'
import settingState from '@/store/setting/state'
import { LIST_IDS } from '@/config/constant'
import { buildLocalMusicInfoByFilePath } from '@/screens/Home/Views/Mylist/MyList/listAction'
import { playList } from '@/core/player/player'
import { scaleSizeH } from '@/utils/pixelRatio'

const AUDIO_RXP = /\.(mp3|flac|ogg|oga|wav|m4a)$/i
const ITEM_HEIGHT = scaleSizeH(48)

const Empty = () => {
  const theme = useTheme()
  const t = useI18n()
  return (
    <View style={styles.empty}>
      <Text color={theme['c-font-label']}>{t('no_item')}</Text>
    </View>
  )
}

const ListItem = memo(({ file, onPlay, onFavorite, onDelete }: {
  file: FileType
  onPlay: (file: FileType) => void
  onFavorite: (file: FileType) => void
  onDelete: (file: FileType) => void
}) => {
  const theme = useTheme()
  return (
    <View style={styles.listItem}>
      <TouchableOpacity style={styles.listItemInfo} onPress={() => { onPlay(file) }} activeOpacity={0.6}>
        <Text color={theme['c-font']} size={14} numberOfLines={1}>{file.name}</Text>
      </TouchableOpacity>
      <View style={styles.listItemBtns}>
        <Button style={styles.listItemBtn} onPress={() => { onPlay(file) }}>
          <Icon name="play-outline" style={{ color: theme['c-button-font'] }} size={18} />
        </Button>
        <Button style={styles.listItemBtn} onPress={() => { onFavorite(file) }}>
          <Icon name="love" style={{ color: theme['c-button-font'] }} size={18} />
        </Button>
        <Button style={styles.listItemBtn} onPress={() => { onDelete(file) }}>
          <Icon name="remove" style={{ color: theme['c-button-font'] }} size={18} />
        </Button>
      </View>
    </View>
  )
})

export default memo(({ visible, onClose }: { visible: boolean, onClose: () => void }) => {
  const t = useI18n()
  const dialogRef = useRef<DialogType>(null)
  const [files, setFiles] = useState<FileType[]>([])

  const load = useCallback(async() => {
    const syncPath = getSyncLocalPath()
    let list: FileType[] = []
    try {
      list = await readDir(syncPath)
    } catch {
      setFiles([])
      return
    }
    const audio = list.filter(f => !f.isDirectory && AUDIO_RXP.test(f.name))
    // 收集所有歌单引用的文件名（未被引用 = 未收藏）
    const used = new Set<string>()
    const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...userLists.map(l => l.id)]
    for (const listId of ids) {
      if (listId == LIST_IDS.TEMP) continue
      // eslint-disable-next-line no-await-in-loop
      const musicInfos = await getListMusics(listId)
      for (const m of musicInfos) {
        if (m.source != 'local') continue
        used.add(decodePath(m.meta.filePath.split(/\/|\\/).filter(Boolean).at(-1) ?? ''))
      }
    }
    setFiles(audio.filter(f => !used.has(f.name)))
  }, [])

  useEffect(() => {
    if (visible) {
      dialogRef.current?.setVisible(true)
      void load()
    } else {
      dialogRef.current?.setVisible(false)
    }
  }, [visible, load])

  const handlePlay = (file: FileType) => {
    const musicInfo = buildLocalMusicInfoByFilePath(file)
    void setTempList('sync_local_orphan', [musicInfo]).then(() => {
      void playList(LIST_IDS.TEMP, 0)
      onClose()
    })
  }

  const handleFavorite = (file: FileType) => {
    const musicInfo = buildLocalMusicInfoByFilePath(file)
    void addListMusics(LIST_IDS.LOVE, [musicInfo], settingState.setting['list.addMusicLocationType']).then(() => {
      toast(t('setting_sync_local_clean_favorited'))
      void load()
    })
  }

  const handleDelete = (file: FileType) => {
    void confirmDialog({
      title: t('setting_sync_local_clean_title'),
      message: t('setting_sync_local_clean_delete_confirm'),
    }).then(async(ok) => {
      if (!ok) return
      try {
        await unlink(file.path)
        removeSyncFileByName(file.name)
        toast(t('setting_sync_local_clean_deleted'))
        void load()
      } catch {
        toast(t('setting_sync_local_clean_delete_failed'))
      }
    })
  }

  const keyExtractor = useCallback((item: FileType) => item.path, [])
  const getItemLayout = useCallback((_data: ArrayLike<FileType> | null | undefined, index: number) => {
    return { length: ITEM_HEIGHT, offset: ITEM_HEIGHT * index, index }
  }, [])

  return (
    <Dialog ref={dialogRef} onHide={onClose} title={t('setting_sync_local_clean_title')}>
      <FlatList
        style={styles.list}
        maxToRenderPerBatch={8}
        windowSize={8}
        removeClippedSubviews={true}
        initialNumToRender={12}
        data={files}
        keyExtractor={keyExtractor}
        getItemLayout={getItemLayout}
        renderItem={({ item }) => (
          <ListItem file={item} onPlay={handlePlay} onFavorite={handleFavorite} onDelete={handleDelete} />
        )}
        ListEmptyComponent={Empty}
      />
    </Dialog>
  )
})

const styles = createStyle({
  list: {
    flexGrow: 0,
    minHeight: 120,
  },
  listItem: {
    height: ITEM_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
  },
  listItemInfo: {
    flexGrow: 1,
    flexShrink: 1,
    paddingLeft: 15,
    paddingRight: 5,
  },
  listItemBtns: {
    flex: 0,
    flexDirection: 'row',
    gap: 2,
    paddingHorizontal: 8,
  },
  listItemBtn: {
    padding: 8,
  },
  empty: {
    paddingVertical: 35,
    alignItems: 'center',
  },
})
