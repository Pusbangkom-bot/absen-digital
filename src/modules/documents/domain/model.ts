/**
 * DocumentModel netral (docs/07 §3). Renderer hanya memetakan model ini ke HTML.
 */
export type DocumentVariant = "PESERTA_PELATIHAN" | "PENGAJAR_PELATIHAN" | "NONPELATIHAN" | "NARASUMBER_FGD" | "SEMINAR_KIT" | "CHECKIN";
export type Orientation = "portrait" | "landscape";

export type ColumnKey =
  | "no"
  | "nama"
  | "nip"
  | "jabatan"
  | "unit"
  | "mapel"
  | "waktu"
  | "kit"
  | "ttd";

export type ColumnDef = {
  key: ColumnKey;
  header: string;
  /** Persen lebar terhadap area isi. */
  widthPct: number;
  align: "left" | "center";
  nowrap?: boolean;
  /**
   * Bila diisi, `nowrap` hanya berlaku untuk nilai sepanjang ini atau kurang; nilai yang lebih panjang
   * boleh membungkus agar tidak terpotong (DEC-106: NIP 6–32 digit; ≤ 18 digit tetap satu baris).
   */
  nowrapMaxChars?: number;
};

export type IdentityRow = { label: string; value: string };

export type DocumentRow = {
  no: number;
  cells: Partial<Record<Exclude<ColumnKey, "no" | "ttd" | "kit">, string>>;
  /** M6.1: checklist Seminar Kit (urut posisi). Baris bertanda tangan = snapshot versi yang ditandatangani. */
  kit?: Array<{ label: string; checked: boolean }>;
  /** PNG tervalidasi; kosong bila belum/tidak ada catatan aktif (tanpa TTD sintetis). */
  signaturePng?: Uint8Array;
  /**
   * M6 (dokumen operasional): referensi sumber daya internal renderer untuk PNG tanda tangan catatan AKTIF
   * (byte dilayani dari memori, tidak disisipkan sebagai base64 di HTML). Kosong = sel TTD kosong.
   */
  signatureRef?: string;
  /** M6 Closeout: kotak tinta (px kanvas asli) untuk `object-view-box` — memotong ruang kosong saat render saja. */
  signatureView?: { top: number; right: number; bottom: number; left: number };
};

export type DocumentSection = {
  key: string;
  /** M6.1: judul bagian (bawaan "DAFTAR HADIR"). */
  title?: string;
  /** M6.1: catatan singkat di luar tabel (legenda checklist). */
  note?: string;
  identity: IdentityRow[];
  columns: ColumnDef[];
  rows: DocumentRow[];
};

export type DocumentModel = {
  variant: DocumentVariant;
  orientation: Orientation;
  sections: DocumentSection[];
};
