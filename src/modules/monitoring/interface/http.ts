import "server-only";
import { z } from "zod";

/** Allowlist parameter query monitoring (M5 §13). */
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const centerQuery = z.object({
  q: z.string().max(100).optional(),
  kategori: z.string().max(40).regex(/^[A-Z_]+$/).optional(),
  penyelenggara: z.string().uuid().optional(),
  status: z.enum(["SEMUA", "AKTIF", "BERLANGSUNG", "TERJADWAL", "SELESAI", "FINAL"]).optional(),
  dari: date.optional(),
  sampai: date.optional(),
  hal: z.coerce.number().int().min(1).max(10_000).optional(),
});

export const activityQuery = z.object({
  form: z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"]).optional(),
  sesi: z.string().uuid().optional(),
  mode: z.enum(["session", "matrix"]).optional(),
  filter: z.enum(["ALL", "SUDAH", "BELUM"]).optional(),
  q: z.string().max(100).optional(),
  hal: z.coerce.number().int().min(1).max(10_000).optional(),
  per: z.coerce.number().int().refine((n) => [25, 50, 100].includes(n)).optional(),
  kol: z.coerce.number().int().min(1).max(1_000).optional(),
  /** M8 Final Recovery: jumlah kolom sesi per kelompok sesuai lebar layar (1–8; bawaan 6). */
  ks: z.coerce.number().int().min(1).max(8).optional(),
});

export const missingQuery = z.object({ form: z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"]), sesi: z.string().uuid() });
