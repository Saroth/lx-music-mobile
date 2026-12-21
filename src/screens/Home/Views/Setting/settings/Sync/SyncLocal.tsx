import { memo, useRef } from 'react'
import { View } from 'react-native'

import CheckBoxItem from '../../components/CheckBoxItem'
import SettingButton from '../../components/Button'
import Text from '@/components/common/Text'
import ChoosePath, { type ChoosePathType } from '@/components/common/ChoosePath'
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
      <View style={styles.pathRow}>
        <Text size={13} color={theme['c-font-label']} style={styles.pathText}>
          {t('setting_sync_local_path_label')}{getSyncLocalPath()}
        </Text>
        <View style={styles.btnRow}>
          <SettingButton onPress={() => choosePathRef.current?.show({
            title: t('setting_sync_local_select_path'),
            dirOnly: true,
            isPersist: true,
            path: getSyncLocalPath().startsWith(externalStorageDirectoryPath) ? getSyncLocalPath() : '',
          })}>{t('setting_sync_local_path_change')}</SettingButton>
          <SettingButton onPress={() => { updateSetting({ 'syncLocal.path': '' }) }}>{t('setting_sync_local_path_reset')}</SettingButton>
        </View>
      </View>
      <ChoosePath ref={choosePathRef} onConfirm={onConfirmPath} />
      <Text size={12} color={theme['c-font-label']}>{t('setting_sync_local_tip')}</Text>
    </View>
  )
})

const styles = createStyle({
  content: {
    marginTop: 5,
    marginBottom: 10,
  },
  pathRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
    marginBottom: 6,
  },
  pathText: {
    flex: 1,
    marginRight: 8,
  },
  btnRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
})
