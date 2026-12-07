import { NextResponse } from "next/server";
import { z } from "zod";
import { attendanceOverview, listReceipts } from "@/modules/attendance";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { routeId } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const receiptQuery = z.object({ session: z.string().uuid(), form: z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"]), page: z.coerce.number().int().min(1).max(10_000).optional() });

/**
 * Admin READ-ONLY (M4 §13): jumlah catatan per sesi, atau daftar bukti penerimaan satu sesi × daftar hadir.
 * Tanpa byte tanda tangan, tanpa NIP, tanpa aksi koreksi (M7).
 */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const sp = new URL(req.url).searchParams;
    if (!sp.has("session")) return NextResponse.json(await attendanceOverview(id));
    const q = receiptQuery.safeParse(Object.fromEntries(sp));
    if (!q.success) throw new AppError("VALIDATION_FAILED");
    return NextResponse.json(await listReceipts(id, q.data.session, q.data.form, q.data.page ?? 1));
  })(req);
}
