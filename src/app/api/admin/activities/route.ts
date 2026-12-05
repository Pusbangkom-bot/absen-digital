import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { createDraft, listActivities } from "@/modules/activities";
import { createSchema, listQuery } from "@/modules/activities/interface/http";
import { actorOf, parseJson } from "@/modules/master-data/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

/** Daftar kegiatan (server-side filter & paginasi). Nama kegiatan bukan data pribadi. */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const parsed = listQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!parsed.success) throw new AppError("VALIDATION_FAILED");
  const q = parsed.data;
  return NextResponse.json(await listActivities({ q: q.q ?? null, category: q.kategori ?? null, status: q.status ?? null, organizerId: q.penyelenggara ?? null, from: q.dari ?? null, to: q.sampai ?? null, page: q.hal ?? 1 }));
});

/** Buat draf (idempoten per `createKey`; klik ganda tidak menggandakan). */
export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const body = await parseJson(req, createSchema);
  const res = await createDraft(body, actorOf(session, req));
  return NextResponse.json(res, { status: res.created ? 201 : 200 });
});
