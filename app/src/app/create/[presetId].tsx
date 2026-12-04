import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useRef, useState } from 'react';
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

import { PresetArt } from '@/components/preset-card';
import { Body, Button, EmptyState, Pill, Title } from '@/components/ui';
import { Colors, Radius, Spacing } from '@/constants/theme';
import { useIsPro } from '@/hooks/use-is-pro';
import { ApiError, generateVideo } from '@/lib/api';
import { confirmAction, notify } from '@/lib/dialog';
import { credits } from '@/lib/format';
import { hapticError, hapticSuccess } from '@/lib/haptics';
import { type PickedImage, pickImage, uploadInputImage } from '@/lib/upload';
import { useAuth } from '@/providers/auth-provider';
import { useData } from '@/providers/data-provider';

const MAX_PROMPT = 500;

type Attempt = { key: string; prompt: string; imageUri: string | null; imagePath: string | null };

export default function CreateScreen() {
  const { presetId } = useLocalSearchParams<{ presetId: string }>();
  const { presetById, profile, upsertJob } = useData();
  const { userId } = useAuth();
  const router = useRouter();
  const preset = presetById(presetId);

  const [image, setImage] = useState<PickedImage | null>(null);
  const [prompt, setPrompt] = useState('');
  const [submitting, setSubmitting] = useState(false);
  // Same input → same idempotency key, so a retry after a network error never charges twice.
  const attempt = useRef<Attempt | null>(null);
  const isPro = useIsPro(profile);

  if (!preset) {
    return <EmptyState title="Preset not found" body="It may have been removed." />;
  }

  const lockedPro = preset.pro_only && !isPro;
  const balance = profile?.credits ?? 0;
  const notEnough = balance < preset.credit_cost;
  const trimmed = prompt.replace(/\s+/g, ' ').trim();
  const missingImage = preset.mode === 'image' && !image;
  const missingPrompt = preset.prompt_required && trimmed.length < 3;

  const choose = async () => {
    try {
      const picked = await pickImage();
      if (picked) setImage(picked);
    } catch (err) {
      notify('Could not open photos', err instanceof Error ? err.message : 'Try again.');
    }
  };

  const goToStore = async (title: string, message: string) => {
    const go = await confirmAction({ title, message, confirmText: 'Get credits', cancelText: 'Not now' });
    if (go) router.push('/store');
  };

  const generate = async () => {
    if (!userId) return;
    if (lockedPro) return goToStore('Pro preset', 'Upgrade to Pro to use this preset.');
    if (notEnough) return goToStore('Not enough credits', `This preset costs ${credits(preset.credit_cost)}.`);

    const imageUri = image?.uri ?? null;
    const current = attempt.current;
    if (!current || current.prompt !== trimmed || current.imageUri !== imageUri) {
      attempt.current = {
        key: Crypto.randomUUID(),
        prompt: trimmed,
        imageUri,
        imagePath: current && current.imageUri === imageUri ? current.imagePath : null,
      };
    }
    const run = attempt.current!;

    setSubmitting(true);
    try {
      if (image && !run.imagePath) run.imagePath = await uploadInputImage(userId, image);

      const { job } = await generateVideo({
        presetId: preset.id,
        idempotencyKey: run.key,
        prompt: trimmed || null,
        imagePath: run.imagePath,
      });

      hapticSuccess();
      upsertJob({
        ...job,
        user_id: userId,
        input_image_path: run.imagePath,
        input_purged_at: null,
        error: null,
        completed_at: null,
      });
      attempt.current = null;
      router.replace(`/job/${job.id}`);
    } catch (err) {
      hapticError();
      if (err instanceof ApiError) {
        if (!err.retryable) attempt.current = null;
        if (err.code === 'insufficient_credits') void goToStore('Not enough credits', err.message);
        else if (err.code === 'pro_required') void goToStore('Pro preset', err.message);
        else notify(err.retryable ? 'Connection problem' : 'Could not start', err.message);
      } else {
        notify('Upload failed', err instanceof Error ? err.message : 'Try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const buttonTitle = lockedPro
    ? 'Unlock with Pro'
    : notEnough
      ? 'Get credits'
      : `Generate · ⚡ ${preset.credit_cost}`;

  return (
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Stack.Screen options={{ title: preset.title }} />
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        {preset.preview_video_url ? (
          <PreviewVideo url={preset.preview_video_url} />
        ) : (
          <PresetArt preset={preset} style={styles.preview} />
        )}

        <View style={styles.titleRow}>
          <Title style={styles.flex}>{preset.title}</Title>
          {preset.pro_only && <Pill label="PRO" color={Colors.pro} />}
        </View>
        {!!preset.description && <Body muted>{preset.description}</Body>}

        {preset.mode === 'image' && (
          <Pressable
            onPress={choose}
            style={({ pressed }) => [styles.picker, pressed && { opacity: 0.8 }]}
            accessibilityRole="button"
            accessibilityLabel={image ? 'Change photo' : 'Choose a photo'}>
            {image ? (
              <Image source={{ uri: image.uri }} style={styles.pickedImage} contentFit="cover" />
            ) : (
              <View style={styles.pickerEmpty}>
                <Text style={styles.pickerIcon}>＋</Text>
                <Body muted>Choose a photo</Body>
              </View>
            )}
          </Pressable>
        )}

        <View style={styles.promptBox}>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            placeholder={
              preset.prompt_required
                ? 'Describe the scene…'
                : `Optional: describe what should happen (default: “${preset.default_prompt}”)`
            }
            placeholderTextColor={Colors.textMuted}
            multiline
            maxLength={MAX_PROMPT}
            style={styles.prompt}
          />
          <Text style={styles.counter}>
            {prompt.length}/{MAX_PROMPT}
          </Text>
        </View>

        <Body muted style={styles.cost}>
          Costs {credits(preset.credit_cost)} · you have {credits(balance)}
        </Body>

        <Button
          title={buttonTitle}
          onPress={generate}
          loading={submitting}
          disabled={!lockedPro && !notEnough && (missingImage || missingPrompt)}
        />
        <Body muted style={styles.hint}>
          Takes about 1–3 minutes. Failed videos are refunded automatically.
        </Body>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function PreviewVideo({ url }: { url: string }) {
  const player = useVideoPlayer(url, (p) => {
    p.loop = true;
    p.muted = true;
    p.play();
  });
  return <VideoView player={player} style={styles.preview} contentFit="cover" nativeControls={false} />;
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { padding: Spacing.lg, gap: Spacing.md, paddingBottom: Spacing.xxl * 2 },
  preview: { width: '100%', aspectRatio: 4 / 5, borderRadius: Radius.lg, overflow: 'hidden' },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginTop: Spacing.sm },
  picker: {
    borderRadius: Radius.lg,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    borderColor: Colors.border,
    overflow: 'hidden',
    backgroundColor: Colors.surface,
  },
  pickerEmpty: { height: 160, alignItems: 'center', justifyContent: 'center', gap: Spacing.xs },
  pickerIcon: { color: Colors.accent, fontSize: 36, fontWeight: '300' },
  pickedImage: { width: '100%', aspectRatio: 1 },
  promptBox: {
    backgroundColor: Colors.surface,
    borderRadius: Radius.md,
    borderWidth: 1,
    borderColor: Colors.border,
    padding: Spacing.md,
  },
  prompt: { color: Colors.text, fontSize: 16, minHeight: 90, textAlignVertical: 'top' },
  counter: { color: Colors.textMuted, fontSize: 12, alignSelf: 'flex-end' },
  cost: { textAlign: 'center' },
  hint: { textAlign: 'center', fontSize: 13 },
});
