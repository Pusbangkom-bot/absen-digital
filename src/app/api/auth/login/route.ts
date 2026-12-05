import { NextResponse } from "next/server";
import { z } from "zod";
import { login } from "@/modules/auth";
import { apiHandler, requestMeta, sessionCookieName, sessionCookieOptions } from "@/modules/auth/interface/server";
import { serverEnv } from "@/shared/config/env";
import { AppError } from "@/shared/errors";
import { isSameOrigin } from "@/shared/security/request-context";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 4096;

const LoginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(256),
});

export const POST = apiHandler(async (req) => {
  if (!isSameOrigin(req.headers.get("origin"), req.headers.get("sec-fetch-site"), serverEnv().appOrigin)) {
    throw new AppError("FORBIDDEN_ORIGIN");
  }
  const raw = await req.text();
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) throw new AppError("VALIDATION_FAILED");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new AppError("VALIDATION_FAILED");
  }
  const parsed = LoginSchema.safeParse(json);
  if (!parsed.success) throw new AppError("VALIDATION_FAILED", { message: "Username dan password wajib diisi." });

  const result = await login(parsed.data, requestMeta(req));
  const res = NextResponse.json({ ok: true }, { status: 200 });
  res.cookies.set(sessionCookieName(), result.token, sessionCookieOptions());
  return res;
});
