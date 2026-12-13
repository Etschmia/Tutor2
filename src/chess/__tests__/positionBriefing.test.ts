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

  it('assembles a complete silent Board->Tutor briefing with opening, Stockfish, Explorer, and traps', async () => {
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

    const mockTrap: TrapInfo = {
      id: 'trap-1',
      name: 'Blackburne-Shilling-Falle',
      sideToBenefit: 'b',
      matchedPly: 6,
      triggerMoveEn: 'Nxe5',
      triggerMoveDe: 'Sxe5',
      refutationMovesEn: ['Qg5', 'Nxf7', 'Qxg2'],
      refutationMovesDe: ['Dg5', 'Sxf7', 'Dxg2'],
      isImmediate: true,
    };

    const briefing = await buildPositionBriefing(
      {
        chess,
        openings: { lookupHistory: vi.fn(() => mockOpening) },
        traps: { findTraps: vi.fn(() => [mockTrap]) },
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
      { skillLevel: 'beginner' },
    );

    expect(briefing.ply).toBe(6);
    expect(briefing.turn).toBe('w');
    expect(briefing.lastMove?.sanDe).toBe('Lc5');
    expect(briefing.lastMove?.sanEn).toBe('Bc5');
    expect(briefing.opening?.nameDe).toBe('Italienische Partie: Giuoco Piano');
    expect(briefing.stockfish?.isBlunder).toBe(true);
    expect(briefing.explorerMoves).toHaveLength(1);
    expect(briefing.traps).toHaveLength(1);

    expect(briefing.summaryText).toContain('Lc5');
    expect(briefing.summaryText).toContain('Bc5');
    expect(briefing.summaryText).toContain('Italienische Partie: Giuoco Piano [C50]');
    expect(briefing.summaryText).toContain('Stockfish (Tiefe 14)');
    expect(briefing.summaryText).toContain('PATZER-HINWEIS');
    expect(briefing.summaryText).toContain('Praxis-Züge (Meisterpartien): c3 60%');
    expect(briefing.summaryText).toContain('FALLE AKTIV (Schwarz profitiert): Blackburne-Shilling-Falle');
  });
});
