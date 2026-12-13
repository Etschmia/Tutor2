import { describe, expect, it } from 'vitest';
import {
  SAVED_SESSIONS_STORAGE_KEY,
  buildDefaultSessionName,
  deleteSavedSession,
  loadSavedSessions,
  saveSession,
} from '../sessionStorage';
import type { LoadedLichessGame } from '../../types/chess';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('sessionStorage', () => {
  it('saves, sorts newest-first, loads, and deletes sessions cleanly', () => {
    const storage = createMemoryStorage();
    expect(loadSavedSessions(storage)).toEqual([]);

    const older = saveSession(
      {
        id: 'sess-1',
        name: 'Italienische Partie (Zug 3)',
        savedAt: '2026-12-13T10:00:00.000Z',
        movesEn: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5'],
        currentPly: 6,
        boardOrientation: 'white',
        openingLabel: 'Italienische Partie: Giuoco Piano',
      },
      storage,
    );

    const lichessGame: LoadedLichessGame = {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1583 },
      black: { name: 'Alexdem51', rating: 1590 },
      movesEn: ['e4', 'e5', 'Nf3', 'd5'],
      analysis: {},
      initialOrientation: 'white',
    };

    const newer = saveSession(
      {
        id: 'sess-2',
        name: 'Lichess Review',
        savedAt: '2026-12-13T11:30:00.000Z',
        movesEn: ['e4', 'e5', 'Nf3', 'd5'],
        currentPly: 1,
        boardOrientation: 'black',
        lichessGame,
      },
      storage,
    );

    const loaded = loadSavedSessions(storage);
    expect(loaded).toHaveLength(2);
    expect(loaded[0].id).toBe(newer.id);
    expect(loaded[0].lichessGame?.id).toBe('94acWBXe');
    expect(loaded[1].id).toBe(older.id);

    const remaining = deleteSavedSession('sess-2', storage);
    expect(remaining).toHaveLength(1);
    expect(remaining[0].id).toBe('sess-1');
    expect(loadSavedSessions(storage)).toHaveLength(1);
  });

  it('handles corrupted localStorage JSON and invalid entries resiliently', () => {
    const storage = createMemoryStorage();
    storage.setItem(SAVED_SESSIONS_STORAGE_KEY, '{not valid json');
    expect(loadSavedSessions(storage)).toEqual([]);

    storage.setItem(
      SAVED_SESSIONS_STORAGE_KEY,
      JSON.stringify([
        { broken: true },
        {
          id: 'valid-1',
          name: 'Valid',
          savedAt: '2026-12-13T12:00:00.000Z',
          movesEn: ['e4', 'e5'],
          currentPly: 99, // out of bounds -> clamped
          boardOrientation: 'white',
        },
      ]),
    );
    const loaded = loadSavedSessions(storage);
    expect(loaded).toHaveLength(1);
    expect(loaded[0].currentPly).toBe(2);
  });

  it('throws a clear German error when localStorage.setItem fails (R11)', () => {
    const quotaStorage: Storage = {
      ...createMemoryStorage(),
      setItem() {
        throw new DOMException('QuotaExceededError');
      },
    };
    expect(() =>
      saveSession(
        {
          name: 'Test',
          movesEn: ['e4'],
          currentPly: 1,
          boardOrientation: 'white',
        },
        quotaStorage,
      ),
    ).toThrow(/Speichern fehlgeschlagen/);
  });

  it('builds sensible default German session names', () => {
    expect(buildDefaultSessionName('Italienische Partie: Giuoco Piano', 6)).toBe(
      'Italienische Partie (Zug 3)',
    );
    expect(
      buildDefaultSessionName(null, 13, {
        id: '94acWBXe',
        url: 'https://lichess.org/94acWBXe',
        white: { name: 'RitterRunkel' },
        black: { name: 'Alexdem51' },
        movesEn: [],
        analysis: {},
        initialOrientation: 'white',
      }),
    ).toBe('RitterRunkel – Alexdem51 (Zug 7)');
    expect(buildDefaultSessionName(null, 0)).toBe('Neue Stellung');
  });
});
