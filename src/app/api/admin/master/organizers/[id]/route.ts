import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { deleteOrganizer, updateOrganizer } from "@/modules/master-data";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    version: z.number().int().min(1),
    name: z.string().max(400),
    shortName: z.string().max(60).nullable(),
    sortOrder: z.number().int(),
  }),
  z.object({ action: z.literal("activate"), version: z.number().int().min(1) }),
  z.object({ action: z.literal("deactivate"), version: z.number().int().min(1) }),
  z.object({ action: z.literal("delete"), version: z.number().int().min(1), confirm: z.literal(true) }),
]);

export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, schema);
    const actor = actorOf(session, req);
    if (body.action === "delete") await deleteOrganizer(id, body.version, actor);
    else if (body.action === "update") await updateOrganizer(id, body.version, { name: body.name, shortName: body.shortName, sortOrder: body.sortOrder }, actor);
    else await updateOrganizer(id, body.version, { isActive: body.action === "activate" }, actor);
    return NextResponse.json({ ok: true });
  })(req);
}
