import type { Metadata } from "next";
import { Suspense } from "react";
import { categoryOptions, organizerOptions } from "@/modules/activities";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { documentCenter, type DocumentCenterStatus } from "@/modules/documents";
import { archiveCenter } from "@/modules/archive";
import { pdfEngine } from "@/shared/config/deploy-target";
import { ArchiveCenter, DocumentViewSwitch } from "../_components/documents/archive-center";
import { DocumentCenter } from "../_components/documents/document-center";

export const metadata: Metadata = { title: "Dokumen & Arsip" };
export const dynamic = "force-dynamic";

const STATUSES = ["BERLANGSUNG", "TERJADWAL", "SELESAI", "FINAL"];
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Dokumen & Arsip: dokumen dinamis (M6) + Arsip Final berversi (M7, `?tampil=arsip`). */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  await requireAdminPage();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");
  const engine = pdfEngine();
  if (s("tampil") === "arsip") {
    const af = { q: s("q").slice(0, 100), jenis: ["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"].includes(s("jenis")) ? s("jenis") : "", orientasi: ["portrait", "landscape"].includes(s("orientasi")) ? s("orientasi") : "", status: ["BERLAKU", "LAMA"].includes(s("status")) ? s("status") : "" };
    const data = await archiveCenter({ q: af.q || null, kind: af.jenis || null, orientation: af.orientasi || null, state: (af.status || null) as "BERLAKU" | "LAMA" | null, page: Number(s("hal")) || 1 });
    return (
      <Suspense>
        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-[28px] font-semibold leading-tight tracking-[-0.025em] text-fg">Dokumen & Arsip</h1>
            <p className="text-sm text-fg-muted">
              {engine === "browser-print"
                ? "Arsip kegiatan final berversi berbasis snapshot immutable (cetak ulang PDF lewat browser). Arsip binary PDF legacy tetap dapat diunduh."
                : "Arsip final privat berversi. Unduhan mengambil berkas arsip yang sama persis."}
            </p>
          </div>
          <DocumentViewSwitch view="arsip" />
          <ArchiveCenter data={data} filters={af} pdfEngine={engine} />
        </div>
      </Suspense>
    );
  }
  const filters = {
    q: s("q").slice(0, 100),
    kategori: /^[A-Z_]{2,40}$/.test(s("kategori")) ? s("kategori") : "",
    penyelenggara: UUID.test(s("penyelenggara")) ? s("penyelenggara") : "",
    status: STATUSES.includes(s("status")) ? s("status") : "",
    dari: DATE.test(s("dari")) ? s("dari") : "",
    sampai: DATE.test(s("sampai")) ? s("sampai") : "",
    hal: /^\d{1,5}$/.test(s("hal")) ? s("hal") : "",
  };
  const [initial, organizers] = await Promise.all([
    documentCenter({ q: filters.q || null, category: filters.kategori || null, organizerId: filters.penyelenggara || null, status: (filters.status || null) as DocumentCenterStatus | null, from: filters.dari || null, to: filters.sampai || null, page: Number(filters.hal || 1) }),
    organizerOptions(),
  ]);
  return (
    <Suspense>
      <div className="mb-4">
        <DocumentViewSwitch view="dokumen" />
      </div>
      <DocumentCenter initial={initial} filters={filters} categories={categoryOptions().map((c) => ({ code: c.code, name: c.name }))} organizers={organizers} pdfEngine={engine} />
    </Suspense>
  );
}
