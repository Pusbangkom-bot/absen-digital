import { NextResponse } from "next/server";
import { z } from "zod";
import { voidAttendanceRecord } from "@/modules/attendance";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const body = z
  .object({ recordId: z.string().uuid(), reasonCode: z.enum(["SALAH_NAMA", "SALAH_SESI", "UJI_COBA", "LAINNYA"]), reasonText: z.string().max(400).nullable().optional() })
  .strict();

/** M6.1 §7.1 — Hapus Tanda Tangan: pembatalan terkontrol SATU catatan (admin, CSRF, same-origin, no-store). */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const b = await parseJson(req, body);
    return NextResponse.json(await voidAttendanceRecord(id, { recordId: b.recordId, reasonCode: b.reasonCode, reasonText: b.reasonText ?? null }, actorOf(session, req)));
  })(req);
}
