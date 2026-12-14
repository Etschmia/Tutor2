import { describe, expect, it, vi } from 'vitest';
import { ChessService } from '../chessService';
import { buildPositionBriefing, createPositionBriefing, formatEvalScore } from '../positionBriefing';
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

  it('formats loaded Lichess game turning points, current-ply analysis, user color, and Ausprobier-Modus', async () => {
    const chess = new ChessService();
    chess.loadMoves(
      ['e4', 'e5', 'Nf3', 'd5', 'Nxe5', 'Bd6', 'd4', 'dxe4', 'Nc3', 'Nf6', 'Bg5', 'O-O', 'Nxe4'],
      13,
    );

    const lichessGame = {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1583 },
      black: { name: 'Alexdem51', rating: 1590 },
      winner: 'b' as const,
      movesEn: ['e4', 'e5', 'Nf3', 'd5', 'Nxe5', 'Bd6', 'd4', 'dxe4', 'Nc3', 'Nf6', 'Bg5', 'O-O', 'Nxe4'],
      userColor: 'w' as const,
      initialOrientation: 'white' as const,
      analysis: {
        13: {
          ply: 13,
          evalCp: -239,
          bestUci: 'd1d2',
          bestSanDe: 'Dd2',
          variationEn: ['Qd2', 'Nbd7', 'O-O-O'],
          variationDe: ['Dd2', 'Sbd7', '0-0-0'],
          judgment: {
            name: 'Blunder' as const,
            glyph: '??' as const,
            comment: 'Blunder. Qd2 was best.',
          },
        },
      },
    };

    const loadBriefing = await buildPositionBriefing(
      { chess },
      {
        skillLevel: 'advanced',
        reason: 'load_lichess_game',
        boardOrientation: 'white',
        lichessGame,
        includeStockfish: false,
        includeExplorer: false,
      },
    );

    expect(loadBriefing.reason).toBe('load_lichess_game');
    expect(loadBriefing.currentLichessAnalysis?.bestSanDe).toBe('Dd2');
    expect(loadBriefing.summaryText).toContain('Anlass: Lichess-Partie geladen');
    expect(loadBriefing.summaryText).toContain('Nutzer spielte: Weiß');
    expect(loadBriefing.summaryText).toContain('Wendepunkte/Patzer in der Partie: 7. Sxe4?? (besser: Dd2)');
    expect(loadBriefing.summaryText).toContain('Lichess-Analyse zu diesem Zug: ?? (Patzer)');
    expect(loadBriefing.summaryText).toContain('startBeforeLastMove: true');
    expect(loadBriefing.summaryText).toContain('EN: Qd2 Nbd7 O-O-O');

    // Side-line Ausprobier-Modus suppresses current-ply original judgment and announces side-line
    const sideLineBriefing = await buildPositionBriefing(
      { chess },
      {
        skillLevel: 'advanced',
        reason: 'user_move',
        boardOrientation: 'white',
        lichessGame,
        isExploringSideLine: true,
        sideLineBranchPly: 12,
        includeStockfish: false,
        includeExplorer: false,
      },
    );

    expect(sideLineBriefing.isExploringSideLine).toBe(true);
    expect(sideLineBriefing.currentLichessAnalysis).toBeUndefined();
    expect(sideLineBriefing.summaryText).toContain('Ausprobier-Modus (Abweichung ab Zug 7)');
  });

  it('R4 acceptance: every analyzed move recommendation from a Lichess game executes cleanly via demonstrate_line(startBeforeLastMove: true)', async () => {
    const movesEn = [
      'e4', 'e5', 'Nf3', 'd5', 'Nxe5', 'Bd6', 'd4', 'dxe4', 'Nc3', 'Nf6',
      'Bg5', 'O-O', 'Nxe4', 'Bxe5', 'Bxf6', 'Bxf6',
    ];
    const lichessGame = {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1583 },
      black: { name: 'Alexdem51', rating: 1590 },
      winner: 'b' as const,
      movesEn,
      userColor: 'w' as const,
      initialOrientation: 'white' as const,
      analysis: {
        4: {
          ply: 4,
          evalCp: 81,
          bestUci: 'b8c6',
          bestSanEn: 'Nc6',
          bestSanDe: 'Sc6',
          variationEn: ['Nc6', 'Bc4', 'Nf6'],
          variationDe: ['Sc6', 'Lc4', 'Sf6'],
          judgment: { name: 'Inaccuracy' as const, glyph: '?!' as const, comment: 'Nc6 was best.' },
        },
        13: {
          ply: 13,
          evalCp: -239,
          bestUci: 'd1d2',
          bestSanEn: 'Qd2',
          bestSanDe: 'Dd2',
          variationEn: ['Qd2', 'Nbd7', 'O-O-O'],
          variationDe: ['Dd2', 'Sbd7', '0-0-0'],
          judgment: { name: 'Blunder' as const, glyph: '??' as const, comment: 'Qd2 was best.' },
        },
        15: {
          ply: 15,
          evalCp: -588,
          bestUci: 'd4e5',
          bestSanEn: 'dxe5',
          bestSanDe: 'dxe5',
          variationEn: ['dxe5', 'Qxd1+', 'Rxd1', 'Nxe4'],
          variationDe: ['dxe5', 'Dxd1+', 'Txd1', 'Sxe4'],
          judgment: { name: 'Blunder' as const, glyph: '??' as const, comment: 'dxe5 was best.' },
        },
      },
    };

    const chess = new ChessService();
    chess.loadMoves(movesEn, 1);

    for (const [plyKey, analysis] of Object.entries(lichessGame.analysis)) {
      const ply = Number(plyKey);
      chess.jumpToPly(ply);

      const briefing = await buildPositionBriefing(
        { chess },
        {
          skillLevel: 'advanced',
          reason: 'navigate',
          boardOrientation: 'white',
          lichessGame,
          includeStockfish: false,
          includeExplorer: false,
        },
      );

      expect(briefing.summaryText).toContain('startBeforeLastMove: true');
      expect(briefing.summaryText).toContain(`fromPly: ${ply - 1}`);
      expect(briefing.summaryText).toContain(`EN: ${analysis.variationEn.join(' ')}`);

      // Execute the exact briefing recommendation through ChessService.executeTool
      const toolResult = chess.executeTool('demonstrate_line', {
        moves: analysis.variationEn,
        startBeforeLastMove: true,
      });
      expect(toolResult.ok).toBe(true);
      expect(toolResult.demonstration?.moves).toEqual(analysis.variationEn);
    }
  });

  it('R8 & R9: formats flip_board, includes turning points on session_start/reconnect, and backfills Stockfish when browsing unanalyzed Lichess games', async () => {
    const chess = new ChessService();
    chess.loadMoves(['f3', 'e5', 'g4'], 3);
    const fenBefore = chess.getActiveFens()[2];
    const fenAfter = chess.getFen();

    const analyzedGame = {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel' },
      black: { name: 'Alexdem51' },
      movesEn: ['f3', 'e5', 'g4'],
      initialOrientation: 'white' as const,
      analysis: {
        3: {
          ply: 3,
          bestSanEn: 'e4',
          bestSanDe: 'e4',
          judgment: { name: 'Blunder' as const, glyph: '??' as const, comment: 'e4 was best.' },
        },
      },
    };

    for (const reason of ['session_start', 'reconnect'] as const) {
      const b = await buildPositionBriefing(
        { chess },
        { skillLevel: 'beginner', reason, lichessGame: analyzedGame, includeStockfish: false, includeExplorer: false },
      );
      expect(b.summaryText).toContain('Wendepunkte/Patzer in der Partie: 2. g4?? (besser: e4)');
    }

    const flipBriefing = await buildPositionBriefing(
      { chess },
      { skillLevel: 'beginner', reason: 'flip_board', boardOrientation: 'black', includeStockfish: false, includeExplorer: false },
    );
    expect(flipBriefing.summaryText).toContain('Anlass: Brett gedreht (Perspektive gewechselt)');
    expect(flipBriefing.summaryText).toContain('Spieler-Perspektive: Schwarz (unten)');

    // R9: Navigating through an UNANALYZED Lichess game backfills previousEval so local Stockfish flags blunders!
    const unanalyzedGame = { ...analyzedGame, id: 'xqcwClmu', analysis: {} };
    const mockStockfish = {
      evaluateSafe: vi.fn(async (fen: string) => {
        if (fen === fenAfter) {
          return {
            fen,
            depth: 10,
            scoreCp: null,
            mate: -1,
            bestMoves: [{ uci: 'd8h4', sanEn: 'Qh4#', sanDe: 'Dh4#', scoreCp: null, mate: -1 }],
            isBlunder: false,
          } satisfies StockfishEval;
        }
        if (fen === fenBefore) {
          return {
            fen,
            depth: 8,
            scoreCp: -50,
            mate: null,
            bestMoves: [{ uci: 'e2e4', sanEn: 'e4', sanDe: 'e4', scoreCp: -50, mate: null }],
            isBlunder: false,
          } satisfies StockfishEval;
        }
        return null;
      }),
    };

    const navBriefing = await buildPositionBriefing(
      { chess, stockfish: mockStockfish },
      {
        skillLevel: 'beginner',
        reason: 'navigate',
        lichessGame: unanalyzedGame,
        includeExplorer: false,
      },
    );
    expect(navBriefing.stockfish?.isBlunder).toBe(true);
    expect(navBriefing.summaryText).toContain('PATZER-HINWEIS');
    expect(navBriefing.summaryText).toContain('startBeforeLastMove: true');
  });

  it('S4: preserves explorerPoolLabel and previousBestLine when rebuilding a PositionBriefing', async () => {
    const chess = new ChessService();
    chess.loadMoves(['f3', 'e5', 'g4'], 3);
    const fenAfter = chess.getFen();

    const prevEval: StockfishEval = {
      fen: chess.getActiveFens()[2],
      depth: 10,
      scoreCp: -50,
      mate: null,
      bestMoves: [{ uci: 'e2e4', sanEn: 'e4', sanDe: 'e4', scoreCp: -50, mate: null }],
      isBlunder: false,
    };

    const mockStockfish = {
      evaluateSafe: vi.fn(async () => ({
        fen: fenAfter,
        depth: 10,
        scoreCp: null,
        mate: -1,
        bestMoves: [{ uci: 'd8h4', sanEn: 'Qh4#', sanDe: 'Dh4#', scoreCp: null, mate: -1 }],
        isBlunder: true,
        evalDropCp: 900,
        blunderHint: 'Vermeide g4 – erlaubt Dh4#.',
      })),
    };

    const mockExplorer = {
      getMoves: vi.fn(async () => ({
        moves: [
          {
            uci: 'd8h4',
            sanEn: 'Qh4#',
            sanDe: 'Dh4#',
            white: 0,
            draws: 0,
            black: 10,
            totalGames: 10,
            playRate: 1,
          },
        ],
        source: 'masters' as const,
        poolLabel: 'Meisterpartien',
      })),
    };

    const original = await buildPositionBriefing(
      { chess, stockfish: mockStockfish, explorer: mockExplorer },
      {
        skillLevel: 'beginner',
        reason: 'user_move',
        boardOrientation: 'white',
        previousEval: prevEval,
      },
    );

    expect(original.explorerPoolLabel).toBe('Meisterpartien');
    expect(original.previousBestLine?.sanEn).toBe('e4');

    // Rebuild briefing (just like App.tsx does on board flip during eval or initialBriefingForLive)
    const rebuilt = createPositionBriefing({
      ...original,
      boardOrientation: 'black',
      reason: 'session_start',
    });

    expect(rebuilt.explorerPoolLabel).toBe('Meisterpartien');
    expect(rebuilt.previousBestLine?.sanEn).toBe('e4');
    expect(rebuilt.summaryText).toContain('Praxis-Züge (Meisterpartien): Dh4# 100%');
    expect(rebuilt.summaryText).toContain(
      'Alternative vor dem letzten Zug (für demonstrate_line mit startBeforeLastMove: true / fromPly: 2): e4 (EN: e4).',
    );
    expect(rebuilt.summaryText).toContain('Spieler-Perspektive: Schwarz (unten)');
  });
});
