import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { createWorkUnit, listWorkUnits, searchWorkUnitOptions } from "@/modules/master-data";
import { actorOf, parseJson } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

const query = z.object({
  q: z.string().max(100).optional(),
  mode: z.enum(["options", "list"]).optional(),
  include: z.string().uuid().optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
});

/** mode=options: dropdown searchable (unit aktif, maks 30). mode=list: pengelolaan di Pengaturan. */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const parsed = query.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  const q = parsed.data;
  if (q.mode === "list") return NextResponse.json({ units: await listWorkUnits({ q: q.q ?? null, status: q.status ?? null }) });
  return NextResponse.json({ options: await searchWorkUnitOptions(q.q ?? null, q.include ?? null) });
});

export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const body = await parseJson(req, z.object({ name: z.string().max(600) }));
  return NextResponse.json({ unit: await createWorkUnit(body.name, actorOf(session, req)) }, { status: 201 });
});
