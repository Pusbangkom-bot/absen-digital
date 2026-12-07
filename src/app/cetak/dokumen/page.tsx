import type { Metadata } from "next";
import { requireAdminPage } from "@/modules/auth/interface/server";
import { CURRENT_PRINT_TEMPLATE_VERSION, resolveArchiveTemplateVersion, type DocumentKind, type Orientation } from "@/modules/documents";
import { pdfEngine } from "@/shared/config/deploy-target";
import { BrowserPrintClient } from "./print-client";

export const metadata: Metadata = {
  title: "Cetak Dokumen",
  robots: { index: false, follow: false },
};
export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KINDS = new Set<DocumentKind>(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]);
const SECTION_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * M9.4 — Halaman khusus cetak browser (`window.print()`).
 * Berada di luar layout `(admin)` sehingga bebas dari sidebar, navbar, dan elemen admin lain.
 * Dilindungi autentikasi admin server-side (`requireAdminPage`), header `no-store`, dan
 * stylesheet eksternal same-origin (`/cetak/dokumen/style.css`, lolos CSP `style-src 'self'`
 * baik pada navigasi klien maupun pemuatan langsung).
 */
export default async function BrowserPrintPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { csrfToken } = await requireAdminPage();
  const sp = await searchParams;
  const s = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string) : "");

  const source = s("sumber") === "arsip" ? "archive" : "live";
  const activityId = UUID_RE.test(s("kegiatan")) ? s("kegiatan") : "";
  const versionId = UUID_RE.test(s("versi")) ? s("versi") : null;
  const rawKind = s("jenis") as DocumentKind;
  const kind: DocumentKind | null = KINDS.has(rawKind) ? rawKind : null;
  const orientation: Orientation = s("orientasi") === "landscape" ? "landscape" : "portrait";
  const rawSection = s("bagian");
  const initialSection = rawSection === "all" || SECTION_RE.test(rawSection) ? rawSection : null;
  const rawBack = s("kembali");
  const backHref = rawBack && /^\/(dokumen|kegiatan)(\/[\w-]+)?(\?[\w=&%.\-+]*)?$/.test(rawBack) ? rawBack : activityId ? `/kegiatan/${activityId}?tab=dokumen` : "/dokumen";

  const engine = pdfEngine();
  const templateVersion =
    source === "archive" && activityId && versionId
      ? await resolveArchiveTemplateVersion(activityId, versionId)
      : CURRENT_PRINT_TEMPLATE_VERSION;

  return (
    <>
      {/* Tanpa `precedence` agar React tidak menahan stylesheet cetak di <head> setelah route dibongkar. */}
      <link
        rel="stylesheet"
        href={`/cetak/dokumen/style.css?orientasi=${orientation}&template=${encodeURIComponent(templateVersion)}`}
        data-print-stylesheet="1"
      />
      <BrowserPrintClient
        csrfToken={csrfToken}
        engine={engine}
        source={source}
        activityId={activityId}
        versionId={versionId}
        kind={kind}
        orientation={orientation}
        initialSection={initialSection}
        backHref={backHref}
      />
    </>
  );
}
