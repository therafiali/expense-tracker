import React, { useState, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  Alert,
  Switch,
  ActivityIndicator,
  useColorScheme,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  User,
  Mail,
  CreditCard,
  ChevronRight,
  RefreshCw,
  LogOut,
  LogIn,
  UserPlus,
  Cloud,
  Moon,
  Sun,
  Save,
  Trash2,
  MessageCircle,
  Tag,
  Wallet,
  Repeat,
} from 'lucide-react-native';
import { clearLocalAppStorage, getUserProfile, saveUserProfile, UserProfile } from '@/lib/storage';
import { useRouter } from 'expo-router';
import * as Updates from 'expo-updates';
import Constants from 'expo-constants';
import * as Application from 'expo-application';
import { getPasswordResetRedirect } from '@/lib/auth-link';
import { getCloudSession, signOutCloud, supabase } from '@/lib/supabase';
import { syncAll } from '@/lib/sync';
import { Session } from '@supabase/supabase-js';
import { useTheme } from '@/lib/theme';
import { radii } from '@/constants/designTokens';
import { useScrollToTopOnFocus } from '@/hooks/use-scroll-to-top-on-focus';

export default function ProfileScreen() {
  const scrollRef = useScrollToTopOnFocus();
  const [profile, setProfile] = useState<UserProfile>({ name: '', email: '', currency: 'USD' });
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup' | 'forgot' | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const { colors, isDark, toggleTheme } = useTheme();
  const router = useRouter();
  const installedVersion = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? 'unknown';
  const runningVersion = Updates.manifest?.version ?? Constants.expoConfig?.version ?? installedVersion;

  useEffect(() => {
    let active = true;
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, next) => {
      if (!active) return;
      if (next) {
        setSession(next);
        return;
      }
      if (event === 'SIGNED_OUT') setSession(null);
    });
    void getCloudSession()
      .then((next) => {
        if (!active) return;
        setSession((current) => next ?? current);
      })
      .catch(() => {
        // Keep the last known sign-in on screen if the check fails.
      })
      .finally(() => {
        if (active) setAuthReady(true);
      });
    loadProfile();
    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, []);

  const loadProfile = async () => {
    const data = await getUserProfile();
    if (data) setProfile(data);
    setLoading(false);
  };

  const handleSave = async () => {
    if (!profile.name.trim()) {
      Alert.alert('Name required', 'Please enter your name.');
      return;
    }
    await saveUserProfile(profile);
    Alert.alert('Saved', 'Profile updated.');
  };

  const openAuth = (mode: 'login' | 'signup' | 'forgot') => {
    setAuthMode(mode);
    if (!email && profile.email) setEmail(profile.email);
  };

  const handleAuth = async () => {
    if (!email.trim() || !password.trim()) {
      Alert.alert('Error', 'Email and password are required.');
      return;
    }
    setAuthBusy(true);
    try {
      if (authMode === 'login') {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      } else {
        const { error } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { full_name: profile.name } },
        });
        if (error) throw error;
        Alert.alert('Check email', 'A confirmation link was sent to your email.');
      }
      setAuthMode(null);
      setEmail('');
      setPassword('');
    } catch (err: any) {
      Alert.alert('Auth Error', err.message);
    } finally {
      setAuthBusy(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email.trim()) {
      Alert.alert('Email required', 'Enter the email you use to sign in.');
      return;
    }
    setAuthBusy(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: getPasswordResetRedirect(),
      });
      if (error) throw error;
      Alert.alert('Check your email', 'We sent a link to reset your password.');
      setAuthMode('login');
      setPassword('');
    } catch (err: any) {
      Alert.alert('Reset failed', err.message ?? 'Could not send the reset email.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    Alert.alert('Sign out', 'Are you sure?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: () => void signOutCloud() },
    ]);
  };

  const handleSync = async () => {
    setSyncing(true);
    try {
      const ok = await syncAll();
      if (ok) {
        Alert.alert('Synced', 'Cloud sync completed.');
      }
    } catch {
      // syncAll / runSyncNow also surface errors via toast
    } finally {
      setSyncing(false);
    }
  };

  const handleCheckUpdate = async () => {
    if (__DEV__) {
      Alert.alert('Dev mode', 'Updates are not available in development mode.');
      return;
    }
    setUpdating(true);
    try {
      const update = await Updates.checkForUpdateAsync();
      if (update.isAvailable) {
        const availableVersion = update.manifest?.version ?? 'a newer version';
        Alert.alert('Update available', `Version ${availableVersion} is ready. Install now?`, [
          { text: 'Later', style: 'cancel', onPress: () => setUpdating(false) },
          {
            text: 'Install',
            onPress: async () => {
              await Updates.fetchUpdateAsync();
              await Updates.reloadAsync();
            },
          },
        ]);
      } else {
        if (runningVersion !== installedVersion) {
          Alert.alert(
            'Up to date',
            `No newer OTA updates found. Installed build is v${installedVersion}, currently running update is v${runningVersion}.`
          );
          setUpdating(false);
        } else {
          Alert.alert('Up to date', `You are on the latest update for installed build v${installedVersion}.`);
          setUpdating(false);
        }
      }
    } catch (error) {
      console.error('Update check error:', error);
      Alert.alert('Error', 'Failed to check for updates. Make sure you have a stable connection.');
      setUpdating(false);
    }
  };

  const handleClearLocalData = () => {
    Alert.alert(
      'Clear local data',
      'Removes transactions, custom categories, notes, and profile on this device. Cloud data is unchanged. Theme and sign-in stay.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear',
          style: 'destructive',
          onPress: async () => {
            await clearLocalAppStorage();
            setProfile({ name: '', email: '', currency: 'USD' });
            Alert.alert('Done', 'Local storage cleared.');
          },
        },
      ],
    );
  };

  if (loading) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]} edges={['top']}>
        <View style={styles.loadingWrap}>
          <ActivityIndicator size="large" color={colors.primary} />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.bg }]} edges={['top']}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {/* Header */}
        <View style={styles.avatarSection}>
          <View
            style={[
              styles.avatar,
              {
                backgroundColor: colors.primaryMuted,
                borderColor: colors.primary,
              },
            ]}
          >
            <User size={36} color={colors.heading} />
          </View>
          <Text style={[styles.avatarName, { color: colors.text }]}>{profile.name || 'Your Name'}</Text>
          <Text style={[styles.avatarEmail, { color: colors.subtext }]}>{profile.email || 'Set your email below'}</Text>
        </View>

        {/* Personal Details */}
        <Text style={[styles.sectionLabel, { color: colors.muted }]}>Personal Details</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <View style={styles.row}>
            <User size={18} color={colors.subtext} />
            <TextInput
              style={[styles.textInput, { color: colors.text }]}
              placeholder="Full Name"
              placeholderTextColor={colors.placeholder}
              value={profile.name}
              onChangeText={(v) => setProfile({ ...profile, name: v })}
            />
          </View>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          <View style={styles.row}>
            <Mail size={18} color={colors.subtext} />
            <TextInput
              style={[styles.textInput, { color: colors.text }]}
              placeholder="Email (optional)"
              placeholderTextColor={colors.placeholder}
              value={profile.email}
              onChangeText={(v) => setProfile({ ...profile, email: v })}
              autoCapitalize="none"
              keyboardType="email-address"
            />
          </View>
        </View>

        <TouchableOpacity
          style={[styles.saveBtn, { backgroundColor: colors.primary }]}
          onPress={handleSave}
        >
          <Save size={16} color={colors.primaryForeground} />
          <Text style={[styles.saveBtnText, { color: colors.primaryForeground }]}>Save Profile</Text>
        </TouchableOpacity>

        {/* Settings */}
        <Text style={[styles.sectionLabel, { color: colors.muted }]}>Settings</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push('/assistant' as any)}
            activeOpacity={0.7}
          >
            <MessageCircle size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Assistant</Text>
            <View style={styles.rowRight}>
              <Text style={[styles.rowValue, { color: colors.muted }]}>Ask about your money</Text>
              <ChevronRight size={16} color={colors.placeholder} />
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          {/* Currency */}
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push('/currency-setup')}
            activeOpacity={0.7}
          >
            <CreditCard size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Currency</Text>
            <View style={styles.rowRight}>
              <Text style={[styles.rowValue, { color: colors.income }]}>{profile.currency}</Text>
              <ChevronRight size={16} color={colors.placeholder} />
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          {/* Categories */}
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push('/categories')}
            activeOpacity={0.7}
          >
            <Tag size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Categories</Text>
            <View style={styles.rowRight}>
              <Text style={[styles.rowValue, { color: colors.muted }]}>Manage</Text>
              <ChevronRight size={16} color={colors.placeholder} />
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          {/* Budgets */}
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push('/add-budget')}
            activeOpacity={0.7}
          >
            <Wallet size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Budgets</Text>
            <View style={styles.rowRight}>
              <Text style={[styles.rowValue, { color: colors.muted }]}>Soft limits</Text>
              <ChevronRight size={16} color={colors.placeholder} />
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          {/* Recurring */}
          <TouchableOpacity
            style={styles.row}
            onPress={() => router.push('/recurring')}
            activeOpacity={0.7}
          >
            <Repeat size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Recurring</Text>
            <View style={styles.rowRight}>
              <Text style={[styles.rowValue, { color: colors.muted }]}>Auto-posting</Text>
              <ChevronRight size={16} color={colors.placeholder} />
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          {/* Dark / Light mode */}
          <View style={styles.row}>
            {isDark ? <Moon size={18} color={colors.subtext} /> : <Sun size={18} color="#F59E0B" />}
            <Text style={[styles.rowText, { color: colors.text }]}>{isDark ? 'Dark Mode' : 'Light Mode'}</Text>
            <Switch
              value={isDark}
              onValueChange={toggleTheme}
              trackColor={{ false: colors.placeholder, true: colors.primaryMuted }}
              thumbColor={isDark ? colors.primary : colors.heading}
              style={styles.switch}
            />
          </View>
        </View>

        {/* Cloud Sync / Auth */}
        <Text style={[styles.sectionLabel, { color: colors.muted }]}>Cloud Sync</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          {!authReady ? (
            <View style={styles.authPrompt}>
              <ActivityIndicator color={colors.primary} />
            </View>
          ) : !session ? (
            authMode ? (
              <View style={styles.authForm}>
                <Text style={[styles.authTitle, { color: colors.text }]}>
                  {authMode === 'login' ? 'Sign In' : authMode === 'signup' ? 'Create Account' : 'Reset Password'}
                </Text>
                {authMode === 'forgot' && (
                  <Text style={[styles.authHint, { color: colors.subtext }]}>
                    Enter your account email and we will send a link to choose a new password.
                  </Text>
                )}
                <TextInput
                  style={[styles.authInput, { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border }]}
                  placeholder="Email"
                  placeholderTextColor={colors.placeholder}
                  value={email}
                  onChangeText={setEmail}
                  autoCapitalize="none"
                  keyboardType="email-address"
                  autoComplete="email"
                />
                {authMode !== 'forgot' && (
                  <TextInput
                    style={[styles.authInput, { backgroundColor: colors.card2, color: colors.text, borderColor: colors.border }]}
                    placeholder="Password"
                    placeholderTextColor={colors.placeholder}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoComplete={authMode === 'signup' ? 'new-password' : 'password'}
                  />
                )}
                {authMode === 'login' && (
                  <TouchableOpacity onPress={() => openAuth('forgot')} style={styles.forgotBtn}>
                    <Text style={[styles.forgotText, { color: colors.primary }]}>Forgot password?</Text>
                  </TouchableOpacity>
                )}
                <View style={styles.authBtns}>
                  <TouchableOpacity
                    style={[styles.authPrimaryBtn, { backgroundColor: colors.primary, opacity: authBusy ? 0.7 : 1 }]}
                    onPress={authMode === 'forgot' ? handleForgotPassword : handleAuth}
                    disabled={authBusy}
                  >
                    {authBusy ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text style={[styles.authPrimaryText, { color: colors.primaryForeground }]}>
                        {authMode === 'login' ? 'Login' : authMode === 'signup' ? 'Sign Up' : 'Send reset link'}
                      </Text>
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.authSecondaryBtn}
                    onPress={() => {
                      if (authMode === 'forgot') {
                        setAuthMode('login');
                        return;
                      }
                      setAuthMode(null);
                      setPassword('');
                    }}
                    disabled={authBusy}
                  >
                    <Text style={[styles.authSecondaryText, { color: colors.muted }]}>
                      {authMode === 'forgot' ? 'Back' : 'Cancel'}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : (
              <View style={styles.authPrompt}>
                <Cloud size={28} color={colors.primary} />
                <Text style={[styles.authPromptText, { color: colors.subtext }]}>Sync data across devices</Text>
                <View style={styles.authPromptBtns}>
                  <TouchableOpacity style={[styles.authChip, { backgroundColor: colors.card2, borderColor: colors.border }]} onPress={() => openAuth('login')}>
                    <LogIn size={15} color={colors.text} />
                    <Text style={[styles.authChipText, { color: colors.text }]}>Login</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.authChip, { backgroundColor: colors.card2, borderColor: colors.border }]} onPress={() => openAuth('signup')}>
                    <UserPlus size={15} color={colors.text} />
                    <Text style={[styles.authChipText, { color: colors.text }]}>Sign Up</Text>
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  style={[styles.syncWhenSignedOutRow, { borderColor: colors.border }]}
                  onPress={() =>
                    Alert.alert(
                      'Sign in to sync',
                      'Transactions are saved on this device. Sign in to back them up to the cloud and load data on a new phone.',
                    )
                  }
                  activeOpacity={0.7}
                >
                  <RefreshCw size={16} color={colors.subtext} />
                  <Text style={[styles.syncWhenSignedOutText, { color: colors.muted }]}>Sync from cloud</Text>
                  <ChevronRight size={14} color={colors.placeholder} />
                </TouchableOpacity>
              </View>
            )
          ) : (
            <View>
              <View style={styles.row}>
                <Cloud size={18} color={colors.primary} />
                <Text style={[styles.rowText, { color: colors.income }]} numberOfLines={1}>
                  {session.user.email}
                </Text>
                <TouchableOpacity onPress={handleSignOut} style={styles.rowRight}>
                  <LogOut size={18} color="#EF4444" />
                </TouchableOpacity>
              </View>
              <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
              <TouchableOpacity
                style={styles.row}
                onPress={handleSync}
                disabled={syncing}
                activeOpacity={0.7}
              >
                <RefreshCw size={18} color={colors.subtext} />
                <Text style={[styles.rowText, { color: colors.text }]}>{syncing ? 'Syncing…' : 'Sync Now'}</Text>
                {!syncing && <ChevronRight size={16} color={colors.placeholder} style={styles.rowRight} />}
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* App */}
        <Text style={[styles.sectionLabel, { color: colors.muted }]}>App</Text>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <TouchableOpacity
            style={styles.row}
            onPress={handleCheckUpdate}
            disabled={updating}
            activeOpacity={0.7}
          >
            <RefreshCw size={18} color={colors.subtext} />
            <Text style={[styles.rowText, { color: colors.text }]}>Check for Updates</Text>
            <View style={styles.rowRight}>
              {updating ? (
                <Text style={[styles.rowValue, { color: colors.income }]}>Checking…</Text>
              ) : (
                <>
                  <View style={[styles.versionBadge, { backgroundColor: colors.border }]}>
                    <View style={[styles.accentDot, { backgroundColor: colors.primary }]} />
                    <Text style={[styles.versionText, { color: colors.subtext }]}>
                      v{installedVersion}
                    </Text>
                  </View>
                  <ChevronRight size={16} color={colors.placeholder} />
                </>
              )}
            </View>
          </TouchableOpacity>
          <View style={[styles.rowDivider, { backgroundColor: colors.rowDivider }]} />
          <TouchableOpacity style={styles.row} onPress={handleClearLocalData} activeOpacity={0.7}>
            <Trash2 size={18} color="#EF4444" />
            <Text style={[styles.rowText, { color: colors.text }]}>Clear local data</Text>
            <ChevronRight size={16} color={colors.placeholder} style={styles.rowRight} />
          </TouchableOpacity>
        </View>

        <View style={{ height: 32 }} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loadingWrap: { flex: 1, justifyContent: 'center', alignItems: 'center' },
  scroll: { paddingHorizontal: 16, paddingBottom: 40 },

  // Avatar
  avatarSection: { alignItems: 'center', paddingTop: 28, paddingBottom: 24 },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  avatarName: { fontSize: 20, fontWeight: '700' },
  avatarEmail: { fontSize: 13, marginTop: 4 },

  // Section label
  sectionLabel: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 8,
    marginTop: 20,
    marginLeft: 4,
  },

  // Card
  card: {
    borderRadius: radii.md,
    overflow: 'hidden',
    borderWidth: 1,
  },

  // Row (generic list item)
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 16,
    gap: 12,
  },
  rowDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.05)', marginHorizontal: 16 },
  rowText: { flex: 1, fontSize: 15, color: '#FFFFFF', fontWeight: '500' },
  rowRight: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  rowValue: { fontSize: 14, fontWeight: '700' },
  switch: { marginLeft: 'auto' },

  // TextInput inside rows
  textInput: { flex: 1, fontSize: 15, color: '#FFFFFF' },

  // Save button
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: radii.lg,
    paddingVertical: 14,
    marginTop: 12,
  },
  saveBtnText: { fontSize: 15, fontWeight: '700' },

  // Version badge
  versionBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.05)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 8,
    gap: 5,
  },
  accentDot: { width: 6, height: 6, borderRadius: 3 },
  versionText: { fontSize: 12, color: '#6B7280', fontWeight: '500' },

  // Auth prompt (not logged in)
  authPrompt: {
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  authPromptText: { fontSize: 14, color: '#6B7280', textAlign: 'center' },
  authPromptBtns: { flexDirection: 'row', gap: 10, marginTop: 6 },
  syncWhenSignedOutRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 14,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    alignSelf: 'stretch',
  },
  syncWhenSignedOutText: { flex: 1, fontSize: 13, fontWeight: '600' },
  authChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#1E1E1E',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: radii.pill,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  authChipText: { fontSize: 14, fontWeight: '600', color: '#FFFFFF' },

  // Auth form (logging in)
  authForm: { padding: 16, gap: 12 },
  authTitle: { fontSize: 16, fontWeight: '700', color: '#FFFFFF', marginBottom: 4 },
  authHint: { fontSize: 13, lineHeight: 18 },
  forgotBtn: { alignSelf: 'flex-end', marginTop: -4 },
  forgotText: { fontSize: 13, fontWeight: '600' },
  authInput: {
    backgroundColor: '#1E1E1E',
    borderRadius: 10,
    padding: 13,
    color: '#FFFFFF',
    fontSize: 14,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
  },
  authBtns: { flexDirection: 'row', gap: 10, marginTop: 4 },
  authPrimaryBtn: {
    flex: 1,
    borderRadius: radii.md,
    padding: 13,
    alignItems: 'center',
  },
  authPrimaryText: { fontSize: 14, fontWeight: '700' },
  authSecondaryBtn: { flex: 1, padding: 13, alignItems: 'center' },
  authSecondaryText: { fontSize: 14, color: '#6B7280', fontWeight: '600' },
});
