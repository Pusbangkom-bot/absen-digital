import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { loadPrintMeta, loadPrintSections, loadPrintSignatureBatch, PRINT_SIGNATURE_BATCH_MAX } from "@/modules/documents";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
type Ctx = { params: Promise<{ id: string }> };

const KIND = z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]);
const ORIENTATION = z.enum(["portrait", "landscape"]);
const SOURCE = z.enum(["live", "archive"]);
const SECTION_KEY_RE = /^[A-Za-z0-9_-]{1,64}$/;

const getQuery = z.object({
  mode: z.enum(["meta", "sections"]).default("meta"),
  source: SOURCE.default("live"),
  versionId: z.string().uuid().optional(),
  kind: KIND,
  orientation: ORIENTATION.default("portrait"),
  sections: z.string().max(2400).optional(),
});

const signatureBatchBody = z
  .object({
    source: SOURCE,
    versionId: z.string().uuid().optional(),
    kind: KIND,
    recordIds: z.array(z.string().uuid()).min(1).max(PRINT_SIGNATURE_BATCH_MAX),
  })
  .strict();

const PRIVATE_HEADERS = {
  "Cache-Control": "no-store, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

/**
 * M9.4 — Metadata & bagian dokumen cetak (admin saja, no-store, tanpa byte PNG tanda tangan).
 */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const parsed = getQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) throw new AppError("VALIDATION_FAILED");
    const q = parsed.data;
    if (q.source === "archive" && !q.versionId) throw new AppError("VALIDATION_FAILED", { message: "Versi arsip wajib disertakan." });

    if (q.mode === "sections") {
      const keys = q.sections
        ? q.sections
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        : null;
      if (keys && (keys.length > 30 || keys.some((k) => !SECTION_KEY_RE.test(k)))) {
        throw new AppError("VALIDATION_FAILED", { message: "Daftar bagian cetak tidak valid." });
      }
      const data = await loadPrintSections({
        activityId: id,
        source: q.source,
        versionId: q.versionId ?? null,
        kind: q.kind,
        orientation: q.orientation,
        sectionKeys: keys,
      });
      return NextResponse.json(data, { headers: PRIVATE_HEADERS });
    }

    const meta = await loadPrintMeta(
      { activityId: id, source: q.source, versionId: q.versionId ?? null, kind: q.kind, orientation: q.orientation },
      actorOf(session, req),
    );
    return NextResponse.json(meta, { headers: PRIVATE_HEADERS });
  })(req);
}

/**
 * M9.4 — Batch tanda tangan terverifikasi untuk halaman cetak admin (POST + CSRF + same-origin + no-store).
 * Tidak ada endpoint publik tanda tangan; semua ID diverifikasi lingkup kegiatan & snapshot arsip.
 */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, signatureBatchBody);
    if (body.source === "archive" && !body.versionId) throw new AppError("VALIDATION_FAILED", { message: "Versi arsip wajib disertakan." });
    const data = await loadPrintSignatureBatch({
      activityId: id,
      source: body.source,
      versionId: body.versionId ?? null,
      kind: body.kind,
      recordIds: body.recordIds,
    });
    return NextResponse.json(data, { headers: PRIVATE_HEADERS });
  })(req);
}
