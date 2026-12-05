import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { holdStatus, setHold } from "@/modules/governance";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };
const body = z.object({ place: z.boolean(), reason: z.string().max(600) }).strict();

/** M7: penahanan pemusnahan per kegiatan (peristiwa append-only). */
export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    return NextResponse.json(await holdStatus(routeId((await ctx.params).id)));
  })(req);
}

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const b = await parseJson(req, body);
    return NextResponse.json(await setHold(id, b.place, b.reason, actorOf(session, req)));
  })(req);
}
