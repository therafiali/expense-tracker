import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { DeviceEventEmitter, Platform } from 'react-native';
import { scheduleDailyTipNotification } from './notifications';
import { getCloudSession, supabase } from './supabase';

const TIP_KEY = 'aco.dailyTip';
const SEEN_KEY = 'aco.dailyTipSeen';
export const DAILY_TIP_READY_EVENT = 'daily_tip_ready';

type StoredTip = { day: string; title: string; body: string };
export type DailyTipCard = StoredTip;

let refreshing: Promise<void> | null = null;
let pendingCard: DailyTipCard | null = null;

export function getPendingDailyTip() {
  return pendingCard;
}

export async function dismissDailyTipCard() {
  if (pendingCard) {
    await AsyncStorage.setItem(SEEN_KEY, pendingCard.day);
  }
  pendingCard = null;
  DeviceEventEmitter.emit(DAILY_TIP_READY_EVENT, null);
}

export function refreshDailyTip() {
  if (refreshing) return refreshing;
  refreshing = run().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export async function rescheduleSavedDailyTip() {
  if (Platform.OS === 'web') return;
  const saved = await readTip();
  if (!saved?.body) return;
  await scheduleDailyTipNotification(saved.title, saved.body);
}

async function showCardIfNeeded(tip: StoredTip) {
  const seen = await AsyncStorage.getItem(SEEN_KEY);
  if (seen === tip.day) return;
  pendingCard = tip;
  DeviceEventEmitter.emit(DAILY_TIP_READY_EVENT, tip);
}

async function run() {
  const session = await getCloudSession();
  if (!session) return;
  const today = deviceDay();
  const saved = await readTip();
  if (saved?.day === today && saved.body) {
    await rescheduleSavedDailyTip();
    await showCardIfNeeded(saved);
    return;
  }
  const { data, error } = await supabase.functions.invoke<{ title?: string; body?: string; day?: string }>('tip', {
    body: {
      action: 'today',
      timezoneOffsetMinutes: new Date().getTimezoneOffset(),
    },
  });
  if (error || !data?.body) return;
  const tip: StoredTip = {
    day: data.day || today,
    title: data.title || "Today's tip",
    body: data.body,
  };
  await AsyncStorage.setItem(TIP_KEY, JSON.stringify(tip));
  await rescheduleSavedDailyTip();
  await showCardIfNeeded(tip);
  if (Platform.OS !== 'web' && !saved && new Date().getHours() >= 9) {
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: tip.title,
          body: tip.body,
          sound: true,
          data: { kind: 'daily-tip' },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
          seconds: 8,
          ...(Platform.OS === 'android' ? { channelId: 'reminders' } : {}),
        },
      });
    } catch {
      // The 9:00 alert is still scheduled for the next morning.
    }
  }
}

async function readTip(): Promise<StoredTip | null> {
  const raw = await AsyncStorage.getItem(TIP_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredTip;
    if (!parsed?.body || !parsed.day) return null;
    return parsed;
  } catch {
    return null;
  }
}

function deviceDay() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}
