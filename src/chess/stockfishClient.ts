import { Chess } from 'chess.js';
import type { Square } from 'chess.js';
import type { BestMoveLine, PieceColor, StockfishEval } from '../types/chess';
import { toGermanSan } from './sanGerman';

/** Minimal Web Worker interface so StockfishClient can be tested with a mock worker. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  addEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (ev: unknown) => void): void;
  removeEventListener(type: 'message', listener: (ev: { data: unknown }) => void): void;
  removeEventListener(type: 'error', listener: (ev: unknown) => void): void;
}

export interface StockfishClientOptions {
  /** URL to single-threaded Stockfish WASM worker script (default: `${BASE_URL}stockfish/stockfish-19-lite-single.js`). */
  workerUrl?: string;
  /** Custom worker factory (mainly for unit tests). */
  createWorker?: () => WorkerLike;
  /** Default search time per evaluation in ms (PLAN.md target: 200-400 ms). */
  defaultMovetimeMs?: number;
  /** Default MultiPV line count (PLAN.md target: 2-3). */
  defaultMultiPv?: number;
  /** Hard timeout waiting for UCI initialization in ms. */
  initTimeoutMs?: number;
}

export interface EvaluateOptions {
  movetimeMs?: number;
  multiPv?: number;
  /** Previous position's evaluation to compute blunder/mistake drop for the move just played. */
  previousEval?: StockfishEval | null;
  /** Side that played the move leading to `fen`. */
  lastMoveColor?: PieceColor;
  /** Optional external abort signal. */
  signal?: AbortSignal;
}

interface ParsedInfoLine {
  depth: number;
  multipv: number;
  scoreCp: number | null;
  mate: number | null;
  pvUci: string[];
}

const INFO_DEPTH_RE = /\bdepth\s+(\d+)/;
const INFO_MULTIPV_RE = /\bmultipv\s+(\d+)/;
const INFO_SCORE_RE = /\bscore\s+(cp|mate)\s+(-?\d+)/;
const INFO_PV_RE = /\bpv\s+(.+)$/;
const UCI_MOVE_RE = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;

const BLUNDER_THRESHOLD_CP = 180;
const MISTAKE_THRESHOLD_CP = 90;
const MATE_EQUIVALENT_CP = 10000;

/**
 * Parses a UCI `info` output line from Stockfish.
 * Ignores `lowerbound` / `upperbound` aspiration-window lines and non-PV lines.
 */
export function parseUciInfoLine(line: string): ParsedInfoLine | null {
  if (!line.startsWith('info ')) return null;
  if (line.includes(' lowerbound') || line.includes(' upperbound')) return null;

  const depthMatch = INFO_DEPTH_RE.exec(line);
  const scoreMatch = INFO_SCORE_RE.exec(line);
  const pvMatch = INFO_PV_RE.exec(line);
  if (!depthMatch || !scoreMatch || !pvMatch) return null;

  const multipvMatch = INFO_MULTIPV_RE.exec(line);
  const depth = Number(depthMatch[1]);
  const multipv = multipvMatch ? Number(multipvMatch[1]) : 1;
  const scoreType = scoreMatch[1];
  const scoreValue = Number(scoreMatch[2]);
  const pvUci = pvMatch[1].trim().split(/\s+/).filter((t) => UCI_MOVE_RE.test(t));
  if (pvUci.length === 0) return null;

  return {
    depth,
    multipv,
    scoreCp: scoreType === 'cp' ? scoreValue : null,
    mate: scoreType === 'mate' ? scoreValue : null,
    pvUci,
  };
}

/**
 * Converts a UCI PV sequence on `fen` into English SAN + German SAN moves.
 */
