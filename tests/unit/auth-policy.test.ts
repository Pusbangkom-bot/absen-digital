import { describe, expect, it } from "vitest";
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_TIMEOUT_MS,
  evaluateSession,
  initialSessionExpiry,
  normalizeUsername,
  shouldPersistTouch,
  touchedIdleExpiry,
  validateNewPassword,
  validateUsername,
} from "@/modules/auth/domain/policy";

const T0 = new Date("2026-12-01T01:00:00.000Z");
const min = (n: number) => n * 60_000;

describe("kebijakan sesi (DEC-072)", () => {
  it("idle 30 menit dan absolut 12 jam", () => {
    expect(SESSION_IDLE_TIMEOUT_MS).toBe(min(30));
    expect(SESSION_ABSOLUTE_MS).toBe(12 * 60 * 60_000);
    const e = initialSessionExpiry(T0);
    expect(e.idleExpiresAt.getTime() - T0.getTime()).toBe(min(30));
    expect(e.absoluteExpiresAt.getTime() - T0.getTime()).toBe(12 * 3600_000);
  });

  it("status sesi: aktif → idle kedaluwarsa → absolut kedaluwarsa → dicabut", () => {
    const { idleExpiresAt, absoluteExpiresAt } = initialSessionExpiry(T0);
    const s = { createdAt: T0, lastSeenAt: T0, idleExpiresAt, absoluteExpiresAt, revokedAt: null };
    expect(evaluateSession(s, new Date(T0.getTime() + min(29)))).toBe("ACTIVE");
    expect(evaluateSession(s, new Date(T0.getTime() + min(30)))).toBe("IDLE_EXPIRED");
    expect(evaluateSession({ ...s, idleExpiresAt: absoluteExpiresAt }, absoluteExpiresAt)).toBe("ABSOLUTE_EXPIRED");
    expect(evaluateSession({ ...s, revokedAt: T0 }, T0)).toBe("REVOKED");
  });

  it("perpanjangan idle tidak pernah melewati batas absolut 12 jam", () => {
    const { absoluteExpiresAt } = initialSessionExpiry(T0);
    const nearEnd = new Date(absoluteExpiresAt.getTime() - min(10));
    expect(touchedIdleExpiry(nearEnd, absoluteExpiresAt).getTime()).toBe(absoluteExpiresAt.getTime());
    const mid = new Date(T0.getTime() + min(60));
    expect(touchedIdleExpiry(mid, absoluteExpiresAt).getTime()).toBe(mid.getTime() + min(30));
  });

  it("touch dibatasi (throttle) 30 detik", () => {
    expect(shouldPersistTouch(T0, new Date(T0.getTime() + 10_000))).toBe(false);
    expect(shouldPersistTouch(T0, new Date(T0.getTime() + 30_000))).toBe(true);
  });
});

describe("validasi kredensial", () => {
  it("username dinormalisasi & divalidasi", () => {
    expect(normalizeUsername("  Admin.Pusbangkom ")).toBe("admin.pusbangkom");
    expect(validateUsername("ab")).toBe("USERNAME_LENGTH");
    expect(validateUsername("admin pusat")).toBe("USERNAME_CHARS");
    expect(validateUsername("admin_pusbangkom")).toBeNull();
  });

  it("password minimal 12 karakter, tidak memuat username, tidak trivial", () => {
    expect(validateNewPassword("pendek", "admin")).toBe("PASSWORD_LENGTH");
    expect(validateNewPassword("admin-rahasia-panjang", "admin")).toBe("PASSWORD_EQUALS_USERNAME");
    expect(validateNewPassword("aaaaaaaaaaaaaaaa", "operator")).toBe("PASSWORD_TRIVIAL");
    expect(validateNewPassword("kuda-laut-biru-melompat-7", "operator")).toBeNull();
  });
});
