// Builds the static site into dist/. Pure client-side: the deobfuscator core
// is bundled (unchanged) into a module Web Worker; Node built-ins it reaches
// for (module.createRequire, node:zlib, Buffer, process) are shimmed for the
// browser. Output is static files deployable to Cloudflare Pages.
import * as esbuild from "esbuild";
import { fileURLToPath } from "url";
import path from "path";
import fs from "fs";
import http from "http";
import { SAMPLES } from "./web/samples.js";
import { supportedHtml, techniquesHtml, limitsHtml } from "./web/supported.js";

const root = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(root, "dist");
const assets = path.join(dist, "assets");
const serve = process.argv.includes("--serve");

const shim = (p) => path.join(root, "web", "shims", p);

/** shared bundle settings */
const common = {
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  legalComments: "none",
  logLevel: "info",
  alias: {
    module: shim("node-module.js"),
    "node:module": shim("node-module.js"),
    zlib: shim("node-zlib.js"),
    "node:zlib": shim("node-zlib.js"),
    assert: shim("node-assert.js"),
    "node:assert": shim("node-assert.js"),
  },
  inject: [shim("globals-inject.js")],
  define: { "process.env.NODE_ENV": '"production"' },
};

/** file name of a build's one entry bundle, e.g. "main-3KQ7ZP1A.js" */
const entryFile = (result) => path.basename(Object.keys(result.metafile.outputs).find((f) => result.metafile.outputs[f].entryPoint));

async function build() {
  fs.rmSync(dist, { recursive: true, force: true });
  fs.mkdirSync(assets, { recursive: true });

  // /assets/ is cached for a year (see _headers), so each bundle's name carries a
  // content hash: main.js names the worker, and index.html names main.js
  const hashed = { entryNames: "[name]-[hash]", metafile: true };

  const worker = await esbuild.build({
    ...common,
    ...hashed,
    entryPoints: { worker: path.join(root, "web", "worker-entry.js") },
    outdir: assets,
    minify: !serve,
    sourcemap: serve,
  });

  const main = await esbuild.build({
    ...common,
    ...hashed,
    define: { ...common.define, __WORKER_FILE__: JSON.stringify(entryFile(worker)) },
    entryPoints: { main: path.join(root, "web", "main.js") },
    outdir: assets,
    minify: !serve,
    sourcemap: serve,
  });

  // static files
  const html = fs.readFileSync(path.join(root, "web", "index.html"), "utf8");
  if (!html.includes('src="assets/main.js"')) throw new Error("web/index.html no longer loads assets/main.js");
  const fill = { supported: supportedHtml(SAMPLES), techniques: techniquesHtml(), limits: limitsHtml() };
  const page = html.replace(/<!-- (supported|techniques|limits) -->/g, (_, name) => fill[name]);
  fs.writeFileSync(path.join(dist, "index.html"), page.replace('src="assets/main.js"', `src="assets/${entryFile(main)}"`));
  for (const f of ["style.css", "favicon.svg"]) {
    const from = path.join(root, "web", f);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(dist, f));
  }
  fs.copyFileSync(path.join(root, "node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin-wght-normal.woff2"), path.join(dist, "hanken-grotesk.woff2"));
  fs.mkdirSync(path.join(dist, "samples"));
  for (const id of Object.keys(SAMPLES)) fs.copyFileSync(path.join(root, "web", "samples", `${id}.js`), path.join(dist, "samples", `${id}.js`));
  // Cloudflare Pages SPA-ish niceties
  fs.writeFileSync(path.join(dist, "_headers"), "/assets/*\n  Cache-Control: public, max-age=31536000, immutable\n");

  console.log("built → dist/");
}

await build();

if (serve) {
  const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".map": "application/json" };
  const port = 8788;
  http
    .createServer((req, res) => {
      let rel = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (rel === "/") rel = "/index.html";
      const file = path.join(dist, rel);
      if (!file.startsWith(dist)) { res.writeHead(403); return res.end("forbidden"); }
      fs.readFile(file, (err, data) => {
        if (err) { res.writeHead(404); return res.end("not found"); }
        res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
        res.end(data);
      });
    })
    .listen(port, "127.0.0.1", () => console.log(`dev → http://127.0.0.1:${port}`));
}
