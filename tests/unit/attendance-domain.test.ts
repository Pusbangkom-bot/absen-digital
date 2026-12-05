/** Unit M4: codec PNG terbatas, validasi tanda tangan, QR PNG (dekode jsQR), identitas publik, integritas. */
import jsQR from "jsqr";
import { crc32, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { originKind, publicFormUrl, qrMatrix, qrPng, QR_PNG_SCALE, QR_QUIET_ZONE } from "@/modules/activities/infrastructure/qr";
import { integrityHash, payloadFingerprint, type IntegrityFields } from "@/modules/attendance/application/integrity";
import { prepareSignature } from "@/modules/attendance/application/signature-service";
import { decodeCursor, encodeCursor, otherDupKey, tokenShapeOk } from "@/modules/attendance/domain/identity";
import { analyzeInk, inkSufficient, parsePngBase64, SIGNATURE_LIMITS } from "@/modules/attendance/domain/signature";
import { AppError } from "@/shared/errors";
import { decodePng, encodePng, PNG_SIGNATURE, PngError } from "@/shared/image/png";

const LIM = { maxBytes: 1_048_576, maxWidth: 2048, maxHeight: 1024 };

/** Tanda tangan sintetis: kanvas transparan dengan goresan hitam (garis tebal). */
function strokePng(w = 600, h = 200, strokes = 3): Buffer {
  const px = new Uint8Array(w * h * 4);
  for (let s = 0; s < strokes; s++) {
    for (let x = 40; x < w - 40; x++) {
      const y = Math.round(h / 2 + Math.sin((x + s * 50) / 30) * (h / 4));
      for (let dy = -2; dy <= 2; dy++) {
        const i = ((y + dy) * w + x) * 4;
        px[i] = px[i + 1] = px[i + 2] = 0;
        px[i + 3] = 255;
      }
    }
  }
  return encodePng(w, h, px, 6);
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, "latin1");
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc32(data, crc32(t)) >>> 0);
  return Buffer.concat([len, t, data, c]);
}
function ihdr(w: number, h: number, depth = 8, color = 6, interlace = 0): Buffer {
  const d = Buffer.alloc(13);
  d.writeUInt32BE(w, 0);
  d.writeUInt32BE(h, 4);
  d[8] = depth;
  d[9] = color;
  d[12] = interlace;
  return chunk("IHDR", d);
}
const IEND = chunk("IEND", Buffer.alloc(0));
const b64 = (b: Buffer) => `data:image/png;base64,${b.toString("base64")}`;

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return e instanceof AppError ? e.code : e instanceof PngError ? e.reason : "OTHER";
  }
  return "OK";
}

describe("codec PNG terbatas", () => {
  it("encode → decode RGBA & grayscale identik per piksel", () => {
    const rgba = new Uint8Array(4 * 3 * 2).map((_, i) => (i * 37) & 255);
    const d = decodePng(encodePng(3, 2, rgba, 6), LIM);
    expect([d.width, d.height]).toEqual([3, 2]);
    expect(Buffer.from(d.rgba)).toEqual(Buffer.from(rgba));
    const g = decodePng(encodePng(2, 2, new Uint8Array([0, 255, 128, 7]), 0), LIM);
    expect(Array.from(g.rgba)).toEqual([0, 0, 0, 255, 255, 255, 255, 255, 128, 128, 128, 255, 7, 7, 7, 255]);
  });

  it("menolak bukan PNG, CRC rusak, terpotong, data setelah IEND", () => {
    expect(code(() => decodePng(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>".padEnd(80, " ")), LIM))).toBe("NOT_PNG");
    const good = strokePng();
    const badCrc = Buffer.from(good);
    badCrc[30] = badCrc[30]! ^ 0xff;
    expect(code(() => decodePng(badCrc, LIM))).toBe("CORRUPT");
    expect(code(() => decodePng(good.subarray(0, good.length - 20), LIM))).toBe("CORRUPT");
    expect(code(() => decodePng(Buffer.concat([good, Buffer.from([1, 2, 3])]), LIM))).toBe("CORRUPT");
  });

  it("menolak dimensi berlebih SEBELUM alokasi piksel (pixel bomb 10000×10000)", () => {
    const idat = chunk("IDAT", deflateSync(Buffer.alloc(10)));
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(10_000, 10_000), idat, IEND]), LIM))).toBe("DIMENSIONS");
  });

  it("decompression bomb: IDAT yang mengembang melebihi ukuran mentah ditolak", () => {
    const bomb = deflateSync(Buffer.alloc(50 * 1024 * 1024));
    expect(bomb.length).toBeLessThan(LIM.maxBytes);
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(200, 100), chunk("IDAT", bomb), IEND]), LIM))).toBe("BOMB");
  });

  it("menolak interlace, palet, bit depth 16, chunk kritis tak dikenal; metadata diabaikan & tidak di-encode ulang", () => {
    const raw = deflateSync(Buffer.alloc(2 * (1 + 2 * 4)));
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(2, 2, 8, 6, 1), chunk("IDAT", raw), IEND]), LIM))).toBe("UNSUPPORTED");
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(2, 2, 8, 3), chunk("PLTE", Buffer.alloc(3)), chunk("IDAT", raw), IEND]), LIM))).toBe("UNSUPPORTED");
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(2, 2, 16, 6), chunk("IDAT", raw), IEND]), LIM))).toBe("UNSUPPORTED");
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(2, 2), chunk("ZZZZ", Buffer.alloc(1)), chunk("IDAT", raw), IEND]), LIM))).toBe("UNSUPPORTED");
    const withText = Buffer.concat([PNG_SIGNATURE, ihdr(2, 2), chunk("tEXt", Buffer.from("Author\0Rahasia")), chunk("IDAT", raw), IEND]);
    const d = decodePng(withText, LIM);
    const re = encodePng(d.width, d.height, d.rgba, 6);
    expect(re.includes(Buffer.from("tEXt"))).toBe(false);
    expect(re.includes(Buffer.from("Rahasia"))).toBe(false);
  });

  it("ukuran data mentah tidak sesuai IHDR → CORRUPT", () => {
    const short = deflateSync(Buffer.alloc(5));
    expect(code(() => decodePng(Buffer.concat([PNG_SIGNATURE, ihdr(2, 2), chunk("IDAT", short), IEND]), LIM))).toBe("CORRUPT");
  });
});

