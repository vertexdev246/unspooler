/**
 * Programs that read their own source.
 *
 * Some obfuscators hash the text of their own functions, and either refuse to
 * run when it changed or use the hash as part of a key. Any rewrite then
 * breaks the program. Which reads those are cannot be told from their looks,
 * so the program is run as it was delivered, every read that gave back a piece
 * of the program is written down, and the read is replaced by what it gave.
 * From then on the text is a constant like any other.
 */
import { t, parse, generate, programPath, isSelfContained } from "./ast.mjs";
import { runSandbox, evaluateBatch } from "./sandbox.mjs";
import { execute } from "./unpack.mjs";

const LOOKS_AT = new Set(["navigator", "screen", "devicePixelRatio"]);

const isPlace = (n) => t.isIdentifier(n) || (t.isMemberExpression(n) && !n.computed && isPlace(n.object));

/** the value whose text an expression asks for, or null */
function asksText(n) {
  if (t.isCallExpression(n)) {
    const { callee, arguments: args } = n;
    if (t.isMemberExpression(callee)) {
      const key = callee.computed ? callee.property.value : callee.property.name;
      if (key === "toString" && !args.length) return callee.object;
      if (key === "call" && args.length === 1) return args[0];
    }
    if (t.isIdentifier(callee, { name: "String" }) && args.length === 1) return args[0];
  }
  if (t.isBinaryExpression(n, { operator: "+" })) {
    if (t.isStringLiteral(n.left, { value: "" })) return n.right;
    if (t.isStringLiteral(n.right, { value: "" })) return n.left;
  }
  return null;
}

const LOOKS = ["screen.width", "screen.height", "screen.colorDepth", "navigator.language", "navigator.languages", "navigator.hardwareConcurrency", "devicePixelRatio"];

/** machines a program is likely to have been built on, most likely first */
function* machines() {
  const cores = [4, 8, 16, 12, 6, 10, 2, 20, 24, 32, 1, 14, 18, 22, 64, 28, 48, 96];
  const tongues = [["en-US"], ["en-US", "en"], ["en-GB", "en"], ["en"]];
  if (typeof navigator !== "undefined" && navigator) {
    const { language, languages, hardwareConcurrency } = navigator;
    const own = { language, languages: [...(languages ?? [])], hardwareConcurrency };
    yield { navigator: own };
    if (typeof screen !== "undefined") yield { navigator: own, screen: { width: screen.width, height: screen.height, colorDepth: screen.colorDepth }, devicePixelRatio: globalThis.devicePixelRatio };
  }
  yield {}; // a build tool that is not a browser and has no `navigator`
  for (const hardwareConcurrency of cores) yield { navigator: { language: "en-US", languages: ["en-US"], hardwareConcurrency } };
  for (const languages of tongues.slice(1))
    for (const [width, height, devicePixelRatio, colorDepth] of [[1920, 1080, 1, 24], [2560, 1440, 1, 24], [1536, 864, 1, 24], [1440, 900, 2, 30], [1512, 982, 2, 30], [1728, 1117, 2, 30], [1366, 768, 1, 24]])
      for (const hardwareConcurrency of cores.slice(0, 6)) yield { navigator: { language: languages[0], languages, hardwareConcurrency }, screen: { width, height, colorDepth }, devicePixelRatio };
}

/**
 * Keys that are mixed with a fingerprint of the machine only fit on the machine
 * the program was built on. Everywhere else it decrypts to rubbish and stops,
 * which is also how to tell the right one: try likely machines, keep the one
 * on which the program runs.
 * @returns {?{code:string, title:string, why:string}}
 */
