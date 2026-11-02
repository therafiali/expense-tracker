import { DAILY_TIP_READY_EVENT, dismissDailyTipCard, getPendingDailyTip, type DailyTipCard } from '@/lib/dailyTip'
import { Fonts } from '@/constants/fonts'
import { useTheme } from '@/lib/theme'
import React, { useEffect, useState } from 'react'
import { DeviceEventEmitter, Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native'

export function DailyTipHost() {
  const { colors } = useTheme()
  const [tip, setTip] = useState<DailyTipCard | null>(null)

  useEffect(() => {
    setTip(getPendingDailyTip())
    const sub = DeviceEventEmitter.addListener(DAILY_TIP_READY_EVENT, (next: DailyTipCard | null) => {
      setTip(next)
    })
    return () => sub.remove()
  }, [])

  if (!tip) return null

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => dismissDailyTipCard()} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: colors.card }]}>
          <Text style={[styles.eyebrow, { color: colors.muted, fontFamily: Fonts.medium }]}>Today's tip</Text>
          <Text style={[styles.title, { color: colors.text, fontFamily: Fonts.bold }]}>{tip.title}</Text>
          <Text style={[styles.body, { color: colors.subtext, fontFamily: Fonts.regular }]}>{tip.body}</Text>
          <TouchableOpacity
            style={[styles.button, { backgroundColor: colors.primary }]}
            onPress={() => dismissDailyTipCard()}
          >
            <Text style={{ color: colors.primaryForeground, fontFamily: Fonts.semibold }}>Got it</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 18,
    padding: 20,
    gap: 10,
  },
  eyebrow: { fontSize: 12 },
  title: { fontSize: 18 },
  body: { fontSize: 15, lineHeight: 22 },
  button: {
    marginTop: 8,
    borderRadius: 12,
    alignItems: 'center',
    paddingVertical: 12,
  },
})
