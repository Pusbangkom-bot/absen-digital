import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { createOrganizer, listOrganizers } from "@/modules/master-data";
import { actorOf, parseJson } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const parsed = z.object({ q: z.string().max(100).optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() }).safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  return NextResponse.json({ organizers: await listOrganizers({ q: parsed.data.q ?? null, status: parsed.data.status ?? null }) });
});

export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const body = await parseJson(req, z.object({ name: z.string().max(400), shortName: z.string().max(60).nullable().optional(), sortOrder: z.number().int().nullable().optional() }));
  await createOrganizer(body, actorOf(session, req));
  return NextResponse.json({ ok: true }, { status: 201 });
});
