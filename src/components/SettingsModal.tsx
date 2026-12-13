import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Eye, EyeOff, KeyRound, ShieldCheck, X } from 'lucide-react';
import type {
  ApiKeyStorageMode,
  ExplorerRatingPreset,
  GeminiVoiceName,
  LiveSettings,
  LiveThinkingLevel,
} from '../types';

export interface ModelPresetOption {
  id: string;
  label: string;
}

export interface SettingsModalProps {
  /** Whether the modal is currently visible */
  isOpen: boolean;
  /** Current saved settings */
  settings: LiveSettings;
  /** Called with updated settings when user saves */
  onSave: (nextSettings: LiveSettings) => void;
  /** Called when user cancels or closes the modal */
  onClose: () => void;
  /** Optional override for model ID presets */
  modelPresets?: ModelPresetOption[];
}

export const DEFAULT_MODEL_PRESETS: ModelPresetOption[] = [
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live (Standard)',
  },
  {
    id: 'gemini-3.1-flash-live-preview',
    label: 'Gemini 3.1 Flash Live Preview',
  },
];

const THINKING_LEVEL_OPTIONS: Array<{
  value: LiveThinkingLevel;
  label: string;
}> = [
  { value: 'MINIMAL', label: 'MINIMAL – Schnellste Antwort (Standard)' },
  { value: 'LOW', label: 'LOW – Etwas tieferes Nachdenken' },
];

const VOICE_OPTIONS: Array<{ value: GeminiVoiceName; label: string }> = [
  { value: 'Aoede', label: 'Aoede – warm & natürlich' },
  { value: 'Kore', label: 'Kore – klar & ruhig' },
  { value: 'Puck', label: 'Puck – lebendig & locker' },
  { value: 'Zephyr', label: 'Zephyr – hell & freundlich' },
  { value: 'Charon', label: 'Charon – tief & gelassen' },
  { value: 'Fenrir', label: 'Fenrir – kräftig & direkt' },
  { value: 'Leda', label: 'Leda – sanft & geduldig' },
  { value: 'Orus', label: 'Orus – prägnant & klar' },
];

const EXPLORER_RATING_OPTIONS: Array<{
  value: ExplorerRatingPreset;
  label: string;
}> = [
  { value: 'auto', label: 'Automatisch (passend zum Niveau)' },
  { value: '1000-1600', label: '1000–1600 Elo (Praxis Einsteiger)' },
  { value: '1600-2000', label: '1600–2000 Elo (Vereinsspieler)' },
  { value: '2000-2500', label: '2000–2500 Elo (Stark)' },
  { value: 'masters', label: 'Meister-Datenbank (ohne Token)' },
];

const CUSTOM_MODEL_SENTINEL = '__custom__';

