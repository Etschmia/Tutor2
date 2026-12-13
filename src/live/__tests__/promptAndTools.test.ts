import { Behavior } from '@google/genai';
import { describe, expect, it } from 'vitest';
import {
  GEMINI_LIVE_MODEL_PRESETS,
  GEMINI_LIVE_VOICES,
  supportsContextUpdate,
  supportsNonBlockingTools,
  supportsThinkingLevel,
} from '../constants';
import { buildSystemPrompt } from '../systemPrompt';
import {
  BOARD_TOOL_NAMES,
  buildLiveTools,
  createBoardToolDeclarations,
  isBoardToolName,
} from '../toolDeclarations';

describe('systemPrompt', () => {
  it('generates distinct German didactic prompts for beginner and advanced levels', () => {
    const beginner = buildSystemPrompt('beginner');
    const advanced = buildSystemPrompt('advanced');

    // Both enforce core PLAN.md principles
    for (const prompt of [beginner, advanced]) {
      expect(prompt).toContain('Deutsch');
      expect(prompt).toContain('2 bis 4 Sätze');
      expect(prompt).toContain('NIEMALS ein Feld');
      expect(prompt).toContain('highlight_squares');
      expect(prompt).toContain('draw_arrows');
      expect(prompt).toContain('demonstrate_line');
      expect(prompt).toContain('play_move');
      expect(prompt).toContain('clear_annotations');
      expect(prompt).toContain('Freies Erkunden');
      expect(prompt).toContain('Geführtes Repertoire-Training');
      expect(prompt).toContain('Fallen');
      expect(prompt).toContain('Nutzerzug');
      expect(prompt).toContain('Tutorzug');
      expect(prompt).toContain('Zurückgeblättert');
      expect(prompt).toContain('Neue Partie');
      expect(prompt).toContain('Brettausrichtung');
      expect(prompt).toContain('Lichess-Partie');
      expect(prompt).toContain('Lichess-Analyse');
      expect(prompt).toContain('Ausprobier-Modus');
      expect(prompt).toContain('Originalpartie');
      expect(prompt).toContain('startBeforeLastMove: true');
    }

    // Beginner-specific guidance
    expect(beginner).toContain('NIVEAU: EINSTEIGER');
    expect(beginner).toContain('KEINE abstrakten Stockfish-Zahlen');
    expect(beginner).toContain('Rochade');

    // Advanced-specific guidance
    expect(advanced).toContain('NIVEAU: FORTGESCHRITTEN');
    expect(advanced).toContain('Bauernstrukturen');
    expect(advanced).toContain('Lichess Explorer');
    expect(advanced).not.toContain('NIVEAU: EINSTEIGER');
  });
});

describe('toolDeclarations', () => {
  it('declares all 5 board tools with NON_BLOCKING behavior by default', () => {
    const tools = buildLiveTools();
    expect(tools).toHaveLength(1);

    const declarations = tools[0].functionDeclarations ?? [];
    expect(declarations.map((d) => d.name)).toEqual(Array.from(BOARD_TOOL_NAMES));

    for (const decl of declarations) {
      expect(decl.behavior).toBe(Behavior.NON_BLOCKING);
      expect(isBoardToolName(decl.name ?? '')).toBe(true);
    }
    expect(isBoardToolName('unknown_tool')).toBe(false);

    // R4: demonstrate_line exposes startBeforeLastMove & fromPly parameters
    const demoDecl = declarations.find((d) => d.name === 'demonstrate_line');
    expect(demoDecl?.parameters?.properties).toHaveProperty('startBeforeLastMove');
    expect(demoDecl?.parameters?.properties).toHaveProperty('fromPly');
  });

  it('can omit NON_BLOCKING behavior when explicitly disabled', () => {
    const declarations = createBoardToolDeclarations({ nonBlocking: false });
    for (const decl of declarations) {
      expect(decl.behavior).toBeUndefined();
    }
  });
});

describe('live model and voice constants', () => {
  it('defaults to gemini-4-live first, removes deprecated 2.5 preset, and includes standard voices', () => {
    const ids = GEMINI_LIVE_MODEL_PRESETS.map((m) => m.id);
    expect(ids).toEqual(['gemini-4-live', 'gemini-3.1-flash-live-preview']);
    expect(GEMINI_LIVE_MODEL_PRESETS[0].label).toBe('Gemini 4 Live (Standard)');
    expect(ids).not.toContain('gemini-2.5-flash-native-audio-preview-12-2025');

    const voices = GEMINI_LIVE_VOICES.map((v) => v.name);
    expect(voices).toEqual(
      expect.arrayContaining(['Aoede', 'Kore', 'Puck', 'Zephyr', 'Charon', 'Fenrir', 'Leda', 'Orus']),
    );
  });

  it('detects thinkingLevel and non-blocking support accurately per model family (M6)', () => {
    expect(supportsThinkingLevel('gemini-4-live')).toBe(true);
    expect(supportsThinkingLevel('gemini-3.1-flash-live-preview')).toBe(true);
    expect(supportsThinkingLevel('custom-legacy-audio-model')).toBe(false);

    expect(supportsNonBlockingTools('gemini-4-live')).toBe(true);
    expect(supportsNonBlockingTools('gemini-3.8-live')).toBe(true);
    expect(supportsNonBlockingTools('gemini-2.5-flash-native-audio-preview-12-2025')).toBe(true);
    // M6: gemini-3.1-flash-live-preview does NOT support NON_BLOCKING, nor should arbitrary '*live*' strings
    expect(supportsNonBlockingTools('gemini-3.1-flash-live-preview')).toBe(false);
    expect(supportsNonBlockingTools('custom-unknown-live-model')).toBe(false);

    // R10: sendContextUpdate is supported only on Gemini 4 Live
    expect(supportsContextUpdate('gemini-4-live')).toBe(true);
    expect(supportsContextUpdate('gemini-3.1-flash-live-preview')).toBe(false);
    expect(supportsContextUpdate('custom-unknown-live-model')).toBe(false);
  });
});
