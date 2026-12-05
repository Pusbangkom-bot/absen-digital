import { NextResponse } from "next/server";
import { revokeAllSessions } from "@/modules/auth";
import { apiHandler, requestMeta, requireAdminApi, sessionCookieName, sessionCookieOptions } from "@/modules/auth/interface/server";

export const dynamic = "force-dynamic";

/** "Keluarkan semua perangkat": mencabut seluruh sesi akun, termasuk sesi ini. */
export const POST = apiHandler(async (req) => {
  const { session } = await requireAdminApi(req, { mutation: true });
  const revoked = await revokeAllSessions(session.accountId, session.sessionId, "LOGOUT_ALL", requestMeta(req));
  const res = NextResponse.json({ ok: true, revoked });
  res.cookies.set(sessionCookieName(), "", { ...sessionCookieOptions(), maxAge: 0 });
  return res;
});