export function SettingsModal({
  isOpen,
  settings,
  onSave,
  onClose,
  modelPresets = DEFAULT_MODEL_PRESETS,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<LiveSettings>(settings);
  const [showApiKey, setShowApiKey] = useState(false);
  const [showLichessToken, setShowLichessToken] = useState(false);
  const [useCustomModel, setUseCustomModel] = useState(false);

  // Sync draft state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    setDraft(settings);
    setShowApiKey(false);
    setShowLichessToken(false);
    const isPreset = modelPresets.some((preset) => preset.id === settings.model);
    setUseCustomModel(!isPreset);
  }, [isOpen, settings, modelPresets]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanedModel = draft.model.trim() || modelPresets[0]?.id || settings.model;
    const cleanedMinutes = Number.isFinite(draft.inactivityMinutes)
      ? Math.max(0, Math.min(240, Math.round(draft.inactivityMinutes)))
      : 10;

    onSave({
      ...draft,
      apiKey: draft.apiKey.trim(),
      model: cleanedModel,
      thinkingLevel: draft.thinkingLevel === 'LOW' ? 'LOW' : 'MINIMAL',
      inactivityMinutes: cleanedMinutes,
      lichessToken: draft.lichessToken.trim(),
    });
    onClose();
  };

  const handleModelPresetChange = (value: string) => {
    if (value === CUSTOM_MODEL_SENTINEL) {
      setUseCustomModel(true);
      return;
    }
    setUseCustomModel(false);
    setDraft((prev) => ({ ...prev, model: value }));
  };

  const handleStorageModeChange = (mode: ApiKeyStorageMode) => {
    setDraft((prev) => ({ ...prev, storageMode: mode }));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
      onClick={onClose}
      data-testid="settings-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-modal-title"
        onClick={(event) => event.stopPropagation()}
        className="w-full max-w-lg max-h-[90vh] flex flex-col rounded-xl border border-[#3d3a35] bg-[#2b2926] text-[#e5e2dc] shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-[#3d3a35]">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-[#d4af37]" aria-hidden="true" />
            <h2 id="settings-modal-title" className="text-lg font-bold">
              API-Key &amp; Einstellungen
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Einstellungen schließen"
            className="rounded-md p-1.5 text-[#9e9b95] transition-colors hover:bg-[#3a3733] hover:text-[#e5e2dc] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
          <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
            {/* BYOK Gemini API-Key */}
            <div className="space-y-2">
              <label
                htmlFor="settings-api-key"
                className="block text-sm font-bold text-[#e5e2dc]"
              >
                Google Gemini API-Key (BYOK)
              </label>
              <div className="relative">
                <input
                  id="settings-api-key"
                  type={showApiKey ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="AIza…"
                  value={draft.apiKey}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, apiKey: event.target.value }))
                  }
                  className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] py-2 pl-3 pr-10 text-sm font-mono text-[#e5e2dc] placeholder:text-[#9e9b95]/60 focus:border-[#769656] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey((prev) => !prev)}
                  aria-label={showApiKey ? 'API-Key verbergen' : 'API-Key anzeigen'}
                  className="absolute inset-y-0 right-0 flex items-center px-2.5 text-[#9e9b95] hover:text-[#e5e2dc] cursor-pointer"
                >
                  {showApiKey ? (
                    <EyeOff className="h-4 w-4" aria-hidden="true" />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden="true" />
                  )}
                </button>
              </div>

              <div className="flex items-start gap-2 rounded-md border border-[#769656]/35 bg-[#769656]/10 px-3 py-2 text-xs text-[#c9d6bc] leading-relaxed">
                <ShieldCheck
                  className="h-4 w-4 shrink-0 text-[#769656] mt-0.5"
                  aria-hidden="true"
                />
                <span>
                  Dein API-Key bleibt ausschließlich lokal in deinem Browser gespeichert und
                  verlässt ihn niemals außer direkt zur Google Gemini API.
                </span>
              </div>

              {/* Storage Mode Toggle */}
              <fieldset className="pt-1">
                <legend className="text-xs font-bold text-[#9e9b95] mb-1.5">
                  Speicherort für den API-Key
                </legend>
                <div className="grid grid-cols-2 gap-2">
                  <label
                    className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      draft.storageMode === 'local'
                        ? 'border-[#769656] bg-[#769656]/15 text-[#e5e2dc]'
                        : 'border-[#3d3a35] bg-[#211f1d] text-[#9e9b95] hover:border-[#4e4a44]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="api-key-storage-mode"
                      value="local"
                      checked={draft.storageMode === 'local'}
                      onChange={() => handleStorageModeChange('local')}
                      className="mt-0.5 accent-[#769656]"
                    />
                    <span>
                      <strong className="block text-[#e5e2dc]">localStorage</strong>
                      Dauerhaft im Browser
                    </span>
                  </label>

                  <label
                    className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      draft.storageMode === 'session'
                        ? 'border-[#769656] bg-[#769656]/15 text-[#e5e2dc]'
                        : 'border-[#3d3a35] bg-[#211f1d] text-[#9e9b95] hover:border-[#4e4a44]'
                    }`}
                  >
                    <input
                      type="radio"
                      name="api-key-storage-mode"
                      value="session"
                      checked={draft.storageMode === 'session'}
                      onChange={() => handleStorageModeChange('session')}
                      className="mt-0.5 accent-[#769656]"
                    />
                    <span>
                      <strong className="block text-[#e5e2dc]">sessionStorage</strong>
                      Nur bis Tab geschlossen wird
                    </span>
                  </label>
                </div>
              </fieldset>
            </div>

            {/* Voice & Model */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1 border-t border-[#3d3a35]/70">
              <div className="space-y-1.5">
                <label
                  htmlFor="settings-voice"
                  className="block text-sm font-bold text-[#e5e2dc]"
                >
                  Stimme
                </label>
                <select
                  id="settings-voice"
                  value={draft.voice}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      voice: event.target.value as GeminiVoiceName,
                    }))
                  }
                  className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm text-[#e5e2dc] focus:border-[#769656] focus:outline-none"
                >
                  {VOICE_OPTIONS.map((voice) => (
                    <option key={voice.value} value={voice.value}>
                      {voice.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-inactivity"
                  className="block text-sm font-bold text-[#e5e2dc]"
                >
                  Inaktivitäts-Timeout (Min.)
                </label>
                <input
                  id="settings-inactivity"
                  type="number"
                  min={0}
                  max={240}
                  step={1}
                  value={draft.inactivityMinutes}
                  onChange={(event) => {
                    const parsed = Number(event.target.value);
                    setDraft((prev) => ({
                      ...prev,
                      inactivityMinutes: Number.isNaN(parsed) ? 0 : parsed,
                    }));
                  }}
                  className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm tabular-nums text-[#e5e2dc] focus:border-[#769656] focus:outline-none"
                />
                <p className="text-[11px] text-[#9e9b95]">
                  Trennt automatisch ohne Aktivität (0 = aus).
                </p>
              </div>
            </div>

            {/* Model ID Preset + Custom Input */}
            <div className="space-y-2">
              <label
                htmlFor="settings-model-preset"
                className="block text-sm font-bold text-[#e5e2dc]"
              >
                Gemini Live Modell-ID
              </label>
              <select
                id="settings-model-preset"
                value={useCustomModel ? CUSTOM_MODEL_SENTINEL : draft.model}
                onChange={(event) => handleModelPresetChange(event.target.value)}
                className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm text-[#e5e2dc] focus:border-[#769656] focus:outline-none"
              >
                {modelPresets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.label}
                  </option>
                ))}
                <option value={CUSTOM_MODEL_SENTINEL}>
                  Benutzerdefinierte Modell-ID…
                </option>
              </select>

              {useCustomModel ? (
                <div>
                  <label htmlFor="settings-model-custom" className="sr-only">
                    Benutzerdefinierte Modell-ID
                  </label>
                  <input
                    id="settings-model-custom"
                    type="text"
                    spellCheck={false}
                    placeholder="z. B. gemini-4-live"
                    value={draft.model}
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, model: event.target.value }))
                    }
                    className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm font-mono text-[#e5e2dc] placeholder:text-[#9e9b95]/60 focus:border-[#769656] focus:outline-none"
                  />
                </div>
              ) : null}
            </div>

            {/* Thinking-Level Selector */}
            <div className="space-y-1.5">
              <label
                htmlFor="settings-thinking-level"
                className="block text-sm font-bold text-[#e5e2dc]"
              >
                Thinking-Level
              </label>
              <select
                id="settings-thinking-level"
                value={draft.thinkingLevel}
                onChange={(event) =>
                  setDraft((prev) => ({
                    ...prev,
                    thinkingLevel: event.target.value as LiveThinkingLevel,
                  }))
                }
                className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm text-[#e5e2dc] focus:border-[#769656] focus:outline-none"
              >
                {THINKING_LEVEL_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-[#9e9b95]">
                Steuert die Denktiefe bei Live-Modellen (z. B. Gemini 4 Live).
              </p>
            </div>

            {/* Optional Lichess Opening Explorer */}
            <div className="space-y-3 pt-1 border-t border-[#3d3a35]/70">
              <div className="space-y-1.5">
                <label
                  htmlFor="settings-explorer-ratings"
                  className="block text-sm font-bold text-[#e5e2dc]"
                >
                  Lichess Explorer Spielstärke
                </label>
                <select
                  id="settings-explorer-ratings"
                  value={draft.explorerRatings}
                  onChange={(event) =>
                    setDraft((prev) => ({
                      ...prev,
                      explorerRatings: event.target.value as ExplorerRatingPreset,
                    }))
                  }
                  className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] px-3 py-2 text-sm text-[#e5e2dc] focus:border-[#769656] focus:outline-none"
                >
                  {EXPLORER_RATING_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="settings-lichess-token"
                  className="block text-sm font-bold text-[#e5e2dc]"
                >
                  Lichess API-Token{' '}
                  <span className="font-normal text-[#9e9b95]">(optional)</span>
                </label>
                <div className="relative">
                  <input
                    id="settings-lichess-token"
                    type={showLichessToken ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="lip_…"
                    value={draft.lichessToken}
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        lichessToken: event.target.value,
                      }))
                    }
                    className="w-full rounded-md border border-[#3d3a35] bg-[#211f1d] py-2 pl-3 pr-10 text-sm font-mono text-[#e5e2dc] placeholder:text-[#9e9b95]/60 focus:border-[#769656] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowLichessToken((prev) => !prev)}
                    aria-label={
                      showLichessToken
                        ? 'Lichess-Token verbergen'
                        : 'Lichess-Token anzeigen'
                    }
                    className="absolute inset-y-0 right-0 flex items-center px-2.5 text-[#9e9b95] hover:text-[#e5e2dc] cursor-pointer"
                  >
                    {showLichessToken ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-[#9e9b95]">
                  Ermöglicht Elo-gefilterte Lichess-Praxiszüge; die Meister-Datenbank
                  funktioniert auch ohne Token.
                </p>
              </div>
            </div>
          </div>

          {/* Footer Buttons */}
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
              className="rounded-md bg-[#769656] px-4 py-2 text-sm font-bold text-[#ffffff] transition-colors hover:bg-[#84a662] cursor-pointer"
            >
              Speichern
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default SettingsModal;