describe("validasi tanda tangan (TD-M4-01..03)", () => {
  it("goresan nyata diterima, di-encode ulang tanpa metadata, checksum SHA-256", () => {
    const sig = prepareSignature(b64(strokePng()));
    expect(sig.width).toBe(600);
    expect(sig.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sig.ink).toBeGreaterThan(SIGNATURE_LIMITS.minInkPixels);
    const back = decodePng(sig.png, LIM);
    expect(back.width).toBe(600);
  });

  it("kosong, transparan penuh, putih penuh, titik kecil → SIGNATURE_INVALID", () => {
    expect(code(() => prepareSignature(""))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature(b64(encodePng(600, 200, new Uint8Array(600 * 200 * 4), 6))))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature(b64(encodePng(600, 200, new Uint8Array(600 * 200 * 4).fill(255), 6))))).toBe("SIGNATURE_INVALID");
    const dot = new Uint8Array(600 * 200 * 4);
    for (let i = 0; i < 20; i++) dot.set([0, 0, 0, 255], (100 * 600 + 300 + i) * 4);
    expect(code(() => prepareSignature(b64(encodePng(600, 200, dot, 6))))).toBe("SIGNATURE_INVALID");
  });

  it("format palsu: SVG, data URL non-PNG, HTML, base64 rusak → SIGNATURE_INVALID; terlalu besar → PAYLOAD_TOO_LARGE", () => {
    expect(code(() => prepareSignature("data:image/svg+xml;base64,PHN2Zy8+"))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature("data:text/html;base64,PGgxPmhhaTwvaDE+"))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature("<html><body>x</body></html>"))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature(`data:image/png;base64,${Buffer.from("bukan png sama sekali!!").toString("base64")}`))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature("data:image/png;base64," + "A".repeat(SIGNATURE_LIMITS.maxBase64Chars + 400)))).toBe("PAYLOAD_TOO_LARGE");
    expect(parsePngBase64("data:image/jpeg;base64,AAAA")).toBeNull();
  });

  it("dimensi di luar batas (terlalu kecil / lebar > 2048) ditolak", () => {
    expect(code(() => prepareSignature(b64(strokePng(100, 50))))).toBe("SIGNATURE_INVALID");
    expect(code(() => prepareSignature(b64(encodePng(2100, 100, new Uint8Array(2100 * 100 * 4), 6))))).toBe("SIGNATURE_INVALID");
  });

  it("analisis tinta: piksel terang/transparan bukan tinta", () => {
    const px = new Uint8Array(10 * 10 * 4);
    px.set([200, 200, 200, 255], 0);
    px.set([0, 0, 0, 30], 4);
    px.set([0, 0, 0, 255], 8);
    expect(analyzeInk(px, 10, 10).ink).toBe(1);
    expect(inkSufficient({ ink: 1, extent: 1, ratio: 0.01 })).toBe(false);
  });
});

