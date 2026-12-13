import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Bookmark, FolderOpen, Trash2, X } from 'lucide-react';
import type { SavedSession } from '../types';

export interface SavedSessionsModalProps {
  /** Whether the modal is currently visible */
  isOpen: boolean;
  /** 'save' = name & save current session; 'load' = pick or delete a saved session */
  mode: 'save' | 'load';
  /** Saved sessions list (newest first) */
  sessions: SavedSession[];
  /** Pre-filled editable name suggestion for save mode */
  defaultName?: string;
  /** Optional German error message shown inside save mode when saving fails */
  saveError?: string | null;
  /** Called when user submits a name in save mode; return false / error string or throw to keep modal open */
  onSaveSession: (name: string) => boolean | string | void;
  /** Called when user clicks a saved session in load mode */
  onLoadSession: (session: SavedSession) => void;
  /** Called when user confirms deleting a saved session */
  onDeleteSession: (sessionId: string) => void;
  /** Called when modal is dismissed */
  onClose: () => void;
}

function formatSavedDate(iso: string): string {
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(date);
  } catch {
    return iso;
  }
}

function formatMoveCount(plies: number): string {
  if (plies <= 0) return 'Grundstellung';
  const fullMoves = Math.ceil(plies / 2);
  return fullMoves === 1 ? '1 Zug' : `${fullMoves} Züge`;
}

