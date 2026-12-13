import { useCallback, useEffect, useRef, useState } from 'react';
import type { PositionBriefing } from '../types/chess';
import type { LiveSessionState, LiveSettings } from '../types/live';
import type { ToolExecutionResult, ToolExecutor } from '../types/tools';
import {
  GeminiLiveClient,
  type GeminiLiveClientOptions,
} from './geminiLiveClient';

export interface UseLiveSessionOptions {
  settings: LiveSettings;
  toolExecutor: ToolExecutor;
  /** Optional initial briefing sent silently as soon as the session connects */
  initialBriefing?: PositionBriefing | null;
  /** Optional callback whenever a board tool finishes executing */
  onToolResult?: (result: ToolExecutionResult) => void;
  /** Optional callback when auto-disconnect triggers after inactivity */
  onInactivityDisconnect?: (minutes: number) => void;
  /** Optional client factory overrides (mainly for testing) */
  clientOptions?: Partial<
    Pick<
      GeminiLiveClientOptions,
      | 'thinkingLevel'
      | 'micPauseSuspendMs'
      | 'maxReconnectAttempts'
      | 'reconnectBaseDelayMs'
      | 'connectSession'
      | 'createAudioCapture'
      | 'createAudioPlayback'
      | 'now'
    >
  >;
}

export interface UseLiveSessionReturn {
  state: LiveSessionState;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  toggleMicMute: () => void;
  setMicMuted: (muted: boolean) => void;
  toggleTutorMute: () => void;
  setTutorMuted: (muted: boolean) => void;
  interruptTutor: () => void;
  sendBoardUpdate: (briefing: PositionBriefing, options?: { promptTutor?: boolean }) => void;
  clearError: () => void;
}

const INITIAL_SESSION_STATE: LiveSessionState = {
  status: 'disconnected',
  isMicMuted: false,
  isTutorMuted: false,
  isTutorSpeaking: false,
  isUserSpeaking: false,
  micLevel: 0,
  elapsedSeconds: 0,
  lastActivityAt: null,
  error: null,
};

/**
 * React hook managing the full lifecycle of a Gemini Live chess tutor session:
 * connection state (including seamless `reconnecting`), elapsed session timer,
 * mic pause/mute (with automatic 90s suspend + resume), tutor mute/interrupt,
 * speaking/listening indicators, Board->Tutor briefings, and inactivity auto-disconnect.
 */
