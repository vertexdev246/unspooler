/** Build small .asar archives for tests, including malformed ones. */

const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};

/** Frame a header object and a data section the way Electron's asar does. */
export function frameAsar(header, body = Buffer.alloc(0)) {
  const json = Buffer.from(typeof header === "string" ? header : JSON.stringify(header));
  const pad = Buffer.alloc((4 - (json.length % 4)) % 4);
  const payload = Buffer.concat([u32(json.length), json, pad]);
  return new Uint8Array(Buffer.concat([u32(4), u32(payload.length + 4), u32(payload.length), payload, body]));
}

/**
 * files: { "dir/name": string | Uint8Array | { link } | { unpacked, size } }
 * Each key is split on "/" into nested directories; pass `raw: true` to keep
 * keys whole, as a hostile archive can.
 */
export function makeAsar(files, { raw = false } = {}) {
  const root = { files: Object.create(null) };
  const chunks = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const parts = raw ? [name] : name.split("/");
    let dir = root;
    for (const part of parts.slice(0, -1)) dir = dir.files[part] ??= { files: Object.create(null) };
    const leaf = parts.at(-1);
    if (typeof value === "string" || value instanceof Uint8Array) {
      const data = Buffer.from(value);
      dir.files[leaf] = { size: data.length, offset: String(offset) };
      chunks.push(data);
      offset += data.length;
    } else {
      dir.files[leaf] = value;
    }
  }
  return frameAsar(root, Buffer.concat(chunks));
}
