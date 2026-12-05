import { hash, verify } from "@node-rs/argon2";

/**
 * Hash password Argon2id (DEC-074). Default algoritma @node-rs/argon2 = Argon2id;
 * keluaran PHC string `$argon2id$v=19$m=...,t=...,p=...$salt$hash` (salt acak unik).
 * Parameter ≥ rekomendasi OWASP (m=19 MiB, t=2, p=1).
 */
const PARAMS = { memoryCost: 65536, timeCost: 3, parallelism: 1, outputLen: 32 } as const;

export async function hashPassword(password: string): Promise<string> {
  const out = await hash(password, PARAMS);
  if (!out.startsWith("$argon2id$")) throw new Error("Hash bukan Argon2id.");
  return out;
}

export async function verifyPassword(phc: string, password: string): Promise<boolean> {
  try {
    return await verify(phc, password);
  } catch {
    return false;
  }
}

/**
 * Hash tiruan untuk menyamakan waktu respons saat username tidak dikenal
 * (mencegah enumerasi username berbasis waktu). Dibuat sekali per proses.
 */
let dummyHash: Promise<string> | null = null;
export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword(`dummy-${Math.random()}-${Date.now()}`);
  return dummyHash;
}
