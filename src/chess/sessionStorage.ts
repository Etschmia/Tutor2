import type { BoardOrientation, LoadedLichessGame, SavedSession } from '../types/chess';

export const SAVED_SESSIONS_STORAGE_KEY = 'tutor2.savedSessions.v1';

export interface SaveSessionInput {
  id?: string;
  name: string;
  savedAt?: string;
  movesEn: string[];
  currentPly: number;
  boardOrientation: BoardOrientation;
  openingLabel?: string;
  lichessGame?: LoadedLichessGame;
}

function resolveStorage(explicit?: Storage): Storage | null {
  if (explicit) return explicit;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Storage access blocked (e.g. strict privacy mode)
  }
  return null;
}

function isValidSavedSession(raw: unknown): raw is SavedSession {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as Record<string, unknown>;
  if (typeof s.id !== 'string' || !s.id.trim()) return false;
  if (typeof s.name !== 'string' || !s.name.trim()) return false;
  if (typeof s.savedAt !== 'string' || !s.savedAt.trim()) return false;
  if (!Array.isArray(s.movesEn) || !s.movesEn.every((m) => typeof m === 'string')) return false;
  if (typeof s.currentPly !== 'number' || !Number.isInteger(s.currentPly) || s.currentPly < 0) {
    return false;
  }
  if (s.boardOrientation !== 'white' && s.boardOrientation !== 'black') return false;
  return true;
}

function sortNewestFirst(sessions: readonly SavedSession[]): SavedSession[] {
  return [...sessions].sort((a, b) => {
    const timeA = Date.parse(a.savedAt) || 0;
    const timeB = Date.parse(b.savedAt) || 0;
    return timeB - timeA;
  });
}

function writeSessions(sessions: readonly SavedSession[], storage: Storage | null): void {
  if (!storage) {
    throw new Error('Speichern fehlgeschlagen: Der Browser-Speicher ist nicht verfügbar oder blockiert.');
  }
  try {
    storage.setItem(SAVED_SESSIONS_STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    throw new Error('Speichern fehlgeschlagen: Der Browser-Speicher ist voll oder blockiert.');
  }
}

let sessionCounter = 0;
function createSessionId(): string {
  sessionCounter += 1;
  return `sess-${Date.now()}-${sessionCounter}`;
}

/**
 * Loads all saved chess sessions from `localStorage` (`tutor2.savedSessions.v1`),
 * resiliently skipping corrupted entries and sorting newest first.
 */
export function loadSavedSessions(storage?: Storage): SavedSession[] {
  const target = resolveStorage(storage);
  if (!target) return [];

  try {
    const raw = target.getItem(SAVED_SESSIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid = parsed.filter(isValidSavedSession).map((entry) => ({
      ...entry,
      currentPly: Math.min(entry.currentPly, entry.movesEn.length),
    }));
    return sortNewestFirst(valid);
  } catch {
    return [];
  }
}

/**
 * Saves (or updates by ID) a chess session in `localStorage` and returns the stored entry.
 */
export function saveSession(input: SaveSessionInput, storage?: Storage): SavedSession {
  const target = resolveStorage(storage);
  const existing = loadSavedSessions(target ?? undefined);

  const clampedPly = Math.max(0, Math.min(Math.trunc(input.currentPly), input.movesEn.length));
  const session: SavedSession = {
    id: input.id?.trim() || createSessionId(),
    name: input.name.trim() || 'Gespeicherte Stellung',
    savedAt: input.savedAt ?? new Date().toISOString(),
    movesEn: [...input.movesEn],
    currentPly: clampedPly,
    boardOrientation: input.boardOrientation,
    ...(input.openingLabel?.trim() ? { openingLabel: input.openingLabel.trim() } : {}),
    ...(input.lichessGame ? { lichessGame: input.lichessGame } : {}),
  };

  const next = sortNewestFirst([
    session,
    ...existing.filter((item) => item.id !== session.id),
  ]);
  writeSessions(next, target);
  return session;
}

/**
 * Deletes a saved session by ID from `localStorage` and returns the updated list (newest first).
 */
export function deleteSavedSession(id: string, storage?: Storage): SavedSession[] {
  const target = resolveStorage(storage);
  const existing = loadSavedSessions(target ?? undefined);
  const next = existing.filter((item) => item.id !== id);
  writeSessions(next, target);
  return next;
}

/**
 * Builds a clean, editable German default name for the Save Session dialog
 * (e.g. "Italienische Partie (Zug 6)" or "RitterRunkel – Alexdem51 (Zug 7)").
 */
export function buildDefaultSessionName(
  openingLabel?: string | null,
  ply = 0,
  lichessGame?: LoadedLichessGame | null,
): string {
  const moveNum = Math.ceil(Math.max(0, ply) / 2);
  const moveSuffix = moveNum > 0 ? ` (Zug ${moveNum})` : '';

  if (lichessGame) {
    return `${lichessGame.white.name} – ${lichessGame.black.name}${moveSuffix}`;
  }
  if (openingLabel && openingLabel.trim()) {
    const shortOpening = openingLabel.split(':')[0].trim();
    return `${shortOpening}${moveSuffix}`;
  }
  return moveNum > 0 ? `Stellung nach Zug ${moveNum}` : 'Neue Stellung';
}
