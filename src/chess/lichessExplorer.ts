import type { ExplorerMove, SkillLevel } from '../types/chess';
import type { ExplorerRatingPreset } from '../types/live';
import { normalizeFenKey, toGermanSan } from './sanGerman';

const EXPLORER_BASE = 'https://explorer.lichess.ovh';
const DEFAULT_TIMEOUT_MS = 2500;
const RATE_LIMIT_COOLDOWN_MS = 60_000;
const CIRCUIT_BREAKER_THRESHOLD = 3;
const CIRCUIT_BREAKER_COOLDOWN_MS = 60_000;
const CACHE_TTL_MS = 10 * 60_000;
const MAX_CACHE_ENTRIES = 250;

export interface ExplorerQueryOptions {
  skillLevel: SkillLevel;
  ratingPreset?: ExplorerRatingPreset;
  lichessToken?: string;
  maxMoves?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

export interface ExplorerResult {
  moves: ExplorerMove[];
  source: 'lichess' | 'masters' | 'fallback';
  /** Human-readable German label of the queried player pool, e.g. "1000–1600 Elo" or "Meisterpartien" */
  poolLabel: string;
}

interface RawLichessMove {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  averageRating?: number;
}

interface RawLichessResponse {
  white?: number;
  draws?: number;
  black?: number;
  moves?: RawLichessMove[];
}

interface CacheEntry {
  result: ExplorerResult;
  expiresAt: number;
}

/**
 * Resolves the target Lichess Elo brackets & label for the active skill level
 * and user preset.
 */
export function resolveExplorerBracket(
  skillLevel: SkillLevel,
  preset: ExplorerRatingPreset = 'auto',
): { useMastersOnly: boolean; ratings: string; label: string } {
  switch (preset) {
    case 'masters':
      return { useMastersOnly: true, ratings: '', label: 'Meisterpartien' };
    case '1000-1600':
      return { useMastersOnly: false, ratings: '1000,1200,1400,1600', label: '1000–1600 Elo' };
    case '1600-2000':
      return { useMastersOnly: false, ratings: '1600,1800,2000', label: '1600–2000 Elo' };
    case '2000-2500':
      return { useMastersOnly: false, ratings: '2000,2200,2500', label: '2000–2500 Elo' };
    case 'auto':
    default:
      if (skillLevel === 'beginner') {
        return {
          useMastersOnly: false,
          ratings: '1000,1200,1400,1600',
          label: '1000–1600 Elo (Einsteiger)',
        };
      }
      return {
        useMastersOnly: false,
        ratings: '1800,2000,2200,2500',
        label: '1800–2500 Elo (Fortgeschritten)',
      };
  }
}

function parseExplorerMoves(data: RawLichessResponse, maxMoves: number): ExplorerMove[] {
  const rawMoves = Array.isArray(data.moves) ? data.moves : [];
  const totalInPosition = rawMoves.reduce(
    (sum, m) => sum + (m.white ?? 0) + (m.draws ?? 0) + (m.black ?? 0),
    0,
  );

  return rawMoves
    .map((m): ExplorerMove => {
      const white = m.white ?? 0;
      const draws = m.draws ?? 0;
      const black = m.black ?? 0;
      const totalGames = white + draws + black;
      return {
        uci: m.uci,
        sanEn: m.san,
        sanDe: toGermanSan(m.san),
        white,
        draws,
        black,
        totalGames,
        playRate: totalInPosition > 0 ? totalGames / totalInPosition : 0,
        ...(typeof m.averageRating === 'number' ? { averageRating: m.averageRating } : {}),
      };
    })
    .filter((m) => m.totalGames > 0)
    .sort((a, b) => b.totalGames - a.totalGames)
    .slice(0, maxMoves);
}

/**
 * Lichess Opening Explorer client with caching, optional Bearer token support,
 * automatic retry without Authorization on 401 (N4), circuit-breaker backoff
 * after repeated network/timeout failures (M2), and silent offline degradation.
 */
export class LichessExplorerClient {
  private cache = new Map<string, CacheEntry>();
  private rateLimitedUntil = 0;
  private circuitOpenUntil = 0;
  private consecutiveFailures = 0;
  private rejectedTokens = new Set<string>();

  clearCache(): void {
    this.cache.clear();
    this.rateLimitedUntil = 0;
    this.circuitOpenUntil = 0;
    this.consecutiveFailures = 0;
    this.rejectedTokens.clear();
  }

  get isCircuitOpen(): boolean {
    return Date.now() < this.circuitOpenUntil;
  }

  /**
   * Fetches the most common practical replies for `fen`.
   * Never throws; returns `{ moves: [], source: 'fallback', ... }` when offline or rate-limited.
   */
  async getMoves(fen: string, options: ExplorerQueryOptions): Promise<ExplorerResult> {
    const maxMoves = options.maxMoves ?? 5;
    const bracket = resolveExplorerBracket(options.skillLevel, options.ratingPreset);
    const token = options.lichessToken?.trim() ?? '';
    const canUseLichessDb =
      !bracket.useMastersOnly && token.length > 0 && !this.rejectedTokens.has(token);

    const modeKey = canUseLichessDb ? `lichess:${bracket.ratings}` : 'masters';
    const cacheKey = `${modeKey}|${normalizeFenKey(fen)}|${maxMoves}`;

    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.result;
    }

