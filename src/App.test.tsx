import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LiveSessionState, PositionBriefing, ToolExecutor } from './types';

const liveMock = vi.hoisted(() => ({
  sendBoardUpdate: vi.fn<(briefing: PositionBriefing, opts?: { promptTutor?: boolean }) => void>(),
  connect: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  disconnect: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
  toggleMicMute: vi.fn(),
  setMicMuted: vi.fn(),
  toggleTutorMute: vi.fn(),
  setTutorMuted: vi.fn(),
  interruptTutor: vi.fn(),
  clearError: vi.fn(),
  state: {
    status: 'disconnected',
    isMicMuted: false,
    isTutorMuted: false,
    isTutorSpeaking: false,
    isUserSpeaking: false,
    micLevel: 0,
    elapsedSeconds: 0,
    lastActivityAt: null,
    error: null,
  } as LiveSessionState,
  lastToolExecutor: null as ToolExecutor | null,
  lastOnInactivityDisconnect: null as ((minutes: number) => void) | null,
}));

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
    fetchLichessGame: vi.fn(),
  };
});

vi.mock('./live', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./live')>();
  return {
    ...actual,
    useLiveSession: (options: {
      toolExecutor: ToolExecutor;
      onInactivityDisconnect?: (minutes: number) => void;
    }) => {
      liveMock.lastToolExecutor = options.toolExecutor;
      liveMock.lastOnInactivityDisconnect = options.onInactivityDisconnect ?? null;
      return {
        state: liveMock.state,
        connect: liveMock.connect,
        disconnect: liveMock.disconnect,
        toggleMicMute: liveMock.toggleMicMute,
        setMicMuted: liveMock.setMicMuted,
        toggleTutorMute: liveMock.toggleTutorMute,
        setTutorMuted: liveMock.setTutorMuted,
        interruptTutor: liveMock.interruptTutor,
        sendBoardUpdate: liveMock.sendBoardUpdate,
        clearError: liveMock.clearError,
      };
    },
  };
});

import { fetchLichessGame, lichessExplorer, stockfishClient } from './chess';
import App from './App';

