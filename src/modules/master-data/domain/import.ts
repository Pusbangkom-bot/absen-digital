/**
 * Domain impor master (DEC-094, DEC-096): pemetaan header eksplisit, konversi sel → teks,
 * dan klasifikasi baris. Fungsi murni; tidak menyentuh DB atau berkas.
 * Spesifikasi: docs/milestones/M2/06_EXCEL_IMPORT_SPECIFICATION.md.
 */
import type { PersonKind, PositionLevel } from "@/shared/domain/administrative-sort";
import type { RankScheme } from "@/shared/domain/rank";
import { POSITION_LEVEL_LABEL } from "./position-level";
import { searchKey, unitNameKey, validatePerson, type FieldErrors } from "./identity";

export type ImportField = "name" | "nip" | "rank" | "position" | "unit" | "institution";

export const FIELD_LABEL: Record<ImportField, string> = {
  name: "Nama",
  nip: "NIP",
  rank: "Golongan",
  position: "Jabatan",
  unit: "Unit Kerja",
  institution: "Instansi",
};

/** Urutan kolom template (DEC-094 / prompt M2 §18). */
export const TEMPLATE_COLUMNS: Record<PersonKind, ImportField[]> = {
  INTERNAL: ["name", "nip", "rank", "position", "unit"],
  EXTERNAL: ["name", "nip", "position", "institution", "rank"],
};

/** Alias header yang diterima (terdokumentasi). Pencocokan setelah normalizeHeader(). */
export const HEADER_ALIASES: Record<ImportField, string[]> = {
  name: ["nama", "nama lengkap", "nama pegawai", "nama peserta"],
  nip: ["nip", "nip baru", "nip pegawai"],
  rank: ["golongan", "gol", "golongan/ruang", "gol/ruang", "golongan ruang", "gol ruang"],
  position: ["jabatan", "nama jabatan"],
  unit: ["unit kerja", "unit", "satuan kerja", "satker", "unit organisasi", "unit kerja/instansi"],
  institution: ["instansi", "asal instansi", "instansi asal", "unit kerja/instansi", "instansi/unit kerja", "unit kerja"],
};

/** Kolom yang diketahui tidak diperlukan (nomor urut) — diabaikan dan dilaporkan. */
export const IGNORED_HEADERS = ["no", "nomor", "no urut", "nomor urut"];

export function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/[*:]+/g, " ")
    .replace(/\s*\/\s*/g, "/")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\.+$/, "")
    .trim();
}

export type HeaderCell = { col: number; text: string };
export type MappingResult = {
  headerRow: number;
  mapping: Partial<Record<ImportField, number>>;
  ambiguous: Partial<Record<ImportField, HeaderCell[]>>;
  missing: ImportField[];
  ignored: HeaderCell[];
  unknown: HeaderCell[];
};

function fieldsFor(kind: PersonKind): ImportField[] {
  return TEMPLATE_COLUMNS[kind];
}

function matchFields(kind: PersonKind, text: string): ImportField[] {
  const n = normalizeHeader(text);
  return fieldsFor(kind).filter((f) => HEADER_ALIASES[f].includes(n));
}

/** Cari baris header (≤ 10 baris pertama) dengan ≥ 3 header dikenal. */
export function detectHeaderRow(kind: PersonKind, rows: Array<{ row: number; cells: HeaderCell[] }>): number | null {
  for (const r of rows.slice(0, 10)) {
    const hits = new Set(r.cells.flatMap((c) => matchFields(kind, c.text)));
    if (hits.size >= 3) return r.row;
  }
  return null;
}

export function mapColumns(kind: PersonKind, headerRow: number, cells: HeaderCell[], explicit?: Partial<Record<ImportField, number>>): MappingResult {
  const mapping: Partial<Record<ImportField, number>> = {};
  const ambiguous: Partial<Record<ImportField, HeaderCell[]>> = {};
  const missing: ImportField[] = [];
  const candidates = new Map<ImportField, HeaderCell[]>();
  const ignored: HeaderCell[] = [];
  const used = new Set<number>();
  for (const c of cells) {
    if (!c.text.trim()) continue;
    const fields = matchFields(kind, c.text);
    if (fields.length === 0) {
      if (IGNORED_HEADERS.includes(normalizeHeader(c.text))) ignored.push(c);
      continue;
    }
    for (const f of fields) candidates.set(f, [...(candidates.get(f) ?? []), c]);
  }
  for (const f of fieldsFor(kind)) {
    const chosen = explicit?.[f];
    if (chosen !== undefined && cells.some((c) => c.col === chosen)) {
      mapping[f] = chosen;
      used.add(chosen);
      continue;
    }
    const list = candidates.get(f) ?? [];
    if (list.length === 1) {
      mapping[f] = list[0]!.col;
      used.add(list[0]!.col);
    } else if (list.length > 1) ambiguous[f] = list;
    else missing.push(f);
  }
  // Satu kolom tidak boleh dipakai dua field.
  const seen = new Map<number, ImportField>();
  for (const [f, col] of Object.entries(mapping) as Array<[ImportField, number]>) {
    const prev = seen.get(col);
    if (prev) {
      ambiguous[f] = cells.filter((c) => c.col === col);
      delete mapping[f];
    } else seen.set(col, f);
  }
  const unknown = cells.filter((c) => c.text.trim() && !used.has(c.col) && !ignored.includes(c) && !Object.values(ambiguous).some((l) => l?.some((x) => x.col === c.col)));
  return { headerRow, mapping, ambiguous, missing, ignored, unknown };
}

