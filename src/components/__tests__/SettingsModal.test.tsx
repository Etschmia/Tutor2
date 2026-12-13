import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsModal } from '../SettingsModal';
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

  it('displays BYOK privacy note, storage toggle, voice, model, timeout, and Lichess options', () => {
    render(
      <SettingsModal
        isOpen={true}
        settings={DEFAULT_LIVE_SETTINGS}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(
      screen.getByText(/bleibt ausschließlich lokal in deinem Browser gespeichert/i),
    ).toBeInTheDocument();

    const apiKeyInput = screen.getByLabelText(/Google Gemini API-Key/i);
    expect(apiKeyInput).toHaveAttribute('type', 'password');

    // Toggle visibility
    fireEvent.click(screen.getByRole('button', { name: 'API-Key anzeigen' }));
    expect(apiKeyInput).toHaveAttribute('type', 'text');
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
      inactivityMinutes: 15,
      explorerRatings: 'masters',
      lichessToken: 'lip_abc123',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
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
