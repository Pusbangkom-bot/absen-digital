import type { Metadata } from "next";
import { Suspense } from "react";
import { archiveCenter } from "@/modules/archive";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { pdfEngine } from "@/shared/config/deploy-target";
import { ArchiveCenter } from "../_components/documents/archive-center";

export const metadata: Metadata = { title: "Arsip" };
export const dynamic = "force-dynamic";

/**
 * M9.4.2 (WP-2) — Pusat Arsip Final (`/dokumen`, kompatibel dengan `/dokumen?tampil=arsip` & `/arsip`).
 * Daftar Dokumen Aktif dipindahkan sepenuhnya ke Tab Dokumen pada Workspace Kegiatan dan shortcut Monitoring,
 * sehingga halaman ini berfokus pada arsip final berversi (snapshot immutable & legacy binary PDF), termasuk
 * arsip historis kegiatan yang dibuka kembali.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const engine = pdfEngine();

  const af = {
    q: s("q").slice(0, 100),
    jenis: ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].includes(s("jenis")) ? s("jenis") : "",
    orientasi: ["portrait", "landscape"].includes(s("orientasi")) ? s("orientasi") : "",
    status: ["BERLAKU", "LAMA"].includes(s("status")) ? s("status") : "",
  };
  const data = await archiveCenter({
    q: af.q || null,
    kind: af.jenis || null,
    orientation: af.orientasi || null,
    state: (af.status || null) as "BERLAKU" | "LAMA" | null,
    page: Number(s("hal")) || 1,
  });

  return (
    <Suspense>
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-fg">Arsip</h1>
          <p className="text-sm text-fg-muted">
            {engine === "browser-print"
              ? "Arsip kegiatan final berversi berbasis snapshot immutable (cetak ulang PDF lewat browser). Arsip historis tetap tersedia saat kegiatan dibuka kembali, dan arsip binary PDF legacy tetap dapat diunduh."
              : "Arsip final privat berversi. Arsip historis tetap tersedia saat kegiatan dibuka kembali, dan unduhan mengambil berkas arsip yang sama persis."}
          </p>
        </div>
        <ArchiveCenter data={data} filters={af} pdfEngine={engine} />
      </div>
    </Suspense>
  );
}
