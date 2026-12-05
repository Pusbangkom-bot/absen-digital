import { Link2Off } from "lucide-react";
import { PublicFrame } from "../../h/_components/public-frame";

export default function CorrectionNotFound() {
  return (
    <PublicFrame>
      <section className="flex flex-col items-center gap-3 py-10 text-center" data-testid="public-invalid">
        <span className="flex size-12 items-center justify-center rounded-full border border-glass-line bg-surface-muted text-fg-muted">
          <Link2Off className="size-6" aria-hidden="true" />
        </span>
        <h1 className="text-[18px] font-semibold text-fg">Tautan pengisian ulang tidak tersedia</h1>
        <p className="max-w-xs text-[13.5px] text-fg-muted">Hubungi penyelenggara.</p>
      </section>
    </PublicFrame>
  );
}