export function useLiveSession(options: UseLiveSessionOptions): UseLiveSessionReturn {
  const [state, setState] = useState<LiveSessionState>(INITIAL_SESSION_STATE);

  const settingsRef = useRef(options.settings);
  settingsRef.current = options.settings;

  const toolExecutorRef = useRef(options.toolExecutor);
  toolExecutorRef.current = options.toolExecutor;

  const initialBriefingRef = useRef(options.initialBriefing ?? null);
  initialBriefingRef.current = options.initialBriefing ?? null;

  const onToolResultRef = useRef(options.onToolResult);
  onToolResultRef.current = options.onToolResult;

  const onInactivityDisconnectRef = useRef(options.onInactivityDisconnect);
  onInactivityDisconnectRef.current = options.onInactivityDisconnect;

  const isMicMutedRef = useRef(false);
  const isTutorMutedRef = useRef(false);

  const clientRef = useRef<GeminiLiveClient | null>(null);
  if (!clientRef.current) {
    clientRef.current = new GeminiLiveClient({
      ...options.clientOptions,
      toolExecutor: (name, args) => toolExecutorRef.current(name, args),
      callbacks: {
        onStatusChange: (status) => {
          const isLive = status === 'connected' || status === 'reconnecting';
          setState((prev) => ({
            ...prev,
            status,
            // Preserve elapsedSeconds across transparent reconnects; reset only on fresh connect
            elapsedSeconds: status === 'connecting' ? 0 : prev.elapsedSeconds,
            isTutorSpeaking: isLive ? prev.isTutorSpeaking : false,
            isUserSpeaking: isLive ? prev.isUserSpeaking : false,
            micLevel: isLive ? prev.micLevel : 0,
          }));
        },
        onError: (error) => {
          setState((prev) => ({ ...prev, error }));
        },
        onTutorSpeakingChange: (isTutorSpeaking) => {
          setState((prev) =>
            prev.isTutorSpeaking === isTutorSpeaking ? prev : { ...prev, isTutorSpeaking },
          );
        },
        onUserSpeakingChange: (isUserSpeaking) => {
          setState((prev) =>
            prev.isUserSpeaking === isUserSpeaking ? prev : { ...prev, isUserSpeaking },
          );
        },
        onMicLevel: (micLevel) => {
          setState((prev) =>
            Math.abs(prev.micLevel - micLevel) < 0.01 ? prev : { ...prev, micLevel },
          );
        },
        onActivity: (lastActivityAt) => {
          setState((prev) => ({ ...prev, lastActivityAt }));
        },
        onToolResult: (result) => {
          onToolResultRef.current?.(result);
        },
        onInactivityDisconnect: (minutes) => {
          // N7: single source of truth — if caller handles onInactivityDisconnect, let caller show notice
          // without duplicating it in state.error; otherwise set state.error directly.
          if (onInactivityDisconnectRef.current) {
            onInactivityDisconnectRef.current(minutes);
          } else {
            setState((prev) => ({
              ...prev,
              error: `Gespräch nach ${minutes} ${minutes === 1 ? 'Minute' : 'Minuten'} Inaktivität automatisch getrennt.`,
            }));
          }
        },
      },
    });
  }

  // Elapsed session timer (ticks every second while connected or reconnecting)
  useEffect(() => {
    if (state.status !== 'connected' && state.status !== 'reconnecting') {
      return;
    }
    const intervalId = window.setInterval(() => {
      setState((prev) =>
        prev.status === 'connected' || prev.status === 'reconnecting'
          ? { ...prev, elapsedSeconds: prev.elapsedSeconds + 1 }
          : prev,
      );
    }, 1000);
    return () => window.clearInterval(intervalId);
  }, [state.status]);

  // Keep inactivity timeout synced if user updates it in Settings while connected
  useEffect(() => {
    clientRef.current?.setInactivityMinutes(options.settings.inactivityMinutes);
  }, [options.settings.inactivityMinutes]);

  // Notify live session seamlessly when user switches Einsteiger <-> Fortgeschritten (even while connecting)
  const prevSkillLevelRef = useRef(options.settings.skillLevel);
  useEffect(() => {
    if (prevSkillLevelRef.current !== options.settings.skillLevel) {
      prevSkillLevelRef.current = options.settings.skillLevel;
      clientRef.current?.sendSkillLevelUpdate(options.settings.skillLevel);
    }
  }, [options.settings.skillLevel]);

  // Ensure clean disconnect & mic release on unmount
  useEffect(() => {
    return () => {
      void clientRef.current?.disconnect();
    };
  }, []);

  const connect = useCallback(async () => {
    setState((prev) => ({ ...prev, elapsedSeconds: 0, error: null }));
    await clientRef.current?.connect(settingsRef.current, {
      initialBriefing: initialBriefingRef.current,
    });
  }, []);

  const disconnect = useCallback(async () => {
    await clientRef.current?.disconnect();
    setState((prev) => ({
      ...prev,
      status: 'disconnected',
      elapsedSeconds: 0,
      isTutorSpeaking: false,
      isUserSpeaking: false,
      micLevel: 0,
    }));
  }, []);

  const setMicMuted = useCallback((muted: boolean) => {
    isMicMutedRef.current = muted;
    clientRef.current?.setMicMuted(muted);
    setState((prev) => ({
      ...prev,
      isMicMuted: muted,
      isUserSpeaking: muted ? false : prev.isUserSpeaking,
      micLevel: muted ? 0 : prev.micLevel,
    }));
  }, []);

  const toggleMicMute = useCallback(() => {
    const next = !isMicMutedRef.current;
    isMicMutedRef.current = next;
    clientRef.current?.setMicMuted(next);
    setState((prev) => ({
      ...prev,
      isMicMuted: next,
      isUserSpeaking: next ? false : prev.isUserSpeaking,
      micLevel: next ? 0 : prev.micLevel,
    }));
  }, []);

  const setTutorMuted = useCallback((muted: boolean) => {
    isTutorMutedRef.current = muted;
    clientRef.current?.setTutorMuted(muted);
    setState((prev) => ({
      ...prev,
      isTutorMuted: muted,
      isTutorSpeaking: muted ? false : prev.isTutorSpeaking,
    }));
  }, []);

  const toggleTutorMute = useCallback(() => {
    const next = !isTutorMutedRef.current;
    isTutorMutedRef.current = next;
    clientRef.current?.setTutorMuted(next);
    setState((prev) => ({
      ...prev,
      isTutorMuted: next,
      isTutorSpeaking: next ? false : prev.isTutorSpeaking,
    }));
  }, []);

  const interruptTutor = useCallback(() => {
    clientRef.current?.interruptTutor();
    setState((prev) => ({ ...prev, isTutorSpeaking: false }));
  }, []);

  const sendBoardUpdate = useCallback(
    (briefing: PositionBriefing, updateOptions?: { promptTutor?: boolean }) => {
      clientRef.current?.sendBoardUpdate(briefing, updateOptions);
    },
    [],
  );

  const clearError = useCallback(() => {
    setState((prev) => ({ ...prev, error: null }));
  }, []);

  return {
    state,
    connect,
    disconnect,
    toggleMicMute,
    setMicMuted,
    toggleTutorMute,
    setTutorMuted,
    interruptTutor,
    sendBoardUpdate,
    clearError,
  };
}
