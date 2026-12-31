<h1 align="center">
  <picture>
    <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/hero-still.svg">
    <img src="docs/images/hero.svg" alt="Unspooler: obfuscated JavaScript in, readable code out" width="100%">
  </picture>
</h1>

**Unspooler** unwinds obfuscated JavaScript back into something you can read. Paste
obfuscated code in, get clean, formatted source out — it runs **entirely in your
browser**, so nothing is ever uploaded. Where understanding the code means running it,
it runs only inside an isolated interpreter (see [Safety](#safety)).

> Live: **https://unspooler.pages.dev** · Deployed as a static site on Cloudflare Pages.

<p align="center">
  <a href="https://unspooler.pages.dev">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-dark.png">
      <img src="docs/images/app-light.png" alt="Unspooler turning a wall of JS-Confuser output into 11 readable lines" width="100%">
    </picture>
  </a>
  <br>
  <em>Obfuscated in, readable out — no server, no upload.</em>
</p>

---

## How it unspools

The engine works out how the input operates and peels it one layer at a time: analyse,
pick a technique, apply it, check the result, repeat until nothing applies. Every step
is listed in the UI with the evidence that triggered it, its size before and after, and
the code at that point.

Techniques are chosen from structure and behaviour, not from the obfuscator's name:

| Technique | What triggers it |
| --- | --- |
| Text encodings | `javascript:` / `data:` URLs, HTML `<script>` carriers, invisible-character and binary-digit encodings. |
| Run-time unpacking | Anything that ends in `eval`, `Function`, `.constructor` or a timer string: packers, JSFuck-style alphabets, emoji / kaomoji encoders, home-made ciphers. The payload is captured in the sandbox. |
| Self-inspection | The program is watched while it reads the text of its own functions, or a fingerprint of the machine that is part of its keys, and those reads become constants (`src/unspool/selftext.mjs`). |
| Guards | A part that only watches for debuggers, replaced builtins or lost time is taken out, and put back if the program then does anything else in the sandbox (`src/unspool/guards.mjs`). |
| String decoders | Side-effect-free functions called with constant arguments, found by dataflow, evaluated in the sandbox and inlined. |
| Call wrappers and caches | Helpers are run on stand-ins; the ones that only pass a call on are removed. So are strings built on first use, builtins kept under other names, dummy parameters and timers that run nothing (`src/unspool/calls.mjs`). |
| Control flow | A loop around a switch is simulated one state at a time and written back as ifs and loops (`src/unspool/flow.mjs`). Programs merged into one numbered function are split again (`src/unspool/dispatch.mjs`). |
| Impossible tests | Comparisons are decided by working out which numbers each side can be, or by trying every value a random number can take. |
| Simplification | Constant folding (charcode, base64, XOR …), proxy wrappers and storage objects, opaque predicates, dead code, switch-based flattening, debugger traps, escaped literals. |
| VM / bytecode | [js-confuser-vm](https://github.com/MichaelXF/js-confuser-vm) bytecode is lifted back to JavaScript, with a disassembly view (`src/vm/`). So are stack VMs that keep variables in scope objects, whatever their opcode numbers and names (`src/scopevm/`); classes and generators in those are not supported yet. Any other interpreter with an operand stack is specialized to its bytecode (`src/pe/`): the runtime is evaluated with the program's values left open, and what remains is the program. Generators, classes, spread, destructuring and some async runtimes are not supported there yet; such files are left as they are. |
| Nested interpreters | Interpreters that call themselves for each block or function are run symbolically over their bytecode; scopes kept in objects or Maps become variables again (`src/pe/nested.mjs`). |
| Interpreter clutter | Tables that hide objects behind numbers, two generators that always agree and stack pointers next to a stack are recognised by running them, and taken out (`src/pe/boxes.mjs`, `watch.mjs`, `depth.mjs`). |
| Function wrappers | Programs cut into small arrow functions, state machines and computed constants are put back together by evaluating whatever does not depend on the program's input (`src/unspool/unwrap.mjs`). |

Generic rewrites are compared against the original in the sandbox (same observable
calls) when the program runs there to completion; a rewrite that changes behaviour is
discarded. When static reversal is incomplete, a **behaviour trace** shows what the
program did: the calls it made and the source it generated.

## Tool-specific passes

On top of the generic techniques there are exact reversal passes for known tools:

| Obfuscator | Coverage |
| --- | --- |
| **JS-Confuser** | Low / Medium / High presets — string encoding & concealing, control-flow flattening, opaque predicates, dispatcher, global/variable masking, pack, and more. |
| **javascript-obfuscator** (obfuscator.io) | Default → High — string array (rotation / base64 / RC4 / wrappers), control-flow switch flattening, dead-code, number & string transforms, self-defending. |
| **Sojson / jsjiami** | V4 – V7 — character-code payload (V4), rotated RC4 / base64 string tables (V5 – V7), control-flow storage, dead branches, self-defence and version checks. See [editions](#sojson--jsjiami-editions). |
| **AfterPack** | light – extreme (its minify tier only minifies) — function wrappers, state machines, string decoders. |
| **estrogen**, **Ruam**, **jscvm**, **obfuscate-vm** | Bytecode, at every tier, through the generic stack-VM lifter above. |
| **ToilDefender** | Low – max — merged functions, scope arrays, packed objects, per-function VMs with captured variables. |
| **egodeath** | 3,000 to 200,000 target tokens — call wrappers, cached strings, dummy parameters, modular dispatch, tripwires. Tripwires that fire for one specific input value are kept, because removing them would change the program. |
| **Obscura.js** | Low – high — nested state machines, bound builtins, integrity tags. Tested without its `mba` and `functionTable` options, which broke the test script by themselves. |
| **JSArmor** | Single tier. Its self-checks can only print warnings, so they are removed and named in the notes. |
| **obscura-rs**, **javascript-obfuscator-lite**, **kaadon-encrypt** | Undone on the test script. |
| **webfuscator** | All settings — string tables, encoded strings, self-defence. |
| **VMX**, **Cy JSVMP**, **Twisted**, **facelessJsvmp**, **js-vm-obfuscator** | Bytecode, through the lifter for interpreters that call themselves. |
| **obfuscatejs.com**, **tsvmp.com** | Bytecode, the same way. All five strengths of the first and difficulty 0 to 2 of the second. |
| **Husk**, **CloakJS**, **Javascript-Cool** | Every tier. Guards that only watch for debuggers or changed text are removed and named in the notes. |
| **ShroudJS**, **js-Z** | Undone, including four rounds of ShroudJS. |
| **JSDefender** | Self-defending eval layers decrypted, constant/JSFuck helpers folded, switch-in-a-loop state machines rebuilt. |
| **Dean Edwards' packer**, **JSFuck**, **jjencode / aaencode** | Decoded statically. |
| **jfogs**, **gnirts**, **js-virtualizer** | Decoded / lifted where the shape is proven. |

**js-virtualizer** shuffles its opcode numbers on every build, so its output can only be
read together with the VM file generated alongside it. Attach that file with **Add VM
file**; Unspooler asks for it when an input needs one.

## Binary inputs

Open or drop these files:

- **`.jsc`** (V8 cached bytecode: bytenode, Electron) — decompiled to JavaScript, then
  unspooled like any other input. The decompiler is vendored from
  [8zav3/jscdec](https://github.com/8zav3/jscdec) (MIT per its `package.json`). V8's
  bytecode format differs between builds, and recovering names needs a per-build table
  (`tools/calibrate-jsc.cjs` makes one). Unknown builds are reported, not guessed.
- **`.asar`** (Electron archives) — the scripts are listed; pick one to unspool.

## Limits

No tool reverses every obfuscation. Expect incomplete results from virtual machines
other than the ones listed (Byteveil, KrakVM and jsvmp.top, for example), code that depends on a real browser, server or secret key,
payloads gated on the environment or time, and unfamiliar control-flow schemes. Names
that the obfuscator removed cannot be recovered. Very large inputs (around 1 MB of
obfuscated code) take tens of seconds.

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
web/worker-entry.js ──▶ src/unspool/engine.mjs ──▶ sandbox, generic techniques
                                             ├─▶ src/deobf.mjs (+ detect, cff, obfio, jsdefender, …)
                                             └─▶ src/vm/, src/scopevm/, src/pe/ (bytecode devirtualizers)
                    ──▶ src/binary/ (.jsc, .asar)
web/main.js         ──▶ CodeMirror editors, worker wiring
web/supported.js    ──▶ the list of supported tools on the page
build.mjs           ──▶ esbuild → dist/  (static, deployable anywhere)
```

## Develop

```bash
npm install
npm test         # test/*.mjs and test/vm/*.mjs
npm run dev      # builds + serves http://127.0.0.1:8788 (sourcemaps, unminified)
```

## Test

```bash
npm test         # Node 22 or newer; runs every test/**/*.test.mjs
```

Each example on the site (`web/samples.js`, code in `web/samples/`) has its expected output in
`test/samples/<key>.expected.js`. When a change improves an output, update that file.
CI runs the tests and the build on every pull request.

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

Static passes **parse** input with Babel and rewrite the AST. The engine also
**executes** untrusted code where that is the only way to see what it does — inside
[QuickJS compiled to WebAssembly](https://github.com/justjake/quickjs-emscripten), in a
fresh runtime with a memory cap, stack cap and deadline, and with no host functions at
all: the console, DOM, timers and `require` it sees are recording stand-ins that live
inside the interpreter. The native `eval` / `Function` of the page are never applied to
input. All work happens client-side in a Web Worker. Treat the *output* as untrusted
code all the same: deobfuscating a program does not make it safe to run.

## License

[MIT](LICENSE)