describe("QR PNG (M4 §4) — dekode otomatis & byte-for-byte", () => {
  const token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
  for (const base of ["http://localhost:3100", "http://192.168.1.20:3100", "https://absen.contoh.go.id"]) {
    it(`dekode = URL (${base})`, () => {
      const url = publicFormUrl(base, token);
      const png = qrPng(qrMatrix(url));
      const d = decodePng(png, { maxBytes: 5_000_000, maxWidth: 4000, maxHeight: 4000 });
      const res = jsQR(new Uint8ClampedArray(d.rgba.buffer, d.rgba.byteOffset, d.rgba.byteLength), d.width, d.height);
      expect(res?.data).toBe(url);
      expect(Buffer.from(res!.binaryData).equals(Buffer.from(url, "utf8"))).toBe(true);
      // Kontras hitam-putih murni & quiet zone 4 modul putih.
      const values = new Set<number>();
      for (let i = 0; i < d.rgba.length; i += 4) values.add(d.rgba[i]!);
      expect([...values].sort((a, b) => a - b)).toEqual([0, 255]);
      const qz = QR_QUIET_ZONE * QR_PNG_SCALE;
      for (let y = 0; y < d.height; y++) for (let x = 0; x < qz; x++) expect(d.rgba[(y * d.width + x) * 4]).toBe(255);
      for (let x = 0; x < d.width; x++) for (let y = 0; y < qz; y++) expect(d.rgba[(y * d.width + x) * 4]).toBe(255);
    });
  }

  it("ukuran cetak: ≥ 12 px/modul → ≥ 2,5 cm pada 300 dpi untuk URL token 43 karakter", () => {
    const m = qrMatrix(publicFormUrl("http://192.168.1.20:3100", token));
    const px = (m.size + 8) * QR_PNG_SCALE;
    expect(px).toBeGreaterThanOrEqual(300);
    expect((px / 300) * 2.54).toBeGreaterThan(2.5);
  });

  it("klasifikasi origin: localhost, LAN privat, publik http/https", () => {
    expect(originKind("http://localhost:3100")).toBe("LOCALHOST");
    expect(originKind("http://127.0.0.1:3100")).toBe("LOCALHOST");
    expect(originKind("http://192.168.0.5:3100")).toBe("LAN");
    expect(originKind("http://10.1.2.3")).toBe("LAN");
    expect(originKind("http://172.20.0.1")).toBe("LAN");
    expect(originKind("http://172.40.0.1")).toBe("PUBLIC_HTTP");
    expect(originKind("https://absen.contoh.go.id")).toBe("PUBLIC_HTTPS");
  });
});

describe("identitas publik & integritas", () => {
  it("bentuk token: 43 karakter base64url saja", () => {
    expect(tokenShapeOk("A".repeat(43))).toBe(true);
    expect(tokenShapeOk("A".repeat(42))).toBe(false);
    expect(tokenShapeOk("A".repeat(42) + "/")).toBe(false);
    expect(tokenShapeOk(null)).toBe(false);
  });
  it("kursor keyset bolak-balik; kursor rusak → null", () => {
    const c = { k: "Āabc", id: "0190a0e0-0000-7000-8000-000000000000" };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor("!!rusak")).toBeNull();
    expect(decodeCursor(Buffer.from(JSON.stringify({ k: "x", id: "bukan-uuid" })).toString("base64url"))).toBeNull();
  });
  it("kunci kemungkinan duplikat Lainnya mengabaikan kapital, tanda baca & spasi; tidak pernah kunci unik", () => {
    expect(otherDupKey("Budi  Santoso, S.E.", "Instansi Fiktif")).toBe(otherDupKey("budi santoso se", "INSTANSI fiktif"));
    expect(otherDupKey("Budi", "A")).not.toBe(otherDupKey("Budi", "B"));
  });
  it("hash integritas deterministik & berubah bila satu field berubah", () => {
    const f: IntegrityFields = {
      id: "r1", activityId: "a", formId: "f", formType: "PESERTA", sessionId: "s", rosterEntryId: "e", assignmentId: null, recordedAt: new Date("2026-12-07T01:05:00Z"),
      snapName: "Peserta Simulasi A", snapNip: null, snapPositionTitle: "Praktisi", snapUnitName: "Instansi Fiktif", sessionDate: "2026-12-07", sessionEndDate: "2026-12-07",
      sessionStart: "08:00", sessionEnd: "10:15", sessionTitle: "Mapel A", viaOther: false, signatureSha256: "0".repeat(64),
    };
    expect(integrityHash(f)).toBe(integrityHash({ ...f }));
    expect(integrityHash(f)).not.toBe(integrityHash({ ...f, snapName: "Peserta Simulasi B" }));
    expect(payloadFingerprint("f", "s", "entry:e", "a".repeat(64))).not.toBe(payloadFingerprint("f", "s2", "entry:e", "a".repeat(64)));
  });
});
