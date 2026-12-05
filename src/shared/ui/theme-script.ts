/**
 * Konstanta tema yang dipakai bersama oleh Server Component (root layout) dan komponen klien.
 *
 * PENTING (M2.0, akar KI-M11-01): modul ini SENGAJA **bukan** modul "use client". Bila konstanta
 * ini diekspor dari modul "use client" lalu diimpor oleh Server Component, RSC mengirimnya sebagai
 * *client reference* (bukan string). Isi `<script>` di `<head>` kemudian baru dapat dirender setelah
 * chunk modul klien termuat; bila terlambat, anak `<head>` tertangguhkan dan React 19 kehilangan
 * posisi penunjuk hidrasi (galat #418). Uji regresi: tests/e2e/hydration.spec.ts.
 */
export const THEME_STORAGE_KEY = "absen-theme";
export const SIDEBAR_STORAGE_KEY = "absen-sidebar";

/**
 * Skrip inline (ber-nonce) yang dijalankan sebelum paint untuk mencegah kedipan tema.
 * Preferensi hanya disimpan di perangkat (localStorage), bukan di server.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');var d=t==='dark'||((t===null||t==='system')&&window.matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.classList.toggle('dark',d);if(localStorage.getItem('${SIDEBAR_STORAGE_KEY}')==='collapsed'){document.documentElement.setAttribute('data-sidebar','collapsed');}}catch(e){}})();`;
