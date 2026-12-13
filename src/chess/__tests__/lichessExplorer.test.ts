import { describe, expect, it, vi } from 'vitest';
import { LichessExplorerClient, resolveExplorerBracket } from '../lichessExplorer';

const AFTER_E4_FEN = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const AFTER_D4_FEN = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
const AFTER_C4_FEN = 'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1';
const AFTER_NF3_FEN = 'rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1';

function makeJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('lichessExplorer', () => {
  it('maps skill levels and presets to Elo brackets cleanly', () => {
    expect(resolveExplorerBracket('beginner', 'auto').ratings).toBe('1000,1200,1400,1600');
    expect(resolveExplorerBracket('advanced', 'auto').ratings).toBe('1800,2000,2200,2500');
    expect(resolveExplorerBracket('beginner', 'masters').useMastersOnly).toBe(true);
  });

  it('queries /masters without auth when no token is configured and caches results', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      makeJsonResponse({
        moves: [
          { uci: 'c7c5', san: 'c5', white: 100, draws: 150, black: 90, averageRating: 2400 },
          { uci: 'e7e5', san: 'e5', white: 80, draws: 120, black: 60, averageRating: 2410 },
          { uci: 'g8f6', san: 'Nf6', white: 20, draws: 20, black: 10, averageRating: 2370 },
        ],
      }),
    );

    const client = new LichessExplorerClient();
    const res1 = await client.getMoves(AFTER_E4_FEN, {
      skillLevel: 'beginner',
      fetchImpl: fetchMock,
    });

    expect(res1.source).toBe('masters');
    expect(res1.moves).toHaveLength(3);
    expect(res1.moves[0].sanDe).toBe('c5');
    expect(res1.moves[2].sanDe).toBe('Sf6');
    expect(res1.moves[0].playRate).toBeCloseTo(340 / 650, 3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/masters');

    const res2 = await client.getMoves(AFTER_E4_FEN, {
      skillLevel: 'beginner',
      fetchImpl: fetchMock,
    });
    expect(res2.moves).toEqual(res1.moves);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses /lichess with Elo brackets when token is supplied, and falls back to /masters on 401', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }))
      .mockResolvedValueOnce(
        makeJsonResponse({
          moves: [{ uci: 'e7e5', san: 'e5', white: 50, draws: 50, black: 50 }],
        }),
      );

    const client = new LichessExplorerClient();
    const res = await client.getMoves(AFTER_E4_FEN, {
      skillLevel: 'beginner',
      lichessToken: 'lip_expired_token',
      fetchImpl: fetchMock,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/lichess');
    expect(String(fetchMock.mock.calls[0][0])).toContain('ratings=1000%2C1200%2C1400%2C1600');
    expect(String(fetchMock.mock.calls[1][0])).toContain('/masters');
    expect(res.source).toBe('masters');
    expect(res.moves[0].sanEn).toBe('e5');
  });

  it('retries /masters WITHOUT Authorization header when an invalid token yields 401 on masters preset (N4)', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) => {
        const headers = init?.headers as Record<string, string> | undefined;
        if (headers?.Authorization) {
          return new Response('Unauthorized', { status: 401 });
        }
        return makeJsonResponse({
          moves: [{ uci: 'c7c5', san: 'c5', white: 100, draws: 100, black: 100 }],
        });
      });

    const client = new LichessExplorerClient();
    const res = await client.getMoves(AFTER_E4_FEN, {
      skillLevel: 'advanced',
      ratingPreset: 'masters',
      lichessToken: 'lip_bad_token',
      fetchImpl: fetchMock,
    });

    expect(res.source).toBe('masters');
    expect(res.moves[0]?.sanEn).toBe('c5');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // First call had Authorization, second retry omitted it
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)?.Authorization).toBe(
      'Bearer lip_bad_token',
    );
    expect(
      (fetchMock.mock.calls[1][1]?.headers as Record<string, string>)?.Authorization,
    ).toBeUndefined();

    // Subsequent call on another FEN skips the invalid token directly (1 request)
    await client.getMoves(AFTER_D4_FEN, {
      skillLevel: 'advanced',
      ratingPreset: 'masters',
      lichessToken: 'lip_bad_token',
      fetchImpl: fetchMock,
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(
      (fetchMock.mock.calls[2][1]?.headers as Record<string, string>)?.Authorization,
    ).toBeUndefined();
  });

  it('opens circuit breaker after 3 consecutive network errors and respects 429 cooldown (M2)', async () => {
    const offlineFetch = vi.fn<typeof fetch>().mockRejectedValue(new Error('Network offline'));
    const client = new LichessExplorerClient();

    await client.getMoves(AFTER_E4_FEN, { skillLevel: 'advanced', fetchImpl: offlineFetch });
    await client.getMoves(AFTER_D4_FEN, { skillLevel: 'advanced', fetchImpl: offlineFetch });
    expect(client.isCircuitOpen).toBe(false);
    await client.getMoves(AFTER_C4_FEN, { skillLevel: 'advanced', fetchImpl: offlineFetch });
    expect(client.isCircuitOpen).toBe(true);
    expect(offlineFetch).toHaveBeenCalledTimes(3);

    // 4th call during circuit-open skips network completely
    const skipped = await client.getMoves(AFTER_NF3_FEN, {
      skillLevel: 'advanced',
      fetchImpl: offlineFetch,
    });
    expect(skipped.source).toBe('fallback');
    expect(offlineFetch).toHaveBeenCalledTimes(3);

    // Separate client verifying 429 rate-limit cooldown
    const rateClient = new LichessExplorerClient();
    const rateLimitFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('Too Many Requests', { status: 429 }));
    const rateRes = await rateClient.getMoves(AFTER_E4_FEN, {
      skillLevel: 'advanced',
      fetchImpl: rateLimitFetch,
    });
    expect(rateRes.source).toBe('fallback');
    expect(rateLimitFetch).toHaveBeenCalledTimes(1);

    const duringCooldown = await rateClient.getMoves(AFTER_D4_FEN, {
      skillLevel: 'advanced',
      fetchImpl: rateLimitFetch,
    });
    expect(duringCooldown.source).toBe('fallback');
    expect(rateLimitFetch).toHaveBeenCalledTimes(1);
  });
});
