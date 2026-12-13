import { describe, expect, it } from 'vitest';
import {
  StockfishClient,
  analyzeMoveQuality,
  convertPvUciToSan,
  parseUciInfoLine,
  type WorkerLike,
} from '../stockfishClient';
import type { StockfishEval } from '../../types/chess';

class MockStockfishWorker implements WorkerLike {
  public sent: string[] = [];
  public terminated = false;
  private messageListeners = new Set<(ev: { data: unknown }) => void>();
  private errorListeners = new Set<(ev: unknown) => void>();
  private responder: (
    cmd: string,
    emit: (line: string) => void,
    emitError: (msg: string) => void,
  ) => void;

  constructor(
    responder: (
      cmd: string,
      emit: (line: string) => void,
      emitError: (msg: string) => void,
    ) => void,
  ) {
    this.responder = responder;
  }

  postMessage(message: unknown): void {
    const cmd = String(message);
    this.sent.push(cmd);
    queueMicrotask(() => {
      this.responder(
        cmd,
        (line) => {
          for (const fn of [...this.messageListeners]) {
            fn({ data: line });
          }
        },
        (msg) => {
          for (const fn of [...this.errorListeners]) {
            fn({ message: msg });
          }
        },
      );
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(type: 'message' | 'error', listener: (ev: { data: unknown }) => void): void {
    if (type === 'message') this.messageListeners.add(listener);
    if (type === 'error') this.errorListeners.add(listener as (ev: unknown) => void);
  }

  removeEventListener(type: 'message' | 'error', listener: (ev: { data: unknown }) => void): void {
    if (type === 'message') this.messageListeners.delete(listener);
    if (type === 'error') this.errorListeners.delete(listener as (ev: unknown) => void);
  }
}

const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

describe('stockfishClient', () => {
  it('parses UCI info lines for centipawn and mate scores while skipping bounds', () => {
    const cpLine =
      'info depth 14 seldepth 20 multipv 1 score cp 34 nodes 12345 nps 400000 pv e2e4 e7e5 g1f3';
    expect(parseUciInfoLine(cpLine)).toEqual({
      depth: 14,
      multipv: 1,
      scoreCp: 34,
      mate: null,
      pvUci: ['e2e4', 'e7e5', 'g1f3'],
    });

    const mateLine = 'info depth 12 multipv 2 score mate -3 pv f2f3 e7e5 g2g4 d8h4';
    expect(parseUciInfoLine(mateLine)).toEqual({
      depth: 12,
      multipv: 2,
      scoreCp: null,
      mate: -3,
      pvUci: ['f2f3', 'e7e5', 'g2g4', 'd8h4'],
    });

    expect(
      parseUciInfoLine('info depth 10 multipv 1 score cp 40 lowerbound pv e2e4'),
    ).toBeNull();
  });

  it('converts UCI principal variations to German and English SAN', () => {
    const res = convertPvUciToSan(START_FEN, ['g1f3', 'g8f6', 'd2d4']);
    expect(res.firstSanEn).toBe('Nf3');
    expect(res.firstSanDe).toBe('Sf3');
    expect(res.pvSanDe).toEqual(['Sf3', 'Sf6', 'd4']);
  });

  it('normalizes scores to White perspective for both White-to-move and Black-to-move FENs', async () => {
    const blackToMoveFen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';

    const worker = new MockStockfishWorker((cmd, emit) => {
      if (cmd === 'uci') emit('uciok');
      else if (cmd === 'isready') emit('readyok');
      else if (cmd.startsWith('go ')) {
        emit('info depth 13 multipv 1 score cp -30 pv e7e5 g1f3');
        emit('info depth 13 multipv 2 score cp -45 pv c7c5 g1f3');
        emit('info depth 13 multipv 3 score cp -55 pv e7e6 d2d4');
        emit('bestmove e7e5 ponder g1f3');
      }
    });

    const client = new StockfishClient({ createWorker: () => worker });
    const evalResult = await client.evaluate(blackToMoveFen, { movetimeMs: 250 });

    expect(evalResult.depth).toBe(13);
    expect(evalResult.scoreCp).toBe(30);
    expect(evalResult.mate).toBeNull();
    expect(evalResult.bestMoves).toHaveLength(3);
    expect(evalResult.bestMoves[0].sanEn).toBe('e5');
    expect(evalResult.bestMoves[0].scoreCp).toBe(30);
    expect(evalResult.bestMoves[1].sanEn).toBe('c5');
    expect(evalResult.bestMoves[1].scoreCp).toBe(45);

    client.dispose();
    expect(worker.terminated).toBe(true);
  });

  it('deduplicates bestMoves and prefers the latest complete MultiPV depth on aborted search (N1)', async () => {
    const worker = new MockStockfishWorker((cmd, emit) => {
      if (cmd === 'uci') emit('uciok');
      else if (cmd === 'isready') emit('readyok');
      else if (cmd.startsWith('go ')) {
        // Depth 9 completed all 3 MultiPVs
        emit('info depth 9 multipv 1 score cp 32 pv d2d4 d7d5');
        emit('info depth 9 multipv 2 score cp 28 pv e2e4 e7e5');
        emit('info depth 9 multipv 3 score cp 20 pv g1f3 g8f6');
        // Depth 10 only emitted multipv 1 with e2e4 before movetime stopped it
        emit('info depth 10 multipv 1 score cp 35 pv e2e4 e7e5');
        emit('bestmove e2e4');
      }
    });

    const client = new StockfishClient({ createWorker: () => worker });
    const res = await client.evaluate(START_FEN, { movetimeMs: 200 });

    // Should use the complete depth 9 lines with 3 unique moves (never e4, e4, Nf3)
    expect(res.depth).toBe(9);
    expect(res.bestMoves.map((m) => m.uci)).toEqual(['d2d4', 'e2e4', 'g1f3']);
    expect(new Set(res.bestMoves.map((m) => m.uci)).size).toBe(3);

    client.dispose();
  });

  it('recovers cleanly from mid-init worker failure without hanging on 15s timeout (M5)', async () => {
    let spawnCount = 0;
    const client = new StockfishClient({
      initTimeoutMs: 15000,
      createWorker: () => {
        spawnCount += 1;
        const current = spawnCount;
        return new MockStockfishWorker((cmd, emit, emitError) => {
          if (current === 1 && cmd === 'uci') {
            emitError('WASM failed to load');
            return;
          }
          if (cmd === 'uci') emit('uciok');
          else if (cmd === 'isready') emit('readyok');
          else if (cmd.startsWith('go ')) {
            emit('info depth 10 multipv 1 score cp 30 pv e2e4');
            emit('bestmove e2e4');
          }
        });
      },
    });

    const start = Date.now();
    await expect(client.evaluate(START_FEN)).rejects.toThrow('Stockfish worker error');
    expect(Date.now() - start).toBeLessThan(1000); // Rejected immediately, not after 15s!

    // Second attempt spawns a fresh worker and succeeds
    const recovered = await client.evaluate(START_FEN);
    expect(spawnCount).toBe(2);
    expect(recovered.bestMoves[0]?.sanEn).toBe('e4');
    expect(client.isDisabled).toBe(false);

    client.dispose();
  });

  it('recovers from post-init worker crash and disables after 3 consecutive failures (M5)', async () => {
    let spawnCount = 0;
    let goCount = 0;
    const client = new StockfishClient({
      maxWorkerFailures: 3,
      createWorker: () => {
        spawnCount += 1;
        return new MockStockfishWorker((cmd, emit, emitError) => {
          if (cmd === 'uci') emit('uciok');
          else if (cmd === 'isready') emit('readyok');
          else if (cmd.startsWith('go ')) {
            goCount += 1;
            if (goCount === 1) {
              // Crash mid-search AFTER successful init
              emitError('OOM inside WASM');
            } else if (goCount === 2) {
              // Recover cleanly on second worker
              emit('info depth 8 multipv 1 score cp 25 pv d2d4');
              emit('bestmove d2d4');
            } else {
              // Fail 3 consecutive times to trigger circuit breaker
              emitError('Persistent WASM crash');
            }
          }
        });
      },
    });

    // Crash #1 mid-search
    await expect(client.evaluate(START_FEN)).rejects.toThrow('Stockfish worker error');
    // Recovery on spawn #2 resets consecutive failure counter
    const ok = await client.evaluate(START_FEN);
    expect(ok.bestMoves[0]?.sanEn).toBe('d4');
    expect(spawnCount).toBe(2);

    // 3 consecutive crashes (first on reused worker #2, then fresh workers #3 and #4) -> disables client
    await expect(client.evaluate(START_FEN)).rejects.toThrow('Stockfish worker error');
    await expect(client.evaluate(START_FEN)).rejects.toThrow('Stockfish worker error');
    await expect(client.evaluate(START_FEN)).rejects.toThrow('Stockfish worker error');
    expect(client.isDisabled).toBe(true);
    expect(spawnCount).toBe(4);

    // Further evaluateSafe returns null immediately without spawning another worker
    const disabledRes = await client.evaluateSafe(START_FEN);
    expect(disabledRes).toBeNull();
    expect(spawnCount).toBe(4);

    client.dispose();
  });

  it('detects blunders, mistakes, and mate blunders accurately from previousEval', () => {
    const prevEval: StockfishEval = {
      fen: 'dummy',
      depth: 12,
      scoreCp: 35,
      mate: null,
      bestMoves: [{ uci: 'g1f3', sanEn: 'Nf3', sanDe: 'Sf3', scoreCp: 35, mate: null }],
      isBlunder: false,
    };

    const blunder = analyzeMoveQuality(-260, null, prevEval, 'w');
    expect(blunder.isBlunder).toBe(true);
    expect(blunder.isMistake).toBe(true);
    expect(blunder.evalDropCp).toBe(295);
    expect(blunder.blunderHint).toContain('Patzer');
    expect(blunder.blunderHint).toContain('Sf3');

    const mistake = analyzeMoveQuality(-85, null, prevEval, 'w');
    expect(mistake.isBlunder).toBe(false);
    expect(mistake.isMistake).toBe(true);
    expect(mistake.evalDropCp).toBe(120);

    const mateBlunder = analyzeMoveQuality(null, -1, prevEval, 'w');
    expect(mateBlunder.isBlunder).toBe(true);
    expect(mateBlunder.blunderHint).toContain('Matt in 1');
  });
});
