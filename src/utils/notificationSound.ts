import type {
  AlertPriority,
  CriticalSoundPreset,
  NotificationPreferences,
  SoundPreset,
} from '../types/app';

let audioContext: AudioContext | null = null;
let audioUnlocked = false;
const playedMessageIds = new Set<string>();

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (audioContext) return audioContext;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    audioContext = new Ctx();
    return audioContext;
  } catch {
    return null;
  }
}

/** Initializes/resumes Web Audio after a real user gesture to satisfy browser autoplay rules. */
export async function unlockNotificationAudio(): Promise<boolean> {
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    if (ctx.state !== 'running') {
      await ctx.resume();
    }
    audioUnlocked = ctx.state === 'running';
    return audioUnlocked;
  } catch {
    audioUnlocked = false;
    return false;
  }
}

export function resolveSoundConfigForPriority(
  priority: AlertPriority,
  prefs: Pick<NotificationPreferences, 'soundPreset' | 'criticalSoundPreset'>
): { preset: SoundPreset | CriticalSoundPreset; isCritical: boolean } {
  const isCritical = priority === 'CRITICAL';
  return {
    preset: isCritical ? prefs.criticalSoundPreset : prefs.soundPreset,
    isCritical,
  };
}

export function shouldPlayWhatsAppAlertSound(options: {
  confirmed: boolean;
  soundEnabled: boolean;
  isSpam?: boolean;
}): boolean {
  if (options.isSpam) return false;
  return Boolean(options.confirmed && options.soundEnabled);
}

function playTone(
  ctx: AudioContext,
  freq: number,
  startOffset: number,
  duration: number,
  gainPeak: number,
  type: OscillatorType = 'sine'
) {
  const start = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.001, gainPeak), start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

export async function playPresetSound(
  preset: SoundPreset | CriticalSoundPreset,
  isCritical = false
): Promise<boolean> {
  const ready = await unlockNotificationAudio();
  const ctx = getAudioContext();
  if (!ready || !ctx) return false;

  try {
    if (isCritical) {
      switch (preset) {
        case 'double_chime':
          playTone(ctx, 880, 0, 0.2, 0.16, 'triangle');
          playTone(ctx, 1318.5, 0.12, 0.24, 0.14, 'sine');
          playTone(ctx, 880, 0.34, 0.2, 0.18, 'triangle');
          playTone(ctx, 1318.5, 0.46, 0.3, 0.16, 'sine');
          break;
        case 'bell':
          playTone(ctx, 987.77, 0, 0.45, 0.16, 'sine');
          playTone(ctx, 1975.5, 0, 0.28, 0.06, 'sine');
          playTone(ctx, 987.77, 0.36, 0.5, 0.18, 'sine');
          playTone(ctx, 1975.5, 0.36, 0.32, 0.07, 'sine');
          break;
        case 'alarm':
          playTone(ctx, 1046.5, 0, 0.11, 0.15, 'triangle');
          playTone(ctx, 1046.5, 0.15, 0.11, 0.15, 'triangle');
          playTone(ctx, 1318.5, 0.3, 0.18, 0.18, 'triangle');
          break;
        case 'urgent':
        default:
          playTone(ctx, 783.99, 0, 0.14, 0.15, 'triangle');
          playTone(ctx, 987.77, 0.11, 0.14, 0.16, 'triangle');
          playTone(ctx, 1174.66, 0.22, 0.22, 0.18, 'triangle');
          playTone(ctx, 987.77, 0.48, 0.14, 0.16, 'triangle');
          playTone(ctx, 1174.66, 0.59, 0.28, 0.19, 'triangle');
          break;
      }
      return true;
    }

    switch (preset) {
      case 'bell':
        playTone(ctx, 880, 0, 0.48, 0.11, 'sine');
        playTone(ctx, 1760, 0, 0.24, 0.04, 'sine');
        break;
      case 'pulse':
        playTone(ctx, 783.99, 0, 0.1, 0.09, 'sine');
        playTone(ctx, 987.77, 0.12, 0.16, 0.09, 'sine');
        break;
      case 'soft':
        playTone(ctx, 659.25, 0, 0.2, 0.08, 'sine');
        break;
      case 'chime':
      default:
        playTone(ctx, 1046.5, 0, 0.24, 0.09, 'sine');
        playTone(ctx, 1318.5, 0.11, 0.34, 0.09, 'sine');
        playTone(ctx, 1567.98, 0.22, 0.26, 0.04, 'triangle');
        break;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Plays the appropriate notification sound once per Gmail message ID (unless forceReplay is true).
 * Returns false if sound is disabled, blocked by autoplay, or already played for this email.
 */
export async function playEmailAlertSound(options: {
  gmailMessageId: string;
  priority: AlertPriority;
  soundEnabled: boolean;
  soundPreset: SoundPreset;
  criticalSoundPreset: CriticalSoundPreset;
  forceReplay?: boolean;
}): Promise<boolean> {
  if (!options.soundEnabled) return false;
  if (!options.forceReplay && playedMessageIds.has(options.gmailMessageId)) return false;

  const { preset, isCritical } = resolveSoundConfigForPriority(options.priority, {
    soundPreset: options.soundPreset,
    criticalSoundPreset: options.criticalSoundPreset,
  });
  const played = await playPresetSound(preset, isCritical);
  if (played) {
    if (playedMessageIds.size > 500) {
      playedMessageIds.clear();
    }
    playedMessageIds.add(options.gmailMessageId);
  }
  return played;
}

export function isAudioUnlocked(): boolean {
  return audioUnlocked;
}

export const STANDARD_SOUND_OPTIONS: Array<{ value: SoundPreset; label: string }> = [
  { value: 'chime', label: 'Warm Chime' },
  { value: 'bell', label: 'Glass Bell' },
  { value: 'pulse', label: 'Soft Pulse' },
  { value: 'soft', label: 'Marimba Pop' },
];

export const CRITICAL_SOUND_OPTIONS: Array<{ value: CriticalSoundPreset; label: string }> = [
  { value: 'urgent', label: 'Urgent Triple Tone' },
  { value: 'double_chime', label: 'Double Chime' },
  { value: 'bell', label: 'Resonant Double Bell' },
  { value: 'alarm', label: 'Crisp Triple Pulse' },
];
