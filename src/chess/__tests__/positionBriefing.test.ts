import { describe, expect, it, vi } from 'vitest';
import { ChessService } from '../chessService';
import { buildPositionBriefing, formatEvalScore } from '../positionBriefing';
import type { OpeningInfo, StockfishEval, TrapInfo } from '../../types/chess';

describe('positionBriefing', () => {
  it('formats centipawn and mate scores cleanly in German', () => {
    expect(formatEvalScore(45, null)).toBe('+0.5');
    expect(formatEvalScore(-130, null)).toBe('-1.3');
    expect(formatEvalScore(0, null)).toBe('0.0');
    expect(formatEvalScore(null, 3)).toBe('Matt in 3 (Weiß)');
    expect(formatEvalScore(null, -2)).toBe('Matt in 2 (Schwarz)');
  });

  it('formats reason, boardOrientation (M4), and distinct potential vs triggered traps (H6)', async () => {
    const chess = new ChessService();
    chess.playMove('e4');
    chess.playMove('e5');
    chess.playMove('Nf3');
    chess.playMove('Nc6');
    chess.playMove('Bc4');
    chess.playMove('Bc5');

    const mockOpening: OpeningInfo = {
      eco: 'C50',
      nameDe: 'Italienische Partie: Giuoco Piano',
      nameEn: 'Italian Game: Giuoco Piano',
    };

    const mockStockfish: StockfishEval = {
      fen: chess.getFen(),
      depth: 14,
      scoreCp: 25,
      mate: null,
      bestMoves: [
        { uci: 'c2c3', sanEn: 'c3', sanDe: 'c3', scoreCp: 25, mate: null },
        { uci: 'e1g1', sanEn: 'O-O', sanDe: '0-0', scoreCp: 20, mate: null },
      ],
      isBlunder: true,
      isMistake: true,
      evalDropCp: 220,
      blunderHint: 'Grober Fehler (Patzer): Bewertungsverlust von ca. 2,2 Bauern.',
    };

    const triggeredTrap: TrapInfo = {
      id: 'trap-trig',
      name: 'Italienische Partie: Blackburne-Shilling-Falle',
      sideToBenefit: 'b',
      matchedPly: 6,
      status: 'triggered',
      triggerMoveEn: 'Nxe5',
      triggerMoveDe: 'Sxe5',
      refutationMovesEn: ['Qg5', 'Nxf7', 'Qxg2'],
      refutationMovesDe: ['Dg5', 'Sxf7', 'Dxg2'],
      refutationDe: 'Dg5 Sxf7 Dxg2',
      isImmediate: true,
    };

    const potentialTrap: TrapInfo = {
      id: 'trap-pot',
      name: 'Italienische Partie: Fegatello-Falle',
      sideToBenefit: 'w',
      matchedPly: 6,
      status: 'potential',
      triggerMoveEn: 'Nxd5',
      triggerMoveDe: 'Sxd5',
      refutationMovesEn: ['Nxf7', 'Kxf7', 'Qf3+'],
      refutationMovesDe: ['Sxf7', 'Kxf7', 'Df3+'],
      refutationDe: 'Sxf7 Kxf7 Df3+',
      isImmediate: false,
    };

    const briefing = await buildPositionBriefing(
      {
        chess,
        openings: { lookupHistory: vi.fn(() => mockOpening) },
        traps: { findTraps: vi.fn(() => [triggeredTrap, potentialTrap]) },
        stockfish: { evaluateSafe: vi.fn(async () => mockStockfish) },
        explorer: {
          getMoves: vi.fn(async () => ({
            moves: [
              {
                uci: 'c2c3',
                sanEn: 'c3',
                sanDe: 'c3',
                white: 500,
                draws: 400,
                black: 300,
                totalGames: 1200,
                playRate: 0.6,
              },
            ],
            source: 'masters' as const,
            poolLabel: 'Meisterpartien',
          })),
        },
      },
      {
        skillLevel: 'beginner',
        reason: 'navigate',
        boardOrientation: 'black',
        previousEval: mockStockfish,
      },
    );

    expect(briefing.reason).toBe('navigate');
    expect(briefing.boardOrientation).toBe('black');
    expect(briefing.summaryText).toContain('In der Zugliste navigiert zu Halbzug 6 (kein neuer Zug)');
    expect(briefing.summaryText).toContain('Spieler-Perspektive: Schwarz (unten)');
    expect(briefing.summaryText).toContain('Italienische Partie: Giuoco Piano [C50]');
    expect(briefing.summaryText).toContain('PATZER-HINWEIS');
    expect(briefing.summaryText).toContain('Praxis-Züge (Meisterpartien): c3 60%');
    // H6: Distinct triggered vs potential phrasing
    expect(briefing.summaryText).toContain(
      'FALLE AUSGELÖST (Schwarz profitiert): Italienische Partie: Blackburne-Shilling-Falle. Gerade gespielt: Sxe5 (Nxe5). Jetzt stark: Dg5 Sxf7 Dxg2.',
    );
    expect(briefing.summaryText).toContain(
      'MÖGLICHE FALLE (Weiß profitiert, falls Sxd5 (Nxd5) gespielt wird): Italienische Partie: Fegatello-Falle. Widerlegung wäre: Sxf7 Kxf7 Df3+.',
    );
  });

  it('caches Stockfish eval immediately, caps slow Lichess wait, and backfills missing previousEval for blunder hints (M2)', async () => {
    // Reproduce 1. f3 e5 2. g4 (Fool's Mate blunder!) without a cached previousEval and with 1500ms slow Lichess
    const chess = new ChessService();
    chess.playMove('f3');
    chess.playMove('e5');
    const fenBeforeG4 = chess.getFen();
    chess.playMove('g4');
    const fenAfterG4 = chess.getFen();

    const cachedEvals = new Map<string, StockfishEval>();
    const onStockfishEval = vi.fn((fen: string, ev: StockfishEval) => {
      cachedEvals.set(fen, ev);
    });

    const mockStockfish = {
      evaluateSafe: vi.fn(async (fen: string) => {
        if (fen === fenAfterG4) {
          return {
            fen,
            depth: 10,
            scoreCp: null,
            mate: -1, // Black has Qh4#
            bestMoves: [{ uci: 'd8h4', sanEn: 'Qh4#', sanDe: 'Dh4#', scoreCp: null, mate: -1 }],
            isBlunder: false,
          } satisfies StockfishEval;
        }
        if (fen === fenBeforeG4) {
          return {
            fen,
            depth: 8,
            scoreCp: -60,
            mate: null,
            bestMoves: [{ uci: 'e2e4', sanEn: 'e4', sanDe: 'e4', scoreCp: -60, mate: null }],
            isBlunder: false,
          } satisfies StockfishEval;
        }
        return null;
      }),
    };

    // Simulate slow Lichess Explorer taking 1500ms
    const slowExplorer = {
      getMoves: vi.fn(
        async () =>
          await new Promise<{ moves: []; source: 'masters'; poolLabel: string }>((resolve) =>
            setTimeout(() => resolve({ moves: [], source: 'masters', poolLabel: 'Meisterpartien' }), 1500),
          ),
      ),
    };

    const start = Date.now();
    const briefing = await buildPositionBriefing(
      {
        chess,
        stockfish: mockStockfish,
        explorer: slowExplorer,
      },
      {
        skillLevel: 'beginner',
        reason: 'user_move',
        boardOrientation: 'white',
        explorerGraceMs: 120,
        onStockfishEval,
      },
    );
    const elapsed = Date.now() - start;

    // Must NOT wait 1500ms for slow Lichess
    expect(elapsed).toBeLessThan(600);
    // Stockfish eval cached immediately (both current and backfilled previous FEN)
    expect(onStockfishEval).toHaveBeenCalled();
    expect(cachedEvals.has(fenAfterG4)).toBe(true);
    expect(cachedEvals.has(fenBeforeG4)).toBe(true);
    // Blunder hint MUST fire despite missing previousEval!
    expect(briefing.stockfish?.isBlunder).toBe(true);
    expect(briefing.stockfish?.blunderHint).toContain('Matt in 1');
    expect(briefing.summaryText).toContain('PATZER-HINWEIS');
    expect(briefing.summaryText).toContain('Anlass: Nutzerzug');
  });
});