export function convertPvUciToSan(
  fen: string,
  pvUci: readonly string[],
  maxMoves = 6,
): { firstSanEn: string; firstSanDe: string; pvSanDe: string[] } {
  const chess = new Chess(fen);
  const sanEnList: string[] = [];
  const sanDeList: string[] = [];

  for (let i = 0; i < Math.min(pvUci.length, maxMoves); i++) {
    const uci = pvUci[i];
    const m = UCI_MOVE_RE.exec(uci);
    if (!m) break;
    try {
      const moved = chess.move({
        from: m[1] as Square,
        to: m[2] as Square,
        promotion: m[3] as 'q' | 'r' | 'b' | 'n' | undefined,
      });
      if (!moved) break;
      sanEnList.push(moved.san);
      sanDeList.push(toGermanSan(moved.san));
    } catch {
      break;
    }
  }

  return {
    firstSanEn: sanEnList[0] ?? pvUci[0] ?? '',
    firstSanDe: sanDeList[0] ?? pvUci[0] ?? '',
    pvSanDe: sanDeList,
  };
}

function evalToComparableCp(scoreCp: number | null, mate: number | null): number | null {
  if (mate !== null) {
    if (mate === 0) return 0;
    // Closer mate scores slightly higher than distant mate
    return mate > 0
      ? MATE_EQUIVALENT_CP - Math.min(mate, 50) * 10
      : -MATE_EQUIVALENT_CP + Math.min(Math.abs(mate), 50) * 10;
  }
  return scoreCp;
}

/**
 * Computes centipawn loss and blunder/mistake hints for the last move played
 * by comparing `previousEval` (before the move) with the current eval (after the move).
 * Both evaluations are in White's perspective.
 */
export function analyzeMoveQuality(
  currentScoreCp: number | null,
  currentMate: number | null,
  previousEval: StockfishEval | null | undefined,
  lastMoveColor: PieceColor | undefined,
): Pick<StockfishEval, 'isBlunder' | 'isMistake' | 'evalDropCp' | 'blunderHint'> {
  if (!previousEval || !lastMoveColor) {
    return { isBlunder: false };
  }

  const prevCp = evalToComparableCp(previousEval.scoreCp, previousEval.mate);
  const currCp = evalToComparableCp(currentScoreCp, currentMate);
  if (prevCp === null || currCp === null) {
    return { isBlunder: false };
  }

  // Convert both scores to the mover's perspective
  const sign = lastMoveColor === 'w' ? 1 : -1;
  const prevForMover = prevCp * sign;
  const currForMover = currCp * sign;
  const rawDrop = Math.max(0, Math.round(prevForMover - currForMover));

  // Ignore minor shifts in already completely winning/lost positions (e.g. +9.0 -> +7.0)
  const alreadyDecided =
    Math.abs(prevForMover) >= 600 &&
    Math.abs(currForMover) >= 500 &&
    Math.sign(prevForMover) === Math.sign(currForMover);

  if (alreadyDecided) {
    return { isBlunder: false, isMistake: false, evalDropCp: rawDrop };
  }

  const bestPrevMoveDe = previousEval.bestMoves[0]?.sanDe;
  const betterHint = bestPrevMoveDe ? ` Besser wäre ${bestPrevMoveDe} gewesen.` : '';

  // Special case: blundered directly into forced mate
  if (currentMate !== null && currentMate * sign < 0 && (previousEval.mate === null || previousEval.mate * sign >= 0)) {
    const mateIn = Math.abs(currentMate);
    return {
      isBlunder: true,
      isMistake: true,
      evalDropCp: rawDrop,
      blunderHint: `Grober Patzer: lässt forciertes Matt in ${mateIn} zu!${betterHint}`,
    };
  }

  if (rawDrop >= BLUNDER_THRESHOLD_CP) {
    const pawns = (Math.min(rawDrop, 2000) / 100).toFixed(1).replace('.', ',');
    return {
      isBlunder: true,
      isMistake: true,
      evalDropCp: rawDrop,
      blunderHint: `Grober Fehler (Patzer): Bewertungsverlust von ca. ${pawns} Bauern.${betterHint}`,
    };
  }

  if (rawDrop >= MISTAKE_THRESHOLD_CP) {
    const pawns = (rawDrop / 100).toFixed(1).replace('.', ',');
    return {
      isBlunder: false,
      isMistake: true,
      evalDropCp: rawDrop,
      blunderHint: `Ungenauigkeit/Fehler: Bewertungsverlust von ca. ${pawns} Bauern.${betterHint}`,
    };
  }

  return { isBlunder: false, isMistake: false, evalDropCp: rawDrop };
}

