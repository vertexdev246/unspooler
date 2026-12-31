/**
 * Isolated execution of untrusted code in QuickJS (compiled to WebAssembly).
 *
 * The interpreter has NO host functions at all: the console / DOM / timer
 * "stubs" below are ordinary JavaScript that lives inside the VM and only
 * appends to an in-VM log, which the host reads back as one JSON string.
 * Every run gets a fresh runtime with a memory cap, a stack cap and a wall
 * clock deadline. Native eval / Function are never applied to input.
 */
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline } from "quickjs-emscripten-core";
import variant from "@jitl/quickjs-singlefile-mjs-release-sync";

let modulePromise = null;
/** load the wasm module once; every later run reuses it */
export function loadSandbox() {
  return (modulePromise ||= newQuickJSWASMModuleFromVariant(variant));
}

export const DEFAULT_LIMITS = { timeoutMs: 1500, memoryBytes: 256 * 1024 * 1024, stackBytes: 256 * 1024 };

/* Runs inside the VM. Keeps private references to the builtins it uses, so the
   sample cannot silently disable the recorder by replacing globals. */
const PRELUDE = String.raw`
(function (g, hookEval) {
  var J = JSON.stringify, A = Array.isArray, keys = Object.keys, names = Object.getOwnPropertyNames,
      push = Function.prototype.call.bind(Array.prototype.push), slice = Function.prototype.call.bind(String.prototype.slice),
      define = Object.defineProperty, P = Proxy, S = String, F = Function, E = g.eval, D = Date, apply = Reflect.apply, construct = Reflect.construct;
  var events = [], captures = [], timers = [], captured = 0;
  var budget = 0;
  function fmt(v, d, seen) {
    try {
      if (!d) budget = 0;
      if (++budget > 400) return "…";
      if (v === null) return "null";
      var ty = typeof v;
      if (ty === "string") return J(v.length > 2000 ? slice(v, 0, 2000) + "…" : v);
      if (ty === "function") return "[function]";
      if (ty !== "object") return S(v);
      if (v.__isStub) return "[host]";
      if (d > 3 || seen.indexOf(v) >= 0) return "…";
      seen.push(v);
      var out;
      if (A(v)) out = "[" + v.slice(0, 100).map(function (x) { return fmt(x, d + 1, seen); }).join(",") + "]";
      else if (v instanceof Error) out = "[" + v.name + "]";
      else out = "{" + keys(v).slice(0, 100).map(function (k) { return J(k) + ":" + fmt(v[k], d + 1, seen); }).join(",") + "}";
      seen.pop();
      return out;
    } catch (e) { return "[unprintable]"; }
  }
  function args(a) { var r = []; for (var i = 0; i < a.length; i++) r.push(fmt(a[i], 0, [])); return r.join(", "); }
  function log(s) { if (events.length < 3000) push(events, s); }
  function capture(kind, code, params) {
    if (typeof code !== "string" || captures.length >= 200 || captured > 8e6) return;
    captured += code.length;
    push(captures, { kind: kind, code: code, params: params || [] });
  }

  var console = {};
  ["log", "info", "warn", "error", "debug", "trace", "table", "dir", "exception"].forEach(function (m) {
    console[m] = function () { log("console." + m + "(" + args(arguments) + ")"); };
  });
  g.console = console;

  // recording stand-in for browser / node objects
  function stub(path, depth) {
    var store = {};
    var target = function () {};
    return new P(target, {
      get: function (_, k) {
        if (k === "__isStub") return true;
        if (k === Symbol.toPrimitive) return function (hint) { return hint === "number" ? 0 : ""; };
        if (typeof k === "symbol") return undefined;
        if (k in store) return store[k];
        if (k === "toString" || k === "valueOf") return function () { return ""; };
        if (k === "length") return 0;
        if (k === "then") return undefined;
        // questions a guard asks, answered as an ordinary machine would
        if (k === "webdriver") return false;
        if (path === "navigator" && (k === "language" || k === "languages")) return k === "language" ? "en-US" : (store[k] = ["en-US", "en"]);
        if (path === "process" && k === "env") return (store[k] = {});
        if (depth > 6) return undefined;
        return (store[k] = stub(path + "." + k, depth + 1));
      },
      set: function (_, k, v) { if (typeof k !== "symbol") log(path + "." + k + " = " + fmt(v, 0, [])); store[k] = v; return true; },
      apply: function (_, self, a) {
        log(path + "(" + args(a) + ")");
        for (var i = 0; i < a.length; i++) if (typeof a[i] === "function" && timers.length < 50) push(timers, a[i]);
        return depth > 6 ? undefined : stub(path + "()", depth + 1);
      },
      construct: function (_, a) { log("new " + path + "(" + args(a) + ")"); return stub("new " + path, depth + 1); },
    });
  }
  ["document", "navigator", "location", "localStorage", "sessionStorage", "history", "screen", "XMLHttpRequest", "WebSocket", "fetch", "alert", "prompt", "confirm", "Image", "process", "module", "exports", "require", "Deno", "chrome", "crypto", "addEventListener", "postMessage"].forEach(function (n) {
    if (!(n in g)) g[n] = stub(n, 0);
  });
  g.window = g; g.self = g; g.global = g;

  function timer(kind) {
    return function (fn, ms) {
      if (typeof fn === "string") { capture(kind, fn); if (timers.length < 50) push(timers, function () { E(fn); }); }
      else { log(kind + "(fn, " + fmt(ms, 0, []) + ")"); if (typeof fn === "function" && timers.length < 50) push(timers, fn); }
      return timers.length;
    };
  }
  g.setTimeout = timer("setTimeout"); g.setInterval = timer("setInterval"); g.setImmediate = timer("setImmediate");
  g.requestAnimationFrame = timer("requestAnimationFrame");
  g.queueMicrotask = function (fn) { push(timers, fn); };
  g.clearTimeout = g.clearInterval = function () {};

  // determinism, so that "before" and "after" runs can be compared
  var seed = 123456789;
  Math.random = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  function FixedDate() {
    if (!new.target) return new D(1700000000000).toString();
    return construct(D, arguments.length ? arguments : [1700000000000], new.target);
  }
  FixedDate.prototype = D.prototype; FixedDate.now = function () { return 1700000000000; }; FixedDate.parse = D.parse; FixedDate.UTC = D.UTC;
  g.Date = FixedDate;
  g.performance = { now: function () { return 1; } };

  var B = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  if (!g.atob) g.atob = function (s) {
    s = S(s).replace(/[\t\n\f\r ]+/g, "").replace(/=+$/, "");
    var out = "", bits = 0, n = 0;
    for (var i = 0; i < s.length; i++) {
      var c = B.indexOf(s.charAt(i));
      if (c < 0) throw new Error("InvalidCharacterError");
      bits = ((bits << 6) | c) & 0xffffff; n += 6;
      if (n >= 8) { n -= 8; out += S.fromCharCode((bits >> n) & 255); }
    }
    return out;
  };
  if (!g.btoa) g.btoa = function (s) {
    s = S(s);
    var out = "";
    for (var i = 0; i < s.length; i += 3) {
      var a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
      if (a > 255 || b > 255 || c > 255) throw new Error("InvalidCharacterError");
      var t = (a << 16) | ((b || 0) << 8) | (c || 0);
      out += B[(t >> 18) & 63] + B[(t >> 12) & 63] + (i + 1 < s.length ? B[(t >> 6) & 63] : "=") + (i + 2 < s.length ? B[t & 63] : "=");
    }
    return out;
  };
  if (!g.TextDecoder) g.TextDecoder = function () {
    this.decode = function (u) { var s = ""; for (var i = 0; i < u.length; i++) s += (u[i] < 16 ? "%0" : "%") + u[i].toString(16); return decodeURIComponent(s); };
  };
  if (!g.TextEncoder) g.TextEncoder = function () {
    this.encode = function (s) {
      var e = encodeURIComponent(S(s)), r = [];
      for (var i = 0; i < e.length; i++) {
        if (e[i] === "%") { r.push(parseInt(e.substr(i + 1, 2), 16)); i += 2; } else r.push(e.charCodeAt(i));
      }
      return new Uint8Array(r);
    };
  };

  // obfuscator.io's "self defending" check hangs in this pattern once the code
  // has line breaks, and ignores the result; on one-line code it finds 0
  var search = Function.prototype.call.bind(String.prototype.search);
  String.prototype.search = function (p) { return S(p) === "(((.+)+)+)+$" ? 0 : search(this, p); };

  // code generation hooks
  var noop = function () {};
  function hookCtor(Real) {
    var hooked = function () {
      var a = arguments;
      // debugger traps compile the same one-word function thousands of times
      if (a.length === 1 && a[0] === "debugger") return noop;
      if (a.length) capture("Function", S(a[a.length - 1]), Array.prototype.slice.call(a, 0, -1).map(S));
      return new.target ? construct(Real, a) : apply(Real, this, a);
    };
    hooked.prototype = Real.prototype;
    define(Real.prototype, "constructor", { value: hooked, writable: true, configurable: true });
    return hooked;
  }
  g.Function = hookCtor(F);
  try {
    hookCtor(Object.getPrototypeOf(async function () {}).constructor);
    hookCtor(Object.getPrototypeOf(function* () {}).constructor);
  } catch (e) {}
  var texts = [];
  // what a function's text was before the probes were put into it: every probe
  // is an opening with a number and one closing parenthesis
  function withoutProbes(v) {
    var out = "", open = [], depth = 0, m;
    for (var i = 0; i < v.length; i++) {
      if (v[i] === "_" && (m = /^__unspoolText\(\d+,/.exec(v.substr(i, 40)))) { push(open, depth++); i += m[0].length - 1; continue; }
      if (v[i] === "(") depth++;
      else if (v[i] === ")" && open.length && --depth === open[open.length - 1]) { open.pop(); continue; }
      else if (v[i] === ")" && !open.length) depth--;
      out += v[i];
    }
    return out;
  }
  define(g, "__unspoolText", { value: function (i, v) {
    if (typeof v !== "string" || !/^\s*(async\b|function\b|class\b|\(|[\w$]+\s*=>)/.test(v)) return v;
    if (v.indexOf("__unspoolText(") >= 0) v = withoutProbes(v);
    if (texts.length < 5000 && v.length < 1e6) push(texts, [i, v]);
    return v;
  } });
  define(g, "__unspoolCapture", { value: function (x) { capture("eval", x); return x; } });
  if (hookEval) g.eval = function (x) { capture("eval", x); return E(x); };

  var baseline = names(g);
  define(g, "__unspoolReport", { value: function () {
    for (var i = 0; i < timers.length && i < 50; i++) {
      try { if (typeof timers[i] === "function") timers[i](); } catch (e) { log("throw " + (e && e.name)); }
    }
    var globals = {};
    names(g).forEach(function (n) {
      if (baseline.indexOf(n) >= 0) return;
      budget = 0;
      try { var v = g[n]; globals[n] = typeof v === "function" ? "[function]" : fmt(v, 1, []); } catch (e) { globals[n] = "?"; }
    });
    return J({ events: events, captures: captures, globals: globals, texts: texts });
  } });
})
`;

