# Unspooler

**Unspooler** unwinds obfuscated JavaScript back into something you can read. Paste
obfuscated code in, get clean, formatted source out — it runs **entirely in your
browser**, so nothing is ever uploaded, and the input is only *parsed*, never executed.

> Live: **https://unspooler.pages.dev** · Deployed as a static site on Cloudflare Pages.

<p align="center"><em>Obfuscated in, readable out — no server, no upload.</em></p>

---

## What it reverses

Unspooler recognises the obfuscator from its fingerprint and applies the matching
passes. Supported today:

| Obfuscator | Coverage |
| --- | --- |
| **JS-Confuser** | Low / Medium / High presets — string encoding & concealing, control-flow flattening, opaque predicates, dispatcher, global/variable masking, pack, and more. |
| **javascript-obfuscator** (obfuscator.io) | Default → High — string array (rotation / base64 / RC4 / wrappers), control-flow switch flattening, dead-code, number & string transforms, self-defending. |
| **Sojson / jsjiami** | V4 – V7 — character-code payload (V4), rotated RC4 / base64 string tables (V5 – V7), control-flow storage, dead branches, self-defence and version checks. See [editions](#sojson--jsjiami-editions). |
| **JSDefender** | Self-defending eval layers decrypted, constant/JSFuck helpers folded, switch-in-a-loop state machines rebuilt. |
| **Dean Edwards' packer** | `eval(function(p,a,c,k,e,d){…})` unpacked statically (all token encodings). |
| **JSFuck** | `[]()!+` programs parsed and recovered. |
| **jjencode / aaencode** | Symbol / kaomoji encodings decoded statically. |
| **jfogs**, **gnirts**, **js-virtualizer** | Decoded / lifted where the shape is proven. |

Everything is **shape-matched**: constructs that don't match a known obfuscator
template are left untouched, so Unspooler never guesses and never changes behaviour.

### Sojson / jsjiami editions

| Edition | Status |
| --- | --- |
| **V4** (`sojson.v4`, `jsjiami.com.v4`) | Reversed |
| **V5** (`sojson.v5`, `jsjiami.com.v5`) | Reversed |
| **V6** (`jsjiami.com.v6`) | Reversed |
| **V7** (`jsjiami.com.v7`) | Reversed |
| V1 – V3, V8 and later | **Not supported** — no public samples found. Named by the detector, output left as is. |
| `jsjiami.com` / `sojson.com` files without a version number | Only as far as they reuse one of the schemes above (one sample seen). |

Debugger traps and console blockers are kept in the output, because removing them
would change what the program does. Text that cannot be decoded with certainty stays
encoded and is reported. The samples behind this, and where each came from, are in
[`test/sojson`](test/sojson/README.md).

## How it works

The deobfuscator core is a set of Babel passes (`src/`). The browser build bundles
that core — unchanged — into a **Web Worker** with esbuild, shimming the handful of
Node built-ins it touches (`module.createRequire`, `node:zlib`, `Buffer`) for the
browser. The UI ([CodeMirror 6](https://codemirror.net/)) talks to the worker, so the
heavy AST work never blocks the page.

```
web/worker-entry.js ──▶ src/deobf.mjs (+ detect, cff, obfio, jsdefender, …)
web/main.js         ──▶ CodeMirror editors, worker wiring
build.mjs           ──▶ esbuild → dist/  (static, deployable anywhere)
```

## Develop

```bash
npm install
npm run dev      # builds + serves http://127.0.0.1:8788 (sourcemaps, unminified)
```

## Build

```bash
npm run build    # → dist/  (minified static site)
```

## Test

```bash
npm test
npm run samples:sojson   # optional: fetch the public Sojson samples that are not vendored
```

## Deploy to Cloudflare Pages

**Dashboard (Git integration):** connect this repo and set

- **Build command:** `npm run build`
- **Build output directory:** `dist`

**Wrangler (direct upload):**

```bash
npm run build
npx wrangler pages deploy dist --project-name unspooler
```

The output is fully static — it works on any static host (Pages, Netlify,
GitHub Pages, an S3 bucket).

## Safety

Unspooler **parses** input with Babel and rewrites the AST. It does **not** execute the
code it is given — encoders like JSFuck/packer are evaluated with a pure, sandboxed
sub-evaluator, never the real `eval`. All work happens client-side in a Web Worker.

## License

[MIT](LICENSE)
