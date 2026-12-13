import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  KeyRound,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Radio,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { LiveSessionState, SkillLevel } from '../types';

export interface VoiceControlsProps {
  /** Current live voice session state */
  session: LiveSessionState;
  /** Active didactic skill level */
  skillLevel: SkillLevel;
  /** Whether a Gemini API key is currently configured */
  hasApiKey?: boolean;
  /** True while any modal dialog is open (disables global Spacebar shortcut) */
  isModalOpen?: boolean;
  /** Callbacks wired by App.tsx */
  onStartSession: () => void;
  onStopSession: () => void;
  onToggleMicMute: () => void;
  onToggleTutorMute: () => void;
  onSkillLevelChange: (level: SkillLevel) => void;
  onOpenSettings: () => void;
  /** Optional middle slot (e.g., <MoveList />) placed between Niveau and Settings */
  children?: ReactNode;
}

export function formatElapsedTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const minutes = Math.floor(safe / 60);
  const seconds = safe % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

const TEXT_INPUT_TYPES = new Set([
  'text',
  'password',
  'number',
  'search',
  'email',
  'url',
  'tel',
]);

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tagName = target.tagName;
  if (tagName === 'TEXTAREA' || tagName === 'SELECT') {
    return true;
  }
  if (tagName === 'INPUT') {
    const inputType = ((target as HTMLInputElement).type || 'text').toLowerCase();
    return TEXT_INPUT_TYPES.has(inputType);
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target.closest('[role="dialog"]')) {
    return true;
  }
  return false;
}