describe('App integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    liveMock.sendBoardUpdate.mockReset();
    liveMock.connect.mockClear();
    liveMock.disconnect.mockClear();
    liveMock.clearError.mockClear();
    liveMock.state = {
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
    liveMock.lastToolExecutor = null;
    liveMock.lastOnInactivityDisconnect = null;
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

    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: /Speichern/i }));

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

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Speichern/i }));

    const saved = JSON.parse(
      window.localStorage.getItem('tutor2.settings.v1') ?? '{}',
    ) as { thinkingLevel?: string; model?: string };
    expect(saved.thinkingLevel).toBe('LOW');
    expect(saved.model).toBe('gemini-4-live');
  });

  it('forwards user moves with promptTutor=true & reason=user_move even while connecting, and navigate/tutor_move with promptTutor=false (H5, M1, M4)', async () => {
    liveMock.state.status = 'connecting';
    const user = userEvent.setup();
    const { container } = render(<App />);

    const e2 = container.querySelector('[data-square="e2"]') as HTMLElement;
    const e4 = container.querySelector('[data-square="e4"]') as HTMLElement;
    expect(e2).toBeTruthy();
    expect(e4).toBeTruthy();

    await user.click(e2);
    await user.click(e4);

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'user_move',
          boardOrientation: 'white',
          ply: 1,
        }),
        { promptTutor: true },
      );
    });

    // Tutor replies via play_move -> promptTutor must be false & reason='tutor_move'
    liveMock.sendBoardUpdate.mockClear();
    await act(async () => {
      const res = await liveMock.lastToolExecutor?.('play_move', { move: 'e5' });
      expect(res?.ok).toBe(true);
    });

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'tutor_move',
          ply: 2,
        }),
        { promptTutor: false },
      );
    });

    // Back navigation -> reason='navigate', promptTutor=false
    liveMock.sendBoardUpdate.mockClear();
    await user.click(screen.getByRole('button', { name: /Zurück/i }));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'navigate',
          ply: 1,
        }),
        { promptTutor: false },
      );
    });

    // Reset -> reason='reset', promptTutor=false
    liveMock.sendBoardUpdate.mockClear();
    await user.click(screen.getByRole('button', { name: /Neustart/i }));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'reset',
          ply: 0,
        }),
        { promptTutor: false },
      );
    });
  });

  it('clears inactivityNotice on saving settings (N7) and shows active-session hint in SettingsModal (N8)', async () => {
    liveMock.state.status = 'connected';
    const user = userEvent.setup();
    render(<App />);

    act(() => {
      liveMock.lastOnInactivityDisconnect?.(10);
    });

    expect(
      screen.getByText(/Gespräch nach 10 Min\. Inaktivität automatisch beendet/i),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));
    expect(
      screen.getByText(/wirken ab dem nächsten Gespräch/i),
    ).toBeInTheDocument();

    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Speichern/i }));

    expect(
      screen.queryByText(/Gespräch nach 10 Min\. Inaktivität automatisch beendet/i),
    ).not.toBeInTheDocument();
  });

  it('hides Load button when 0 sessions exist, supports Save -> Load -> Delete with confirmation', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    // 0 sessions saved -> Load button must not exist
    expect(screen.queryByRole('button', { name: /^Laden$/i })).not.toBeInTheDocument();

    // Play 1. e4
    await user.click(container.querySelector('[data-square="e2"]') as HTMLElement);
    await user.click(container.querySelector('[data-square="e4"]') as HTMLElement);

    // Save session
    await user.click(screen.getByRole('button', { name: /Speichern/i }));
    const nameInput = screen.getByLabelText(/Name der Sitzung/i);
    await user.clear(nameInput);
    await user.type(nameInput, 'Meine Italienische Übung');
    const saveButtons = screen.getAllByRole('button', { name: /Speichern/i });
    await user.click(saveButtons[saveButtons.length - 1]);

    // Load button now appears
    expect(screen.getByRole('button', { name: /^Laden$/i })).toBeInTheDocument();

    // Reset board, then load saved session
    await user.click(screen.getByRole('button', { name: /Neustart/i }));
    liveMock.sendBoardUpdate.mockClear();

    await user.click(screen.getByRole('button', { name: /^Laden$/i }));
    await user.click(screen.getByText('Meine Italienische Übung'));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'load_session',
          ply: 1,
        }),
        { promptTutor: false },
      );
    });

    // Delete session with confirmation -> Load button disappears again
    await user.click(screen.getByRole('button', { name: /^Laden$/i }));
    await user.click(screen.getByRole('button', { name: /löschen/i }));
    const confirmBox = screen.getByTestId('delete-session-confirm');
    expect(within(confirmBox).getByText(/wirklich löschen/i)).toBeInTheDocument();
    await user.click(within(confirmBox).getByRole('button', { name: /Löschen/i }));

    expect(screen.queryByRole('button', { name: /^Laden$/i })).not.toBeInTheDocument();
  });

  it('imports a Lichess game at ply 1, enters Ausprobier-Modus on deviation, and restores the original game', async () => {
    vi.mocked(fetchLichessGame).mockResolvedValueOnce({
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1450 },
      black: { name: 'Alexdem51', rating: 1480 },
      speed: 'rapid',
      status: 'mate',
      winner: 'w',
      movesEn: ['e4', 'e5', 'Nf3', 'Nc6'],
      analysis: {
        3: {
          ply: 3,
          evalCp: -210,
          bestUci: 'f1c4',
          bestSanDe: 'Lc4',
          variationEn: ['Bc4'],
          variationDe: ['Lc4'],
          judgment: {
            name: 'Blunder',
            glyph: '??',
            comment: 'Patzer',
          },
        },
      },
      userColor: 'b',
      initialOrientation: 'black',
    });

    const user = userEvent.setup();
    const { container } = render(<App />);

    // Open Lichess modal and import game
    await user.click(screen.getByRole('button', { name: /Lichess/i }));
    const lichessDialog = screen.getByRole('dialog');
    const urlInput = within(lichessDialog).getByRole('textbox');
    await user.type(urlInput, 'https://lichess.org/game/94acWBXe');
    await user.click(within(lichessDialog).getByRole('button', { name: /Partie laden/i }));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'load_lichess_game',
          ply: 1,
          boardOrientation: 'black',
        }),
        { promptTutor: true },
      );
    });

    // Blunder glyph is visible on move list
    expect(screen.getByText('??')).toBeInTheDocument();

    // User deviates on ply 1 by playing 1... d5 instead of 1... e5 -> Ausprobier-Modus
    liveMock.sendBoardUpdate.mockClear();
    await user.click(container.querySelector('[data-square="d7"]') as HTMLElement);
    await user.click(container.querySelector('[data-square="d5"]') as HTMLElement);

    expect(screen.getByText(/Ausprobier-Modus/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Originalpartie wiederherstellen/i })).toBeInTheDocument();
    // Blunder glyph past branch ply is hidden in side-line mode
    expect(screen.queryByText('??')).not.toBeInTheDocument();

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'user_move',
          isExploringSideLine: true,
          sideLineBranchPly: 1,
        }),
        { promptTutor: true },
      );
    });

    // Restore original Lichess game
    liveMock.sendBoardUpdate.mockClear();
    await user.click(screen.getByRole('button', { name: /Originalpartie wiederherstellen/i }));

    expect(screen.queryByText(/Ausprobier-Modus/i)).not.toBeInTheDocument();
    expect(screen.getByText('??')).toBeInTheDocument();

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'restore_game',
          ply: 1,
        }),
        { promptTutor: false },
      );
    });
  });

  it('persists lichessUsername in SettingsModal', async () => {
    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /API-Key \/ Settings/i }));
    const settingsDialog = screen.getByRole('dialog');
    const usernameInput = within(settingsDialog).getByLabelText(/Lichess-Benutzername/i);
    await user.type(usernameInput, 'RitterRunkel');
    await user.click(within(settingsDialog).getByRole('button', { name: /Speichern/i }));

    const saved = JSON.parse(window.localStorage.getItem('tutor2.settings.v1') ?? '{}') as {
      lichessUsername?: string;
    };
    expect(saved.lichessUsername).toBe('RitterRunkel');
  });

  it('derives sideLineBranchPly dynamically on earlier re-branch, preserves loadedLichessGame on save, and honors URL #ply (R7, R11, R12)', async () => {
    vi.mocked(fetchLichessGame).mockResolvedValueOnce({
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1450 },
      black: { name: 'Alexdem51', rating: 1480 },
      movesEn: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Nf6'],
      analysis: {
        2: {
          ply: 2,
          judgment: { name: 'Inaccuracy', glyph: '?!', comment: 'Ungenau' },
        },
        4: {
          ply: 4,
          judgment: { name: 'Blunder', glyph: '??', comment: 'Patzer' },
        },
      },
      initialOrientation: 'white',
      initialPly: 4,
    });

    const user = userEvent.setup();
    const { container } = render(<App />);

    // Import game with initialPly: 4 (R12)
    await user.click(screen.getByRole('button', { name: /Lichess/i }));
    const lichessDialog = screen.getByRole('dialog');
    await user.type(within(lichessDialog).getByRole('textbox'), 'https://lichess.org/94acWBXe#4');
    await user.click(within(lichessDialog).getByRole('button', { name: /Partie laden/i }));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'load_lichess_game', ply: 4 }),
        { promptTutor: true },
      );
    });
    expect(screen.getByText('?!')).toBeInTheDocument();
    expect(screen.getByText('??')).toBeInTheDocument();

    // First deviation at ply 4: play 3. d3 instead of 3. Bc4
    await user.click(container.querySelector('[data-square="d2"]') as HTMLElement);
    await user.click(container.querySelector('[data-square="d3"]') as HTMLElement);
    expect(screen.getByText(/Abweichung ab Zug 3/i)).toBeInTheDocument();

    // Jump back to ply 1 (before branch) -> leaves Ausprobier-Modus, Lichess analysis active again
    await user.click(screen.getByRole('button', { name: /Zug 1 Weiß: e4/i }));
    expect(screen.queryByText(/Ausprobier-Modus/i)).not.toBeInTheDocument();

    // Re-branch EARLIER at ply 1: play 1... c5 instead of 1... e5 -> branchPly updates to 1!
    await user.click(container.querySelector('[data-square="c7"]') as HTMLElement);
    await user.click(container.querySelector('[data-square="c5"]') as HTMLElement);
    expect(screen.getByText(/Abweichung ab Zug 1/i)).toBeInTheDocument();
    // Stale glyph on ply 2 (which belonged to 1... e5) MUST disappear!
    expect(screen.queryByText('?!')).not.toBeInTheDocument();

    // Save during Ausprobier-Modus -> loadedLichessGame must still be preserved (R11)
    await user.click(screen.getByRole('button', { name: /^Speichern$/i }));
    const saveDialog = screen.getByRole('dialog');
    await user.click(within(saveDialog).getByRole('button', { name: /Speichern/i }));

    const storedSessions = JSON.parse(
      window.localStorage.getItem('tutor2.savedSessions.v1') ?? '[]',
    ) as Array<{ lichessGame?: { id: string } }>;
    expect(storedSessions[0]?.lichessGame?.id).toBe('94acWBXe');
  });

  it('keeps Save modal open and displays German error when storage write fails (R11)', async () => {
    const user = userEvent.setup();
    render(<App />);

    const storageTarget =
      typeof Storage !== 'undefined' && window.localStorage instanceof Storage
        ? Storage.prototype
        : window.localStorage;
    const setItemSpy = vi.spyOn(storageTarget, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    try {
      await user.click(screen.getByRole('button', { name: /^Speichern$/i }));
      const saveDialog = screen.getByRole('dialog');
      await user.click(within(saveDialog).getByRole('button', { name: /Speichern/i }));

      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(screen.getByTestId('save-session-error')).toBeInTheDocument();
    } finally {
      setItemSpy.mockRestore();
    }
  });

  it('aborts in-flight Lichess fetch immediately when user clicks Abbrechen (R13)', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.mocked(fetchLichessGame).mockImplementationOnce(
      (_url, opts) =>
        new Promise((_resolve, reject) => {
          capturedSignal = opts?.signal;
          opts?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        }),
    );

    const user = userEvent.setup();
    render(<App />);

    await user.click(screen.getByRole('button', { name: /Lichess/i }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox'), 'https://lichess.org/94acWBXe');
    await user.click(within(dialog).getByRole('button', { name: /Partie laden/i }));

    const cancelBtn = within(dialog).getByRole('button', { name: /Abbrechen/i });
    expect(cancelBtn).not.toBeDisabled();
    await user.click(cancelBtn);

    expect(capturedSignal?.aborted).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends lightweight flip_board reason on board flip without cancelling pending user move (R8)', async () => {
    const user = userEvent.setup();
    render(<App />);

    liveMock.sendBoardUpdate.mockClear();
    await user.click(screen.getByRole('button', { name: /Drehen/i }));

    expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        reason: 'flip_board',
        boardOrientation: 'black',
      }),
      { promptTutor: false },
    );
  });

  it('S1: preserves a silent board update (navigate back) when skill level changes before Stockfish finishes', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    // Play 1. e4 first so we can navigate back
    await user.click(container.querySelector('[data-square="e2"]') as HTMLElement);
    await user.click(container.querySelector('[data-square="e4"]') as HTMLElement);
    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'user_move', ply: 1 }),
        { promptTutor: true },
      );
    });

    liveMock.sendBoardUpdate.mockClear();

    // Delay the navigate briefing's Stockfish call so the skill change aborts it mid-flight
    let resolveDelayedSf: ((value: null) => void) | undefined;
    vi.mocked(stockfishClient.evaluateSafe).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDelayedSf = resolve;
        }),
    );

    // Step back to start position (notifyLive: true, promptTutor: false)
    await user.click(screen.getByRole('button', { name: /Zurück/i }));
    // Immediately switch skill level while navigate briefing is still in flight
    await user.click(screen.getByRole('radio', { name: /Fortgeschritten/i }));

    await waitFor(() => {
      expect(liveMock.sendBoardUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          reason: 'navigate',
          ply: 0,
          skillLevel: 'advanced',
        }),
        { promptTutor: false },
      );
    });
    resolveDelayedSf?.(null);
  });

  it('S3: clears stale annotations on demonstrate_line start and clears preview annotations in ChessService on end', async () => {
    const user = userEvent.setup();
    const { container } = render(<App />);

    const getSquareInnerStyle = (square: string) =>
      (container.querySelector(`[data-square="${square}"] > div`) as HTMLElement).style;

    // Direction 1: highlight a3 on the real board, then start & finish a demonstration
    act(() => {
      liveMock.lastToolExecutor?.('highlight_squares', {
        squares: ['a3'],
        color: 'red',
      });
    });
    expect(getSquareInnerStyle('a3').backgroundColor).not.toBe('');

    act(() => {
      liveMock.lastToolExecutor?.('demonstrate_line', {
        moves: ['e4', 'e5'],
      });
    });
    expect(screen.getByTestId('preview-status-strip')).toHaveTextContent(/Vorschau/i);

    // Exit preview by clicking the board -> stale a3 highlight must NOT reappear
    await user.click(container.querySelector('[data-square="e4"]') as HTMLElement);
    expect(screen.getByTestId('preview-status-strip')).not.toHaveTextContent(/Vorschau/i);
    expect(getSquareInnerStyle('a3').backgroundColor).toBe('');

    // Direction 2: highlight h6 DURING a demonstration, exit preview, then draw an arrow on the real board
    act(() => {
      liveMock.lastToolExecutor?.('demonstrate_line', {
        moves: ['d4', 'd5'],
      });
      liveMock.lastToolExecutor?.('highlight_squares', {
        squares: ['h6'],
        color: 'yellow',
      });
    });
    expect(getSquareInnerStyle('h6').backgroundColor).not.toBe('');

    // Exit preview
    await user.click(container.querySelector('[data-square="d4"]') as HTMLElement);
    expect(getSquareInnerStyle('h6').backgroundColor).toBe('');

    // Draw an arrow on the real board -> stale preview highlight h6 MUST NOT resurface
    let arrowResult: ReturnType<ToolExecutor> | undefined;
    act(() => {
      arrowResult = liveMock.lastToolExecutor?.('draw_arrows', {
        arrows: [{ from: 'e2', to: 'e4', color: 'green' }],
      });
    });
    const resolvedArrow = await arrowResult;
    expect(resolvedArrow?.ok).toBe(true);
    expect(resolvedArrow?.appliedAnnotations?.highlights).toEqual([]);
    expect(getSquareInnerStyle('h6').backgroundColor).toBe('');
  });
});
