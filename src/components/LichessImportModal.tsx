import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Globe, Loader2, X } from 'lucide-react';

export interface LichessImportModalProps {
  /** Whether the modal is currently visible */
  isOpen: boolean;
  /** True while the Lichess game is being fetched */
  isLoading?: boolean;
  /** User-facing German error message, if import failed */
  error?: string | null;
  /** Called with the entered Lichess URL or game ID */
  onImport: (url: string) => Promise<void> | void;
  /** Optional explicit cancel callback (invoked before onClose when cancelling during load) */
  onCancel?: () => void;
  /** Called when the user cancels or closes the modal (also enabled while loading) */
  onClose: () => void;
}

export function LichessImportModal({
  isOpen,
  isLoading = false,
  error = null,
  onImport,
  onCancel,
  onClose,
}: LichessImportModalProps) {
  const [urlInput, setUrlInput] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const handleDismiss = () => {
    if (isLoading) {
      onCancel?.();
    }
    onClose();
  };

  const handleDismissRef = useRef(handleDismiss);
  handleDismissRef.current = handleDismiss;

  useEffect(() => {
    if (!isOpen) return;
    setUrlInput('');
    window.setTimeout(() => {
      inputRef.current?.focus();
    }, 0);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleDismissRef.current();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed || isLoading) return;
    void onImport(trimmed);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={handleDismiss}
      data-testid="lichess-import-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="lichess-import-modal-title"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md flex flex-col rounded-xl border border-[#3d3a35] bg-[#2b2926] text-[#e5e2dc] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#3d3a35]">
          <div className="flex items-center gap-2.5">
            <Globe className="h-5 w-5 text-[#769656]" aria-hidden="true" />
            <h2 id="lichess-import-modal-title" className="text-lg font-bold">
              Lichess-Partie laden
            </h2>
          </div>
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dialog schließen"
            className="rounded-md p-1.5 text-[#9e9b95] transition-colors hover:bg-[#3a3733] hover:text-[#e5e2dc] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col">
          <div className="px-5 py-4 space-y-3">
            <div className="space-y-1.5">
              <label
                htmlFor="lichess-game-url"
                className="block text-sm font-bold text-[#e5e2dc]"
              >
                Lichess-URL oder Partie-ID
              </label>
              <input
                ref={inputRef}
                id="lichess-game-url"
                type="text"
                autoComplete="off"
                spellCheck={false}
                disabled={isLoading}
                placeholder="https://lichess.org/game/…"
                value={urlInput}
                onChange={(event) => setUrlInput(event.target.value)}
                className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm font-mono text-[#e5e2dc] placeholder:text-[#9e9b95]/60 focus:border-[#769656] focus:outline-none disabled:opacity-60"
              />
              <p className="text-xs text-[#9e9b95] leading-relaxed">
                Füge den Link einer Lichess-Partie ein (z. B.{' '}
                <span className="font-mono text-[#c9c5be]">lichess.org/94acWBXe</span>).
                Vorhandene Lichess-Analysen (?!, ?, ??) werden direkt in der Zugliste markiert.
              </p>
            </div>

            {error ? (
              <div
                role="alert"
                className="rounded-md border border-[#d64545]/60 bg-[#d64545]/15 px-3 py-2 text-xs text-[#f3a6a6] leading-relaxed"
              >
                {error}
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[#3d3a35] bg-[#262421]/70">
            <button
              type="button"
              onClick={handleDismiss}
              className="rounded-md border border-[#3d3a35] bg-[#302e2b] px-4 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] cursor-pointer"
            >
              Abbrechen
            </button>
            <button
              type="submit"
              disabled={isLoading || !urlInput.trim()}
              className="inline-flex items-center gap-2 rounded-md bg-[#769656] px-4 py-2 text-sm font-bold text-[#ffffff] transition-colors hover:bg-[#84a662] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Lade Partie…</span>
                </>
              ) : (
                <span>Partie laden</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default LichessImportModal;