// ── Konversi sel → teks ─────────────────────────────────────────────────────

export type CellLike = { kind: "string" | "number" | "boolean" | "error" | "date"; raw: string; formula: boolean };

export type CellText = { text: string; issue: string | null };

export function cellToText(field: ImportField, cell: CellLike | undefined): CellText {
  if (!cell) return { text: "", issue: null };
  const label = FIELD_LABEL[field];
  if (cell.formula) return { text: "", issue: `${label}: sel berisi rumus. Rumus tidak dievaluasi — ganti dengan nilai teks.` };
  switch (cell.kind) {
    case "string":
      return { text: cell.raw, issue: null };
    case "number":
      if (field === "nip") {
        return { text: "", issue: "NIP tersimpan sebagai angka di Excel sehingga digit (termasuk nol di depan) dapat hilang. Format kolom NIP sebagai Teks lalu ketik ulang NIP (digit tidak ditebak)." };
      }
      return { text: cell.raw, issue: null };
    case "date":
      return { text: "", issue: `${label}: sel berformat tanggal. Isi sebagai teks.` };
    case "boolean":
      return { text: "", issue: `${label}: nilai TRUE/FALSE tidak valid.` };
    case "error":
      return { text: "", issue: `${label}: sel berisi galat Excel (${cell.raw}).` };
  }
}

// ── Klasifikasi ─────────────────────────────────────────────────────────────

export type ImportOutcome = "NEW" | "CHANGED" | "SAME" | "DUPLICATE_IN_FILE" | "CONFLICT" | "POSSIBLE_DUPLICATE" | "ERROR";

export const OUTCOME_LABEL: Record<ImportOutcome, string> = {
  NEW: "BARU",
  CHANGED: "BERUBAH",
  SAME: "SAMA",
  DUPLICATE_IN_FILE: "GANDA DALAM BERKAS",
  CONFLICT: "KONFLIK",
  POSSIBLE_DUPLICATE: "KEMUNGKINAN GANDA",
  ERROR: "GALAT",
};

export type RawRow = { rowNumber: number; values: Partial<Record<ImportField, CellText>> };

export type ExistingPerson = {
  id: string;
  kind: PersonKind;
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string | null;
  institution: string | null;
  rankScheme: RankScheme | null;
  rankGrade: string | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  status: "ACTIVE" | "INACTIVE";
  version: number;
};

export type ExistingUnit = { id: string; name: string; key: string; isActive: boolean };

export type RowData = {
  name: string;
  nip: string | null;
  positionTitle: string;
  unitName: string | null;
  unitKey: string | null;
  institution: string | null;
  rankScheme: RankScheme | null;
  rankGrade: string | null;
  positionLevel: PositionLevel;
  positionLevelSource: "AUTO" | "MANUAL";
  detectedLevel: PositionLevel;
  birthDate: string | null;
};

export type Message = { level: "error" | "warning" | "info"; text: string };
export type FieldChange = { field: "name" | "positionTitle" | "unit" | "institution" | "rank" | "positionLevel"; before: string; after: string };
export type Candidate = { id: string; name: string; nip: string | null; positionTitle: string; unitOrInstitution: string; exact: boolean };

export type ClassifiedRow = {
  rowNumber: number;
  outcome: ImportOutcome;
  raw: Partial<Record<ImportField, string>>;
  data: RowData | null;
  messages: Message[];
  targetPersonId: string | null;
  targetVersion: number | null;
  changes: FieldChange[];
  candidates: Candidate[];
  /** NAME_MISMATCH dapat diselesaikan admin; OTHER_KIND tidak. */
  conflictType: "NAME_MISMATCH" | "OTHER_KIND" | null;
};

export type ClassifyContext = {
  kind: PersonKind;
  existingByNip: Map<string, ExistingPerson>;
  /** Orang dengan kunci nama yang sama (jenis sama), untuk deteksi kemungkinan ganda. */
  existingByNameKey: Map<string, ExistingPerson[]>;
  unitsByKey: Map<string, ExistingUnit>;
};

