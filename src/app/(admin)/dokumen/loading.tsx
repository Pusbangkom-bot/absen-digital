export default function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Memuat Dokumen &amp; Arsip…</span>
      <div className="glass h-[150px] rounded-[var(--radius-panel)] motion-safe:animate-pulse" />
      <div className="glass h-[180px] rounded-[var(--radius-card)] motion-safe:animate-pulse" />
      <div className="glass h-[360px] rounded-[var(--radius-card)] motion-safe:animate-pulse" />
    </div>
  );
}
