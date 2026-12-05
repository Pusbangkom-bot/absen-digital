import { createHash } from "node:crypto";
import { AppError } from "@/shared/errors";
import { decodePng, encodePng, PngError } from "@/shared/image/png";
import { analyzeInk, inkSufficient, parsePngBase64, SIGNATURE_LIMITS } from "../domain/signature";

export type PreparedSignature = { png: Buffer; width: number; height: number; sha256: string; ink: number; inputSha256: string };

function sigError(message: string): never {
  throw new AppError("SIGNATURE_INVALID", { message, fields: { signature: message } });
}

/** Validasi + encode ulang PNG (tanpa metadata). Tidak mempercayai MIME/kanvas klien. */
export function prepareSignature(raw: string): PreparedSignature {
  if (typeof raw !== "string" || raw.length === 0) sigError("Silakan tanda tangani daftar hadir.");
  if (raw.length > SIGNATURE_LIMITS.maxBase64Chars + 32) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran tanda tangan melebihi batas." });
  const b64 = parsePngBase64(raw);
  if (!b64) sigError("Format tanda tangan tidak valid. Gunakan kanvas tanda tangan.");
  const bytes = Buffer.from(b64, "base64");
  let decoded;
  try {
    decoded = decodePng(bytes, SIGNATURE_LIMITS);
  } catch (err) {
    if (err instanceof PngError) {
      if (err.reason === "TOO_LARGE") throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran tanda tangan melebihi batas." });
      sigError(err.reason === "DIMENSIONS" ? "Ukuran kanvas tanda tangan tidak sesuai." : "Gambar tanda tangan tidak valid.");
    }
    throw err;
  }
  const ink = analyzeInk(decoded.rgba, decoded.width, decoded.height);
  if (!inkSufficient(ink)) sigError("Silakan tanda tangani daftar hadir.");
  const png = encodePng(decoded.width, decoded.height, decoded.rgba, 6);
  if (png.length > SIGNATURE_LIMITS.maxBytes) throw new AppError("PAYLOAD_TOO_LARGE", { message: "Ukuran tanda tangan melebihi batas." });
  return {
    png,
    width: decoded.width,
    height: decoded.height,
    sha256: createHash("sha256").update(png).digest("hex"),
    ink: ink.ink,
    inputSha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

