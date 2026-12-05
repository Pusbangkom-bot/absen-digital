/**
 * Pengurai XML SAX minimal untuk bagian SpreadsheetML.
 * - Menolak DOCTYPE/ENTITY (mencegah entity expansion / XXE); tidak ada resolusi eksternal.
 * - Awalan namespace dibuang (`x:row` → `row`) karena berkas sumber memakai SpreadsheetML berawalan.
 * - Hanya entitas bawaan XML dan referensi karakter numerik.
 */
export class XmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XmlError";
  }
}

export type XmlHandler = {
  open?: (name: string, attrs: Record<string, string>, selfClosing: boolean) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
};

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (_, ref: string) => {
    if (ref[0] === "#") {
      const cp = ref[1] === "x" || ref[1] === "X" ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      if (!Number.isFinite(cp) || cp < 0 || cp > 0x10ffff) throw new XmlError("Referensi karakter tidak valid.");
      return String.fromCodePoint(cp);
    }
    const v = ENTITY[ref];
    if (v === undefined) throw new XmlError("Entitas XML tidak dikenal.");
    return v;
  });
}

function localName(qname: string): string {
  const i = qname.indexOf(":");
  return i >= 0 ? qname.slice(i + 1) : qname;
}

const ATTR_RE = /([^\s=/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXml(xml: string, handler: XmlHandler, onProgress?: () => void): void {
  let i = 0;
  const n = xml.length;
  let steps = 0;
  if (xml.charCodeAt(0) === 0xfeff) i = 1;
  while (i < n) {
    if ((++steps & 0x3fff) === 0) onProgress?.();
    const lt = xml.indexOf("<", i);
    if (lt < 0) {
      const rest = xml.slice(i);
      if (rest.trim() && handler.text) handler.text(decodeEntities(rest));
      break;
    }
    if (lt > i && handler.text) handler.text(decodeEntities(xml.slice(i, lt)));
    const c1 = xml[lt + 1];
    if (c1 === "?") {
      const end = xml.indexOf("?>", lt + 2);
      if (end < 0) throw new XmlError("XML tidak lengkap.");
      i = end + 2;
    } else if (c1 === "!") {
      if (xml.startsWith("<!--", lt)) {
        const end = xml.indexOf("-->", lt + 4);
        if (end < 0) throw new XmlError("XML tidak lengkap.");
        i = end + 3;
      } else if (xml.startsWith("<![CDATA[", lt)) {
        const end = xml.indexOf("]]>", lt + 9);
        if (end < 0) throw new XmlError("XML tidak lengkap.");
        handler.text?.(xml.slice(lt + 9, end));
        i = end + 3;
      } else {
        throw new XmlError("Deklarasi DOCTYPE/ENTITY tidak diizinkan.");
      }
    } else if (c1 === "/") {
      const end = xml.indexOf(">", lt + 2);
      if (end < 0) throw new XmlError("XML tidak lengkap.");
      handler.close?.(localName(xml.slice(lt + 2, end).trim()));
      i = end + 1;
    } else {
      // Cari '>' penutup tag dengan memperhatikan nilai atribut berpetik.
      let j = lt + 1;
      let quote: string | null = null;
      while (j < n) {
        const ch = xml[j]!;
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === ">") break;
        j++;
      }
      if (j >= n) throw new XmlError("XML tidak lengkap.");
      let inner = xml.slice(lt + 1, j);
      const selfClosing = inner.endsWith("/");
      if (selfClosing) inner = inner.slice(0, -1);
      const sp = inner.search(/\s/);
      const qname = sp < 0 ? inner : inner.slice(0, sp);
      const attrs: Record<string, string> = {};
      if (sp >= 0) {
        ATTR_RE.lastIndex = 0;
        const rest = inner.slice(sp);
        let m: RegExpExecArray | null;
        while ((m = ATTR_RE.exec(rest))) attrs[localName(m[1]!)] = decodeEntities(m[2] ?? m[3] ?? "");
      }
      const name = localName(qname);
      handler.open?.(name, attrs, selfClosing);
      if (selfClosing) handler.close?.(name);
      i = j + 1;
    }
  }
}
