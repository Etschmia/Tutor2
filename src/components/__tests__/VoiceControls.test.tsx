import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VoiceControls, formatElapsedTime } from '../VoiceControls';
import type { LiveSessionState } from '../../types';

const IDLE_SESSION: LiveSessionState = {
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

const ACTIVE_SESSION: LiveSessionState = {
  status: 'connected',
  isMicMuted: false,
  isTutorMuted: false,
  isTutorSpeaking: false,
  isUserSpeaking: false,
  micLevel: 0.35,
  elapsedSeconds: 252, // 04:12
  lastActivityAt: Date.now(),
  error: null,
};

describe('VoiceControls', () => {
  it('formats mm:ss elapsed session timer correctly', () => {
    expect(formatElapsedTime(0)).toBe('00:00');
    expect(formatElapsedTime(65)).toBe('01:05');
    expect(formatElapsedTime(252)).toBe('04:12');
    expect(formatElapsedTime(-10)).toBe('00:00');
  });

  it('renders idle state with Start button, disabled call controls, and missing key badge', () => {
    const onStart = vi.fn();
    const onOpenSettings = vi.fn();

    render(
      <VoiceControls
        session={IDLE_SESSION}
        skillLevel="beginner"
        hasApiKey={false}
        onStartSession={onStart}
        onStopSession={vi.fn()}
        onToggleMicMute={vi.fn()}
        onToggleTutorMute={vi.fn()}
        onSkillLevelChange={vi.fn()}
        onOpenSettings={onOpenSettings}
      />,
    );

    const startButton = screen.getByRole('button', { name: /Gespräch starten/i });
    fireEvent.click(startButton);
    expect(onStart).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('button', { name: /Mikro Pause \(Space\)/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Tutor stumm/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Beenden/i })).toBeDisabled();

    expect(screen.getByText('Key fehlt')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it('renders active status timer, tutor speaking indicator, and wired controls', () => {
    const onToggleMic = vi.fn();
    const onToggleTutor = vi.fn();
    const onStop = vi.fn();
    const onSkillChange = vi.fn();

    render(
      <VoiceControls
        session={{ ...ACTIVE_SESSION, isTutorSpeaking: true }}
        skillLevel="beginner"
        hasApiKey={true}
        onStartSession={vi.fn()}
        onStopSession={onStop}
        onToggleMicMute={onToggleMic}
        onToggleTutorMute={onToggleTutor}
        onSkillLevelChange={onSkillChange}
        onOpenSettings={vi.fn()}
      >
        <div data-testid="slotted-move-list">Moves Slot</div>
      </VoiceControls>,
    );

    expect(screen.getByTestId('session-status-active')).toHaveTextContent('Gespräch aktiv');
    expect(screen.getByTestId('session-timer')).toHaveTextContent('04:12');
    expect(screen.getByTestId('audio-indicator')).toHaveTextContent('Tutor spricht…');
    expect(screen.getByTestId('slotted-move-list')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Mikro Pause \(Space\)/i }));
    fireEvent.click(screen.getByRole('button', { name: /Tutor stumm/i }));
    fireEvent.click(screen.getByRole('button', { name: /Beenden/i }));

    expect(onToggleMic).toHaveBeenCalledTimes(1);
    expect(onToggleTutor).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByLabelText('Fortgeschritten'));
    expect(onSkillChange).toHaveBeenCalledWith('advanced');
  });

  it('triggers global Spacebar shortcut when connected (including after clicking Niveau radio), but ignores text inputs and open modals', () => {
    const onToggleMic = vi.fn();

    const { rerender } = render(
      <div>
        <input aria-label="test-input" type="text" />
        <textarea aria-label="test-textarea" />
        <VoiceControls
          session={ACTIVE_SESSION}
          skillLevel="beginner"
          isModalOpen={false}
          onStartSession={vi.fn()}
          onStopSession={vi.fn()}
          onToggleMicMute={onToggleMic}
          onToggleTutorMute={vi.fn()}
          onSkillLevelChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </div>,
    );

    // Spacebar on window toggles mic
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(onToggleMic).toHaveBeenCalledTimes(1);

    // Spacebar while focused on Niveau radio button STILL toggles mic (N3)
    const advancedRadio = screen.getByLabelText('Fortgeschritten');
    fireEvent.click(advancedRadio);
    advancedRadio.focus();
    fireEvent.keyDown(advancedRadio, { key: ' ', code: 'Space' });
    expect(onToggleMic).toHaveBeenCalledTimes(2);

    // Spacebar while typing in a text input or textarea is ignored
    const input = screen.getByLabelText('test-input');
    fireEvent.keyDown(input, { key: ' ', code: 'Space' });
    const textarea = screen.getByLabelText('test-textarea');
    fireEvent.keyDown(textarea, { key: ' ', code: 'Space' });
    expect(onToggleMic).toHaveBeenCalledTimes(2);

    // Spacebar while modal is open is ignored
    rerender(
      <div>
        <input aria-label="test-input" type="text" />
        <textarea aria-label="test-textarea" />
        <VoiceControls
          session={ACTIVE_SESSION}
          skillLevel="beginner"
          isModalOpen={true}
          onStartSession={vi.fn()}
          onStopSession={vi.fn()}
          onToggleMicMute={onToggleMic}
          onToggleTutorMute={vi.fn()}
          onSkillLevelChange={vi.fn()}
          onOpenSettings={vi.fn()}
        />
      </div>,
    );
    fireEvent.keyDown(window, { key: ' ', code: 'Space' });
    expect(onToggleMic).toHaveBeenCalledTimes(2);
  });
});
