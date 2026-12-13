import type { GeminiVoiceName } from '../types/live';

export interface GeminiLiveModelPreset {
  id: string;
  label: string;
  description: string;
  supportsThinkingLevel: boolean;
  supportsNonBlocking: boolean;
  supportsContextUpdate: boolean;
}

export interface GeminiVoiceOption {
  name: GeminiVoiceName;
  label: string;
  style: string;
}

export const DEFAULT_LIVE_MODEL = 'gemini-4-live';

/** Verified Gemini Live API model presets (configurable via LiveSettings.model) */
export const GEMINI_LIVE_MODEL_PRESETS: readonly GeminiLiveModelPreset[] = [
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live (Standard)',
    description: 'Aktuellstes Live-Modell mit ultraschneller Sprachantwort und parallelen Tools',
    supportsThinkingLevel: true,
    supportsNonBlocking: true,
    supportsContextUpdate: true,
  },
  {
    id: 'gemini-3.1-flash-live-preview',
    label: 'Gemini 3.1 Flash Live (Preview)',
    description: 'Schnelles Live-Dialogmodell der Generation 3.1 (synchrones Tool-Calling)',
    supportsThinkingLevel: true,
    supportsNonBlocking: false,
    supportsContextUpdate: false,
  },
] as const;

/** Prebuilt HD voices supported by the Gemini Live API */
export const GEMINI_LIVE_VOICES: readonly GeminiVoiceOption[] = [
  { name: 'Aoede', label: 'Aoede', style: 'Locker & freundlich' },
  { name: 'Kore', label: 'Kore', style: 'Klar & bestimmt' },
  { name: 'Puck', label: 'Puck', style: 'Lebhaft & ermutigend' },
  { name: 'Zephyr', label: 'Zephyr', style: 'Hell & natürlich' },
  { name: 'Charon', label: 'Charon', style: 'Ruhig & informativ' },
  { name: 'Fenrir', label: 'Fenrir', style: 'Dynamisch & ausdrucksstark' },
  { name: 'Leda', label: 'Leda', style: 'Warm & jugendlich' },
  { name: 'Orus', label: 'Orus', style: 'Tief & souverän' },
] as const;

export const AUDIO_INPUT_SAMPLE_RATE = 16000;
export const AUDIO_OUTPUT_SAMPLE_RATE = 24000;
export const AUDIO_INPUT_MIME_TYPE = 'audio/pcm;rate=16000';
export const DEFAULT_INACTIVITY_MINUTES = 10;

/**
 * Duration (ms) after which a paused microphone cleanly suspends the WebSocket
 * (before Gemini Live's 120s server inactivity cutoff) and resumes via Session Resumption on unpause.
 */
export const MIC_PAUSE_SUSPEND_MS = 90_000;

/** Maximum automatic reconnect attempts on GoAway / unexpected disconnect */
export const MAX_RECONNECT_ATTEMPTS = 3;

/** Duration (ms) a reconnected session must stay stable before resetting `reconnectAttempts` (R6) */
export const RECONNECT_STABLE_MS = 30_000;

/** RMS threshold (0..1) above which microphone input counts as user speech */
export const SPEECH_RMS_THRESHOLD = 0.025;

/** Hold time (ms) to keep `isUserSpeaking` smooth between syllables */
export const USER_SPEAKING_HOLD_MS = 350;

/**
 * Returns true if the selected Live model supports `thinkingConfig.thinkingLevel`.
 * Avoids sending `thinkingConfig` to models that reject it during setup.
 */
export function supportsThinkingLevel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  const preset = GEMINI_LIVE_MODEL_PRESETS.find((p) => p.id.toLowerCase() === normalized);
  if (preset) {
    return preset.supportsThinkingLevel;
  }
  return (
    normalized.startsWith('gemini-4-live') ||
    normalized.startsWith('gemini-3.8-live') ||
    normalized.startsWith('gemini-3.1-flash-live')
  );
}

/**
 * Returns true if the selected Live model supports `Behavior.NON_BLOCKING` function declarations.
 * Only models explicitly documented to support asynchronous tools return `true`
 * (e.g. `gemini-4-live`, `gemini-3.8-live`, `gemini-2.5-flash-native-audio-*`);
 * `gemini-3.1-flash-live-preview` does NOT support `NON_BLOCKING`.
 */
export function supportsNonBlockingTools(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  const preset = GEMINI_LIVE_MODEL_PRESETS.find((p) => p.id.toLowerCase() === normalized);
  if (preset) {
    return preset.supportsNonBlocking;
  }
  return (
    normalized.startsWith('gemini-4-live') ||
    normalized.startsWith('gemini-3.8-live') ||
    normalized.startsWith('gemini-2.5-flash-native-audio')
  );
}

/**
 * Returns true if the selected Live model supports mid-session `sendContextUpdate({ systemInstruction })`.
 * Currently documented only for Gemini 4 Live; other models fall back to `sendClientContent` (R10).
 */
export function supportsContextUpdate(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  const preset = GEMINI_LIVE_MODEL_PRESETS.find((p) => p.id.toLowerCase() === normalized);
  if (preset) {
    return preset.supportsContextUpdate;
  }
  return normalized.startsWith('gemini-4-live');
}
