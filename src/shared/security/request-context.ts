/**
 * Utilitas konteks permintaan: minimisasi IP & user agent (docs/06 §3.2) dan cek Origin.
 */
export function ipPrefix(rawIp: string | null | undefined): string | null {
  if (!rawIp) return null;
  const ip = rawIp.split(",")[0]?.trim() ?? "";
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    const parts = ip.split(".");
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (ip.includes(":")) {
    const groups = ip.split(":").filter((g) => g.length > 0).slice(0, 3);
    return groups.length > 0 ? `${groups.join(":")}::/48` : "::/48";
  }
  return null;
}

/** Ringkasan user agent ("Chrome / Windows") tanpa string lengkap. */
export function userAgentSummary(ua: string | null | undefined): string | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /Firefox\//.test(ua)
      ? "Firefox"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "Peramban lain";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /Android/.test(ua)
      ? "Android"
      : /iPhone|iPad|iOS/.test(ua)
        ? "iOS"
        : /Mac OS X/.test(ua)
          ? "macOS"
          : /Linux/.test(ua)
            ? "Linux"
            : "OS lain";
  return `${browser} / ${os}`;
}

/**
 * Validasi Origin terhadap origin aplikasi (CSRF lapis kedua, docs/08 §4).
 * Permintaan mutasi wajib membawa Origin yang sama persis.
 */
export function isSameOrigin(originHeader: string | null, secFetchSite: string | null, appOrigin: string): boolean {
  if (secFetchSite && secFetchSite !== "same-origin") return false;
  if (!originHeader) return false;
  return originHeader === appOrigin;
}