function getSideToMoveFromFen(fen: string): PieceColor {
  const turn = fen.trim().split(/\s+/)[1];
  return turn === 'b' ? 'b' : 'w';
}

function getDefaultWorkerUrl(): string {
  const base =
    typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL
      ? import.meta.env.BASE_URL
      : '/';
  return `${base.replace(/\/$/, '')}/stockfish/stockfish-19-lite-single.js`;
}

/**
 * Non-blocking browser Stockfish WASM client running in a dedicated Web Worker.
 * Uses single-threaded Stockfish 19 Lite WASM (no COOP/COEP headers required).
 */
export class StockfishClient {
  private readonly workerUrl: string;
  private readonly createWorkerFn?: () => WorkerLike;
  private readonly defaultMovetimeMs: number;
  private readonly defaultMultiPv: number;
  private readonly initTimeoutMs: number;

  private worker: WorkerLike | null = null;
  private initPromise: Promise<void> | null = null;
  private currentMultiPv = 0;
  private disposed = false;

  private lineListeners = new Set<(line: string) => void>();
  private activeCancel: (() => void) | null = null;
  private evalChain: Promise<unknown> = Promise.resolve();

  constructor(options: StockfishClientOptions = {}) {
    this.workerUrl = options.workerUrl ?? getDefaultWorkerUrl();
    this.createWorkerFn = options.createWorker;
    this.defaultMovetimeMs = options.defaultMovetimeMs ?? 300;
    this.defaultMultiPv = options.defaultMultiPv ?? 3;
    this.initTimeoutMs = options.initTimeoutMs ?? 15000;
  }

  get isReady(): boolean {
    return this.worker !== null && !this.disposed;
  }

