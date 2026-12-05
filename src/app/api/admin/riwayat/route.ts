import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { activityLog, cleanupActivityLog, CLEANUP_MAX_SELECTED, previewActivityLogCleanup, type ActivityLogFilter, type CleanupTarget, type LogGroup, type LogOutcome } from "@/modules/governance";
import { actorOf, parseJson } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";
import { consumeRate, rateLimitKey } from "@/shared/security/rate-limit";

export const dynamic = "force-dynamic";
const GROUPS = ["FINALISASI", "ARSIP", "BUKA_KEMBALI", "KOREKSI", "UJI_COBA", "HAPUS", "LAINNYA_ID", "RETENSI", "KEGIATAN", "AKSES"] as const;
const OUTCOMES = ["BERHASIL", "GAGAL", "DIBATALKAN"] as const;

/** M7: Riwayat Aktivitas (audit teredaksi, berhalaman, tanpa ekspor). `lengkap=1` = penelusuran audit lengkap (hanya baca). */
export function GET(req: Request) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const p = new URL(req.url).searchParams;
    const g = p.get("aksi");
    const o = p.get("hasil");
    return NextResponse.json(
      await activityLog({
        from: p.get("dari"),
        to: p.get("sampai"),
        group: g && (GROUPS as readonly string[]).includes(g) ? (g as LogGroup) : null,
        activityId: p.get("kegiatan"),
        outcome: o && (OUTCOMES as readonly string[]).includes(o) ? (o as LogOutcome) : null,
        page: Number(p.get("hal")) || 1,
        trace: p.get("lengkap") === "1",
      }),
    );
  })(req);
}

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const filter = z
  .object({
    dari: day.optional(),
    sampai: day.optional(),
    aksi: z.enum(GROUPS).optional(),
    hasil: z.enum(OUTCOMES).optional(),
    kegiatan: z.uuid().optional(),
  })
  .strict();
const target = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("SELECTED"), ids: z.array(z.string().regex(/^[1-9][0-9]{0,18}$/)).min(1).max(CLEANUP_MAX_SELECTED) }).strict(),
  z.object({ scope: z.literal("FILTER"), filter }).strict(),
  z.object({ scope: z.literal("ALL") }).strict(),
]);
const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview"), target }).strict(),
  z
    .object({
      action: z.literal("cleanup"),
      requestKey: z.uuid(),
      reason: z.string().max(2000),
      target,
      cutoffId: z.string().regex(/^[1-9][0-9]{0,18}$/).nullable(),
      expected: z.number().int().min(0).max(100_000_000),
    })
    .strict(),
]);

function toTarget(t: z.infer<typeof target>): CleanupTarget {
  if (t.scope === "SELECTED") return { scope: "SELECTED", ids: t.ids };
  if (t.scope === "ALL") return { scope: "ALL" };
  const f: ActivityLogFilter = { from: t.filter.dari ?? null, to: t.filter.sampai ?? null, group: (t.filter.aksi ?? null) as LogGroup | null, outcome: (t.filter.hasil ?? null) as LogOutcome | null, activityId: t.filter.kegiatan ?? null };
  return { scope: "FILTER", filter: f };
}

/** Kuota pembersihan per sesi admin (mencegah otomasi berlebihan; pratinjau tidak dibatasi ketat). */
const CLEANUP_RATE = { limit: 20, windowMs: 10 * 60_000 };

/**
 * M8 Closeout — Hapus Terpilih / Hapus Semua Riwayat Aktivitas (penghapusan LOGIS dari tampilan).
 * Sesi admin + CSRF + Origin (requireAdminApi mutation), skema ketat, idempoten per requestKey.
 * Catatan audit asli tidak diubah; peristiwa terlindungi tidak dapat disembunyikan.
 */
export function POST(req: Request) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const b = await parseJson(req, body);
    if (b.action === "preview") return NextResponse.json(await previewActivityLogCleanup(toTarget(b.target)));
    const r = await consumeRate(rateLimitKey("activity-log-cleanup", session.sessionId), new Date(), CLEANUP_RATE);
    if (!r.allowed) throw new AppError("RATE_LIMITED", { message: "Terlalu banyak permintaan. Silakan tunggu sebentar lalu coba lagi.", retryAfterSeconds: r.retryAfterSeconds });
    return NextResponse.json(await cleanupActivityLog({ requestKey: b.requestKey, reason: b.reason, target: toTarget(b.target), cutoffId: b.cutoffId, expected: b.expected }, actorOf(session, req)));
  })(req);
}
