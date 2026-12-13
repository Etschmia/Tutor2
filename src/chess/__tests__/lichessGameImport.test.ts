import { describe, expect, it, vi } from 'vitest';
import {
  LichessImportError,
  fetchLichessGame,
  parseLichessGameUrl,
  parseLichessGameUrlDetailed,
} from '../lichessGameImport';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('lichessGameImport', () => {
  describe('parseLichessGameUrl', () => {
    it('normalizes 8-char and 12-char URLs across all supported Lichess link formats', () => {
      expect(parseLichessGameUrl('https://lichess.org/game/xqcwClmuG0Mm')).toEqual({
        id: 'xqcwClmu',
      });
      expect(parseLichessGameUrl('https://lichess.org/game/94acWBXe')).toEqual({
        id: '94acWBXe',
      });
      expect(parseLichessGameUrl('https://lichess.org/94acWBXe/black#14')).toEqual({
        id: '94acWBXe',
        orientation: 'black',
        startPly: 14,
      });
      expect(parseLichessGameUrl('lichess.org/xqcwClmuG0Mm/white')).toEqual({
        id: 'xqcwClmu',
        orientation: 'white',
      });
      expect(parseLichessGameUrl('https://lichess.org/game/export/94acWBXe.pgn')).toEqual({
        id: '94acWBXe',
      });
      expect(parseLichessGameUrl('xqcwClmuG0Mm')).toEqual({
        id: 'xqcwClmu',
      });
    });

    it('returns clear German error messages for Study links, non-Lichess URLs, and invalid IDs', () => {
      const study = parseLichessGameUrlDetailed('https://lichess.org/study/jI0ntZiC/XW4sJgee');
      expect(study.ok).toBe(false);
      if (!study.ok) expect(study.error).toContain('Studien');

      const otherHost = parseLichessGameUrlDetailed('https://chess.com/game/live/123456');
      expect(otherHost.ok).toBe(false);
      if (!otherHost.ok) expect(otherHost.error).toContain('lichess.org');

      const shortId = parseLichessGameUrlDetailed('abc');
      expect(shortId.ok).toBe(false);
    });
  });

  describe('fetchLichessGame', () => {
    it('fetches JSON with 8-char ID, converts analysis best/variation moves to German SAN, and matches lichessUsername', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        makeJsonResponse({
          id: '94acWBXe',
          variant: 'standard',
          speed: 'rapid',
          status: 'mate',
          winner: 'black',
          players: {
            white: { user: { name: 'RitterRunkel' }, rating: 1583 },
            black: { user: { name: 'Alexdem51' }, rating: 1590 },
          },
          opening: { eco: 'C40', name: 'Elephant Gambit' },
          moves: 'e4 e5 Nf3 d5 Nxe5 Bd6 d4 dxe4 Nc3 Nf6 Bg5 O-O Nxe4 Bxe5',
          analysis: [
            { eval: 18 },
            { eval: 22 },
            { eval: 18 },
            {
              eval: 81,
              best: 'b8c6',
              variation: 'Nc6 Bc4 Nf6',
              judgment: { name: 'Inaccuracy', comment: 'Inaccuracy. Nc6 was best.' },
            },
            { eval: 72 },
            { eval: 82 },
            { eval: 83 },
            { eval: 60 },
            { eval: 39 },
            { eval: 59 },
            { eval: 66 },
            { eval: 54 },
            {
              eval: -239,
              best: 'd1d2',
              variation: 'Qd2 Nbd7 O-O-O',
              judgment: { name: 'Blunder', comment: 'Blunder. Qd2 was best.' },
            },
            { eval: -239 },
          ],
        }),
      );

      const game = await fetchLichessGame('https://lichess.org/game/94acWBXeABCD', {
        lichessUsername: 'alexdem51', // case-insensitive match -> Black
        fetchImpl: fetchMock,
      });

      // Verify 12-char ID was truncated to 8 chars before calling export endpoint
      expect(String(fetchMock.mock.calls[0][0])).toContain('/game/export/94acWBXe?');
      expect(game.id).toBe('94acWBXe');
      expect(game.url).toBe('https://lichess.org/94acWBXe');
      expect(game.white).toEqual({ name: 'RitterRunkel', rating: 1583 });
      expect(game.black).toEqual({ name: 'Alexdem51', rating: 1590 });
      expect(game.userColor).toBe('b');
      expect(game.initialOrientation).toBe('black');
      expect(game.winner).toBe('b');
      expect(game.movesEn).toHaveLength(14);

      // Ply 4: 2... d5?! -> best b8c6 = Sc6, variation = Sc6 Lc4 Sf6
      expect(game.analysis[4]?.judgment?.glyph).toBe('?!');
      expect(game.analysis[4]?.bestSanDe).toBe('Sc6');
      expect(game.analysis[4]?.variationDe).toEqual(['Sc6', 'Lc4', 'Sf6']);

      // Ply 13: 7. Nxe4?? -> best d1d2 = Dd2 (EN: Qd2), variation = Dd2 Sbd7 0-0-0
      expect(game.analysis[13]?.judgment?.name).toBe('Blunder');
      expect(game.analysis[13]?.judgment?.glyph).toBe('??');
      expect(game.analysis[13]?.bestSanEn).toBe('Qd2');
      expect(game.analysis[13]?.bestSanDe).toBe('Dd2');
      expect(game.analysis[13]?.variationDe).toEqual(['Dd2', 'Sbd7', '0-0-0']);
    });

    it('populates initialPly from URL #ply hash clamped to game length (R12)', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
        makeJsonResponse({
          id: '94acWBXe',
          variant: 'standard',
          players: { white: { user: { name: 'W' } }, black: { user: { name: 'B' } } },
          moves: 'e4 e5 Nf3 Nc6',
        }),
      );
      const game = await fetchLichessGame('https://lichess.org/94acWBXe/black#3', {
        fetchImpl: fetchMock,
      });
      expect(game.initialPly).toBe(3);

      const clamped = await fetchLichessGame('https://lichess.org/94acWBXe#99', {
        fetchImpl: fetchMock,
      });
      expect(clamped.initialPly).toBe(4);
    });

    it('honors timeout and external AbortSignal across hanging response body reads (R13)', async () => {
      const hangingBodyFetch = vi.fn<typeof fetch>().mockResolvedValue({
        ok: true,
        status: 200,
        text: () => new Promise<string>(() => undefined),
      } as unknown as Response);

      // Timeout during body read
      await expect(
        fetchLichessGame('94acWBXe', {
          fetchImpl: hangingBodyFetch,
          timeoutMs: 40,
        }),
      ).rejects.toThrow(/Zeitüberschreitung/);

      // External AbortSignal during body read
      const controller = new AbortController();
      const promise = fetchLichessGame('94acWBXe', {
        fetchImpl: hangingBodyFetch,
        timeoutMs: 5000,
        signal: controller.signal,
      });
      setTimeout(() => controller.abort(), 20);
      await expect(promise).rejects.toThrow(/abgebrochen/);
    });

    it('uses URL /black orientation when username is not matched', async () => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
        makeJsonResponse({
          id: 'xqcwClmu',
          variant: 'standard',
          players: {
            white: { user: { name: 'Sonny_Lewis' }, rating: 1191 },
            black: { user: { name: 'RitterRunkel' }, rating: 1215 },
          },
          moves: 'd4 d5 c4 e6',
        }),
      );

      const game = await fetchLichessGame('https://lichess.org/xqcwClmu/black', {
        lichessUsername: 'SomeoneElse',
        fetchImpl: fetchMock,
      });
      expect(game.userColor).toBeUndefined();
      expect(game.initialOrientation).toBe('black');
      expect(game.movesEn).toEqual(['d4', 'd5', 'c4', 'e6']);
      expect(game.analysis).toEqual({});
    });

    it('throws clear German LichessImportError on 404 and non-standard variants', async () => {
      const notFoundFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response('Not Found', { status: 404 }));
      await expect(
        fetchLichessGame('https://lichess.org/game/zzzz9999', { fetchImpl: notFoundFetch }),
      ).rejects.toThrow(LichessImportError);

      const chess960Fetch = vi.fn<typeof fetch>().mockResolvedValue(
        makeJsonResponse({ id: '94acWBXe', variant: 'chess960', moves: 'e4 e5' }),
      );
      await expect(
        fetchLichessGame('94acWBXe', { fetchImpl: chess960Fetch }),
      ).rejects.toThrow(/Standard-Schach/);
    });
  });
});
