/**
 * Normalisasi & validasi identitas master (satu aturan untuk input manual DAN impor — docs/04 §3.4).
 * Fungsi murni. Tampilan nama/gelar/jabatan/unit tetap mencerminkan sumber: hanya spasi di tepi
 * dan spasi ganda yang dirapikan (ditampilkan di pratinjau impor bila terjadi).
 */
import { NIP_MAX_LENGTH, NIP_MIN_LENGTH, birthDateIsoFromNip } from "@/shared/domain/nip";
import { parseRank, type Rank } from "@/shared/domain/rank";
import type { PersonKind, PositionLevel } from "@/shared/domain/administrative-sort";
import { detectPositionLevel } from "./position-level";

export const LIMITS = { name: 200, position: 300, unit: 300, institution: 300 } as const;

/** Rapikan spasi tanpa mengubah huruf/gelar. */
export function tidyText(value: string | null | undefined): string {
  return String(value ?? "").replace(/[ \t\r\n]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/** Kunci pencarian: huruf kecil, tanpa diakritik, spasi tunggal. Tidak pernah ditampilkan. */
export function searchKey(value: string | null | undefined): string {
  return String(value ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** Kunci keunikan unit (kerja/penyelenggara): kapitalisasi & spasi berlebih diabaikan. */
export function unitNameKey(value: string | null | undefined): string {
  return String(value ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

export type NipParse =
  | { ok: true; nip: string | null; note: string | null }
  | { ok: false; reason: string };

/**
 * NIP (docs/06 §5, DEC-096; closeout M2 DEC-106): kosong/"-"/"0" → null; spasi di dalam dihapus
 * (dicatat di pratinjau); karakter lain → galat (tidak dibuang diam-diam); notasi ilmiah → galat;
 * bila diisi wajib angka saja dengan panjang NIP_MIN_LENGTH–NIP_MAX_LENGTH digit (TIDAK harus 18).
 * Tidak pernah memotong, menambah nol, atau merekonstruksi digit.
 */
export function parseNip(raw: string | null | undefined): NipParse {
  const original = String(raw ?? "").trim();
  if (original === "" || original === "-" || original === "0") return { ok: true, nip: null, note: null };
  if (/^[0-9.,]+e[+-]?\d+$/i.test(original.replace(/\s+/g, ""))) {
    return { ok: false, reason: "NIP berformat notasi ilmiah (presisi hilang). Ketik ulang NIP lengkap sebagai teks." };
  }
  const compact = original.replace(/\s+/g, "");
  if (!/^\d+$/.test(compact)) return { ok: false, reason: "NIP hanya boleh berisi angka (tanpa titik, tanda hubung, atau huruf)." };
  if (compact.length < NIP_MIN_LENGTH || compact.length > NIP_MAX_LENGTH) {
    return { ok: false, reason: `NIP harus ${NIP_MIN_LENGTH}–${NIP_MAX_LENGTH} digit (terbaca ${compact.length} digit).` };
  }
  return { ok: true, nip: compact, note: compact !== original ? "Spasi di dalam NIP dihapus." : null };
}

export type PersonInput = {
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  /** Nama unit kerja (internal) — dipetakan ke referensi oleh lapisan aplikasi. */
  unitName?: string | null;
  institution?: string | null;
  rank: string | null;
  /** Koreksi manual; null = deteksi otomatis. */
  positionLevelOverride?: PositionLevel | null;
};

export type FieldErrors = Partial<Record<"name" | "nip" | "positionTitle" | "unit" | "institution" | "rank" | "positionLevel", string>>;

export type NormalizedPerson = {
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string | null;
  institution: string | null;
  rank: Rank | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  detectedLevel: PositionLevel;
  actingPrefix: boolean;
  birthDate: string | null;
  notes: string[];
};

export type ValidationResult = { ok: true; value: NormalizedPerson } | { ok: false; errors: FieldErrors };

export function validatePerson(input: PersonInput): ValidationResult {
  const errors: FieldErrors = {};
  const notes: string[] = [];
  const name = tidyText(input.name);
  if (!name) errors.name = "Nama wajib diisi.";
  else if (name.length > LIMITS.name) errors.name = `Nama maksimal ${LIMITS.name} karakter.`;
  else if (name !== String(input.name ?? "")) notes.push("Spasi berlebih pada Nama dirapikan.");

  const nip = parseNip(input.nip);
  if (!nip.ok) errors.nip = nip.reason;
  else if (nip.note) notes.push(nip.note);

  const positionTitle = tidyText(input.positionTitle);
  if (!positionTitle) errors.positionTitle = "Jabatan wajib diisi.";
  else if (positionTitle.length > LIMITS.position) errors.positionTitle = `Jabatan maksimal ${LIMITS.position} karakter.`;

  let unitName: string | null = null;
  let institution: string | null = null;
  if (input.kind === "INTERNAL") {
    unitName = tidyText(input.unitName);
    if (!unitName) errors.unit = "Unit Kerja wajib dipilih.";
    else if (unitName.length > LIMITS.unit) errors.unit = `Unit Kerja maksimal ${LIMITS.unit} karakter.`;
  } else {
    institution = tidyText(input.institution);
    if (!institution) errors.institution = "Instansi wajib diisi.";
    else if (institution.length > LIMITS.institution) errors.institution = `Instansi maksimal ${LIMITS.institution} karakter.`;
  }

  const rank = parseRank(input.rank);
  if (!rank.ok) errors.rank = rank.reason;
  else {
    if (rank.changed && rank.rank) notes.push(`Golongan dibaca sebagai ${rank.rank.scheme === "PPPK" ? "PPPK " : ""}${rank.rank.grade}.`);
    if (rank.ambiguousRoman) notes.push(`Golongan "${rank.rank!.grade}" tanpa huruf dibaca sebagai golongan PPPK (OD-30).`);
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const detection = detectPositionLevel(positionTitle);
  const override = input.positionLevelOverride ?? null;
  const nipValue = nip.ok ? nip.nip : null;
  return {
    ok: true,
    value: {
      kind: input.kind,
      name,
      nip: nipValue,
      positionTitle,
      unitName,
      institution,
      rank: rank.ok ? rank.rank : null,
      positionLevel: override ?? detection.level,
      positionLevelSource: override ? "MANUAL" : "AUTO",
      detectedLevel: detection.level,
      actingPrefix: detection.actingPrefix,
      birthDate: birthDateIsoFromNip(nipValue),
      notes,
    },
  };
}
