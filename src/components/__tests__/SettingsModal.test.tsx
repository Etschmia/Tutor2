import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../SettingsModal';
import { GEMINI_LIVE_MODEL_PRESETS, GEMINI_LIVE_VOICES } from '../../live/constants';
import { DEFAULT_LIVE_SETTINGS } from '../../types';

describe('SettingsModal', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <SettingsModal
        isOpen={false}
        settings={DEFAULT_LIVE_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('displays BYOK privacy note, shared voice/model lists, thinking level, and hides active-session hint when idle', () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_LIVE_SETTINGS}
        isSessionActive={false}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      screen.getByText(/bleibt ausschließlich lokal in deinem Browser gespeichert/i),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('active-session-settings-hint')).not.toBeInTheDocument();

    const apiKeyInput = screen.getByLabelText(/Google Gemini API-Key/i);
    expect(apiKeyInput).toHaveAttribute('type', 'password');

    // Toggle visibility
    fireEvent.click(screen.getByRole('button', { name: 'API-Key anzeigen' }));
    expect(apiKeyInput).toHaveAttribute('type', 'text');

    // Voice list comes from shared GEMINI_LIVE_VOICES single source of truth
    const voiceSelect = screen.getByLabelText('Stimme') as HTMLSelectElement;
    expect(voiceSelect.options).toHaveLength(GEMINI_LIVE_VOICES.length);
    expect(voiceSelect.options[0].textContent).toContain(GEMINI_LIVE_VOICES[0].style);

    // Default model is gemini-4-live matching GEMINI_LIVE_MODEL_PRESETS with no deprecated 2.5 presets
    const modelSelect = screen.getByLabelText('Gemini Live Modell-ID') as HTMLSelectElement;
    expect(modelSelect.value).toBe('gemini-4-live');
    expect(modelSelect.options).toHaveLength(GEMINI_LIVE_MODEL_PRESETS.length + 1);
    expect(screen.queryByRole('option', { name: /2\.5/i })).not.toBeInTheDocument();

    // Thinking-Level defaults to MINIMAL with MINIMAL and LOW options
    const thinkingSelect = screen.getByLabelText('Thinking-Level') as HTMLSelectElement;
    expect(thinkingSelect.value).toBe('MINIMAL');
    expect(
      screen.getByRole('option', { name: /MINIMAL – Schnellste Antwort/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('option', { name: /LOW – Etwas tieferes Nachdenken/i }),
    ).toBeInTheDocument();
  });

  it('shows next-session hint when isSessionActive is true', () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_LIVE_SETTINGS}
        isSessionActive={true}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('active-session-settings-hint')).toHaveTextContent(
      'Änderungen an Stimme, Modell oder Thinking-Level wirken ab dem nächsten Gespräch.',
    );
  });

  it('saves updated settings including custom model ID and sessionStorage mode', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_LIVE_SETTINGS}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Google Gemini API-Key/i), {
      target: { value: '  AIzaTestKey123  ' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /sessionStorage/i }));
    fireEvent.change(screen.getByLabelText('Stimme'), {
      target: { value: 'Kore' },
    });
    fireEvent.change(screen.getByLabelText(/Inaktivitäts-Timeout/i), {
      target: { value: '15' },
    });

    // Switch to custom model ID
    fireEvent.change(screen.getByLabelText('Gemini Live Modell-ID'), {
      target: { value: '__custom__' },
    });
    fireEvent.change(screen.getByLabelText('Benutzerdefinierte Modell-ID'), {
      target: { value: '  gemini-custom-live-exp  ' },
    });
    fireEvent.change(screen.getByLabelText('Thinking-Level'), {
      target: { value: 'LOW' },
    });

    fireEvent.change(screen.getByLabelText(/Mein Lichess-Benutzername/i), {
      target: { value: '  RitterRunkel  ' },
    });
    fireEvent.change(screen.getByLabelText('Lichess Explorer Spielstärke'), {
      target: { value: 'masters' },
    });
    fireEvent.change(screen.getByLabelText(/Lichess API-Token/i), {
      target: { value: ' lip_abc123 ' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(onSave).toHaveBeenCalledWith({
      ...DEFAULT_LIVE_SETTINGS,
      apiKey: 'AIzaTestKey123',
      storageMode: 'session',
      voice: 'Kore',
      model: 'gemini-custom-live-exp',
      thinkingLevel: 'LOW',
      inactivityMinutes: 15,
      explorerRatings: 'masters',
      lichessToken: 'lip_abc123',
      lichessUsername: 'RitterRunkel',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('treats empty inactivity timeout as default (10 min), while explicit 0 disables it', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <SettingsModal
        isOpen={true}
        settings={{ ...DEFAULT_LIVE_SETTINGS, inactivityMinutes: 15 }}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    // Clearing the field restores default 10 instead of silently setting 0
    fireEvent.change(screen.getByLabelText(/Inaktivitäts-Timeout/i), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inactivityMinutes: DEFAULT_LIVE_SETTINGS.inactivityMinutes,
      }),
    );

    // Explicit "0" saves 0 to disable auto-disconnect
    rerender(
      <SettingsModal
        isOpen={true}
        settings={{ ...DEFAULT_LIVE_SETTINGS, inactivityMinutes: 15 }}
        onSave={onSave}
        onClose={onClose}
      />,
    );
    fireEvent.change(screen.getByLabelText(/Inaktivitäts-Timeout/i), {
      target: { value: '0' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onSave).toHaveBeenLastCalledWith(
      expect.objectContaining({
        inactivityMinutes: 0,
      }),
    );
  });

  it('closes without saving on Escape, backdrop click, or Abbrechen button', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_LIVE_SETTINGS}
        onSave={onSave}
        onClose={onClose}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.click(screen.getByTestId('settings-backdrop'));
    fireEvent.click(screen.getByRole('button', { name: 'Abbrechen' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
