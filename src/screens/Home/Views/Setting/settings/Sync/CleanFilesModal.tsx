import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { ScrollView, TouchableOpacity, View } from 'react-native'

import Modal, { type ModalType } from '@/components/common/Modal'
import Text from '@/components/common/Text'
import Button from '@/components/common/Button'
import { useI18n } from '@/lang'
import { createStyle, confirmDialog, toast } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { readDir, unlink, type FileType } from '@/utils/fs'
import { getSyncLocalPath, removeSyncFileByName } from '@/core/syncLocalMusic'
import { addListMusics, getListMusics, setTempList } from '@/core/list'
import { userLists } from '@/utils/listManage'
import settingState from '@/store/setting/state'
import { LIST_IDS } from '@/config/constant'
import { buildLocalMusicInfoByFilePath } from '@/screens/Home/Views/Mylist/MyList/listAction'
import { playList } from '@/core/player/player'

const AUDIO_RXP = /\.(mp3|flac|ogg|oga|wav|m4a)$/i

export default memo(({ visible, onClose }: { visible: boolean, onClose: () => void }) => {
  const t = useI18n()
  const theme = useTheme()
  const modalRef = useRef<ModalType>(null)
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
        used.add(m.meta.filePath.split('/').filter(Boolean).at(-1) ?? '')
      }
    }
    setFiles(audio.filter(f => !used.has(f.name)))
  }, [])

  useEffect(() => {
    if (visible) {
      modalRef.current?.setVisible(true)
      void load()
    } else {
      modalRef.current?.setVisible(false)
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

  return (
    <Modal ref={modalRef} onHide={onClose} bgHide={false} statusBarPadding={false}>
      <View style={styles.container}>
        <Text size={16} style={styles.title}>{t('setting_sync_local_clean_title')}</Text>
        <ScrollView style={styles.list}>
          {files.length
            ? files.map(file => (
              <View key={file.path} style={styles.row}>
                <TouchableOpacity style={styles.name} onPress={() => { handlePlay(file) }} activeOpacity={0.6}>
                  <Text size={14} numberOfLines={1} color={theme['c-font']}>{file.name}</Text>
                </TouchableOpacity>
                <Button onPress={() => { handleFavorite(file) }}>
                  <Text size={13} color={theme['c-primary-font']}>{t('setting_sync_local_clean_favorite')}</Text>
                </Button>
                <Button onPress={() => { handleDelete(file) }}>
                  <Text size={13} color={theme['c-font']}>{t('setting_sync_local_clean_delete')}</Text>
                </Button>
              </View>
            ))
            : <Text size={14} color={theme['c-font-label']} style={styles.empty}>{t('setting_sync_local_clean_empty')}</Text>}
        </ScrollView>
        <Button onPress={onClose} style={styles.closeBtn}>
          <Text size={14} color={theme['c-button-font']}>{t('cancel')}</Text>
        </Button>
      </View>
    </Modal>
  )
})

const styles = createStyle({
  container: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 20,
  },
  title: {
    marginBottom: 10,
    fontWeight: 'bold',
  },
  list: {
    maxHeight: 400,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    borderBottomWidth: 0.5,
    borderBottomColor: 'rgba(128,128,128,0.2)',
  },
  name: {
    flex: 1,
    marginRight: 8,
  },
  empty: {
    paddingVertical: 20,
    textAlign: 'center',
  },
  closeBtn: {
    alignSelf: 'center',
    marginTop: 14,
  },
})
