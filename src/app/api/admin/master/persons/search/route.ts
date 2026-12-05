import { NextResponse } from "next/server";
import { z } from "zod";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { listPersons } from "@/modules/master-data";
import { kindParam, parseJson, positionLevel } from "@/modules/master-data/interface/http";

export const dynamic = "force-dynamic";

/**
 * Pencarian via BODY (bukan URL) — dipakai bila kata kunci berisi deret angka (mis. NIP),
 * agar NIP lengkap tidak tercatat di URL, riwayat peramban, atau log akses (prompt M2 §17).
 */
export const POST = apiHandler(async (req) => {
  await requireAdminApi(req, { mutation: true });
  const b = await parseJson(
    req,
    z.object({
      kind: kindParam,
      q: z.string().max(100),
      status: z.enum(["ACTIVE", "INACTIVE"]).nullable().optional(),
      level: positionLevel.nullable().optional(),
      rank: z.string().max(20).regex(/^(NONE|PNS|PPPK)(:[IVX]+(\/[a-e])?)?$/).nullable().optional(),
      unit: z.string().uuid().nullable().optional(),
      sort: z.enum(["admin", "name"]).optional(),
      page: z.number().int().min(1).max(100_000).optional(),
      pageSize: z.number().int().optional(),
    }),
  );
  return NextResponse.json(
    await listPersons({
      kind: b.kind,
      q: b.q,
      status: b.status ?? null,
      level: b.level ?? null,
      rank: b.rank ?? null,
      workUnitId: b.unit ?? null,
      sort: b.sort ?? "admin",
      page: b.page ?? 1,
      ...(b.pageSize ? { pageSize: b.pageSize } : {}),
    }),
  );
});