/** Kunci kecocokan nama untuk konflik/kemungkinan ganda: tanpa kapitalisasi, diakritik, tanda baca, spasi. */
export function identityNameKey(name: string): string {
  return searchKey(name).replace(/[^a-z0-9]/g, "");
}

const KIND_LABEL: Record<PersonKind, string> = { INTERNAL: "Database Pegawai", EXTERNAL: "Database Eksternal" };

function rankText(scheme: RankScheme | null, grade: string | null): string {
  if (!scheme || !grade) return "-";
  return scheme === "PPPK" ? `PPPK ${grade}` : grade;
}

function fieldErrorMessages(errors: FieldErrors): Message[] {
  return Object.values(errors).map((text) => ({ level: "error" as const, text: text! }));
}

export function computeChanges(person: ExistingPerson, data: RowData, kind: PersonKind): FieldChange[] {
  const changes: FieldChange[] = [];
  if (person.name !== data.name) changes.push({ field: "name", before: person.name, after: data.name });
  if (person.positionTitle !== data.positionTitle) changes.push({ field: "positionTitle", before: person.positionTitle, after: data.positionTitle });
  if (kind === "INTERNAL" && unitNameKey(person.unitName) !== data.unitKey) changes.push({ field: "unit", before: person.unitName ?? "-", after: data.unitName ?? "-" });
  if (kind === "EXTERNAL" && (person.institution ?? "") !== (data.institution ?? "")) changes.push({ field: "institution", before: person.institution ?? "-", after: data.institution ?? "-" });
  if (person.rankScheme !== data.rankScheme || person.rankGrade !== data.rankGrade) {
    changes.push({ field: "rank", before: rankText(person.rankScheme, person.rankGrade), after: rankText(data.rankScheme, data.rankGrade) });
  }
  if (person.positionLevel !== data.positionLevel) {
    changes.push({ field: "positionLevel", before: POSITION_LEVEL_LABEL[person.positionLevel], after: POSITION_LEVEL_LABEL[data.positionLevel] });
  }
  return changes;
}

/**
 * Data baris setelah dicocokkan dengan orang di master: koreksi manual tingkat jabatan
 * dipertahankan selama teks jabatan tidak berubah; bila jabatan berubah, deteksi ulang (terlihat di diff).
 */
export function applyLevelPolicy(person: ExistingPerson, data: RowData): RowData {
  if (person.positionLevelSource === "MANUAL" && person.positionTitle === data.positionTitle) {
    return { ...data, positionLevel: person.positionLevel, positionLevelSource: "MANUAL" };
  }
  return data;
}

