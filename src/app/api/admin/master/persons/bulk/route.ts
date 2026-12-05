import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { BULK_LIMITS, bulkAbandon, bulkCommit, bulkPreviewFilter, bulkPreviewIds, bulkReselectDeletable } from "@/modules/master-data";
import { actorOf, parseJson, positionLevel } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

const filter = z.object({
  q: z.string().max(100).nullable().optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).nullable().optional(),
  level: positionLevel.nullable().optional(),
  rank: z.string().max(20).regex(/^(NONE|PNS|PPPK)(:[IVX]+(\/[a-e])?)?$/).nullable().optional(),
  unit: z.string().uuid().nullable().optional(),
});

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("preview-ids"), ids: z.array(z.string().uuid()).min(1).max(BULK_LIMITS.maxIds) }),
  z.object({ action: z.literal("preview-filter"), filter }),
  z.object({ action: z.literal("reselect"), batchId: z.string().uuid() }),
  z.object({ action: z.literal("abandon"), batchId: z.string().uuid() }),
  z.object({ action: z.literal("commit"), batchId: z.string().uuid(), expectedCount: z.number().int().min(1), confirmText: z.string().max(40).nullable().optional() }),
]);

/**
 * Hapus massal Database Pegawai (internal saja, M4 §12). Kata kunci filter dikirim via BODY (bisa berisi NIP).
 * Mutasi: sesi admin + Origin + CSRF. Tidak ada endpoint "hapus semua".
 */
export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const actor = actorOf(session, req);
  const b = await parseJson(req, body);
  switch (b.action) {
    case "preview-ids":
      return NextResponse.json(await bulkPreviewIds(b.ids, actor));
    case "preview-filter":
      return NextResponse.json(await bulkPreviewFilter(b.filter, actor));
    case "reselect":
      return NextResponse.json(await bulkReselectDeletable(b.batchId, actor));
    case "abandon":
      await bulkAbandon(b.batchId, actor);
      return NextResponse.json({ ok: true });
    case "commit":
      return NextResponse.json(await bulkCommit(b.batchId, b.expectedCount, b.confirmText ?? null, actor));
  }
});
