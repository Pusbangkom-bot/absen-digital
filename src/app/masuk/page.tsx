import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentSessionOrNull } from "@/modules/auth/interface/server";
import { BrandMark } from "@/shared/ui/brand";
import { ThemeToggleButton } from "@/shared/ui/theme";
import { LoginForm } from "./login-form";
import { LoginNotice } from "./login-notice";

export const metadata: Metadata = { title: "Masuk" };
export const dynamic = "force-dynamic";

const NOTICES: Record<string, { message: string; tone: "info" | "warning" }> = {
  "sesi-berakhir": { message: "Sesi Anda telah berakhir. Silakan masuk kembali.", tone: "warning" },
  keluar: { message: "Anda telah keluar dari perangkat ini.", tone: "info" },
  "semua-perangkat": { message: "Semua perangkat telah dikeluarkan. Silakan masuk kembali.", tone: "info" },
};

/** Ornamen panel identitas: grid, cincin konsentris, dan garis sirkuit (SVG statis, dekoratif). */
function HeroArt() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0">
      <div className="absolute inset-0 bg-[radial-gradient(48rem_32rem_at_100%_0%,rgb(197_166_109/0.16),transparent_60%),radial-gradient(40rem_30rem_at_0%_100%,rgb(28_45_70/0.9),transparent_65%),linear-gradient(160deg,#101D30_0%,#0B1220_55%,#080F1C_100%)]" />
      <div className="absolute inset-0 bg-[linear-gradient(rgb(197_166_109/0.06)_1px,transparent_1px),linear-gradient(90deg,rgb(197_166_109/0.06)_1px,transparent_1px)] bg-[size:40px_40px] [mask-image:radial-gradient(ellipse_80%_70%_at_85%_15%,#000,transparent_75%)]" />
      <svg className="absolute -right-24 -top-24 h-[620px] w-[620px] text-[#C5A66D]" viewBox="0 0 620 620" fill="none">
        <circle cx="310" cy="310" r="300" stroke="currentColor" strokeOpacity="0.09" />
        <circle cx="310" cy="310" r="228" stroke="currentColor" strokeOpacity="0.12" strokeDasharray="2 7" />
        <circle cx="310" cy="310" r="156" stroke="currentColor" strokeOpacity="0.16" />
        <circle cx="310" cy="310" r="84" stroke="currentColor" strokeOpacity="0.2" />
        <path d="M310 10v72M310 538v72M10 310h72M538 310h72" stroke="currentColor" strokeOpacity="0.22" />
      </svg>
      <svg className="absolute bottom-[6%] left-0 h-[180px] w-full text-[#C5A66D]" viewBox="0 0 640 180" preserveAspectRatio="none" fill="none">
        <path d="M0 140H180L214 106H360L392 74H640" stroke="currentColor" strokeOpacity="0.22" />
        <path d="M0 160H120L146 134H300" stroke="currentColor" strokeOpacity="0.12" />
        <circle cx="214" cy="106" r="3" fill="currentColor" fillOpacity="0.55" />
        <circle cx="392" cy="74" r="3" fill="currentColor" fillOpacity="0.55" />
        <circle cx="146" cy="134" r="2.5" fill="currentColor" fillOpacity="0.35" />
      </svg>
      <div className="absolute inset-y-0 right-0 w-px bg-[linear-gradient(180deg,transparent,rgb(197_166_109/0.45),transparent)]" />
    </div>
  );
}

export default async function MasukPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (await currentSessionOrNull()) redirect("/");
  const params = await searchParams;
  const alasan = typeof params.alasan === "string" ? params.alasan : "";
  const notice = NOTICES[alasan] ?? null;

  return (
    <div className="relative grid min-h-dvh lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      {/* Panel identitas (desktop) */}
      <section
        aria-label="Identitas aplikasi"
        className="relative hidden min-h-dvh overflow-hidden px-12 py-12 text-[#E2E8F0] lg:flex lg:flex-col xl:px-16"
      >
        <HeroArt />
        <div className="relative flex items-center gap-3">
          <BrandMark size="lg" />
          <span className="leading-tight">
            <span className="block text-[16px] font-semibold tracking-[-0.01em] text-white">Absen Digital</span>
            <span className="block text-[11px] uppercase tracking-[0.16em] text-[#A8B6CA]">Administrasi Kehadiran</span>
          </span>
        </div>

        <div className="relative my-auto max-w-[560px] pt-10">
          <p className="flex items-center gap-3 text-[12px] font-semibold uppercase tracking-[0.2em] text-[#E2C58C]">
            <span aria-hidden="true" className="h-px w-8 bg-[#C5A66D]" />
            Pusbangkom SDM Legislatif
          </p>
          <p className="mt-6 text-balance text-[44px] font-semibold leading-[1.08] tracking-[-0.032em] text-white xl:text-[52px]">
            Administrasi kehadiran yang <span className="text-[#E2C58C]">tertib</span> dan terdokumentasi.
          </p>
          <div aria-hidden="true" className="mt-9 flex items-center gap-2">
            <span className="h-[3px] w-14 rounded-full bg-[linear-gradient(90deg,#E2C58C,#C5A66D)] shadow-[0_0_14px_rgb(197_166_109/0.6)]" />
            <span className="h-[3px] w-3 rounded-full bg-[#C5A66D]/45" />
            <span className="h-[3px] w-1.5 rounded-full bg-[#C5A66D]/25" />
          </div>
        </div>
      </section>

      {/* Formulir */}
      <main className="relative isolate flex min-h-dvh flex-col overflow-hidden">
        <div aria-hidden="true" className="app-backdrop !absolute" />
        <div className="relative flex items-center justify-between px-5 pt-5 sm:px-8 sm:pt-6">
          <div className="flex items-center gap-2.5 lg:invisible">
            <BrandMark />
            <span className="leading-tight">
              <span className="block text-[14px] font-semibold text-fg">Absen Digital</span>
              <span className="block text-[11.5px] text-fg-muted">Pusbangkom SDM Legislatif</span>
            </span>
          </div>
          <ThemeToggleButton />
        </div>

        <div className="relative flex flex-1 items-center justify-center px-5 py-10 sm:px-8">
          <div className="glass-strong relative w-full max-w-[432px] overflow-hidden rounded-[var(--radius-panel)] px-6 py-8 sm:px-9 sm:py-10">
            <div aria-hidden="true" className="hairline-gold absolute inset-x-8 top-0 h-px" />
            <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-fg">Masuk</h1>
            <p className="mt-1.5 text-sm text-fg-muted">Gunakan akun administrator Pusbangkom SDM Legislatif.</p>
            {notice ? <LoginNotice message={notice.message} tone={notice.tone} /> : null}
            <LoginForm />
            <p className="mt-7 border-t border-glass-line pt-5 text-[12px] leading-relaxed text-fg-muted">
              Lupa password? Hubungi pemegang kewenangan akun di Pusbangkom SDM Legislatif.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
