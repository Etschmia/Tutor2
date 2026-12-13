import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

vi.mock('./chess', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./chess')>();
  return {
    ...actual,
    openingsDb: {
      isLoaded: false,
      load: vi.fn().mockResolvedValue(undefined),
      lookup: vi.fn().mockReturnValue(null),
      lookupHistory: vi.fn().mockReturnValue(null),
    },
    trapsDb: {
      isLoaded: false,
      load: vi.fn().mockResolvedValue(undefined),
      findTraps: vi.fn().mockReturnValue([]),
    },
    stockfishClient: {
      evaluateSafe: vi.fn().mockResolvedValue(null),
    },
    lichessExplorer: {
      getMoves: vi.fn().mockResolvedValue({
        moves: [],
        source: 'fallback',
        poolLabel: '',
      }),
    },
  };
});

import { lichessExplorer } from './chess';
import App from './App';

describe('App integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('renders the calm Lichess desktop layout without a transcript box', () => {
    render(<App />);

    expect(screen.getByTestId('opening-header')).toBeInTheDocument();
    expect(screen.getByLabelText('Schachbrett')).toBeInTheDocument();
    expect(screen.getByLabelText('Züge (Deutsch)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Gespräch starten/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /API-Key \/ Settings/i })).toBeInTheDocument();
    expect(screen.queryByText(/Transkript/i)).not.toBeInTheDocument();
  });

  it('opens the Settings modal when starting a session without an API key', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /Gespräch starten/i }));

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText(/Gemini API-Key/i)).toBeInTheDocument();
  });

  it('persists the API key strictly in sessionStorage when session mode is chosen', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));

    const keyInput = screen.getByLabelText(/Gemini API-Key/i);
    await user.clear(keyInput);
    await user.type(keyInput, 'AIza-session-only-key');

    const sessionRadio = screen.getByLabelText(/sessionStorage/i);
    await user.click(sessionRadio);

    await user.click(screen.getByRole('button', { name: /Speichern/i }));

    expect(window.sessionStorage.getItem('tutor2.apiKey.v1')).toBe('AIza-session-only-key');
    expect(window.localStorage.getItem('tutor2.apiKey.v1')).toBeNull();
  });

  it('persists skill level changes and passes the new level to background briefing immediately', async () => {
    const user = userEvent.setup();
    render(<App />);

    const getMovesSpy = vi.mocked(lichessExplorer.getMoves);
    getMovesSpy.mockClear();

    const advancedRadio = screen.getByLabelText(/Fortgeschritten/i);
    await user.click(advancedRadio);

    const saved = JSON.parse(window.localStorage.getItem('tutor2.settings.v1') ?? '{}') as {
      skillLevel?: string;
    };
    expect(saved.skillLevel).toBe('advanced');
    expect(getMovesSpy).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ skillLevel: 'advanced' }),
    );
  });

  it('auto-migrates deprecated 2.5 model from localStorage to gemini-4-live and defaults thinkingLevel to MINIMAL', async () => {
    window.localStorage.setItem(
      'tutor2.settings.v1',
      JSON.stringify({
        model: 'gemini-2.5-flash-native-audio-preview-12-2025',
        voice: 'Aoede',
      }),
    );

    const user = userEvent.setup();
    render(<App />);

    const migrated = JSON.parse(
      window.localStorage.getItem('tutor2.settings.v1') ?? '{}',
    ) as { model?: string; thinkingLevel?: string };
    expect(migrated.model).toBe('gemini-4-live');
    expect(migrated.thinkingLevel).toBe('MINIMAL');

    await user.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));
    const modelSelect = screen.getByLabelText(/Modell/i) as HTMLSelectElement;
    expect(modelSelect.value).toBe('gemini-4-live');
    const thinkingSelect = screen.getByLabelText(/Thinking-Level/i) as HTMLSelectElement;
    expect(thinkingSelect.value).toBe('MINIMAL');
  });

  it('persists thinkingLevel changes via SettingsModal', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));

    const thinkingSelect = screen.getByLabelText(/Thinking-Level/i);
    await user.selectOptions(thinkingSelect, 'LOW');

    await user.click(screen.getByRole('button', { name: /Speichern/i }));

    const saved = JSON.parse(
      window.localStorage.getItem('tutor2.settings.v1') ?? '{}',
    ) as { thinkingLevel?: string; model?: string };
    expect(saved.thinkingLevel).toBe('LOW');
    expect(saved.model).toBe('gemini-4-live');
  });
});
