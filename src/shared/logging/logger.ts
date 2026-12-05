/**
 * Logger terstruktur dengan allowlist field (docs/08 §9).
 * Field di luar allowlist dibuang sehingga password/token/cookie/NIP/TTD tidak pernah tercatat.
 */
const ALLOWED_FIELDS = new Set([
  "requestId",
  "route",
  "method",
  "status",
  "code",
  "durationMs",
  "entityId",
  "sessionRef",
  "ipPrefix",
  "event",
  "pages",
  "bytes",
  "variant",
  "orientation",
]);

export type LogFields = Record<string, unknown>;

export function redact(fields: LogFields): LogFields {
  const out: LogFields = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!ALLOWED_FIELDS.has(k)) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || v === null) out[k] = v;
  }
  return out;
}

function write(level: "info" | "warn" | "error", msg: string, fields: LogFields = {}) {
  if (process.env.NODE_ENV === "test" && level === "info") return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...redact(fields) });
  if (level === "error") console.error(line);
  else console.warn(line);
}

export const logger = {
  info: (msg: string, fields?: LogFields) => write("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => write("warn", msg, fields),
  error: (msg: string, fields?: LogFields) => write("error", msg, fields),
};
