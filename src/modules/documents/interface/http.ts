import "server-only";
import { z } from "zod";

/** Allowlist parameter dokumen (M6). Server tidak menerima HTML, URL aset, atau nama berkas dari klien. */
export const downloadBody = z
  .object({
    kind: z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]),
    orientation: z.enum(["portrait", "landscape"]).default("portrait"),
  })
  .strict();

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const centerQuery = z.object({
  q: z.string().max(100).optional(),
  kategori: z.string().max(40).regex(/^[A-Z_]+$/).optional(),
  penyelenggara: z.string().uuid().optional(),
  status: z.enum(["BERLANGSUNG", "TERJADWAL", "SELESAI", "FINAL"]).optional(),
  dari: date.optional(),
  sampai: date.optional(),
  hal: z.coerce.number().int().min(1).max(10_000).optional(),
});
