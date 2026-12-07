import "server-only";
import { z } from "zod";
import { CATEGORY_CODES } from "../domain/categories";

/** Skema Zod untuk API admin kegiatan (validasi struktur; aturan bisnis tetap di layanan). */
export const uuid = z.string().uuid();
export const version = z.number().int().min(1);
export const formType = z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER"]);
/** M6.1 & M9.4.1: QR tersedia untuk form utama (termasuk Narasumber FGD) & form pendukung yang aktif. */
export const qrFormType = z.enum(["PESERTA", "PENGAJAR", "UMUM", "NARASUMBER", "SEMINAR_KIT", "CHECKIN"]);
export const categoryCode = z.enum(CATEGORY_CODES);
const date = z.string().max(10).nullable();
const time = z.string().max(5);
const reason = z.string().max(600).nullable().optional();

export const createSchema = z.object({ createKey: uuid, categoryCode });

export const activityAction = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("update"),
    version,
    reason,
    patch: z.object({
      name: z.string().max(600).optional(),
      activityForm: z.string().max(400).nullable().optional(),
      organizerId: uuid.nullable().optional(),
      startDate: date.optional(),
      endDate: date.optional(),
      location: z.string().max(600).nullable().optional(),
      wizardStep: z.number().int().min(1).max(5).optional(),
      datesReviewed: z.literal(true).optional(),
    }),
  }),
  z.object({ action: z.literal("category"), version, categoryCode, confirmReset: z.boolean().optional() }),
  z.object({ action: z.literal("options"), version, attendanceMode: z.enum(["SEKALI", "HARIAN"]).optional(), allowOther: z.boolean().optional() }),
  z.object({ action: z.literal("narasumber"), version, enabled: z.boolean() }),
  z.object({ action: z.literal("tolerance"), version, formId: uuid, before: z.number().int(), after: z.number().int() }),
  z.object({ action: z.literal("publish"), version, ackKey: z.string().max(16).nullable() }),
  z.object({ action: z.literal("delete"), version, reason: z.string().max(600), confirmText: z.string().max(40).nullable().optional() }),
  z.object({ action: z.literal("duplicate"), createKey: uuid, name: z.string().max(600), shiftDays: z.number().int().min(-3660).max(3660).nullable() }),
  z.object({
    action: z.literal("nontraining-schedule"),
    version,
    mode: z.enum(["SEKALI", "HARIAN"]),
    start: time,
    end: time,
    perDay: z.record(z.string().max(10), z.object({ start: time, end: time })).optional(),
  }),
]);

export const rosterAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), formType, q: z.string().max(100).optional(), sort: z.enum(["admin", "name"]).optional(), status: z.enum(["ACTIVE", "REMOVED"]).optional(), page: z.number().int().min(1).max(100_000).optional(), pageSize: z.number().int().optional() }),
  z.object({ action: z.literal("membership"), formType, personIds: z.array(uuid).max(500) }),
  z.object({ action: z.literal("add-master"), formType, personIds: z.array(uuid).min(1).max(200) }),
  z.object({ action: z.literal("unit-preview"), formType, workUnitId: uuid, page: z.number().int().min(1).max(10_000).optional() }),
  z.object({ action: z.literal("add-unit"), formType, workUnitId: uuid, expectedNetNew: z.number().int().min(0) }),
  z.object({
    action: z.literal("add-manual"),
    formType,
    kind: z.enum(["INTERNAL", "EXTERNAL"]),
    name: z.string().max(400),
    nip: z.string().max(64).nullable(),
    positionTitle: z.string().max(600),
    workUnitId: uuid.nullable().optional(),
    institution: z.string().max(600).nullable().optional(),
    rank: z.string().max(20).nullable(),
    positionLevelOverride: z.enum(["ESELON_I", "ESELON_II", "ESELON_III", "ESELON_IV", "NON_ESELON"]).nullable().optional(),
    confirmPossibleDuplicate: z.boolean().optional(),
  }),
  z.object({ action: z.literal("remove"), entryId: uuid, version, reason }),
  z.object({ action: z.literal("refresh-preview"), entryId: uuid }),
  z.object({ action: z.literal("refresh"), entryId: uuid, version, reason: z.string().max(600) }),
  z.object({ action: z.literal("promote"), entryId: uuid, version, confirmPossibleDuplicate: z.boolean().optional() }),
]);

const sessionInput = z.object({ date: z.string().max(10), endDate: z.string().max(10).nullable().optional(), start: time, end: time, title: z.string().max(600).nullable().optional() });

export const sessionAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("create"), input: sessionInput, reason, confirmWarnings: z.boolean().optional(), teacherEntryIds: z.array(uuid).max(50).optional() }),
  z.object({ action: z.literal("update"), sessionId: uuid, version, input: sessionInput, reason, confirmWarnings: z.boolean().optional() }),
  z.object({ action: z.literal("cancel"), sessionId: uuid, version, reason }),
  z.object({ action: z.literal("teachers"), sessionId: uuid, entryIds: z.array(uuid).max(50), reason }),
  z.object({
    action: z.literal("gate"),
    sessionId: uuid,
    formId: uuid,
    mode: z.enum(["IKUTI_JADWAL", "PAKSA_BUKA", "PAKSA_TUTUP"]).optional(),
    openBeforeMin: z.number().int().nullable().optional(),
    closeAfterMin: z.number().int().nullable().optional(),
    reason,
  }),
]);

export const importAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("commit"), acknowledgeWarnings: z.boolean(), reason }),
  z.object({ action: z.literal("abandon") }),
]);

export const listQuery = z.object({
  q: z.string().max(100).optional(),
  // M8: kode baku atau kode lama (dipetakan); nilai tak dikenal diabaikan oleh layanan.
  kategori: z.string().regex(/^[A-Za-z_]{2,40}$/).optional(),
  status: z.enum(["DRAF", "DIPUBLIKASIKAN", "FINAL", "TERJADWAL", "BERLANGSUNG", "SELESAI"]).optional(),
  penyelenggara: uuid.optional(),
  dari: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  sampai: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  hal: z.coerce.number().int().min(1).max(100_000).optional(),
});
