/** Electron .asar archives: a Pickle-framed JSON directory followed by raw file data. */

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

export function isAsar(bytes) {
  if (bytes.length < 16) return false;
  const v = view(bytes);
  const headerSize = v.getUint32(4, true);
  const jsonLength = v.getUint32(12, true);
  return v.getUint32(0, true) === 4 && headerSize >= jsonLength + 8 && 8 + headerSize <= bytes.length && bytes[16] === 0x7b;
}

/**
 * -> [{ path, data: Uint8Array | null, note? }] ; data views share the archive's memory.
 * Only entries with data are safe to use as relative paths.
 */
export function readAsar(bytes) {
  if (!isAsar(bytes)) throw new Error("not an asar archive");
  const v = view(bytes);
  const base = 8 + v.getUint32(4, true);
  const root = JSON.parse(new TextDecoder().decode(bytes.subarray(16, 16 + v.getUint32(12, true))));
  const files = [];
  const stack = [["", root]];
  while (stack.length) {
    const [dir, node] = stack.pop();
    for (const [name, entry] of Object.entries(node.files ?? {})) {
      const path = dir ? `${dir}/${name}` : name;
      // names come from the archive: never hand out one that could climb out of a target folder
      if (name === "" || name === "." || name === ".." || /[\/\\\0]/.test(name)) files.push({ path, data: null, note: "unsafe entry name" });
      else if (entry === null || typeof entry !== "object") files.push({ path, data: null, note: "malformed entry" });
      else if (entry.files) stack.push([path, entry]);
      else if (entry.link != null) files.push({ path, data: null, note: `symlink to ${entry.link}` });
      else if (entry.unpacked) files.push({ path, data: null, note: "stored outside the archive (app.asar.unpacked)" });
      else {
        const start = base + Number(entry.offset);
        const end = start + Number(entry.size);
        if (!(start >= base && end >= start && end <= bytes.length)) files.push({ path, data: null, note: "entry points outside the archive" });
        else files.push({ path, data: bytes.subarray(start, end) });
      }
    }
  }
  return files.sort((a, b) => (a.path < b.path ? -1 : 1));
}
