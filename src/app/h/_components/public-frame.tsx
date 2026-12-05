import { AppBackdrop, BrandMark } from "@/shared/ui/brand";
import { ThemeToggleButton } from "@/shared/ui/theme";

/** Bingkai halaman publik mobile-first: header ringkas, panel kaca ringan, footer institusi & pemberitahuan data. */
export function PublicFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative min-h-dvh">
      <AppBackdrop />
      <div className="relative mx-auto flex min-h-dvh w-full max-w-[560px] flex-col px-4 pb-8 pt-4 sm:pt-8">
        <header className="mb-4 flex items-center justify-between gap-3">
          <span className="flex items-center gap-2.5">
            <BrandMark size="sm" />
            <span className="leading-tight">
              <span className="block text-[14px] font-semibold text-fg">Absen Digital</span>
              <span className="block text-[11.5px] text-fg-muted">Pusbangkom SDM Legislatif</span>
            </span>
          </span>
          <ThemeToggleButton />
        </header>
        <main className="glass-strong relative rounded-[var(--radius-panel)] px-4 py-5 sm:px-6 sm:py-6">
          <div aria-hidden="true" className="hairline-gold absolute inset-x-0 top-0 h-px opacity-70" />
          {children}
        </main>
        <footer className="mt-5 flex flex-col gap-1.5 px-1 text-center text-[11.5px] leading-relaxed text-fg-muted">
          <p>Data identitas dipakai hanya untuk administrasi kehadiran kegiatan ini. Pilih hanya nama Anda sendiri.</p>
          <p>Absen Digital · Pusbangkom SDM Legislatif</p>
        </footer>
      </div>
    </div>
  );
}