export function solveFingerprint(code, { QuickJS, deadline = Date.now() + 15_000 }) {
  if (!/\bnavigator\b/.test(code) || !/\bhardwareConcurrency\b/.test(code)) return null;
  const root = programPath(parse(code));
  const calls = [];
  const sources = new Map();
  root.traverse({
    CallExpression(p) {
      if (p.node.arguments.length || !t.isIdentifier(p.node.callee)) return;
      const f = p.scope.getBinding(p.node.callee.name)?.path;
      if (!f?.isFunctionDeclaration() || f.node.params.length) return;
      const text = code.slice(f.node.start, f.node.end);
      if (LOOKS.filter((x) => new RegExp(`\\b${x.replace(".", "\\.")}\\b`).test(text)).length < 4 || !isSelfContained(f, null, LOOKS_AT)) return;
      sources.set(f.node.start, `(${text})()`);
      calls.push([p.node.start, p.node.end, f.node.start]);
    },
  });
  if (!calls.length) return null;
  const first = execute(QuickJS, code);
  if (!first.error || first.timedOut) return null; // it runs here as well

  const candidates = [...machines()];
  const keys = [...sources.keys()];
  const expressions = candidates.flatMap((m) =>
    keys.map((k) => `(function (screen, navigator, devicePixelRatio) { return ${sources.get(k)}; })(${["screen", "navigator", "devicePixelRatio"].map((n) => JSON.stringify(m[n]) ?? "undefined").join(", ")})`));
  const words = evaluateBatch(QuickJS, "", expressions, { timeoutMs: 4000 });
  if (!words) return null;
  const tried = new Set();
  for (let i = 0; i < candidates.length && Date.now() < deadline; i++) {
    const row = keys.map((_, k) => words[i * keys.length + k]);
    if (row.some((r) => r?.[0] !== "n") || tried.has(row.join())) continue;
    tried.add(row.join());
    let next = code;
    for (const [start, end, k] of [...calls].sort((a, b) => b[0] - a[0])) next = next.slice(0, start) + row[keys.indexOf(k)][1] + next.slice(end);
    if (execute(QuickJS, next).error) continue;
    const m = candidates[i];
    const about = m.navigator ? `${m.navigator.hardwareConcurrency} processor threads, language ${m.navigator.language}, ${m.screen ? `a ${m.screen.width} by ${m.screen.height} screen` : "no screen"}` : "no browser";
    return { code: next, title: "Solve the machine fingerprint", why: `the keys are mixed with a fingerprint of the machine, so the program only runs on one like that it was built on; of ${tried.size} likely machine(s) tried, it runs on one with ${about}` };
  }
  return null;
}

/** @returns {?{code:string, title:string, why:string}} */
export function freezeOwnText(code, { QuickJS }) {
  if (!/toString|\bString\b|["']{2}/.test(code) || !/\.\s*(toString|call)\b|\[["']toString|\bString\s*\(|\+\s*["']{2}|["']{2}\s*\+/.test(code)) return null;
  let ast;
  try {
    ast = parse(code);
  } catch {
    return null;
  }
  const find = (root) => {
    const sites = [];
    root.traverse({
      "CallExpression|BinaryExpression"(p) {
        const of = asksText(p.node);
        if (of && isPlace(of)) sites.push(p);
      },
    });
    return sites;
  };
  let sites = find(programPath(ast));
  if (!sites.length || sites.length > 5000) return null;

  // the functions must keep their text while they are watched, so the probes
  // are put into the text itself and taken out of what is reported
  const probes = sites.map((p, i) => ({ start: p.node.start, end: p.node.end, i })).filter((s) => s.start != null);
  const inserts = probes.flatMap((s) => [[s.start, 1, `__unspoolText(${s.i},`], [s.end, 0, ")"]]).sort((a, b) => b[0] - a[0] || b[1] - a[1]);
  let watched = code;
  for (const [at, , text] of inserts) watched = watched.slice(0, at) + text + watched.slice(at);
  const { texts } = runSandbox(QuickJS, watched, { hookEval: true });

  const values = new Map();
  for (const [i, text] of texts ?? []) {
    if (values.has(i) && values.get(i) !== text) values.set(i, null);
    else values.set(i, text);
  }
  let count = 0;
  const declared = (p) => {
    // never reached in the sandbox, but there is only one function it can be
    const of = asksText(p.node);
    const b = t.isIdentifier(of) ? p.scope.getBinding(of.name) : null;
    if (!b || b.constantViolations.length || !(p.isCallExpression() && t.isMemberExpression(p.node.callee))) return null;
    const f = b.path.isFunctionDeclaration() ? b.path.node : b.path.isVariableDeclarator() && t.isFunction(b.path.node.init) ? b.path.node.init : null;
    return f ? code.slice(f.start, f.end) : null;
  };
  sites.forEach((p, i) => {
    const text = values.has(i) ? values.get(i) : declared(p);
    if (typeof text !== "string" || text.length < 12 || !code.includes(text)) return;
    p.replaceWith(t.stringLiteral(text));
    count++;
  });
  if (!count) return null;
  return {
    code: generate(ast),
    title: "Freeze self-inspection",
    why: `${count} place(s) read the source text of the program's own functions, so any change would have been noticed; each was replaced by the text it reads in the original`,
  };
}
