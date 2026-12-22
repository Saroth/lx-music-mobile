import { memo, useRef, useState } from 'react'
import { View } from 'react-native'

import CheckBoxItem from '../../components/CheckBoxItem'
import SettingButton from '../../components/Button'
import Text from '@/components/common/Text'
import ChoosePath, { type ChoosePathType } from '@/components/common/ChoosePath'
import CleanFilesModal from './CleanFilesModal'
import { useI18n } from '@/lang'
import { createStyle } from '@/utils/tools'
import { useTheme } from '@/store/theme/hook'
import { useSettingValue } from '@/store/setting/hook'
import { updateSetting } from '@/core/common'
import { getSyncLocalPath } from '@/core/syncLocalMusic'
import { externalStorageDirectoryPath } from '@/utils/fs'

export default memo(() => {
  const t = useI18n()
  const theme = useTheme()
  const enable = useSettingValue('syncLocal.enable')
  const syncPath = useSettingValue('syncLocal.path')
  const choosePathRef = useRef<ChoosePathType>(null)
  const [cleanVisible, setCleanVisible] = useState(false)

  const onConfirmPath = (path: string) => {
    if (path == getSyncLocalPath() || path == syncPath) return
    updateSetting({ 'syncLocal.path': path })
  }

  return (
    <View style={styles.content}>
      <CheckBoxItem
        check={enable}
        onChange={(enable) => { updateSetting({ 'syncLocal.enable': enable }) }}
        label={t('setting_sync_local_enable')} />
      <Text size={13} color={theme['c-font']} style={styles.pathText}>
        {t('setting_sync_local_path_label')}{getSyncLocalPath()}
      </Text>
      <Text size={12} color={theme['c-font-label']} style={styles.tipText}>{t('setting_sync_local_tip')}</Text>
      <View style={styles.btnRow}>
        <SettingButton onPress={() => choosePathRef.current?.show({
          title: t('setting_sync_local_select_path'),
          dirOnly: true,
          isPersist: true,
          path: getSyncLocalPath().startsWith(externalStorageDirectoryPath) ? getSyncLocalPath() : '',
        })}>{t('setting_sync_local_path_change')}</SettingButton>
        <SettingButton onPress={() => { updateSetting({ 'syncLocal.path': '' }) }}>{t('setting_sync_local_path_reset')}</SettingButton>
        <SettingButton onPress={() => { setCleanVisible(true) }}>{t('setting_sync_local_clean_title')}</SettingButton>
      </View>
      <ChoosePath ref={choosePathRef} onConfirm={onConfirmPath} />
      <CleanFilesModal visible={cleanVisible} onClose={() => { setCleanVisible(false) }} />
    </View>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
    marginBottom: 10,
  },
  pathText: {
    marginTop: 8,
  },
  tipText: {
    marginTop: 4,
    marginBottom: 8,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
})
