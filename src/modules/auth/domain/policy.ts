/**
 * Kebijakan autentikasi administrator (domain murni, tanpa I/O).
 * DEC-054/055 (satu akun bersama), DEC-071 (setup lewat skrip lokal), DEC-072 (12 jam / idle 30 menit).
 */

/** Idle timeout 30 menit (DEC-072). */
export const SESSION_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
/** Masa sesi maksimal 12 jam (DEC-072). */
export const SESSION_ABSOLUTE_MS = 12 * 60 * 60 * 1000;
/** Pembaruan last_seen dibatasi agar tidak menulis DB di setiap request. */
export const SESSION_TOUCH_THROTTLE_MS = 30 * 1000;

/** Rate limit login (docs/08 §5): 5 gagal / 15 menit → blok 15 menit. */
export const LOGIN_RATE_LIMIT = {
  maxFailures: 5,
  windowMs: 15 * 60 * 1000,
  blockMs: 15 * 60 * 1000,
} as const;
/** Batas kasar per IP (semua username) untuk mencegah penyemprotan username. */
export const LOGIN_IP_RATE_LIMIT = {
  maxFailures: 20,
  windowMs: 15 * 60 * 1000,
  blockMs: 15 * 60 * 1000,
} as const;

/** Batas global per username (lintas IP) — ambang lebih tinggi untuk membatasi risiko penguncian. */
export const LOGIN_USERNAME_RATE_LIMIT = {
  maxFailures: 30,
  windowMs: 15 * 60 * 1000,
  blockMs: 15 * 60 * 1000,
} as const;

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 64;
/** Default lokal M1; usulan dokumen ≥16 karakter (passphrase) menunggu keputusan PO. */
export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

export type SessionTimes = {
  createdAt: Date;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  lastSeenAt: Date;
};

export type SessionState = "ACTIVE" | "REVOKED" | "IDLE_EXPIRED" | "ABSOLUTE_EXPIRED";

export function initialSessionExpiry(now: Date): { idleExpiresAt: Date; absoluteExpiresAt: Date } {
  const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  const idleExpiresAt = new Date(Math.min(now.getTime() + SESSION_IDLE_TIMEOUT_MS, absoluteExpiresAt.getTime()));
  return { idleExpiresAt, absoluteExpiresAt };
}

export function evaluateSession(s: SessionTimes, now: Date): SessionState {
  if (s.revokedAt) return "REVOKED";
  if (now.getTime() >= s.absoluteExpiresAt.getTime()) return "ABSOLUTE_EXPIRED";
  if (now.getTime() >= s.idleExpiresAt.getTime()) return "IDLE_EXPIRED";
  return "ACTIVE";
}

/** Perpanjangan idle hanya dari aktivitas pengguna; tidak pernah melewati batas absolut. */
export function touchedIdleExpiry(now: Date, absoluteExpiresAt: Date): Date {
  return new Date(Math.min(now.getTime() + SESSION_IDLE_TIMEOUT_MS, absoluteExpiresAt.getTime()));
}

export function shouldPersistTouch(lastSeenAt: Date, now: Date): boolean {
  return now.getTime() - lastSeenAt.getTime() >= SESSION_TOUCH_THROTTLE_MS;
}

export function normalizeUsername(raw: string): string {
  return raw.normalize("NFKC").trim().toLowerCase();
}

export type CredentialProblem =
  | "USERNAME_LENGTH"
  | "USERNAME_CHARS"
  | "PASSWORD_LENGTH"
  | "PASSWORD_EQUALS_USERNAME"
  | "PASSWORD_TRIVIAL";

export function validateUsername(raw: string): CredentialProblem | null {
  const u = normalizeUsername(raw);
  if (u.length < USERNAME_MIN || u.length > USERNAME_MAX) return "USERNAME_LENGTH";
  if (!/^[a-z0-9._-]+$/.test(u)) return "USERNAME_CHARS";
  return null;
}

export function validateNewPassword(password: string, username: string): CredentialProblem | null {
  const len = [...password].length;
  if (len < PASSWORD_MIN || len > PASSWORD_MAX) return "PASSWORD_LENGTH";
  if (password.toLowerCase().includes(normalizeUsername(username))) return "PASSWORD_EQUALS_USERNAME";
  if (new Set(password).size < 5) return "PASSWORD_TRIVIAL";
  return null;
}

export const CREDENTIAL_PROBLEM_MESSAGE: Record<CredentialProblem, string> = {
  USERNAME_LENGTH: `Username harus ${USERNAME_MIN}–${USERNAME_MAX} karakter.`,
  USERNAME_CHARS: "Username hanya boleh huruf kecil, angka, titik, garis bawah, atau tanda hubung.",
  PASSWORD_LENGTH: `Password harus ${PASSWORD_MIN}–${PASSWORD_MAX} karakter (disarankan passphrase ≥ 16 karakter).`,
  PASSWORD_EQUALS_USERNAME: "Password tidak boleh memuat username.",
  PASSWORD_TRIVIAL: "Password terlalu sederhana (minimal 5 karakter berbeda).",
};
