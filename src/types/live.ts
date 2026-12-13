import type { SkillLevel } from './chess';

export type LiveConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type ApiKeyStorageMode = 'local' | 'session';

export type LiveThinkingLevel = 'MINIMAL' | 'LOW';

export type ExplorerRatingPreset =
  | 'auto'
  | '1000-1600'
  | '1600-2000'
  | '2000-2500'
  | 'masters';

export type GeminiVoiceName =
  | 'Aoede'
  | 'Kore'
  | 'Puck'
  | 'Zephyr'
  | 'Charon'
  | 'Fenrir'
  | 'Leda'
  | 'Orus'
  | (string & {});

export interface LiveSettings {
  /** User-provided Gemini API key (stored only locally in browser) */
  apiKey: string;
  /** Where the API key is persisted: localStorage ('local') or sessionStorage ('session') */
  storageMode: ApiKeyStorageMode;
  /** Selected Gemini Live voice name */
  voice: GeminiVoiceName;
  /** Selected Gemini Live model ID */
  model: string;
  /** Thinking depth for Live models supporting thinkingConfig ('MINIMAL' | 'LOW') */
  thinkingLevel: LiveThinkingLevel;
  /** Active teaching skill level */
  skillLevel: SkillLevel;
  /** Auto-disconnect timeout after inactivity in minutes (0 disables auto-disconnect) */
  inactivityMinutes: number;
  /** Lichess Opening Explorer rating bracket preset ('auto' follows skillLevel) */
  explorerRatings: ExplorerRatingPreset;
  /** Optional Lichess personal access token to avoid public Explorer rate limits */
  lichessToken: string;
  /** Optional Lichess username for auto-orienting imported games & telling the Tutor your side */
  lichessUsername: string;
}

export interface LiveSessionState {
  /** Current WebSocket/Live session connection state */
  status: LiveConnectionStatus;
  /** True when microphone capture is paused/muted by the user */
  isMicMuted: boolean;
  /** True when tutor audio output is muted by the user */
  isTutorMuted: boolean;
  /** True while tutor audio is actively playing */
  isTutorSpeaking: boolean;
  /** True while microphone detects user speech */
  isUserSpeaking: boolean;
  /** Normalized microphone input level (0..1) */
  micLevel: number;
  /** Elapsed active session time in seconds */
  elapsedSeconds: number;
  /** Timestamp (ms) of the last voice/board activity for inactivity timeout */
  lastActivityAt: number | null;
  /** User-facing German error message, if any */
  error: string | null;
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  apiKey: '',
  storageMode: 'local',
  voice: 'Aoede',
  model: 'gemini-4-live',
  thinkingLevel: 'MINIMAL',
  skillLevel: 'beginner',
  inactivityMinutes: 10,
  explorerRatings: 'auto',
  lichessToken: '',
  lichessUsername: '',
};
