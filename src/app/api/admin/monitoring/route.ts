import { NextResponse } from "next/server";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { monitoringCenter } from "@/modules/monitoring";
import { centerQuery } from "@/modules/monitoring/interface/http";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

/** Monitoring Center (read-only, no-store). Polling memakai header background → tidak memperpanjang idle admin. */
export const GET = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: false });
  const q = centerQuery.safeParse(Object.fromEntries(new URL(req.url).searchParams));
  if (!q.success) throw new AppError("VALIDATION_FAILED");
  const p = q.data;
  return NextResponse.json(await monitoringCenter({ q: p.q ?? null, category: p.kategori ?? null, organizerId: p.penyelenggara ?? null, status: p.status ?? null, from: p.dari ?? null, to: p.sampai ?? null, page: p.hal ?? 1 }));
});
