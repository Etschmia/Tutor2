import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LichessImportModal } from '../LichessImportModal';

describe('LichessImportModal', () => {
  it('renders nothing when closed', () => {
    const { container } = render(
      <LichessImportModal isOpen={false} onImport={vi.fn()} onClose={vi.fn()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('submits trimmed Lichess URL and shows loading and error states cleanly', () => {
    const onImport = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <LichessImportModal
        isOpen={true}
        isLoading={false}
        error={null}
        onImport={onImport}
        onClose={onClose}
      />,
    );

    const submitBtn = screen.getByRole('button', { name: 'Partie laden' });
    expect(submitBtn).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Lichess-URL oder Partie-ID/i), {
      target: { value: '  https://lichess.org/game/xqcwClmuG0Mm  ' },
    });
    expect(submitBtn).toBeEnabled();

    fireEvent.click(submitBtn);
    expect(onImport).toHaveBeenCalledWith('https://lichess.org/game/xqcwClmuG0Mm');

    // Loading state
    rerender(
      <LichessImportModal
        isOpen={true}
        isLoading={true}
        error={null}
        onImport={onImport}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole('button', { name: /Lade Partie/i })).toBeDisabled();

    // Error state
    rerender(
      <LichessImportModal
        isOpen={true}
        isLoading={false}
        error="Lichess-Partie wurde nicht gefunden."
        onImport={onImport}
        onClose={onClose}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Lichess-Partie wurde nicht gefunden.',
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Abbrechen, Escape, and X enabled while loading to abort fetch (R13)', () => {
    const onCancel = vi.fn();
    const onClose = vi.fn();

    render(
      <LichessImportModal
        isOpen={true}
        isLoading={true}
        error={null}
        onImport={vi.fn()}
        onCancel={onCancel}
        onClose={onClose}
      />,
    );

    const cancelBtn = screen.getByRole('button', { name: 'Abbrechen' });
    const closeBtn = screen.getByRole('button', { name: 'Dialog schließen' });

    expect(cancelBtn).toBeEnabled();
    expect(closeBtn).toBeEnabled();

    fireEvent.click(cancelBtn);
    fireEvent.click(closeBtn);
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
