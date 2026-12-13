import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SavedSessionsModal } from '../SavedSessionsModal';
import type { SavedSession } from '../../types';

const SAMPLE_SESSIONS: SavedSession[] = [
  {
    id: 'sess-1',
    name: 'Italienische Partie – Zug 3',
    savedAt: '2026-12-13T14:15:00.000Z',
    movesEn: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
    currentPly: 5,
    boardOrientation: 'white',
    openingLabel: 'Italienische Partie',
  },
  {
    id: 'sess-2',
    name: 'RitterRunkel vs. Alexdem51',
    savedAt: '2026-12-12T18:30:00.000Z',
    movesEn: ['d4', 'd5'],
    currentPly: 1,
    boardOrientation: 'black',
    lichessGame: {
      id: '94acWBXe',
      url: 'https://lichess.org/94acWBXe',
      white: { name: 'RitterRunkel', rating: 1520 },
      black: { name: 'Alexdem51', rating: 1540 },
      movesEn: ['d4', 'd5'],
      analysis: {},
      initialOrientation: 'white',
    },
  },
];

describe('SavedSessionsModal', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <SavedSessionsModal
        isOpen={false}
        mode="save"
        sessions={[]}
        onSaveSession={vi.fn()}
        onLoadSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('pre-fills editable name in save mode and saves trimmed name', () => {
    const onSaveSession = vi.fn();
    const onClose = vi.fn();

    render(
      <SavedSessionsModal
        isOpen={true}
        mode="save"
        sessions={[]}
        defaultName="Italienische Partie – Zug 3"
        onSaveSession={onSaveSession}
        onLoadSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onClose={onClose}
      />,
    );

    const input = screen.getByLabelText('Name der Sitzung') as HTMLInputElement;
    expect(input.value).toBe('Italienische Partie – Zug 3');

    fireEvent.change(input, { target: { value: '  Meine Übung  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));

    expect(onSaveSession).toHaveBeenCalledWith('Meine Übung');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps modal open and shows German error alert when saving fails (R11)', () => {
    const onClose = vi.fn();
    const onSaveSession = vi.fn(() => false);

    const { rerender } = render(
      <SavedSessionsModal
        isOpen={true}
        mode="save"
        sessions={[]}
        defaultName="Italienische Partie"
        saveError={null}
        onSaveSession={onSaveSession}
        onLoadSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onSaveSession).toHaveBeenCalledWith('Italienische Partie');
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <SavedSessionsModal
        isOpen={true}
        mode="save"
        sessions={[]}
        defaultName="Italienische Partie"
        saveError="Speicherplatz im Browser ist voll."
        onSaveSession={onSaveSession}
        onLoadSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onClose={onClose}
      />,
    );

    expect(screen.getByTestId('save-session-error')).toHaveTextContent(
      'Speicherplatz im Browser ist voll.',
    );

    // Throwing an Error from onSaveSession also keeps modal open and displays its message
    rerender(
      <SavedSessionsModal
        isOpen={true}
        mode="save"
        sessions={[]}
        defaultName="Italienische Partie"
        saveError={null}
        onSaveSession={() => {
          throw new Error('Privater Modus blockiert localStorage.');
        }}
        onLoadSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Speichern' }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('save-session-error')).toHaveTextContent(
      'Privater Modus blockiert localStorage.',
    );
  });

  it('lists saved sessions with Lichess pill, loads on click, and confirms deletion', () => {
    const onLoadSession = vi.fn();
    const onDeleteSession = vi.fn();
    const onClose = vi.fn();

    render(
      <SavedSessionsModal
        isOpen={true}
        mode="load"
        sessions={SAMPLE_SESSIONS}
        onSaveSession={vi.fn()}
        onLoadSession={onLoadSession}
        onDeleteSession={onDeleteSession}
        onClose={onClose}
      />,
    );

    expect(screen.getByText('Italienische Partie – Zug 3')).toBeInTheDocument();
    expect(screen.getByText('3 Züge')).toBeInTheDocument();
    expect(screen.getByText('RitterRunkel vs. Alexdem51')).toBeInTheDocument();
    expect(screen.getByText('Lichess')).toBeInTheDocument();

    // Clicking × opens confirmation dialog without deleting immediately
    fireEvent.click(
      screen.getByRole('button', { name: 'Sitzung Italienische Partie – Zug 3 löschen' }),
    );
    expect(onDeleteSession).not.toHaveBeenCalled();
    expect(screen.getByTestId('delete-session-confirm')).toHaveTextContent(
      'Sitzung „Italienische Partie – Zug 3“ wirklich löschen?',
    );

    // Confirm delete
    fireEvent.click(screen.getByRole('button', { name: 'Löschen' }));
    expect(onDeleteSession).toHaveBeenCalledWith('sess-1');
    expect(screen.queryByTestId('delete-session-confirm')).not.toBeInTheDocument();

    // Clicking a session entry loads it and closes modal
    fireEvent.click(screen.getByText('RitterRunkel vs. Alexdem51'));
    expect(onLoadSession).toHaveBeenCalledWith(SAMPLE_SESSIONS[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
