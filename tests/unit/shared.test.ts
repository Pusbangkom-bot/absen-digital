import { describe, expect, it } from "vitest";
import { AppError, toEnvelope } from "@/shared/errors";
import { redact } from "@/shared/logging/logger";
import { hmacBase64Url, safeEqual } from "@/shared/security/crypto";
import { ipPrefix, isSameOrigin, userAgentSummary } from "@/shared/security/request-context";
import { hariTanggalIndonesia, jamWib, rentangWaktu, tanggalIndonesia } from "@/shared/time";

describe("logger — redaksi allowlist (docs/08 §9)", () => {
  it("membuang password, token, cookie, NIP, TTD", () => {
    const out = redact({
      requestId: "r1",
      route: "/api/auth/login",
      password: "rahasia",
      token: "abc",
      cookie: "ad_sess=x",
      nip: "197001012099011001",
      signature: "data:image/png;base64,AAA",
      status: 401,
    });
    expect(out).toEqual({ requestId: "r1", route: "/api/auth/login", status: 401 });
  });
});

describe("envelope galat", () => {
  it("galat tak terduga → 500 INTERNAL tanpa detail internal", () => {
    const e = toEnvelope(new Error("relation \"admin_account\" does not exist at ..."), "req-1");
    expect(e.status).toBe(500);
    expect(e.body.error.code).toBe("INTERNAL");
    expect(JSON.stringify(e.body)).not.toContain("admin_account");
  });
  it("rate limit membawa Retry-After", () => {
    const e = toEnvelope(new AppError("RATE_LIMITED", { retryAfterSeconds: 900 }));
    expect(e.status).toBe(429);
    expect(e.retryAfterSeconds).toBe(900);
  });
});

describe("konteks permintaan & CSRF", () => {
  it("prefiks IP diminimalkan", () => {
    expect(ipPrefix("203.0.113.77")).toBe("203.0.113.0/24");
    expect(ipPrefix("2001:db8:abcd:12::1")).toBe("2001:db8:abcd::/48");
    expect(ipPrefix(null)).toBeNull();
  });
  it("ringkasan user agent", () => {
    expect(userAgentSummary("Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/140 Safari/537")).toBe("Chrome / Windows");
  });
  it("Origin harus sama persis", () => {
    const app = "http://localhost:3100";
    expect(isSameOrigin(app, "same-origin", app)).toBe(true);
    expect(isSameOrigin("http://evil.test", "cross-site", app)).toBe(false);
    expect(isSameOrigin(null, null, app)).toBe(false);
    expect(isSameOrigin(app, "same-site", app)).toBe(false);
  });
  it("perbandingan waktu-konstan & HMAC deterministik", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(hmacBase64Url("k", "m")).toBe(hmacBase64Url("k", "m"));
  });
});

describe("waktu WIB", () => {
  it("format tanggal Indonesia", () => {
    expect(tanggalIndonesia("2026-12-07")).toBe("7 Desember 2026");
    expect(hariTanggalIndonesia("2026-12-07")).toBe("Senin, 7 Desember 2026");
    expect(rentangWaktu("08:00", "10:15")).toBe("08:00 - 10:15");
    expect(() => tanggalIndonesia("2026-02-30")).toThrow();
  });
  it("batas tengah malam WIB (16:59/17:00 UTC)", () => {
    expect(jamWib(new Date("2026-12-07T16:59:00Z"))).toBe("23:59");
    expect(jamWib(new Date("2026-12-07T17:00:00Z"))).toBe("00:00");
  });
});
