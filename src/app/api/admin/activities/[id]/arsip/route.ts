import { NextResponse } from "next/server";
import { archiveOverview } from "@/modules/archive";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

/** M7: versi arsip final kegiatan (metadata saja; tanpa byte). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    return NextResponse.json(await archiveOverview(id));
  })(req);
}
