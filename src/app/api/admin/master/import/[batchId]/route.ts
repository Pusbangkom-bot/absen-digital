import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { abandonImport, commitImportIdempotent, confirmNewUnits, getImportPreview, resolveIdenticalMatches, resolveImportRow } from "@/modules/master-data";
import { actorOf, parseJson, routeId } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ batchId: string }> };

const OUTCOMES = ["NEW", "CHANGED", "SAME", "DUPLICATE_IN_FILE", "CONFLICT", "POSSIBLE_DUPLICATE", "ERROR", "PROBLEMS"] as const;

export function GET(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    await requireAdminApi(req, { mutation: false });
    const id = routeId((await ctx.params).batchId);
    const parsed = z
      .object({ outcome: z.enum(OUTCOMES).optional(), page: z.coerce.number().int().min(1).max(10_000).optional() })
      .safeParse(Object.fromEntries(new URL(req.url).searchParams));
    if (!parsed.success) throw new AppError("VALIDATION_FAILED");
    return NextResponse.json(await getImportPreview(id, { outcome: parsed.data.outcome ?? null, page: parsed.data.page ?? 1 }));
  })(req);
}

const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("resolve"), rowNumber: z.number().int().min(1), resolution: z.enum(["MATCH_EXISTING", "CREATE_NEW"]).nullable(), personId: z.string().uuid().nullable().optional() }),
  z.object({ action: z.literal("resolveIdentical") }),
  z.object({ action: z.literal("confirmUnits"), confirmed: z.boolean() }),
  z.object({ action: z.literal("commit") }),
  z.object({ action: z.literal("abandon") }),
]);

export function POST(req: Request, ctx: Ctx) {
  return apiHandler(async () => {
    const { session } = await requireAdminApi(req, { mutation: true });
    const id = routeId((await ctx.params).batchId);
    const body = await parseJson(req, schema);
    const actor = actorOf(session, req);
    switch (body.action) {
      case "resolve":
        await resolveImportRow(id, body.rowNumber, body.resolution, body.personId ?? null, actor);
        return NextResponse.json({ ok: true });
      case "resolveIdentical":
        return NextResponse.json({ matched: await resolveIdenticalMatches(id, actor) });
      case "confirmUnits":
        await confirmNewUnits(id, body.confirmed, actor);
        return NextResponse.json({ ok: true });
      case "commit": {
        const { summary, replayed } = await commitImportIdempotent(id, actor);
        return NextResponse.json(replayed ? { summary, replayed: true } : { summary });
      }
      case "abandon":
        await abandonImport(id, actor);
        return NextResponse.json({ ok: true });
    }
  })(req);
}
