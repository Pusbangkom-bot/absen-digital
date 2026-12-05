import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { routeId } from "@/modules/master-data/interface/http";
import { activityMonitoring } from "@/modules/monitoring";
import { activityQuery } from "@/modules/monitoring/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** Monitoring per kegiatan (per sesi / matriks). Tanpa NIP, tanpa TTD. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const q = activityQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!q.success) throw new AppError("VALIDATION_FAILED");
    const p = q.data;
    return NextResponse.json(
      await activityMonitoring(id, { formType: p.form ?? null, sessionId: p.sesi ?? null, view: p.mode ?? "session", filter: p.filter ?? "ALL", q: p.q ?? null, page: p.hal ?? 1, pageSize: p.per ?? 25, colPage: p.kol ?? 1, ...(p.ks ? { colSize: p.ks } : {}) }),
    );
  })(req);
}
