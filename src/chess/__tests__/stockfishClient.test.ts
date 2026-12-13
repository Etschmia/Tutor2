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
  private responder: (cmd: string, emit: (line: string) => void) => void;

  constructor(responder: (cmd: string, emit: (line: string) => void) => void) {
    this.responder = responder;
  }

  postMessage(message: unknown): void {
    const cmd = String(message);
    this.sent.push(cmd);
    queueMicrotask(() => {
      this.responder(cmd, (line) => {
        for (const fn of [...this.messageListeners]) {
          fn({ data: line });
        }
      });
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  addEventListener(type: 'message' | 'error', listener: (ev: { data: unknown }) => void): void {
    if (type === 'message') this.messageListeners.add(listener);
  }

  removeEventListener(type: 'message' | 'error', listener: (ev: { data: unknown }) => void): void {
    if (type === 'message') this.messageListeners.delete(listener);
  }
}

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
    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const res = convertPvUciToSan(startFen, ['g1f3', 'g8f6', 'd2d4']);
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
        // From Black's side-to-move perspective: -30 cp means White is +30 cp better
        emit('info depth 13 multipv 1 score cp -30 pv e7e5 g1f3');
        emit('info depth 13 multipv 2 score cp -45 pv c7c5 g1f3');
        emit('info depth 13 multipv 3 score cp -55 pv e7e6 d2d4');
        emit('bestmove e7e5 ponder g1f3');
      }
    });

    const client = new StockfishClient({ createWorker: () => worker });
    const evalResult = await client.evaluate(blackToMoveFen, { movetimeMs: 250 });

    expect(evalResult.depth).toBe(13);
    // Negated from Black's -30 -> White's +30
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

  it('detects blunders, mistakes, and mate blunders accurately from previousEval', () => {
    const prevEval: StockfishEval = {
      fen: 'dummy',
      depth: 12,
      scoreCp: 35,
      mate: null,
      bestMoves: [{ uci: 'g1f3', sanEn: 'Nf3', sanDe: 'Sf3', scoreCp: 35, mate: null }],
      isBlunder: false,
    };

    // White drops from +35 cp to -260 cp -> 295 cp blunder
    const blunder = analyzeMoveQuality(-260, null, prevEval, 'w');
    expect(blunder.isBlunder).toBe(true);
    expect(blunder.isMistake).toBe(true);
    expect(blunder.evalDropCp).toBe(295);
    expect(blunder.blunderHint).toContain('Patzer');
    expect(blunder.blunderHint).toContain('Sf3');

    // White drops from +35 cp to -85 cp -> 120 cp mistake
    const mistake = analyzeMoveQuality(-85, null, prevEval, 'w');
    expect(mistake.isBlunder).toBe(false);
    expect(mistake.isMistake).toBe(true);
    expect(mistake.evalDropCp).toBe(120);

    // White allows forced mate in 1 (mate = -1 from White's perspective)
    const mateBlunder = analyzeMoveQuality(null, -1, prevEval, 'w');
    expect(mateBlunder.isBlunder).toBe(true);
    expect(mateBlunder.blunderHint).toContain('Matt in 1');
  });
});
