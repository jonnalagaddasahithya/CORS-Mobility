// Login and Register: same layout, wording and rules as the web dashboard's auth card
// (web/index.html #authView), talking to the same server and MongoDB database.
import React, { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { BrandIcon, Btn, ConnectionPill, ErrorBox, Field, colors, s } from '../components/ui';
import { authApi } from '../services/api';
import { loadLastHost } from '../services/SessionStore';
import { Session } from '../types/fleet';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export default function AuthScreen({ onLoggedIn }: { onLoggedIn: (session: Session) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [host, setHost] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    loadLastHost().then(setHost);
  }, []);

  const switchMode = (m: 'login' | 'register') => {
    setMode(m);
    setError(null);
  };

  // Same client-side checks as web/app.js; the server enforces them again.
  const validate = (): string | null => {
    if (!host.trim()) return 'Enter the server address, e.g. https://your-server.example.com or 192.168.1.5:3000';
    if (!EMAIL_RE.test(email.trim())) return 'Enter a valid email address';
    if (mode === 'login') return password ? null : 'Enter your password';
    if (!name.trim()) return 'Name is required';
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      return 'Password must be at least 8 characters, with a letter and a number.';
    }
    return null;
  };

  const submit = async () => {
    const problem = validate();
    setError(problem);
    if (problem) return;
    setBusy(true);
    try {
      const res =
        mode === 'login'
          ? await authApi.login(host, email.trim(), password)
          : await authApi.register(host, {
              name: name.trim(),
              email: email.trim(),
              phone: phone.trim() || undefined,
              password,
            });
      setPassword('');
      onLoggedIn({ host: host.trim(), token: res.token, user: res.user });
    } catch (e: any) {
      setError(e.message || 'Something went wrong');
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.glow} pointerEvents="none" />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.card}>
          {/* .auth-brand */}
          <View style={styles.brand}>
            <BrandIcon size={40} />
            <View style={{ flex: 1 }}>
              <Text style={styles.brandTitle}>CorsMobility</Text>
              <Text style={s.sub}>Electric vehicle fleet tracking</Text>
            </View>
          </View>

          {/* Server + database connection (the web page is served by the server, so it doesn't need this) */}
          <View style={styles.serverBox}>
            <Field
              label="Server address"
              value={host}
              onChangeText={setHost}
              placeholder="https://your-server.example.com  or  192.168.1.5:3000"
              autoCapitalize="none"
              keyboardType="url"
            />
            <ConnectionPill host={host} />
          </View>

          {/* .auth-tabs */}
          <View style={styles.tabs}>
            {(['login', 'register'] as const).map((m) => (
              <TouchableOpacity
                key={m}
                style={[styles.tab, mode === m && styles.tabActive]}
                onPress={() => switchMode(m)}
                accessibilityRole="tab"
                accessibilityState={{ selected: mode === m }}
              >
                <Text style={[styles.tabText, mode === m && styles.tabTextActive]}>
                  {m === 'login' ? 'Login' : 'Register'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          {/* .auth-form */}
          <View style={styles.form}>
            {mode === 'register' && (
              <Field
                label="Full name"
                value={name}
                onChangeText={setName}
                autoCapitalize="words"
                autoComplete="name"
                maxLength={80}
              />
            )}
            <Field
              label="Email"
              value={email}
              onChangeText={setEmail}
              autoCapitalize="none"
              keyboardType="email-address"
              autoComplete="email"
            />
            {mode === 'register' && (
              <Field
                label="Phone (optional)"
                value={phone}
                onChangeText={setPhone}
                keyboardType="phone-pad"
                autoComplete="tel"
                maxLength={20}
              />
            )}
            <Field
              label="Password"
              value={password}
              onChangeText={setPassword}
              secureTextEntry
              autoCapitalize="none"
              autoComplete={mode === 'login' ? 'password' : 'password-new'}
              onSubmitEditing={mode === 'login' ? submit : undefined}
              returnKeyType={mode === 'login' ? 'go' : 'next'}
            />
            {mode === 'register' && <Text style={s.sub}>At least 8 characters, with a letter and a number.</Text>}

            <ErrorBox message={error} />
            <Btn
              title={mode === 'login' ? '🔐 Login' : '📝 Create account'}
              variant="primary"
              onPress={submit}
              loading={busy}
              style={styles.submit}
            />
            {mode === 'login' && (
              <Text style={[s.sub, styles.center]}>
                Riders find a bike nearby, type its number and ride. Admins see the whole fleet live.
              </Text>
            )}
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  // Approximates the web's radial-gradient(circle at 20% 10%, #0C4A6E, #0F172A) background.
  glow: {
    position: 'absolute',
    top: -160,
    left: -120,
    width: 420,
    height: 420,
    borderRadius: 210,
    backgroundColor: '#0C4A6E',
    opacity: 0.55,
  },
  scroll: { flexGrow: 1, justifyContent: 'center', padding: 18 },
  // .auth-card
  card: {
    backgroundColor: colors.panel,
    borderColor: colors.border,
    borderWidth: 1,
    borderRadius: 22,
    padding: 22,
    gap: 14,
    width: '100%',
    maxWidth: 440,
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOpacity: 0.6,
    shadowRadius: 25,
    shadowOffset: { width: 0, height: 25 },
    elevation: 12,
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  brandTitle: { color: colors.text, fontSize: 22, fontWeight: '800', letterSpacing: -0.3 },
  serverBox: { gap: 8 },
  // .auth-tabs / .auth-tab
  tabs: { flexDirection: 'row', backgroundColor: colors.bg, borderRadius: 12, padding: 4 },
  tab: { flex: 1, paddingVertical: 9, borderRadius: 9, alignItems: 'center' },
  tabActive: { backgroundColor: colors.primary },
  tabText: { color: colors.muted, fontWeight: '700', fontSize: 14 },
  tabTextActive: { color: '#fff' },
  form: { gap: 8 },
  submit: { marginTop: 8, paddingVertical: 12 },
  center: { textAlign: 'center' },
});
