import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { abandonScheduleImport, commitScheduleImport, getScheduleImport } from "@/modules/activities";
import { importAction } from "@/modules/activities/interface/http";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; batchId: string }> };

export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const p = await ctx.params;
    return NextResponse.json(await getScheduleImport(routeId(p.id), routeId(p.batchId)));
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const p = await ctx.params;
    const id = routeId(p.id);
    const batchId = routeId(p.batchId);
    const body = await parseJson(req, importAction);
    if (body.action === "abandon") {
      await abandonScheduleImport(id, batchId, actorOf(session, req));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json(await commitScheduleImport(id, batchId, { acknowledgeWarnings: body.acknowledgeWarnings, reason: body.reason ?? null }, actorOf(session, req)));
  })(req);
}
