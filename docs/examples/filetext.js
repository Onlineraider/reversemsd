// Reference implementation (browser + Node, no dependencies). Tested against the Kotlin/Python vectors.
const START = "⟦MSDF:", HEAD_END = "⟧", END = "⟦/MSDF⟧", REF_START = "⟦MSDF-REF:", SHADOW_PREFIX = "⟦MSDF-CH:";
const toCp = v => (v < 0xD800 ? v : v + 0x800);
const fromCp = cp => (cp < 0xD800 ? cp : (cp >= 0xE000 && cp - 0x800 < (1 << 20) ? cp - 0x800 : -1));

function crc32(bytes) { // IEEE 802.3, same as java.util.zip.CRC32 / zlib.crc32
  let c, crc = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) { c = (crc ^ bytes[i]) & 0xFF; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xEDB88320 : c >>> 1; crc = (crc >>> 8) ^ c; }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/** name: string, data: Uint8Array -> array of message strings. partCp = payload code points per message. */
function encode(name, data, partCp = 1500, id = null) {
  let nb = new TextEncoder().encode(name); if (nb.length > 200) nb = nb.slice(0, 200);
  const body = new Uint8Array(4 + 1 + nb.length + data.length);
  new DataView(body.buffer).setUint32(0, data.length); body[4] = nb.length; body.set(nb, 5); body.set(data, 5 + nb.length);
  const all = new Uint8Array(body.length + 4); all.set(body); new DataView(all.buffer).setUint32(body.length, crc32(body));
  const cps = []; let buf = 0, bits = 0;                       // buf never exceeds 27 bits -> safe in a JS Number
  for (const b of all) { buf = (buf << 8) | b; bits += 8; while (bits >= 20) { cps.push(toCp((buf >>> (bits - 20)) & 0xFFFFF)); bits -= 20; buf &= (1 << bits) - 1; } }
  if (bits > 0) cps.push(toCp((buf << (20 - bits)) & 0xFFFFF));
  id = id || Array.from({ length: 6 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");
  const chunks = []; for (let i = 0; i < cps.length; i += partCp) chunks.push(cps.slice(i, i + partCp)); if (!chunks.length) chunks.push([]);
  return chunks.map((c, i) => `${START}${id}.${i + 1}.${chunks.length}${HEAD_END}${String.fromCodePoint(...c)}${END}`);
  // NOTE: String.fromCodePoint(...c) can overflow the call stack for > ~100k args -> build in slices of 10k in production code.
}

function parsePart(content) {
  const t = content.trim(); if (!t.startsWith(START) || !t.endsWith(END)) return null;
  const he = t.indexOf(HEAD_END, START.length); if (he < 0) return null;
  const h = t.slice(START.length, he).split("."); if (h.length !== 3) return null;
  const idx = parseInt(h[1], 10), total = parseInt(h[2], 10); if (!(idx >= 1 && total >= 1 && idx <= total)) return null;
  return { id: h[0], idx, total, payload: t.slice(he + 1, t.length - END.length) };
}

/** parts: array of parsePart() results with the same id. Returns {state:"done", name, data} | {state:"missing", have, total} | {state:"broken"} */
function assemble(parts) {
  const total = parts[0].total, byIdx = new Map(parts.map(p => [p.idx, p]));
  if (byIdx.size < total) return { state: "missing", have: byIdx.size, total };
  const out = []; let buf = 0, bits = 0;
  for (let i = 1; i <= total; i++) { const p = byIdx.get(i); if (!p) return { state: "broken" };
    for (const ch of p.payload) { const v = fromCp(ch.codePointAt(0)); if (v < 0) return { state: "broken" };
      buf = (buf << 20) | v; bits += 20; while (bits >= 8) { out.push((buf >>> (bits - 8)) & 0xFF); bits -= 8; buf &= (1 << bits) - 1; } } }
  const a = Uint8Array.from(out); if (a.length < 9) return { state: "broken" };
  const dv = new DataView(a.buffer), len = dv.getUint32(0), nl = a[4], end = 5 + nl + len;
  if (end + 4 > a.length || crc32(a.subarray(0, end)) !== dv.getUint32(end)) return { state: "broken" };
  return { state: "done", name: new TextDecoder().decode(a.subarray(5, 5 + nl)), data: a.slice(5 + nl, end) };
}

const shadowName = mainId => SHADOW_PREFIX + mainId.toLowerCase() + HEAD_END;
const shadowMainId = name => { const t = (name || "").trim(); return t.startsWith(SHADOW_PREFIX) && t.endsWith(HEAD_END) ? t.slice(SHADOW_PREFIX.length, -1).toLowerCase() || null : null; };
const refMessage = (id, total, bytes, name) => `📦 ${name} (${Math.floor(bytes / 1024) + 1} KB) – Datei als Text\n${REF_START}${id}.${total}.${bytes}.${encodeURIComponent(name).replace(/[!'()*~]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase())}${HEAD_END}`;
function parseRef(content) {
  const s = (content || "").indexOf(REF_START); if (s < 0) return null;
  const e = content.indexOf(HEAD_END, s); if (e < 0) return null;
  const h = content.slice(s + REF_START.length, e).split("."); if (h.length < 4) return null;   // name (4th field) may itself contain "."
  const total = parseInt(h[1], 10), bytes = parseInt(h[2], 10); if (isNaN(total) || isNaN(bytes)) return null;
  let name = h.slice(3).join("."); try { name = decodeURIComponent(name.replace(/\+/g, "%20")); } catch (_) {}
  return { id: h[0], total, bytes, name };
}
const isFileMessage = c => !!c && (c.trimStart().startsWith(START) || c.includes(REF_START));
module.exports = { encode, parsePart, assemble, shadowName, shadowMainId, refMessage, parseRef, isFileMessage, crc32 };
