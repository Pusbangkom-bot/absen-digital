export default function Loading() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true">
      <span className="sr-only">Memuat Monitoring Center…</span>
      <div className="glass h-[248px] rounded-[var(--radius-panel)] motion-safe:animate-pulse" />
      <div className="glass h-[132px] rounded-[var(--radius-card)] motion-safe:animate-pulse" />
      <div className="glass h-[360px] rounded-[var(--radius-card)] motion-safe:animate-pulse" />
    </div>
  );
}
