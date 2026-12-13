import { Behavior, Type, type FunctionDeclaration, type Tool } from '@google/genai';
import type { ToolName } from '../types/tools';

export const BOARD_TOOL_NAMES: readonly ToolName[] = [
  'highlight_squares',
  'draw_arrows',
  'demonstrate_line',
  'play_move',
  'clear_annotations',
] as const;

const BOARD_TOOL_NAME_SET = new Set<string>(BOARD_TOOL_NAMES);

export function isBoardToolName(name: string): name is ToolName {
  return BOARD_TOOL_NAME_SET.has(name);
}

/**
 * Creates the 5 Gemini Live function declarations for synchronous board choreography.
 * Configured with `Behavior.NON_BLOCKING` by default so the tutor can highlight, draw arrows,
 * demonstrate lines, or play moves smoothly while speaking.
 */
export function createBoardToolDeclarations(options?: {
  nonBlocking?: boolean;
}): FunctionDeclaration[] {
  const behavior = options?.nonBlocking === false ? undefined : Behavior.NON_BLOCKING;

  const declarations: FunctionDeclaration[] = [
    {
      name: 'highlight_squares',
      description:
        'Markiert ein oder mehrere Felder auf dem Schachbrett farbig und ersetzt dabei bisherige Feld-Markierungen (Pfeile bleiben erhalten). Nutze dies IMMER gleichzeitig, wenn du über bestimmte Felder, Schwächen, Ziele oder Figuren sprichst. Farben: "green" = Ziel/starkes Feld, "red" = Gefahr/Drohung/Schwäche, "yellow" = Fokus/Thema.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          squares: {
            type: Type.ARRAY,
            description: 'Liste algebraischer Felder von "a1" bis "h8", z. B. ["e4", "d5"].',
            items: {
              type: Type.STRING,
            },
          },
          color: {
            type: Type.STRING,
            description: 'Semantische Farbe: "green" (Ziel/gut), "red" (Gefahr), "yellow" (Fokus).',
            enum: ['green', 'red', 'yellow'],
          },
        },
        required: ['squares', 'color'],
      },
    },
    {
      name: 'draw_arrows',
      description:
        'Zeichnet farbige Pfeile auf dem Schachbrett und ersetzt dabei bisherige Pfeile (Feld-Markierungen bleiben erhalten), um Pläne, Drohungen, Angriffe oder Zugalternativen sofort sichtbar zu machen. Nutze dies IMMER beim Erklären von Zügen oder Ideen.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          arrows: {
            type: Type.ARRAY,
            description: 'Liste von Pfeilen mit Startfeld, Zielfeld und optionaler Farbe.',
            items: {
              type: Type.OBJECT,
              properties: {
                from: {
                  type: Type.STRING,
                  description: 'Startfeld ("a1".."h8"), z. B. "g1".',
                },
                to: {
                  type: Type.STRING,
                  description: 'Zielfeld ("a1".."h8"), z. B. "f3".',
                },
                color: {
                  type: Type.STRING,
                  description:
                    'Farbe: "green" (Empfehlung/Plan), "red" (Drohung/Gefahr), "yellow" (Alternative/Fokus). Standard ist "green".',
                  enum: ['green', 'red', 'yellow'],
                },
              },
              required: ['from', 'to'],
            },
          },
        },
        required: ['arrows'],
      },
    },
    {
      name: 'demonstrate_line',
      description:
        'Führt eine kurze Variante (2 bis 6 Halbzüge) animiert als Vorschau auf dem Brett vor und kehrt danach sanft zur echten Stellung zurück. Ideal für "Wenn Schwarz jetzt nimmt, passiert das hier...", Eröffnungsfallen oder bessere Alternativen zu einem gerade gespielten Fehler. Nutze `startBeforeLastMove: true` (oder `fromPly`), wenn du eine bessere Alternative ZUM ZULETZT GESPIELTEN Zug vorführen willst (z. B. nach einem Patzer oder einer Lichess-Fehleranalyse). Die Antwort enthält `durationMs` – rufe währenddessen kein `play_move` auf.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          moves: {
            type: Type.ARRAY,
            description:
              'Legale Zugfolge ab der Startstellung (aktuell, oder vor dem letzten Zug bei `startBeforeLastMove: true`) in englischer SAN-Notation (z. B. ["Qd2", "Bc5"] oder ["Nxe5", "Qe7", "Nf3", "Qxe4+"]) oder UCI.',
            items: {
              type: Type.STRING,
            },
          },
          returnToCurrent: {
            type: Type.BOOLEAN,
            description:
              'Wenn true (Standard), kehrt das Brett nach der Animation automatisch zur realen Stellung zurück.',
          },
          startBeforeLastMove: {
            type: Type.BOOLEAN,
            description:
              'Wenn true, beginnt die Vorschau in der Stellung VOR dem zuletzt gespielten Zug – zwingend nutzen, wenn du eine bessere Alternative zum gerade gespielten Fehler/Lichess-Zug zeigen willst.',
          },
          fromPly: {
            type: Type.INTEGER,
            description:
              'Optionaler Halbzug-Index (0 = Ausgangsstellung) als exakter Startpunkt der Vorschau. Hat Vorrang vor `startBeforeLastMove`.',
          },
        },
        required: ['moves'],
      },
    },
    {
      name: 'play_move',
      description:
        'Führt einen echten, legalen Zug auf dem Schachbrett aus. Nutze dies vor allem im geführten Repertoire-Training, um die Gegenseite zu spielen, oder wenn der Lernende dich bittet, einen Zug auszuführen.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          move: {
            type: Type.STRING,
            description:
              'Ein einzelner legaler Zug in englischer SAN-Notation (z. B. "Bc5", "Nf6", "O-O", "e5") oder UCI (z. B. "f8c5").',
          },
        },
        required: ['move'],
      },
    },
    {
      name: 'clear_annotations',
      description:
        'Entfernt alle aktuellen Feld-Markierungen und Pfeile vom Schachbrett. Nutze dies beim Themenwechsel oder nachdem eine Erklärung abgeschlossen ist.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
  ];

  if (behavior) {
    for (const declaration of declarations) {
      declaration.behavior = behavior;
    }
  }

  return declarations;
}

/**
 * Convenience builder returning the `tools` array ready for `LiveConnectConfig`.
 */
export function buildLiveTools(options?: { nonBlocking?: boolean }): Tool[] {
  return [
    {
      functionDeclarations: createBoardToolDeclarations(options),
    },
  ];
}
