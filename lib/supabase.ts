import 'react-native-url-polyfill/auto';
import { createClient, processLock, type Session } from '@supabase/supabase-js';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { AppState, Platform } from 'react-native';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co';
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_KEY || process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY || 'placeholder';

const SESSION_BACKUP_KEY = 'aco_cloud_session_backup';

// Custom storage to avoid "window is not defined" error during static rendering (SSR/SSG)
const ExpoStorage = {
  getItem: (key: string) => {
    if (Platform.OS === 'web' && typeof window === 'undefined') {
      return Promise.resolve(null);
    }
    return AsyncStorage.getItem(key);
  },
  setItem: (key: string, value: string) => {
    if (Platform.OS === 'web' && typeof window === 'undefined') {
      return Promise.resolve();
    }
    return AsyncStorage.setItem(key, value);
  },
  removeItem: (key: string) => {
    if (Platform.OS === 'web' && typeof window === 'undefined') {
      return Promise.resolve();
    }
    return AsyncStorage.removeItem(key);
  },
};

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: ExpoStorage,
    autoRefreshToken: true,
    persistSession: true,
    // Web recovery links put tokens in the URL hash. Native handles that in auth-link.
    detectSessionInUrl: Platform.OS === 'web',
    flowType: 'pkce',
    // Native has no tab lock. Serialize refreshes so one sign-in is not revoked by a second refresh.
    ...(Platform.OS === 'web' ? {} : { lock: processLock }),
  },
});

let userSignedOut = false;
let restoreGaveUp = false;
let restoreInFlight: Promise<Session | null> | null = null;

function rememberSession(session: Session | null) {
  if (userSignedOut || !session?.access_token || !session.refresh_token) return;
  void AsyncStorage.setItem(
    SESSION_BACKUP_KEY,
    JSON.stringify({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    }),
  );
}

function isRetryableAuthError(error: { name?: string; message?: string } | null | undefined) {
  if (!error) return false;
  if (error.name === 'AuthRetryableFetchError') return true;
  return /network request failed|failed to fetch|network error|timeout/i.test(error.message ?? '');
}

/** True when cloud writes can use this sign-in. A saved sign-in can exist before the token is refreshed. */
export function cloudSessionIsUsable(session: Session) {
  if (!session.expires_at) return true;
  return session.expires_at * 1000 - Date.now() > 15_000;
}

async function readStoredSession(): Promise<Session | null> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const key = keys.find((item) => item.startsWith('sb-') && item.endsWith('-auth-token'));
    if (!key) return null;
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Session;
    if (!parsed?.access_token || !parsed.refresh_token || !parsed.user) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function restoreBackedUpSession(): Promise<Session | null> {
  if (userSignedOut || restoreGaveUp) return null;
  if (restoreInFlight) return restoreInFlight;

  restoreInFlight = (async () => {
    try {
      const { data } = await supabase.auth.getSession();
      if (data.session) {
        rememberSession(data.session);
        return data.session;
      }

      const raw = await AsyncStorage.getItem(SESSION_BACKUP_KEY);
      if (!raw || userSignedOut || restoreGaveUp) return null;

      let saved: { access_token?: string; refresh_token?: string };
      try {
        saved = JSON.parse(raw);
      } catch {
        await AsyncStorage.removeItem(SESSION_BACKUP_KEY);
        return null;
      }
      if (!saved.access_token || !saved.refresh_token) return null;

      const { data: restored, error } = await supabase.auth.setSession({
        access_token: saved.access_token,
        refresh_token: saved.refresh_token,
      });
      if (error || !restored.session) {
        if (isRetryableAuthError(error)) return null;
        restoreGaveUp = true;
        await AsyncStorage.removeItem(SESSION_BACKUP_KEY);
        return null;
      }

      rememberSession(restored.session);
      return restored.session;
    } catch {
      return null;
    } finally {
      restoreInFlight = null;
    }
  })();

  return restoreInFlight;
}

/** Stored sign-in, refreshed when the access token is due. Falls back to the on-device backup. */
export async function getCloudSession(): Promise<Session | null> {
  const { data, error } = await supabase.auth.getSession();
  if (data.session) {
    rememberSession(data.session);
    return data.session;
  }

  if (isRetryableAuthError(error)) {
    const stored = await readStoredSession();
    if (stored) return stored;
  }

  return restoreBackedUpSession();
}

/** Signs out this device only. Other devices keep their own sign-in. */
export async function signOutCloud() {
  userSignedOut = true;
  restoreGaveUp = true;
  await AsyncStorage.removeItem(SESSION_BACKUP_KEY);
  return supabase.auth.signOut({ scope: 'local' });
}

supabase.auth.onAuthStateChange((event, session) => {
  if (event === 'SIGNED_IN') {
    userSignedOut = false;
    restoreGaveUp = false;
  }
  if (userSignedOut) return;
  if (session) {
    rememberSession(session);
    return;
  }
  if (event === 'SIGNED_OUT' && !restoreGaveUp) {
    setTimeout(() => {
      void restoreBackedUpSession();
    }, 0);
  }
});

if (Platform.OS !== 'web') {
  // Timers pause while the app is backgrounded, so refresh only while it is open.
  AppState.addEventListener('change', (state) => {
    if (state === 'active') {
      void supabase.auth.startAutoRefresh();
      void getCloudSession();
    } else {
      void supabase.auth.stopAutoRefresh();
    }
  });
}
