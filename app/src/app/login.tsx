import * as AppleAuthentication from 'expo-apple-authentication';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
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

export default function LoginScreen() {
  const [appleAvailable, setAppleAvailable] = useState(false);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState<'apple' | 'send' | 'verify' | null>(null);
  const [error, setError] = useState<string | null>(null);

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

  const sendCode = async () => {
    setError(null);
    setBusy('send');
    try {
      const { error: otpError } = await supabase.auth.signInWithOtp({
        email: email.trim().toLowerCase(),
        // on web, the link in the email (if the template has one) brings you back here signed in
        options: { shouldCreateUser: true, emailRedirectTo: webOrigin() },
      });
      if (otpError) throw otpError;
      setCodeSent(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const verifyCode = async () => {
    setError(null);
    setBusy('verify');
    try {
      const { error: verifyError } = await supabase.auth.verifyOtp({
        email: email.trim().toLowerCase(),
        token: code.trim(),
        type: 'email',
      });
      if (verifyError) throw verifyError;
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(null);
    }
  };

  const emailValid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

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
            <AppleAuthentication.AppleAuthenticationButton
              buttonType={AppleAuthentication.AppleAuthenticationButtonType.CONTINUE}
              buttonStyle={AppleAuthentication.AppleAuthenticationButtonStyle.WHITE}
              cornerRadius={Radius.md}
              style={styles.appleButton}
              onPress={signInWithApple}
            />
          )}

          {appleAvailable && (
            <View style={styles.divider}>
              <View style={styles.line} />
              <Text style={styles.dividerText}>or use email</Text>
              <View style={styles.line} />
            </View>
          )}

          <TextInput
            value={email}
            onChangeText={(v) => {
              setEmail(v);
              if (codeSent) setCodeSent(false);
            }}
            placeholder="you@example.com"
            placeholderTextColor={Colors.textMuted}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            textContentType="emailAddress"
            style={styles.input}
          />

          {codeSent ? (
            <>
              <Text style={styles.hint}>
                We sent an email to {email.trim()}. Enter the 6-digit code from it – or open the link in the email
                on this device.
              </Text>
              <TextInput
                value={code}
                onChangeText={(v) => setCode(v.replace(/\D/g, '').slice(0, 8))}
                placeholder="6-digit code"
                placeholderTextColor={Colors.textMuted}
                keyboardType="number-pad"
                textContentType="oneTimeCode"
                autoComplete="one-time-code"
                style={[styles.input, styles.codeInput]}
              />
              <Button title="Sign in" onPress={verifyCode} loading={busy === 'verify'} disabled={code.length < 6} />
              <Button title="Send a new code" variant="ghost" onPress={sendCode} disabled={busy !== null} />
            </>
          ) : (
            <Button title="Email me a code" onPress={sendCode} loading={busy === 'send'} disabled={!emailValid} />
          )}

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
  if (/rate limit|too many/i.test(raw)) {
    return 'Too many emails were sent. Use the code from your latest email, or try again in a little while.';
  }
  if (/expired|invalid/i.test(raw) && /otp|token|code/i.test(raw)) {
    return 'That code is wrong or has expired. Send a new code and use the newest email.';
  }
  return raw || 'Something went wrong. Please try again.';
}

/** Where email links should send web users back to (undefined on native). */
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
  codeInput: { letterSpacing: 6, fontSize: 20, textAlign: 'center' },
  error: { color: Colors.danger, textAlign: 'center' },
  hint: { color: Colors.textSecondary, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  legal: { color: Colors.textMuted, fontSize: 12, textAlign: 'center', marginTop: Spacing.lg },
  link: { color: Colors.textSecondary, textDecorationLine: 'underline' },
});