export function VoiceControls({
  session,
  skillLevel,
  hasApiKey = true,
  isModalOpen = false,
  onStartSession,
  onStopSession,
  onToggleMicMute,
  onToggleTutorMute,
  onSkillLevelChange,
  onOpenSettings,
  children,
}: VoiceControlsProps) {
  const isConnected = session.status === 'connected';
  const isConnecting =
    session.status === 'connecting' || session.status === 'reconnecting';
  const isSessionActive = isConnected || isConnecting;

  const toggleMicRef = useRef(onToggleMicMute);
  toggleMicRef.current = onToggleMicMute;

  // Global Spacebar shortcut to pause/resume microphone during an active call
  useEffect(() => {
    if (!isConnected || isModalOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code !== 'Space' && event.key !== ' ') return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      if (isEditableElement(event.target)) return;
      if (document.querySelector('[role="dialog"]')) return;

      event.preventDefault();
      toggleMicRef.current();
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isConnected, isModalOpen]);

  const clampedMicLevel = Math.max(0, Math.min(1, session.micLevel));

  return (
    <aside
      aria-label="Sprachsteuerung und Partieverlauf"
      className="flex flex-col h-full min-h-0 w-full rounded-xl border border-[#3d3a35] bg-[#2b2926] shadow-lg overflow-hidden"
    >
      {/* 1. Live Session Status & Controls */}
      <div className="p-4 space-y-3 border-b border-[#3d3a35]">
        {isConnected ? (
          <div
            data-testid="session-status-active"
            className="flex items-center justify-between gap-2 rounded-lg border border-[#769656]/50 bg-[#769656]/15 px-3 py-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                aria-hidden="true"
                className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${
                  session.isMicMuted
                    ? 'bg-[#d4af37]'
                    : 'bg-[#769656] animate-tutor-pulse'
                }`}
              />
              <span className="text-sm font-bold text-[#e5e2dc] truncate">
                Gespräch aktiv
              </span>
            </div>
            <span
              data-testid="session-timer"
              className="font-mono text-sm font-bold tabular-nums text-[#c6dfa9]"
            >
              {formatElapsedTime(session.elapsedSeconds)}
            </span>
          </div>
        ) : isConnecting ? (
          <div className="flex items-center justify-center gap-2 rounded-lg border border-[#d4af37]/40 bg-[#d4af37]/10 px-3 py-2.5 text-sm font-medium text-[#e8cb68]">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>
              {session.status === 'reconnecting'
                ? 'Verbinde neu…'
                : 'Verbinde mit Tutor…'}
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={onStartSession}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#769656] px-4 py-2.5 text-sm font-bold text-[#ffffff] shadow-xs transition-colors hover:bg-[#84a662] cursor-pointer"
          >
            <Radio className="h-4 w-4" aria-hidden="true" />
            <span>Gespräch starten</span>
          </button>
        )}

        {/* Active Audio Indicator (calm, zero transcript clutter) */}
        {isConnected ? (
          <div
            data-testid="audio-indicator"
            className="flex items-center justify-between gap-2 rounded-md bg-[#211f1d] px-3 py-1.5 text-xs"
          >
            {session.isTutorSpeaking && !session.isTutorMuted ? (
              <div className="flex items-center gap-2 text-[#e8cb68]">
                <span className="flex items-end gap-0.5 h-3" aria-hidden="true">
                  <span className="w-0.5 h-2 rounded-full bg-[#d4af37] animate-tutor-pulse" />
                  <span className="w-0.5 h-3 rounded-full bg-[#d4af37] animate-tutor-pulse" />
                  <span className="w-0.5 h-1.5 rounded-full bg-[#d4af37] animate-tutor-pulse" />
                </span>
                <span className="font-medium">Tutor spricht…</span>
              </div>
            ) : session.isMicMuted ? (
              <div className="flex items-center gap-2 text-[#9e9b95]">
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Mikrofon pausiert</span>
              </div>
            ) : session.isTutorMuted ? (
              <div className="flex items-center gap-2 text-[#f3a6a6]">
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Tutor stummgeschaltet</span>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-[#c6dfa9]">
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {session.isUserSpeaking ? 'Hört dir zu…' : 'Hört zu'}
                </span>
              </div>
            )}

            {/* Subtle input level meter */}
            {!session.isMicMuted ? (
              <div
                aria-hidden="true"
                className="h-1.5 w-14 overflow-hidden rounded-full bg-[#302e2b]"
              >
                <div
                  className="h-full rounded-full bg-[#769656] transition-all duration-100"
                  style={{
                    width: `${Math.max(
                      session.isUserSpeaking ? 28 : 8,
                      Math.round(clampedMicLevel * 100),
                    )}%`,
                  }}
                />
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Voice Action Buttons */}
        <div className="space-y-2">
          <button
            type="button"
            onClick={onToggleMicMute}
            disabled={!isConnected}
            aria-pressed={session.isMicMuted}
            className={`w-full inline-flex items-center justify-center gap-2 rounded-md border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
              session.isMicMuted && isConnected
                ? 'border-[#d4af37]/70 bg-[#d4af37]/15 text-[#e8cb68] hover:bg-[#d4af37]/25'
                : 'border-[#3d3a35] bg-[#302e2b] text-[#e5e2dc] hover:bg-[#3a3733]'
            }`}
          >
            {session.isMicMuted ? (
              <MicOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <Mic className="h-4 w-4 shrink-0 text-[#769656]" aria-hidden="true" />
            )}
            <span>
              {session.isMicMuted
                ? 'Mikro fortsetzen (Space)'
                : 'Mikro Pause (Space)'}
            </span>
          </button>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onToggleTutorMute}
              disabled={!isConnected}
              aria-pressed={session.isTutorMuted}
              className={`inline-flex items-center justify-center gap-1.5 rounded-md border px-2.5 py-2 text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${
                session.isTutorMuted && isConnected
                  ? 'border-[#d64545]/70 bg-[#d64545]/20 text-[#f3a6a6] hover:bg-[#d64545]/30'
                  : 'border-[#3d3a35] bg-[#302e2b] text-[#e5e2dc] hover:bg-[#3a3733]'
              }`}
            >
              {session.isTutorMuted ? (
                <VolumeX className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Volume2 className="h-4 w-4 shrink-0 text-[#9e9b95]" aria-hidden="true" />
              )}
              <span className="truncate">
                {session.isTutorMuted ? 'Tutor aktiv' : 'Tutor stumm'}
              </span>
            </button>

            <button
              type="button"
              onClick={onStopSession}
              disabled={!isSessionActive}
              className="inline-flex items-center justify-center gap-1.5 rounded-md border border-[#d64545]/50 bg-[#d64545]/15 px-2.5 py-2 text-sm font-medium text-[#f3a6a6] transition-colors hover:bg-[#d64545]/25 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <PhoneOff className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>Beenden</span>
            </button>
          </div>
        </div>

        {/* Inline Error Message (if any) */}
        {session.error ? (
          <div
            role="alert"
            className="rounded-md border border-[#d64545]/60 bg-[#d64545]/15 px-3 py-2 text-xs text-[#f3a6a6] leading-relaxed"
          >
            {session.error}
          </div>
        ) : null}
      </div>

      {/* 2. Niveau Selector */}
      <fieldset className="px-4 py-3 border-b border-[#3d3a35]">
        <legend className="text-xs font-bold uppercase tracking-wider text-[#9e9b95] mb-2">
          Niveau
        </legend>
        <div className="space-y-1.5" role="radiogroup" aria-label="Niveau">
          <label className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-[#e5e2dc] hover:bg-[#302e2b] cursor-pointer">
            <input
              type="radio"
              name="tutor-skill-level"
              value="beginner"
              checked={skillLevel === 'beginner'}
              onChange={() => onSkillLevelChange('beginner')}
              className="h-4 w-4 accent-[#769656] cursor-pointer"
            />
            <span className={skillLevel === 'beginner' ? 'font-bold' : 'text-[#c9c5be]'}>
              Einsteiger
            </span>
          </label>

          <label className="flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm text-[#e5e2dc] hover:bg-[#302e2b] cursor-pointer">
            <input
              type="radio"
              name="tutor-skill-level"
              value="advanced"
              checked={skillLevel === 'advanced'}
              onChange={() => onSkillLevelChange('advanced')}
              className="h-4 w-4 accent-[#769656] cursor-pointer"
            />
            <span className={skillLevel === 'advanced' ? 'font-bold' : 'text-[#c9c5be]'}>
              Fortgeschritten
            </span>
          </label>
        </div>
      </fieldset>

      {/* 3. Optional MoveList Slot */}
      {children ? (
        <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
          {children}
        </div>
      ) : null}

      {/* 4. Settings Footer Button */}
      <div className="p-3 border-t border-[#3d3a35] bg-[#262421]/60">
        <button
          type="button"
          onClick={onOpenSettings}
          className="w-full inline-flex items-center justify-between gap-2 rounded-md border border-[#3d3a35] bg-[#302e2b] px-3 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] hover:border-[#4e4a44] cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#d4af37]" aria-hidden="true" />
            <span>API-Key / Settings</span>
          </span>
          {!hasApiKey ? (
            <span className="rounded-full bg-[#d4af37]/20 border border-[#d4af37]/60 px-2 py-0.5 text-[11px] font-bold text-[#e8cb68]">
              Key fehlt
            </span>
          ) : null}
        </button>
      </div>
    </aside>
  );
}

export default VoiceControls;
