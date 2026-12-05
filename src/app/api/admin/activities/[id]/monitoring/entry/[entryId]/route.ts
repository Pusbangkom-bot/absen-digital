import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { actorOf, routeId } from "@/modules/master-data/interface/http";
import { entryDetail } from "@/modules/monitoring";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; entryId: string }> };

/** Detail identitas admin ON DEMAND (NIP lengkap untuk satu entri). Akses diaudit tanpa NIP. */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: false });
    const p = await ctx.params;
    return NextResponse.json(await entryDetail(routeId(p.id), routeId(p.entryId), actorOf(session, req)));
  })(req);
}