function withVm(QuickJS, limits, fn) {
  const { timeoutMs, memoryBytes, stackBytes } = { ...DEFAULT_LIMITS, ...limits };
  const runtime = QuickJS.newRuntime();
  runtime.setMemoryLimit(memoryBytes);
  runtime.setMaxStackSize(stackBytes);
  const deadline = () => runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + timeoutMs));
  const vm = runtime.newContext();
  const evaluate = (source) => {
    deadline();
    const r = vm.evalCode(source);
    if (r.error) {
      const e = vm.dump(r.error);
      r.error.dispose();
      return { error: { name: String(e?.name ?? "Error"), message: String(e?.message ?? e) } };
    }
    const value = vm.typeof(r.value) === "string" ? vm.getString(r.value) : null;
    r.value.dispose();
    return { value };
  };
  const drain = () => {
    deadline();
    const r = runtime.executePendingJobs();
    r.error?.dispose();
  };
  try {
    return fn(evaluate, drain);
  } finally {
    // a run that hit a limit can leave objects alive, which quickjs reports by
    // failing in dispose; the runtime is discarded either way
    try {
      vm.dispose();
      runtime.dispose();
    } catch {
      modulePromise = null;
    }
  }
}

/**
 * Keep one VM open while `fn(evaluate)` runs; `evaluate(source)` returns the
 * string a script produces and throws if it fails. `fn` must be synchronous.
 */
