import { NextResponse } from "next/server";
import { extendSession } from "@/modules/auth";
import { apiHandler, requireAdminApi } from "@/modules/auth/interface/server";
import { AppError } from "@/shared/errors";

export const dynamic = "force-dynamic";

/**
 * GET: status sesi. Bila dipanggil dengan header `x-absen-background: 1` (pemantau idle),
 * tidak memperpanjang idle timeout.
 */
export const GET = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: false });
  return NextResponse.json({
    idleExpiresAt: session.idleExpiresAt.toISOString(),
    absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
  });
});

/** POST: perpanjang idle atas tindakan eksplisit pengguna ("Tetap masuk"). */
export const POST = apiHandler(async (req) => {
  const { token } = await requireAdminApi(req, { mutation: true });
  const s = await extendSession(token);
  if (!s) throw new AppError("UNAUTHENTICATED");
  return NextResponse.json({
    idleExpiresAt: s.idleExpiresAt.toISOString(),
    absoluteExpiresAt: s.absoluteExpiresAt.toISOString(),
  });
});