export function classifyRows(rows: RawRow[], ctx: ClassifyContext): ClassifiedRow[] {
  const out: ClassifiedRow[] = rows.map((r) => {
    const raw: Partial<Record<ImportField, string>> = {};
    for (const [f, v] of Object.entries(r.values) as Array<[ImportField, CellText]>) raw[f] = v.text;
    const messages: Message[] = [];
    for (const v of Object.values(r.values)) if (v?.issue) messages.push({ level: "error", text: v.issue });
    const base: ClassifiedRow = { rowNumber: r.rowNumber, outcome: "ERROR", raw, data: null, messages, targetPersonId: null, targetVersion: null, changes: [], candidates: [], conflictType: null };
    const v = validatePerson({
      kind: ctx.kind,
      name: raw.name ?? "",
      nip: r.values.nip?.issue ? null : (raw.nip ?? null),
      positionTitle: raw.position ?? "",
      unitName: raw.unit ?? null,
      institution: raw.institution ?? null,
      rank: raw.rank ?? null,
    });
    if (!v.ok) {
      base.messages.push(...fieldErrorMessages(v.errors));
      return base;
    }
    if (messages.length > 0) return base;
    for (const note of v.value.notes) base.messages.push({ level: "info", text: note });
    if (v.value.actingPrefix) base.messages.push({ level: "info", text: "Awalan Plt./Plh./Pj. diurutkan setara jabatan yang diemban (default pengurutan, bukan kesetaraan hukum)." });
    let unitName = v.value.unitName;
    let unitKey: string | null = null;
    if (ctx.kind === "INTERNAL") {
      unitKey = unitNameKey(unitName);
      const unit = ctx.unitsByKey.get(unitKey);
      if (unit) {
        if (!unit.isActive) {
          base.messages.push({ level: "error", text: `Unit Kerja "${unit.name}" berstatus nonaktif. Aktifkan di Pengaturan › Referensi Unit Kerja atau perbaiki berkas.` });
          return base;
        }
        if (unit.name !== unitName) base.messages.push({ level: "info", text: `Unit Kerja dipetakan ke referensi "${unit.name}".` });
        unitName = unit.name;
      } else {
        base.messages.push({ level: "warning", text: `Unit Kerja "${unitName}" belum ada di referensi dan akan ditambahkan setelah dikonfirmasi.` });
      }
    }
    base.data = {
      name: v.value.name,
      nip: v.value.nip,
      positionTitle: v.value.positionTitle,
      unitName,
      unitKey,
      institution: v.value.institution,
      rankScheme: v.value.rank?.scheme ?? null,
      rankGrade: v.value.rank?.grade ?? null,
      positionLevel: v.value.positionLevel,
      positionLevelSource: "AUTO",
      detectedLevel: v.value.detectedLevel,
      birthDate: v.value.birthDate,
    };
    base.outcome = "NEW";
    return base;
  });

  // GANDA DALAM BERKAS: NIP sama, atau (tanpa NIP) nama+jabatan+unit/instansi identik.
  const groups = new Map<string, ClassifiedRow[]>();
  for (const row of out) {
    if (!row.data) continue;
    const key = row.data.nip
      ? `nip:${row.data.nip}`
      : `id:${identityNameKey(row.data.name)}|${searchKey(row.data.positionTitle)}|${row.data.unitKey ?? searchKey(row.data.institution)}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    for (const row of list) {
      const others = list.filter((x) => x !== row).map((x) => x.rowNumber).join(", ");
      row.outcome = "DUPLICATE_IN_FILE";
      row.messages.push({ level: "error", text: key.startsWith("nip:") ? `NIP yang sama juga ada di baris ${others}.` : `Identitas tanpa NIP yang sama juga ada di baris ${others}.` });
    }
  }

  for (const row of out) {
    if (row.outcome !== "NEW" || !row.data) continue;
    const data = row.data;
    if (data.nip) {
      const p = ctx.existingByNip.get(data.nip);
      if (!p) continue;
      row.targetPersonId = p.id;
      row.targetVersion = p.version;
      if (p.kind !== ctx.kind) {
        row.outcome = "CONFLICT";
        row.conflictType = "OTHER_KIND";
        row.messages.push({ level: "error", text: `NIP sudah terdaftar di ${KIND_LABEL[p.kind]} atas nama "${p.name}". Satu NIP hanya boleh dimiliki satu identitas.` });
        continue;
      }
      if (identityNameKey(p.name) !== identityNameKey(data.name)) {
        row.outcome = "CONFLICT";
        row.conflictType = "NAME_MISMATCH";
        row.changes = computeChanges(p, applyLevelPolicy(p, data), ctx.kind);
        row.messages.push({ level: "error", text: `NIP sudah terdaftar atas nama "${p.name}" (berbeda dengan berkas). Periksa kebenaran data; data tidak ditimpa tanpa konfirmasi.` });
        continue;
      }
      row.data = applyLevelPolicy(p, data);
      row.changes = computeChanges(p, row.data, ctx.kind);
      row.outcome = row.changes.length === 0 ? "SAME" : "CHANGED";
      if (p.status === "INACTIVE") row.messages.push({ level: "info", text: "Data ini berstatus Nonaktif di master; impor tidak mengubah status." });
      continue;
    }
    // Tanpa NIP: indikator kemungkinan ganda (tidak pernah merge otomatis).
    const same = ctx.existingByNameKey.get(identityNameKey(data.name)) ?? [];
    const candidates = same
      .filter((p) => p.kind === ctx.kind)
      .map((p) => {
        const unitOrInstitution = ctx.kind === "INTERNAL" ? (p.unitName ?? "-") : (p.institution ?? "-");
        const sameOrg = ctx.kind === "INTERNAL" ? unitNameKey(p.unitName) === data.unitKey : searchKey(p.institution) === searchKey(data.institution);
        const exact = sameOrg && searchKey(p.positionTitle) === searchKey(data.positionTitle) && p.nip === null;
        return { id: p.id, name: p.name, nip: p.nip, positionTitle: p.positionTitle, unitOrInstitution, exact };
      });
    if (candidates.length > 0) {
      row.outcome = "POSSIBLE_DUPLICATE";
      row.candidates = candidates;
      row.messages.push({
        level: "warning",
        text: `Nama sama dengan ${candidates.length} data di master. Kecocokan nama bukan bukti orang yang sama — pilih cocokkan, buat baru, atau batalkan dan perbaiki sumber.`,
      });
    }
  }
  return out;
}

export type OutcomeCounts = Record<ImportOutcome, number>;

export function countOutcomes(rows: Array<{ outcome: ImportOutcome }>): OutcomeCounts {
  const c: OutcomeCounts = { NEW: 0, CHANGED: 0, SAME: 0, DUPLICATE_IN_FILE: 0, CONFLICT: 0, POSSIBLE_DUPLICATE: 0, ERROR: 0 };
  for (const r of rows) c[r.outcome]++;
  return c;
}
