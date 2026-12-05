/** Aturan identitas publik (M4 §5, §10). Fungsi murni. */
export const PUBLIC_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
export const NAME_PAGE_SIZE = 20;
export const SEARCH_MAX = 60;

/** Token tampak valid secara format (tanpa menyentuh DB). */
export function tokenShapeOk(token: unknown): token is string {
  return typeof token === "string" && PUBLIC_TOKEN_RE.test(token);
}

/** Kunci kemungkinan duplikasi Lainnya tanpa NIP: nama + instansi ter-normalisasi (tidak pernah dipakai sebagai kunci unik). */
export function otherDupKey(name: string, institution: string): string {
  const norm = (v: string) => v.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[.'’`]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return `${norm(name)}|${norm(institution)}`;
}

/** Kursor keyset daftar nama (nameSortKey, id) — opaque base64url. */
export function encodeCursor(c: { k: string; id: string }): string {
  return Buffer.from(JSON.stringify(c), "utf8").toString("base64url");
}
export function decodeCursor(raw: string | null | undefined): { k: string; id: string } | null {
  if (!raw || raw.length > 600) return null;
  try {
    const v = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as { k?: unknown; id?: unknown };
    if (typeof v.k === "string" && typeof v.id === "string" && /^[0-9a-f-]{36}$/.test(v.id) && v.k.length <= 1200) return { k: v.k, id: v.id };
  } catch {
    /* kursor rusak */
  }
  return null;
}
