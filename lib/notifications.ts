import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type { ExpensePrompt, Goal, GoalReminderSlot, Reminder } from './types';
import { getActiveGoals } from './goals';
import { getActiveExpensePrompts } from './expense-prompts';
import {
  getActiveReminders,
  getReminderScheduleDates,
  isReminderOverdue,
  ordinalDay,
  parseReminderTime,
} from './reminders';

try {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: true,
      shouldPlaySound: true,
      shouldSetBadge: true,
      shouldShowBanner: true,
      shouldShowList: true,
    }),
  });
} catch (e) {
  console.warn('[notifications] handler setup failed:', e);
}

export async function requestPermissions() {
  if (Platform.OS === 'web') return false;

  const { status: existingStatus } = await Notifications.getPermissionsAsync();
  let finalStatus = existingStatus;
  
  if (existingStatus !== 'granted') {
    const { status } = await Notifications.requestPermissionsAsync();
    finalStatus = status;
  }
  
  if (finalStatus !== 'granted') {
    return false;
  }
  
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('reminders', {
      name: 'Reminders',
      importance: Notifications.AndroidImportance.MAX,
      vibrationPattern: [0, 250, 250, 250],
      lightColor: '#A5E8FD',
    });
  }
  
  return true;
}

export async function scheduleDailyReminder() {
  await resyncNotificationSchedules();
}

export async function testNotification() {
  const trigger: Notifications.NotificationTriggerInput = {
    type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
    seconds: 5,
    ...(Platform.OS === 'android' ? { channelId: 'reminders' } : {}),
  };

  await Notifications.scheduleNotificationAsync({
    content: {
      title: "WalletWatch Test 🚀",
      body: "If you see this, notifications are working!",
    },
    trigger,
  });
}

function parseTime(value: string): { hour: number; minute: number } {
  return parseReminderTime(value);
}

function androidChannel() {
  return Platform.OS === 'android' ? { channelId: 'reminders' } : {};
}

function dateTrigger(date: Date): Notifications.NotificationTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.DATE,
    date,
    ...androidChannel(),
  };
}

function makeTitle(goal: Goal) {
  const icon = goal.emoji?.trim() || '⏰';
  return `${icon} ${goal.title}`;
}

const PERIOD_WORD: Record<Goal['period'], string> = {
  daily: 'today',
  weekly: 'this week',
  monthly: 'this month',
};

function makeBody(goal: Goal) {
  if (goal.period === 'daily') return `Goal: ${goal.targetCount} times today`;
  if (goal.period === 'weekly') return `Goal: ${goal.targetCount} times this week`;
  return `Goal: ${goal.targetCount} times this month`;
}

function dailyTrigger(hour: number, minute: number): Notifications.NotificationTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.DAILY,
    hour,
    minute,
    ...androidChannel(),
  };
}

function slotTitle(goal: Goal, slot?: GoalReminderSlot) {
  if (!slot?.label?.trim()) return makeTitle(goal);
  return `${makeTitle(goal)} - ${slot.label.trim()}`;
}

function weeklyTrigger(
  hour: number,
  minute: number,
  weekday: number,
): Notifications.NotificationTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
    weekday,
    hour,
    minute,
    ...androidChannel(),
  } as Notifications.NotificationTriggerInput;
}

function monthlyTrigger(
  hour: number,
  minute: number,
  day: number,
): Notifications.NotificationTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.CALENDAR,
    day,
    hour,
    minute,
    repeats: true,
    ...androidChannel(),
  } as Notifications.NotificationTriggerInput;
}

const NAG_INTERVAL_SECONDS = 45 * 60;

function nagTrigger(): Notifications.NotificationTriggerInput {
  return {
    type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
    seconds: NAG_INTERVAL_SECONDS,
    repeats: true,
    ...androidChannel(),
  } as Notifications.NotificationTriggerInput;
}

