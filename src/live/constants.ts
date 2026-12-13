import type { GeminiVoiceName } from '../types/live';

export interface GeminiLiveModelPreset {
  id: string;
  label: string;
  description: string;
  supportsThinkingLevel: boolean;
  supportsNonBlocking: boolean;
}

export interface GeminiVoiceOption {
  name: GeminiVoiceName;
  label: string;
  style: string;
}

/** Verified Gemini Live API model presets (configurable via LiveSettings.model) */
export const GEMINI_LIVE_MODEL_PRESETS: readonly GeminiLiveModelPreset[] = [
  {
    id: 'gemini-2.5-flash-native-audio-preview-12-2025',
    label: 'Gemini 2.5 Flash Native Audio (Standard)',
    description: 'Bewährtes natives Sprachmodell mit geringer Latenz und Barge-in',
    supportsThinkingLevel: false,
    supportsNonBlocking: true,
  },
  {
    id: 'gemini-3.1-flash-live-preview',
    label: 'Gemini 3.1 Flash Live (Preview)',
    description: 'Schnelles Live-Dialogmodell der Generation 3.1',
    supportsThinkingLevel: true,
    supportsNonBlocking: true,
  },
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live',
    description: 'Aktuellstes Live-Modell mit ultraschneller Sprachantwort und parallelen Tools',
    supportsThinkingLevel: true,
    supportsNonBlocking: true,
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
 */
export function supportsNonBlockingTools(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  const preset = GEMINI_LIVE_MODEL_PRESETS.find((p) => p.id.toLowerCase() === normalized);
  if (preset) {
    return preset.supportsNonBlocking;
  }
  return normalized.includes('live') || normalized.includes('native-audio');
}
