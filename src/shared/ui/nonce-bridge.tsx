"use client";

import { setNonce } from "get-nonce";
import * as React from "react";

/**
 * RSK-49 (M6): Radix Dialog → react-remove-scroll → react-style-singleton menyuntik `<style>` scroll-lock dan
 * membaca nonce lewat `get-nonce`. CSP produksi `style-src 'self' 'nonce-…'` memblok `<style>` tanpa nonce.
 *
 * Nonce TIDAK dikirim lewat props/RSC payload/atribut baru: dibaca dari properti IDL `nonce` skrip ber-nonce
 * yang sudah ada di halaman (browser menyembunyikan atribut `nonce` dari DOM setelah dimuat, tetapi properti
 * tetap dapat dibaca skrip same-origin yang memang sudah dipercaya CSP). CSP tidak dilonggarkan.
 */
function readNonce(): string | undefined {
  if (typeof document === "undefined") return undefined;
  for (const s of Array.from(document.querySelectorAll("script"))) {
    if (s.nonce) return s.nonce;
  }
  return undefined;
}

// Sedini mungkin (saat modul klien dievaluasi), lalu dipastikan lagi saat mount.
const early = readNonce();
if (early) setNonce(early);

export function NonceBridge() {
  React.useEffect(() => {
    const n = readNonce();
    if (n) setNonce(n);
  }, []);
  return null;
}
