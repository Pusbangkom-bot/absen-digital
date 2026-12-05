/** M8 Closeout — KI-M8-01: detektor gambar besar ganda (byte identik) pada PDF satu potongan. */
import { readFileSync, existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DUPLICATE_IMAGE_MIN_BYTES, hasDuplicateLargeImages } from "@/modules/documents/infrastructure/pdf-image-scan";

function img(w: number, h: number, body: Buffer, cs = "[/ICCBased 5 0 R]", lengthRef = false) {
  return Buffer.concat([Buffer.from(`<</Type /XObject\n/Subtype /Image\n/Width ${w}\n/Height ${h}\n/ColorSpace ${cs}\n/BitsPerComponent 8\n/Filter /FlateDecode\n/Length ${lengthRef ? "12 0 R" : body.length}>> stream\n`, "latin1"), body, Buffer.from("\nendstream\nendobj\n", "latin1")]);
}
const big = (seed: number) => Buffer.alloc(DUPLICATE_IMAGE_MIN_BYTES + 100, seed);
const pdf = (...parts: Buffer[]) => Buffer.concat([Buffer.from("%PDF-1.4\n"), ...parts, Buffer.from("%%EOF\n")]);

describe("KI-M8-01 — hasDuplicateLargeImages", () => {
  it("dua gambar besar berbyte identik (meski ruang warna merujuk objek ICC berbeda) → terdeteksi", () => {
    expect(hasDuplicateLargeImages(pdf(img(2169, 318, big(7)), img(2169, 318, big(7), "[/ICCBased 12 0 R]")))).toBe(true);
  });
  it("gambar berbeda, ukuran berbeda, atau kecil (TTD) → tidak", () => {
    expect(hasDuplicateLargeImages(pdf(img(2169, 318, big(7)), img(2169, 318, big(8))))).toBe(false);
    expect(hasDuplicateLargeImages(pdf(img(2169, 318, big(7)), img(2168, 318, big(7))))).toBe(false);
    const small = Buffer.alloc(2000, 3);
    expect(hasDuplicateLargeImages(pdf(img(256, 103, small), img(256, 103, small)))).toBe(false);
  });
  it("panjang tidak langsung / terpotong → aman (tidak terdeteksi, tidak melempar)", () => {
    expect(hasDuplicateLargeImages(pdf(img(10, 10, big(1), "/DeviceRGB", true), img(10, 10, big(1), "/DeviceRGB", true)))).toBe(false);
    const cut = pdf(img(2169, 318, big(7)), img(2169, 318, big(7))).subarray(0, DUPLICATE_IMAGE_MIN_BYTES);
    expect(hasDuplicateLargeImages(cut)).toBe(false);
  });
  it("PDF nyata hasil render (kop satu kali) → tidak", () => {
    const f = "var/test-artifacts/pdf/m2-nip-variation/UJI_Variasi-NIP_Pengajar_A4-Portrait_data-sintetis.pdf";
    if (!existsSync(f)) return;
    expect(hasDuplicateLargeImages(readFileSync(f))).toBe(false);
  });
});
