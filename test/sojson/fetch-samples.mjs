/**
 * Downloads the public samples listed in samples.json that are not vendored
 * (most have no licence that allows copying them here) into ./fetched/.
 * They are untrusted: stored as .txt, checked against a pinned SHA-256, and
 * only ever parsed by the tests. Never run them.
 *
 *   npm run samples:sojson
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fetchedFile, samples } from "./samples.mjs";

const wanted = samples.filter((s) => !s.vendored && !fs.existsSync(fetchedFile(s)));
const byRepo = Map.groupBy ? Map.groupBy(wanted, (s) => `${s.repo}@${s.commit}`) : wanted.reduce((m, s) => m.set(`${s.repo}@${s.commit}`, [...(m.get(`${s.repo}@${s.commit}`) || []), s]), new Map());
let bad = 0;
for (const [id, list] of byRepo) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sojson-samples-"));
  const git = (...args) => execFileSync("git", ["-C", tmp, ...args], { maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "inherit"] });
  try {
    // no checkout: the blobs are read straight from the object store
    git("init", "-q", "--bare");
    git("fetch", "-q", "--depth", "1", `https://github.com/${list[0].repo}`, list[0].commit);
    for (const s of list) {
      const data = git("cat-file", "blob", `${s.commit}:${s.path}`);
      if (createHash("sha256").update(data).digest("hex") !== s.sha256) throw new Error(`${s.path}: SHA-256 mismatch`);
      fs.mkdirSync(path.dirname(fetchedFile(s)), { recursive: true });
      fs.writeFileSync(fetchedFile(s), data);
      console.log(`${s.edition}  ${s.repo}  ${s.path}`);
    }
  } catch (e) {
    bad++;
    console.error(`${id}: ${e.message}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
process.exitCode = bad ? 1 : 0;
