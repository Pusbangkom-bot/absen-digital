import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { deletePerson, getPerson, personUsage, setPersonStatus, updatePerson } from "@/modules/master-data";
import { actorOf, parseJson, personFormSchema, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).id);
    const [person, usage] = await Promise.all([getPerson(id), personUsage(id)]);
    return NextResponse.json({ person, usage: { deletable: usage.deletable, referenceCount: usage.references.reduce((a, r) => a + r.count, 0) } });
  })(req);
}

const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("update"), version: z.number().int().min(1), data: personFormSchema }),
  z.object({ action: z.literal("activate"), version: z.number().int().min(1) }),
  z.object({ action: z.literal("deactivate"), version: z.number().int().min(1), reason: z.string().max(500).nullable().optional() }),
  z.object({ action: z.literal("delete"), version: z.number().int().min(1), confirm: z.literal(true) }),
]);

/**
 * Aksi per data: ubah, aktifkan, nonaktifkan, hapus permanen (hanya bila belum dirujuk — diperiksa
 * ulang di server dalam transaksi; tombol UI yang disembunyikan BUKAN pengaman).
 */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, actionSchema);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "update":
        return NextResponse.json({ person: await updatePerson(id, body.version, body.data, actor) });
      case "activate":
        return NextResponse.json({ person: await setPersonStatus(id, body.version, "ACTIVE", null, actor) });
      case "deactivate":
        return NextResponse.json({ person: await setPersonStatus(id, body.version, "INACTIVE", body.reason ?? null, actor) });
      case "delete":
        await deletePerson(id, body.version, actor);
        return NextResponse.json({ ok: true });
    }
  })(req);
}
