import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { addFromMaster, addManual, addUnit, listRoster, previewUnitAdd, promoteToMaster, refreshFromMaster, refreshPreview, removeEntry, rosterMembership } from "@/modules/activities";
import { rosterAction } from "@/modules/activities/interface/http";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Roster daftar hadir. Semua lewat POST (termasuk daftar/pencarian) agar NIP tidak pernah masuk URL,
 * riwayat peramban, atau log akses (pola M2). Mutasi & baca sama-sama mewajibkan CSRF.
 */
export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).id);
    const body = await parseJson(req, rosterAction);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "list":
        return NextResponse.json(await listRoster(id, { formType: body.formType, q: body.q ?? null, sort: body.sort ?? "admin", status: body.status ?? "ACTIVE", page: body.page ?? 1, ...(body.pageSize ? { pageSize: body.pageSize } : {}) }));
      case "membership":
        return NextResponse.json({ personIds: await rosterMembership(id, body.formType, body.personIds) });
      case "add-master":
        return NextResponse.json(await addFromMaster(id, body.formType, body.personIds, actor));
      case "unit-preview":
        return NextResponse.json(await previewUnitAdd(id, body.formType, body.workUnitId, body.page ?? 1));
      case "add-unit":
        return NextResponse.json(await addUnit(id, body.formType, body.workUnitId, body.expectedNetNew, actor));
      case "add-manual": {
        const { action: _a, formType, ...input } = body;
        void _a;
        return NextResponse.json(await addManual(id, formType, input, actor), { status: 201 });
      }
      case "remove":
        await removeEntry(id, body.entryId, body.version, body.reason ?? null, actor);
        return NextResponse.json({ ok: true });
      case "refresh-preview":
        return NextResponse.json(await refreshPreview(id, body.entryId));
      case "refresh":
        await refreshFromMaster(id, body.entryId, body.version, body.reason, actor);
        return NextResponse.json({ ok: true });
      case "promote":
        return NextResponse.json(await promoteToMaster(id, body.entryId, body.version, body.confirmPossibleDuplicate ?? false, actor));
    }
  })(req);
}
