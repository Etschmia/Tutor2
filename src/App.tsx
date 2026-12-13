export function App() {
  return (
    <div className="min-h-screen bg-[#262421] text-[#e5e2dc] flex items-center justify-center p-6">
      <div className="max-w-lg w-full rounded-xl border border-[#3d3a35] bg-[#2b2926] p-8 shadow-lg">
        <div className="flex items-center gap-3 mb-3">
          <span className="inline-block h-3 w-3 rounded-full bg-[#769656]" />
          <h1 className="text-2xl font-bold tracking-tight">Tutor 2</h1>
        </div>
        <p className="text-sm text-[#9e9b95] leading-relaxed">
          Deutschsprachiger Schach-Eröffnungstrainer mit verzögerungsfreier Sprache
          und synchroner Brett-Führung. Grundgerüst (Phase 0) geladen.
        </p>
      </div>
    </div>
  );
}

export default App;
