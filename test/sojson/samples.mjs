import fs from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
export const samples = JSON.parse(fs.readFileSync(here("./samples.json"), "utf8"));
export const fetchedFile = (s) => here(`./fetched/${s.sha256.slice(0, 16)}.js.txt`);
/** text of a sample, or null when it has not been fetched */
export function readSample(s) {
  const file = s.vendored ? here(`./vendored/${s.vendored}`) : fetchedFile(s);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}