export function SavedSessionsModal({
  isOpen,
  mode,
  sessions,
  defaultName = '',
  saveError = null,
  onSaveSession,
  onLoadSession,
  onDeleteSession,
  onClose,
}: SavedSessionsModalProps) {
  const [sessionName, setSessionName] = useState(defaultName);
  const [localError, setLocalError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<SavedSession | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSessionName(defaultName);
    setLocalError(null);
    setPendingDelete(null);
    if (mode === 'save') {
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
  }, [isOpen, mode, defaultName]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (pendingDelete) {
          setPendingDelete(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, pendingDelete, onClose]);

  if (!isOpen) return null;

  const displayedSaveError = saveError || localError;

  const handleSaveSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = sessionName.trim();
    if (!trimmed) return;
    setLocalError(null);

    try {
      const result = onSaveSession(trimmed);
      if (result === false) {
        return;
      }
      if (typeof result === 'string' && result.trim()) {
        setLocalError(result.trim());
        return;
      }
      onClose();
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message
          : 'Sitzung konnte nicht im Browser gespeichert werden.';
      setLocalError(message);
    }
  };

  const handleConfirmDelete = () => {
    if (!pendingDelete) return;
    onDeleteSession(pendingDelete.id);
    setPendingDelete(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
      data-testid="saved-sessions-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="saved-sessions-modal-title"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-md max-h-[85vh] flex flex-col rounded-xl border border-[#3d3a35] bg-[#2b2926] text-[#e5e2dc] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#3d3a35]">
          <div className="flex items-center gap-2.5">
            {mode === 'save' ? (
              <Bookmark className="h-5 w-5 text-[#769656]" aria-hidden="true" />
            ) : (
              <FolderOpen className="h-5 w-5 text-[#d4af37]" aria-hidden="true" />
            )}
            <h2 id="saved-sessions-modal-title" className="text-lg font-bold">
              {mode === 'save' ? 'Sitzung speichern' : 'Gespeicherte Sitzungen'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Dialog schließen"
            className="rounded-md p-1.5 text-[#9e9b95] transition-colors hover:bg-[#3a3733] hover:text-[#e5e2dc] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        {mode === 'save' ? (
          <form onSubmit={handleSaveSubmit} className="flex flex-col">
            <div className="px-5 py-4 space-y-2.5">
              <label
                htmlFor="saved-session-name"
                className="block text-sm font-bold text-[#e5e2dc]"
              >
                Name der Sitzung
              </label>
              <input
                ref={inputRef}
                id="saved-session-name"
                type="text"
                maxLength={100}
                placeholder="z. B. Italienische Partie – Zug 5"
                value={sessionName}
                onChange={(event) => {
                  setSessionName(event.target.value);
                  if (localError) setLocalError(null);
                }}
                className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm text-[#e5e2dc] placeholder:text-[#9e9b95]/60 focus:border-[#769656] focus:outline-none"
              />
              <p className="text-xs text-[#9e9b95]">
                Speichert Stellung, Zugfolge und Brettausrichtung lokal in deinem Browser.
              </p>

              {displayedSaveError ? (
                <div
                  role="alert"
                  data-testid="save-session-error"
                  className="rounded-md border border-[#d64545]/60 bg-[#d64545]/15 px-3 py-2 text-xs text-[#f3a6a6] leading-relaxed"
                >
                  {displayedSaveError}
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-[#3d3a35] bg-[#262421]/70">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#3d3a35] bg-[#302e2b] px-4 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] cursor-pointer"
              >
                Abbrechen
              </button>
              <button
                type="submit"
                disabled={!sessionName.trim()}
                className="rounded-md bg-[#769656] px-4 py-2 text-sm font-bold text-[#ffffff] transition-colors hover:bg-[#84a662] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                Speichern
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col flex-1 min-h-0">
            {/* Delete Confirmation View */}
            {pendingDelete ? (
              <div
                data-testid="delete-session-confirm"
                className="mx-5 mt-4 rounded-lg border border-[#d64545]/60 bg-[#d64545]/15 p-3.5 space-y-3"
              >
                <p className="text-sm text-[#e5e2dc] leading-snug">
                  Sitzung „{pendingDelete.name}“ wirklich löschen?
                </p>
                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setPendingDelete(null)}
                    className="rounded-md border border-[#3d3a35] bg-[#302e2b] px-3 py-1.5 text-xs font-medium text-[#e5e2dc] hover:bg-[#3a3733] cursor-pointer"
                  >
                    Abbrechen
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmDelete}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#d64545] px-3 py-1.5 text-xs font-bold text-[#ffffff] hover:bg-[#e05555] cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Löschen</span>
                  </button>
                </div>
              </div>
            ) : null}

            {/* Saved Sessions List */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {sessions.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#9e9b95]">
                  Keine gespeicherten Sitzungen vorhanden.
                </p>
              ) : (
                <ul className="space-y-2">
                  {sessions.map((session) => (
                    <li
                      key={session.id}
                      className="group flex items-stretch gap-1 rounded-lg border border-[#3d3a35] bg-[#211f1d] transition-colors hover:border-[#524e48]"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onLoadSession(session);
                          onClose();
                        }}
                        className="flex-1 min-w-0 px-3.5 py-2.5 text-left cursor-pointer focus:outline-none"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-sm font-bold text-[#e5e2dc] truncate">
                            {session.name}
                          </span>
                          {session.lichessGame ? (
                            <span className="shrink-0 rounded bg-[#d4af37]/20 border border-[#d4af37]/50 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#e8cb68]">
                              Lichess
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 flex items-center gap-2 text-xs text-[#9e9b95] tabular-nums">
                          <span>{formatSavedDate(session.savedAt)}</span>
                          <span aria-hidden="true">·</span>
                          <span>{formatMoveCount(session.movesEn.length)}</span>
                        </div>
                      </button>

                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          setPendingDelete(session);
                        }}
                        aria-label={`Sitzung ${session.name} löschen`}
                        title="Sitzung löschen"
                        className="flex items-center justify-center px-3 text-[#9e9b95] transition-colors hover:text-[#f3a6a6] hover:bg-[#d64545]/15 rounded-r-lg cursor-pointer"
                      >
                        <X className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="flex items-center justify-end px-5 py-3 border-t border-[#3d3a35] bg-[#262421]/70">
              <button
                type="button"
                onClick={onClose}
                className="rounded-md border border-[#3d3a35] bg-[#302e2b] px-4 py-2 text-sm font-medium text-[#e5e2dc] transition-colors hover:bg-[#3a3733] cursor-pointer"
              >
                Schließen
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default SavedSessionsModal;