export function sandboxSession(QuickJS, setup, fn, limits = {}) {
  return withVm(QuickJS, limits, (evaluate) => {
    const ask = (source) => {
      const r = evaluate(source);
      if (r.error) throw new Error(`${r.error.name}: ${r.error.message}`);
      return r.value;
    };
    ask(`${PRELUDE}(globalThis, false);`);
    ask(setup);
    return fn(ask);
  });
}

const isLimit = (e) => !!e && (e.message === "interrupted" || e.message === "out of memory" || /stack overflow/.test(e.message));

/**
 * Execute a whole program and record what it does.
 * @returns {{ok:boolean, timedOut:boolean, error:?object, events:string[], captures:object[], globals:object}}
 */
export function runSandbox(QuickJS, code, { hookEval = false, ...limits } = {}) {
  const empty = () => ({ events: [], captures: [], globals: {} });
  try {
    return withVm(QuickJS, limits, (evaluate, drain) => {
      const setup = evaluate(`${PRELUDE}(globalThis, ${!!hookEval});`);
      if (setup.error) return { ok: false, timedOut: false, error: setup.error, ...empty() };
      const main = evaluate(code);
      if (!main.error) drain();
      const report = evaluate("__unspoolReport()");
      const data = report.value ? JSON.parse(report.value) : empty();
      const error = main.error || report.error || null;
      if (error) data.events.push("uncaught " + error.name);
      return { ok: !error, timedOut: isLimit(error), error, ...data };
    });
  } catch (e) {
    modulePromise = null;
    return { ok: false, timedOut: true, error: { name: "SandboxError", message: String(e?.message ?? e) }, ...empty() };
  }
}