  /** Lazily spawns the Web Worker and completes UCI handshake (`uci` -> `uciok`, `isready` -> `readyok`). */
  async init(): Promise<void> {
    if (this.disposed) {
      throw new Error('StockfishClient has been disposed.');
    }
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      try {
        const worker = this.spawnWorker();
        this.worker = worker;

        worker.addEventListener('message', this.handleWorkerMessage);
        worker.addEventListener('error', this.handleWorkerError);

        const uciReady = this.waitForLine((line) => line === 'uciok', this.initTimeoutMs);
        worker.postMessage('uci');
        await uciReady;

        await this.configureMultiPv(this.defaultMultiPv);
      } catch (err) {
        this.cleanupWorker();
        this.initPromise = null;
        throw err;
      }
    })();

    return this.initPromise;
  }

  /**
   * Evaluates a chess position asynchronously in the background.
   * Supersedes any in-flight evaluation cleanly so rapid board moves never queue up.
   */
  evaluate(fen: string, options: EvaluateOptions = {}): Promise<StockfishEval> {
    if (this.disposed) {
      return Promise.reject(new Error('StockfishClient has been disposed.'));
    }

    // Cancel any currently running search so the latest position runs immediately
    if (this.activeCancel) {
      this.activeCancel();
      this.activeCancel = null;
    }

    const task = this.evalChain
      .catch(() => undefined)
      .then(() => this.runSingleEvaluation(fen, options));

    this.evalChain = task.catch(() => undefined);
    return task;
  }

  /**
   * Safe wrapper around `evaluate()` that returns `null` if cancelled or if
   * Stockfish WASM cannot run in the current environment.
   */
  async evaluateSafe(fen: string, options: EvaluateOptions = {}): Promise<StockfishEval | null> {
    try {
      return await this.evaluate(fen, options);
    } catch {
      return null;
    }
  }

  /** Cleanly terminates the Stockfish Web Worker. */
  dispose(): void {
    this.disposed = true;
    if (this.activeCancel) {
      this.activeCancel();
      this.activeCancel = null;
    }
    if (this.worker) {
      try {
        this.worker.postMessage('quit');
      } catch {
        // Ignore postMessage failures during teardown
      }
    }
    this.cleanupWorker();
    this.initPromise = null;
  }

  private spawnWorker(): WorkerLike {
    if (this.createWorkerFn) {
      return this.createWorkerFn();
    }
    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers are not available in this environment.');
    }
    return new Worker(this.workerUrl);
  }

  private handleWorkerMessage = (ev: { data: unknown }): void => {
    const raw = typeof ev.data === 'string' ? ev.data : String(ev.data ?? '');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      for (const listener of [...this.lineListeners]) {
        listener(trimmed);
      }
    }
  };

  private handleWorkerError = (): void => {
    // Reject any active evaluation cleanly; next call can re-init if needed.
    if (this.activeCancel) {
      this.activeCancel();
      this.activeCancel = null;
    }
  };

  private cleanupWorker(): void {
    if (this.worker) {
      this.worker.removeEventListener('message', this.handleWorkerMessage);
      this.worker.removeEventListener('error', this.handleWorkerError);
      try {
        this.worker.terminate();
      } catch {
        // Ignore termination errors
      }
      this.worker = null;
    }
    this.lineListeners.clear();
    this.currentMultiPv = 0;
  }

  private waitForLine(predicate: (line: string) => boolean, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.lineListeners.delete(onLine);
        reject(new Error(`Stockfish UCI timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      const onLine = (line: string) => {
        if (predicate(line)) {
          clearTimeout(timer);
          this.lineListeners.delete(onLine);
          resolve(line);
        }
      };

      this.lineListeners.add(onLine);
    });
  }

  private async syncReady(): Promise<void> {
    if (!this.worker) throw new Error('Stockfish worker is not initialized.');
    const ready = this.waitForLine((line) => line === 'readyok', 5000);
    this.worker.postMessage('isready');
    await ready;
  }

  private async configureMultiPv(multiPv: number): Promise<void> {
    if (!this.worker) throw new Error('Stockfish worker is not initialized.');
    if (this.currentMultiPv !== multiPv) {
      this.worker.postMessage(`setoption name MultiPV value ${multiPv}`);
      this.currentMultiPv = multiPv;
    }
    await this.syncReady();
  }

  private async runSingleEvaluation(
    fen: string,
    options: EvaluateOptions,
  ): Promise<StockfishEval> {
    if (options.signal?.aborted) {
      throw new DOMException('Stockfish evaluation aborted', 'AbortError');
    }

    await this.init();
    if (!this.worker) {
      throw new Error('Stockfish worker is not available.');
    }

    const movetimeMs = Math.max(50, Math.min(options.movetimeMs ?? this.defaultMovetimeMs, 5000));
    const multiPv = Math.max(1, Math.min(options.multiPv ?? this.defaultMultiPv, 5));

    // Check if the game is already over (checkmate/stalemate -> no legal moves to search)
    const boardCheck = new Chess(fen);
    if (boardCheck.isGameOver()) {
      const turn = getSideToMoveFromFen(fen);
      const mate = boardCheck.isCheckmate() ? 0 : null;
      const scoreCp = boardCheck.isCheckmate() ? null : 0;
      const quality = analyzeMoveQuality(
        scoreCp,
        boardCheck.isCheckmate() ? (turn === 'w' ? -1 : 1) : null,
        options.previousEval,
        options.lastMoveColor,
      );
      return {
        fen,
        depth: 0,
        scoreCp,
        mate: boardCheck.isCheckmate() ? mate : null,
        bestMoves: [],
        ...quality,
      };
    }

    await this.configureMultiPv(multiPv);

    const turn = getSideToMoveFromFen(fen);
    const whiteSign = turn === 'w' ? 1 : -1;

    const linesByPv = new Map<number, ParsedInfoLine>();
    let maxDepth = 0;

    return new Promise<StockfishEval>((resolve, reject) => {
      let settled = false;
      const hardTimeoutMs = movetimeMs + 4000;

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.lineListeners.delete(onLine);
        if (this.activeCancel === cancel) {
          this.activeCancel = null;
        }
        options.signal?.removeEventListener('abort', onExternalAbort);
        cb();
      };

      const cancel = () => {
        try {
          this.worker?.postMessage('stop');
        } catch {
          // Ignore stop errors
        }
        finish(() => reject(new DOMException('Stockfish evaluation superseded', 'AbortError')));
      };

      const onExternalAbort = () => cancel();
      options.signal?.addEventListener('abort', onExternalAbort, { once: true });
      this.activeCancel = cancel;

      const timer = setTimeout(() => {
        try {
          this.worker?.postMessage('stop');
        } catch {
          // Ignore
        }
        finish(() => {
          if (linesByPv.size > 0) {
            resolve(buildEvalResult());
          } else {
            reject(new Error(`Stockfish search timed out after ${hardTimeoutMs}ms`));
          }
        });
      }, hardTimeoutMs);

      const buildEvalResult = (fallbackBestMoveUci?: string): StockfishEval => {
        const sortedPvs = [...linesByPv.values()].sort((a, b) => a.multipv - b.multipv);
        const bestMoves: BestMoveLine[] = sortedPvs.slice(0, multiPv).map((info) => {
          const { firstSanEn, firstSanDe, pvSanDe } = convertPvUciToSan(fen, info.pvUci, 6);
          return {
            uci: info.pvUci[0],
            sanEn: firstSanEn,
            sanDe: firstSanDe,
            scoreCp: info.scoreCp !== null ? info.scoreCp * whiteSign : null,
            mate: info.mate !== null ? info.mate * whiteSign : null,
            pvUci: info.pvUci.slice(0, 6),
            pvSanDe,
          };
        });

        if (bestMoves.length === 0 && fallbackBestMoveUci && UCI_MOVE_RE.test(fallbackBestMoveUci)) {
          const { firstSanEn, firstSanDe, pvSanDe } = convertPvUciToSan(
            fen,
            [fallbackBestMoveUci],
            1,
          );
          bestMoves.push({
            uci: fallbackBestMoveUci,
            sanEn: firstSanEn,
            sanDe: firstSanDe,
            scoreCp: 0,
            mate: null,
            pvUci: [fallbackBestMoveUci],
            pvSanDe,
          });
        }

        const top = bestMoves[0];
        const scoreCp = top ? top.scoreCp : 0;
        const mate = top ? top.mate : null;
        const quality = analyzeMoveQuality(
          scoreCp,
          mate,
          options.previousEval,
          options.lastMoveColor,
        );

        return {
          fen,
          depth: maxDepth,
          scoreCp,
          mate,
          bestMoves,
          ...quality,
        };
      };

      const onLine = (line: string) => {
        if (line.startsWith('info ')) {
          const parsed = parseUciInfoLine(line);
          if (parsed) {
            if (parsed.depth > maxDepth) maxDepth = parsed.depth;
            linesByPv.set(parsed.multipv, parsed);
          }
          return;
        }
        if (line.startsWith('bestmove ')) {
          const bestUci = line.split(/\s+/)[1];
          finish(() => resolve(buildEvalResult(bestUci)));
        }
      };

      this.lineListeners.add(onLine);
      this.worker!.postMessage(`position fen ${fen}`);
      this.worker!.postMessage(`go movetime ${movetimeMs}`);
    });
  }
}

export const stockfishClient = new StockfishClient();