async function scheduleGoalNag(goal: Goal): Promise<void> {
  if (!goal.repeatUntilDone || !goal.isActive) return;
  if (goal.completedCount >= goal.targetCount) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${goal.emoji?.trim() || '⏰'} ${goal.title} - still not done`,
      body: `${goal.completedCount}/${goal.targetCount} ${PERIOD_WORD[goal.period]}. Open the app to log it or turn this off.`,
      sound: true,
      data: { kind: 'goal-nag', goalId: goal.id, screen: '/(tabs)/goals' },
    },
    trigger: nagTrigger(),
  });
}

async function scheduleReminderNag(reminder: Reminder): Promise<void> {
  if (!reminder.repeatUntilDone || !reminder.enabled || !reminder.isActive) return;
  if (!isReminderOverdue(reminder)) return;
  await Notifications.scheduleNotificationAsync({
    content: {
      title: `${reminder.title} - still pending`,
      body: 'Mark it done or turn off reminders for this to stop.',
      sound: true,
      data: { kind: 'reminder-nag', reminderId: reminder.id, screen: '/(tabs)/goals' },
    },
    trigger: nagTrigger(),
  });
}

/**
 * Safety-net cancel for a single goal/reminder's nag loop (e.g. called right
 * after it's marked done or turned off from code paths that don't already
 * trigger a full resync). A full resync already rebuilds every schedule from
 * scratch, skipping nags for anything that's done/disabled, so this just
 * forces that rebuild.
 */
export async function cancelNagNotifications(_kind: 'goal' | 'reminder', _id: string): Promise<void> {
  await resyncNotificationSchedules();
}

function getSteps(remindersPerPeriod: number, max: number): number[] {
  const total = Math.max(1, remindersPerPeriod);
  if (total === 1) return [0];
  const step = Math.max(1, Math.floor(max / total));
  return Array.from({ length: total }, (_, index) => (index * step) % max);
}

async function scheduleGoalReminders(goal: Goal): Promise<void> {
  if (!goal.reminderEnabled || !goal.isActive) return;

  const customSlots = (goal.reminderSlots ?? []).filter((slot) => slot.time?.trim().length > 0);
  if (customSlots.length > 0) {
    for (const slot of customSlots) {
      const { hour, minute } = parseTime(slot.time);
      const trigger =
        goal.period === 'daily'
          ? dailyTrigger(hour, minute)
          : goal.period === 'weekly'
            ? weeklyTrigger(hour, minute, 1)
            : monthlyTrigger(hour, minute, 1);

      await Notifications.scheduleNotificationAsync({
        content: {
          title: slotTitle(goal, slot),
          body: makeBody(goal),
          sound: true,
          data: { kind: 'goal', goalId: goal.id, screen: '/(tabs)/goals', slotId: slot.id },
        },
        trigger,
      });
    }
    return;
  }

  const { hour, minute } = parseTime(goal.reminderTime);
  const steps = getSteps(
    goal.remindersPerPeriod,
    goal.period === 'monthly' ? 28 : goal.period === 'weekly' ? 7 : 24,
  );

  for (const offset of steps) {
    const trigger =
      goal.period === 'daily'
        ? dailyTrigger((hour + offset) % 24, minute)
        : goal.period === 'weekly'
          ? weeklyTrigger(hour, minute, ((offset % 7) + 1) as number)
          : monthlyTrigger(hour, minute, Math.min(28, offset + 1));

    await Notifications.scheduleNotificationAsync({
      content: {
        title: makeTitle(goal),
        body: makeBody(goal),
        sound: true,
        data: { kind: 'goal', goalId: goal.id, screen: '/(tabs)/goals' },
      },
      trigger,
    });
  }
}

function reminderBody(reminder: Reminder): string {
  if (reminder.note?.trim()) return reminder.note.trim();
  if (reminder.kind === 'monthly') {
    return `Monthly reminder on the ${ordinalDay(reminder.monthDay ?? 1)}`;
  }
  if (reminder.kind === 'interval') {
    const days = reminder.intervalDays ?? 1;
    return `Every ${days} day${days === 1 ? '' : 's'}`;
  }
  return 'Scheduled reminder';
}

async function scheduleExpensePrompt(prompt: ExpensePrompt): Promise<void> {
  if (!prompt.enabled || !prompt.isActive) return;
  const { hour, minute } = parseTime(prompt.time);
  await Notifications.scheduleNotificationAsync({
    content: {
      title: prompt.title,
      body: `Add what you spent on ${prompt.title}`,
      sound: true,
      data: { kind: 'expense-prompt', promptId: prompt.id },
    },
    trigger: dailyTrigger(hour, minute),
  });
}

async function scheduleUserReminder(reminder: Reminder): Promise<void> {
  if (!reminder.enabled || !reminder.isActive) return;

  const body = reminderBody(reminder);
  const content = {
    title: reminder.title,
    body,
    sound: true as const,
    data: { kind: 'reminder', reminderId: reminder.id, screen: '/(tabs)/goals' },
  };

  if (reminder.kind === 'monthly') {
    const { hour, minute } = parseTime(reminder.time);
    await Notifications.scheduleNotificationAsync({
      content,
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.MONTHLY,
        day: Math.min(31, Math.max(1, reminder.monthDay ?? 1)),
        hour,
        minute,
        ...androidChannel(),
      },
    });
    return;
  }

  const dates = getReminderScheduleDates(reminder);
  for (const date of dates) {
    await Notifications.scheduleNotificationAsync({
      content,
      trigger: dateTrigger(date),
    });
  }
}

export async function resyncNotificationSchedules() {
  if (Platform.OS === 'web') return;

  await Notifications.cancelAllScheduledNotificationsAsync();
  const goals = await getActiveGoals();
  for (const goal of goals) {
    await scheduleGoalReminders(goal);
    await scheduleGoalNag(goal);
  }
  const reminders = await getActiveReminders();
  for (const reminder of reminders) {
    await scheduleUserReminder(reminder);
    await scheduleReminderNag(reminder);
  }
  const expensePrompts = await getActiveExpensePrompts();
  for (const prompt of expensePrompts) {
    await scheduleExpensePrompt(prompt);
  }
  try {
    const { rescheduleSavedDailyTip } = await import('./dailyTip');
    await rescheduleSavedDailyTip();
  } catch (e) {
    console.warn('[notifications] daily tip schedule failed:', e);
  }
}

const TIP_ID_KEY = 'aco.dailyTipNotificationId';

export async function scheduleDailyTipNotification(title: string, body: string) {
  if (Platform.OS === 'web') return;
  const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
  const previous = await AsyncStorage.getItem(TIP_ID_KEY);
  if (previous) {
    try {
      await Notifications.cancelScheduledNotificationAsync(previous);
    } catch {
      // A full resync already clears every scheduled alert.
    }
  }
  const id = await Notifications.scheduleNotificationAsync({
    content: {
      title: title || "Today's tip",
      body,
      sound: true,
      data: { kind: 'daily-tip' },
    },
    trigger: dailyTrigger(9, 0),
  });
  await AsyncStorage.setItem(TIP_ID_KEY, id);
}

export async function syncGoalReminderSchedules(_goals?: Goal[]) {
  await resyncNotificationSchedules();
}

export async function syncGoalReminderSchedulesFromStorage() {
  await resyncNotificationSchedules();
}