/**
 * Run `setup`, then evaluate every expression in one batch (forward, or in
 * reverse order). Returns [type, value] | null per expression, or null if the
 * whole batch failed.
 */
export function evaluateBatch(QuickJS, setup, expressions, { reverse = false, ...limits } = {}) {
  const thunks = expressions.map((e) => `function(){return (${e}\n)}`);
  const source = `${PRELUDE}(globalThis, false);
${setup}
;(function (list, reverse) {
  var out = new Array(list.length), total = 0;
  for (var n = 0; n < list.length; n++) {
    var i = reverse ? list.length - 1 - n : n, r = null;
    try {
      var v = list[i]();
      if (typeof v === "string") { total += v.length; if (total < 8e6) r = ["s", v]; }
      else if (typeof v === "number") r = ["n", v === 0 && 1 / v < 0 ? "-0" : String(v)];
      else if (typeof v === "boolean") r = ["b", v];
      else if (v === null) r = ["z"];
      else if (v === undefined) r = ["u"];
      else if (Array.isArray(v) && v.length <= 5000 && v.every(function (x) { return typeof x === "string" || typeof x === "number" && isFinite(x); })) r = ["a", v];
    } catch (e) {}
    out[i] = r;
  }
  return JSON.stringify(out);
})([${thunks.join(",\n")}], ${!!reverse})`;
  try {
    return withVm(QuickJS, limits, (evaluate) => {
      const r = evaluate(source);
      return r.value ? JSON.parse(r.value) : null;
    });
  } catch {
    modulePromise = null;
    return null;
  }
}

/** same observable behaviour? (`after` may only drop helper globals) */
export function sameBehaviour(before, after) {
  if (after.timedOut) return false;
  if (before.events.length !== after.events.length || before.events.some((e, i) => e !== after.events[i])) return false;
  return Object.entries(after.globals).every(([k, v]) => k in before.globals && before.globals[k] === v);
}
