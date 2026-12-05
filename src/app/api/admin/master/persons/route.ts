import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminApi, apiHandler } from "@/modules/auth/interface/server";
import { createPerson, listPersons } from "@/modules/master-data";
import { actorOf, kindParam, parseJson, personFormSchema, positionLevel } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

const listQuery = z.object({
  kind: kindParam,
  q: z.string().max(100).optional(),
  status: z.enum(["ACTIVE", "INACTIVE"]).optional(),
  level: positionLevel.optional(),
  rank: z.string().max(20).regex(/^(NONE|PNS|PPPK)(:[IVX]+(\/[a-e])?)?$/).optional(),
  unit: z.string().uuid().optional(),
  sort: z.enum(["admin", "name"]).optional(),
  page: z.coerce.number().int().min(1).max(100_000).optional(),
  pageSize: z.coerce.number().int().optional(),
});

/** Daftar berpaginasi server-side (tidak pernah memuat seluruh database ke browser). */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const parsed = listQuery.safeParse(params);
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  const q = parsed.data;
  const res = await listPersons({
    kind: q.kind,
    q: q.q ?? null,
    status: q.status ?? null,
    level: q.level ?? null,
    rank: q.rank ?? null,
    workUnitId: q.unit ?? null,
    sort: q.sort ?? "admin",
    page: q.page ?? 1,
    ...(q.pageSize ? { pageSize: q.pageSize } : {}),
  });
  return NextResponse.json(res);
});

export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const body = await parseJson(req, personFormSchema.extend({ kind: kindParam }));
  const { kind, ...input } = body;
  const person = await createPerson(kind, input, actorOf(session, req));
  return NextResponse.json({ person }, { status: 201 });
});
