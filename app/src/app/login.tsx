import * as AppleAuthentication from 'expo-apple-authentication';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Body, Button, Title } from '@/components/ui';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { env } from '@/lib/env';
import { supabase } from '@/lib/supabase';

type Mode = 'signin' | 'signup';

const MIN_PASSWORD = 8;

export default function LoginScreen() {
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [mode, setMode] = useState<Mode>('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState<'apple' | 'email' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      AppleAuthentication.isAvailableAsync()
        .then(setAppleAvailable)
        .catch(() => setAppleAvailable(false));
    }
  }, []);

  const signInWithApple = async () => {
    setError(null);
    setBusy('apple');
    try {
      const credential = await AppleAuthentication.signInAsync({
        requestedScopes: [
          AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
          AppleAuthentication.AppleAuthenticationScope.EMAIL,
        ],
      });
      if (!credential.identityToken) throw new Error('Apple did not return an identity token.');
      const { error: authError } = await supabase.auth.signInWithIdToken({
        provider: 'apple',
        token: credential.identityToken,
      });
      if (authError) throw authError;
    } catch (err) {
      const codeValue = (err as { code?: string }).code;
      if (codeValue !== 'ERR_REQUEST_CANCELED') setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const submit = async () => {
    setError(null);
    setInfo(null);
    setBusy('email');
    const cleanEmail = email.trim().toLowerCase();
    try {
      if (mode === 'signin') {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
        if (signInError) throw signInError;
        return; // the auth listener takes over
      }

      const { data, error: signUpError } = await supabase.auth.signUp({
        email: cleanEmail,
        password,
        options: { emailRedirectTo: webOrigin() },
      });
      if (signUpError) throw signUpError;
      if (data.session) return; // signed in straight away

      // No session: either the email already has an account, or email confirmation is switched on.
      if (data.user && (data.user.identities?.length ?? 0) === 0) {
        setError('An account with this email already exists – log in instead.');
      } else {
        setInfo('Account created. Open the confirmation link we emailed you, then log in.');
      }
      setMode('signin');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const switchMode = () => {
    setMode((m) => (m === 'signin' ? 'signup' : 'signin'));
    setError(null);
    setInfo(null);
  };

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const passwordValid = mode === 'signin' ? password.length > 0 : password.length >= MIN_PASSWORD;

  return (
    <SafeAreaView style={styles.safe}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.flex}>
        <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
          <View style={styles.hero}>
            <Text style={styles.logo}>▶︎</Text>
            <Title style={styles.heroTitle}>Turn photos into cinematic videos</Title>
            <Body muted style={styles.center}>
              Pick a camera move, add a photo, get a clip in about a minute.
            </Body>
          </View>

          {appleAvailable && (
            <>
              <AppleAuthentication.AppleAuthenticationButton
                buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
                buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
                cornerRadius={Radius.md}
                style={styles.appleButton}
                onPress={signInWithApple}
              />
              <View style={styles.divider}>
                <View style={styles.line} />
                <Text style={styles.dividerText}>or use email</Text>
                <View style={styles.line} />
              </View>
            </>
          )}

          <TextInput
            value={email}
            onChangeText={setEmail}
            placeholder="you@example.com"
            placeholderTextColor={Colors.textMuted}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            style={styles.input}
          />

          <View style={styles.passwordRow}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder={mode === 'signup' ? `Password (min ${MIN_PASSWORD} characters)` : 'Password'}
              placeholderTextColor={Colors.textMuted}
              secureTextEntry={!showPassword}
              autoCapitalize="none"
              autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
              textContentType={mode === 'signup' ? 'newPassword' : 'password'}
              onSubmitEditing={() => {
                if (emailValid && passwordValid) void submit();
              }}
              style={[styles.input, styles.passwordInput]}
            />
            <Pressable
              onPress={() => setShowPassword((s) => !s)}
              style={styles.showButton}
              accessibilityRole="button"
              accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}>
              <Text style={styles.showText}>{showPassword ? 'Hide' : 'Show'}</Text>
            </Pressable>
          </View>

          <Button
            title={mode === 'signin' ? 'Log in' : 'Create account'}
            onPress={() => void submit()}
            loading={busy === 'email'}
            disabled={!emailValid || !passwordValid || busy !== null}
          />

          <Pressable onPress={switchMode} accessibilityRole="button" style={styles.switch}>
            <Text style={styles.switchText}>
              {mode === 'signin' ? "Don't have an account? " : 'Already have an account? '}
              <Text style={styles.switchLink}>{mode === 'signin' ? 'Create one' : 'Log in'}</Text>
            </Text>
          </Pressable>

          {info && <Text style={styles.info}>{info}</Text>}
          {error && <Text style={styles.error}>{error}</Text>}

          <Text style={styles.legal}>
            By continuing you agree to the{' '}
            <Text style={styles.link} onPress={() => env.termsUrl && WebBrowser.openBrowserAsync(env.termsUrl)}>
              Terms
            </Text>{' '}
            and{' '}
            <Text style={styles.link} onPress={() => env.privacyUrl && WebBrowser.openBrowserAsync(env.privacyUrl)}>
              Privacy Policy
            </Text>
            .
          </Text>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function messageOf(err: unknown): string {
  const raw =
    err && typeof err === 'object' && 'message' in err && typeof err.message === 'string' ? err.message : '';
  if (/invalid login credentials/i.test(raw)) return 'Wrong email or password.';
  if (/already registered|already exists/i.test(raw)) {
    return 'An account with this email already exists – log in instead.';
  }
  if (/email not confirmed/i.test(raw)) return 'Confirm your email first – open the link we sent you.';
  if (/password/i.test(raw) && /(at least|weak|short|characters)/i.test(raw)) {
    return `Choose a stronger password (at least ${MIN_PASSWORD} characters).`;
  }
  if (/rate limit|too many/i.test(raw)) return 'Too many attempts. Wait a minute and try again.';
  return raw || 'Something went wrong. Please try again.';
}

/** Where confirmation links should send web users back to (undefined on native). */
function webOrigin(): string | undefined {
  if (Platform.OS !== 'web') return undefined;
  return (globalThis as { location?: { origin?: string } }).location?.origin;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: Colors.background },
  flex: { flex: 1 },
  container: { flexGrow: 1, justifyContent: 'center', padding: Spacing.xl, gap: Spacing.md },
  hero: { alignItems: 'center', gap: Spacing.sm, marginBottom: Spacing.xl },
  logo: { fontSize: 44, color: Colors.accent },
  heroTitle: { textAlign: 'center', fontSize: 28 },
  center: { textAlign: 'center' },
  appleButton: { height: 52, width: '100%' },
  divider: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginVertical: Spacing.sm },
  line: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: Colors.border },
  dividerText: { color: Colors.textMuted, fontSize: 13 },
  input: {
    backgroundColor: Colors.surface,
    borderColor: Colors.border,
    borderWidth: 1,
    borderRadius: Radius.md,
    color: Colors.text,
    fontSize: 16,
    paddingHorizontal: Spacing.lg,
    height: 52,
  },
  passwordRow: { justifyContent: 'center' },
  passwordInput: { paddingRight: 72 },
  showButton: { position: 'absolute', right: Spacing.md, paddingHorizontal: Spacing.sm, paddingVertical: 6 },
  showText: { color: Colors.textSecondary, fontWeight: '600' },
  switch: { alignItems: 'center', paddingVertical: Spacing.xs },
  switchText: { color: Colors.textSecondary, fontSize: 14 },
  switchLink: { color: Colors.accent, fontWeight: '700' },
  info: { color: Colors.success, textAlign: 'center' },
  error: { color: Colors.danger, textAlign: 'center' },
  legal: { color: Colors.textMuted, fontSize: 12, textAlign: 'center', marginTop: Spacing.lg },
  link: { color: Colors.textSecondary, textDecorationLine: 'underline' },
});
