import type { OpeningInfo } from '../types/chess';
import { normalizeFenKey, normalizeFenNoEpKey } from './sanGerman';

/** Compact tuple format stored in `public/data/openings.json`: [eco, nameDe, nameEn] */
export type RawOpeningsMap = Record<string, [string, string, string]>;

export interface OpeningsDatabase {
  readonly isLoaded: boolean;
  readonly size: number;
  lookup(fen: string): OpeningInfo | null;
  lookupHistory(fens: readonly string[]): OpeningInfo | null;
}

class LocalOpeningsDb implements OpeningsDatabase {
  private exactMap = new Map<string, OpeningInfo>();
  private noEpMap = new Map<string, OpeningInfo>();
  private loaded = false;
  private loadPromise: Promise<void> | null = null;

  get isLoaded(): boolean {
    return this.loaded;
  }

  get size(): number {
    return this.exactMap.size;
  }

  /** Populates the in-memory index directly from parsed JSON data (useful for tests). */
  loadFromData(raw: RawOpeningsMap): void {
    this.exactMap.clear();
    this.noEpMap.clear();

    for (const [epd, tuple] of Object.entries(raw)) {
      if (!Array.isArray(tuple) || tuple.length < 3) continue;
      const [eco, nameDe, nameEn] = tuple;
      const info: OpeningInfo = {
        eco,
        nameDe: nameDe || nameEn,
        nameEn,
        epd,
      };
      this.exactMap.set(epd, info);

      const noEp = normalizeFenNoEpKey(epd);
      if (!this.noEpMap.has(noEp)) {
        this.noEpMap.set(noEp, info);
      }
    }

    this.loaded = true;
  }

  /** Fetches and caches `public/data/openings.json` once in the browser. */
  async load(url?: string): Promise<void> {
    if (this.loaded) return;
    if (this.loadPromise) return this.loadPromise;

    const base = typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
    const targetUrl = url ?? `${base.replace(/\/$/, '')}/data/openings.json`;

    this.loadPromise = (async () => {
      try {
        const res = await fetch(targetUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} loading openings database from ${targetUrl}`);
        }
        const data = (await res.json()) as RawOpeningsMap;
        this.loadFromData(data);
      } catch (err) {
        this.loadPromise = null;
        throw err;
      }
    })();

    return this.loadPromise;
  }

  /**
   * Fast O(1) transposition-safe opening lookup for a single FEN.
   * Checks exact 4-field EPD first, then falls back to en-passant-stripped key.
   */
  lookup(fen: string): OpeningInfo | null {
    if (!fen || !this.loaded) return null;
    const key = normalizeFenKey(fen);
    const exact = this.exactMap.get(key);
    if (exact) return exact;

    const noEp = normalizeFenNoEpKey(fen);
    return this.noEpMap.get(noEp) ?? null;
  }

  /**
   * Walks backwards through a game's FEN history and returns the most specific
   * (deepest) recognized opening, so the UI retains the opening name after
   * leaving book.
   */
  lookupHistory(fens: readonly string[]): OpeningInfo | null {
    if (!this.loaded || fens.length === 0) return null;
    for (let i = fens.length - 1; i >= 0; i--) {
      const match = this.lookup(fens[i]);
      if (match) return match;
    }
    return null;
  }

  /** Resets in-memory state (mainly for tests). */
  clear(): void {
    this.exactMap.clear();
    this.noEpMap.clear();
    this.loaded = false;
    this.loadPromise = null;
  }
}

export const openingsDb = new LocalOpeningsDb();

export function createOpeningsDb(raw?: RawOpeningsMap): LocalOpeningsDb {
  const db = new LocalOpeningsDb();
  if (raw) db.loadFromData(raw);
  return db;
}
