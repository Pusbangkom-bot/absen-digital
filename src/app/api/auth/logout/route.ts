import { NextResponse } from "next/server";
import { logout } from "@/modules/auth";
import { apiHandler, requestMeta, requireAdminApi, sessionCookieName, sessionCookieOptions } from "@/modules/auth/interface/server";

export const dynamic = "force-dynamic";

/** Logout: mencabut sesi perangkat ini saja (perangkat lain tetap aktif). */
export const POST = apiHandler(async (req) => {
  const { token } = await requireAdminApi(req, { mutation: true });
  await logout(token, requestMeta(req));
  const res = NextResponse.json({ ok: true });
  res.cookies.set(sessionCookieName(), "", { ...sessionCookieOptions(), maxAge: 0 });
  return res;
});