    const now = Date.now();
    if (now < this.rateLimitedUntil || now < this.circuitOpenUntil) {
      return { moves: [], source: 'fallback', poolLabel: bracket.label };
    }

    const fetchFn = options.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== 'function') {
      return { moves: [], source: 'fallback', poolLabel: bracket.label };
    }

    // 1. Try authenticated `/lichess` Elo-bracket explorer if a valid token is available
    if (canUseLichessDb) {
      const url = new URL(`${EXPLORER_BASE}/lichess`);
      url.searchParams.set('variant', 'standard');
      url.searchParams.set('speeds', 'rapid,classical,blitz');
      url.searchParams.set('ratings', bracket.ratings);
      url.searchParams.set('moves', String(Math.max(maxMoves, 6)));
      url.searchParams.set('topGames', '0');
      url.searchParams.set('recentGames', '0');
      url.searchParams.set('fen', fen);

      const res = await this.fetchJson(
        fetchFn,
        url.toString(),
        { Authorization: `Bearer ${token}` },
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.signal,
      );

      if (res.status === 'ok') {
        this.recordSuccess();
        const result: ExplorerResult = {
          moves: parseExplorerMoves(res.data, maxMoves),
          source: 'lichess',
          poolLabel: bracket.label,
        };
        this.storeCache(cacheKey, result);
        return result;
      }

      if (res.status === 'unauthorized') {
        this.rejectedTokens.add(token);
        // Fall through cleanly to public `/masters` endpoint without Authorization
      } else if (res.status === 'rate_limited') {
        this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
        return { moves: [], source: 'fallback', poolLabel: bracket.label };
      } else {
        this.recordFailure(options.signal);
        return { moves: [], source: 'fallback', poolLabel: bracket.label };
      }
    }

    // 2. Public `/masters` endpoint (no auth required, CORS `*`)
    const mastersCacheKey = `masters|${normalizeFenKey(fen)}|${maxMoves}`;
    const cachedMasters = this.cache.get(mastersCacheKey);
    if (cachedMasters && cachedMasters.expiresAt > Date.now()) {
      return cachedMasters.result;
    }

    const mastersUrl = new URL(`${EXPLORER_BASE}/masters`);
    mastersUrl.searchParams.set('moves', String(Math.max(maxMoves, 6)));
    mastersUrl.searchParams.set('topGames', '0');
    mastersUrl.searchParams.set('fen', fen);

    const useTokenForMasters = token.length > 0 && !this.rejectedTokens.has(token);
    const headers: Record<string, string> = useTokenForMasters
      ? { Authorization: `Bearer ${token}` }
      : {};

    let mastersRes = await this.fetchJson(
      fetchFn,
      mastersUrl.toString(),
      headers,
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      options.signal,
    );

    // N4: If `/masters` rejected an invalid token with 401/403, mark the token invalid
    // and immediately retry `/masters` WITHOUT the Authorization header!
    if (mastersRes.status === 'unauthorized' && useTokenForMasters) {
      this.rejectedTokens.add(token);
      mastersRes = await this.fetchJson(
        fetchFn,
        mastersUrl.toString(),
        {},
        options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        options.signal,
      );
    }

    if (mastersRes.status === 'ok') {
      this.recordSuccess();
      const result: ExplorerResult = {
        moves: parseExplorerMoves(mastersRes.data, maxMoves),
        source: 'masters',
        poolLabel: 'Meisterpartien',
      };
      this.storeCache(mastersCacheKey, result);
      this.storeCache(cacheKey, result);
      return result;
    }

    if (mastersRes.status === 'rate_limited') {
      this.rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS;
    } else if (mastersRes.status === 'error') {
      this.recordFailure(options.signal);
    }

    return { moves: [], source: 'fallback', poolLabel: 'Meisterpartien' };
  }

  private recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenUntil = 0;
  }

  private recordFailure(externalSignal?: AbortSignal): void {
    // External caller aborts (e.g. rapid move superseding) do not count as Lichess outages
    if (externalSignal?.aborted) return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= CIRCUIT_BREAKER_THRESHOLD) {
      this.circuitOpenUntil = Date.now() + CIRCUIT_BREAKER_COOLDOWN_MS;
    }
  }

  private storeCache(key: string, result: ExplorerResult): void {
    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(key, {
      result,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
  }

  private async fetchJson(
    fetchFn: typeof fetch,
    url: string,
    headers: Record<string, string>,
    timeoutMs: number,
    externalSignal?: AbortSignal,
  ): Promise<
    | { status: 'ok'; data: RawLichessResponse }
    | { status: 'unauthorized' }
    | { status: 'rate_limited' }
    | { status: 'error' }
  > {
    if (externalSignal?.aborted) {
      return { status: 'error' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onExternalAbort = () => controller.abort();
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      const response = await fetchFn(url, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          ...headers,
        },
        signal: controller.signal,
      });

      if (response.status === 401 || response.status === 403) {
        return { status: 'unauthorized' };
      }
      if (response.status === 429) {
        return { status: 'rate_limited' };
      }
      if (!response.ok) {
        return { status: 'error' };
      }

      const data = (await response.json()) as RawLichessResponse;
      return { status: 'ok', data };
    } catch {
      return { status: 'error' };
    } finally {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  }
}

export const lichessExplorer = new LichessExplorerClient();
