/**
 * Test builds of the scope-chain VM. The runtime is the one from
 * fixtures/add.obf.js, unchanged apart from what that obfuscator randomises
 * (names, record keys, opcode numbers, operand positions, block size, opcode
 * mask, encrypted strings). The fixture only carries the nine handlers its
 * program needs; the others here are WRITTEN FOR THESE TESTS in the same
 * style and are not taken from the real tool.
 */
import fs from "node:fs";
import { createRequire } from "node:module";

const { parse } = createRequire(import.meta.url)("@babel/parser");
const fixture = fs.readFileSync(new URL("./fixtures/add.obf.js", import.meta.url), "utf8");

const rng = (seed) => () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32;

/** source -> {code: [[op, arg]], consts} */
function compile(source) {
  const consts = [], code = [], pending = [];
  const con = (v) => consts.push(v) - 1;
  const emit = (op, arg = null) => code.push([op, arg]) - 1;
  const jump = (op) => emit(op);
  const land = (at) => { code[at][1] = code.length; };
  let loops = [], tries = 0;
  const fnRecord = (n, name) => {
    const rec = { name: n.id?.name ?? name ?? "", params: [], arrow: n.type === "ArrowFunctionExpression", async: !!n.async, length: 0 };
    for (const p of n.params) {
      if (p.type === "RestElement") rec.restParam = p.argument.name;
      else { rec.params.push(p.name ?? p.left.name); rec.length++; }
    }
    pending.push([rec, n]);
    return con(rec);
  };
  const target = (n, compute) => {
    if (n.type === "Identifier") { compute(); emit("SET", con(n.name)); return; }
    expr(n.object); key(n); compute(); emit("SETP");
  };
  const key = (n) => (n.computed ? expr(n.property) : emit("K", con(n.property.name)));
  const args = (list) => { list.forEach((a) => expr(a)); return list.length; };
  function expr(n, name) {
    switch (n.type) {
      case "NumericLiteral": case "StringLiteral": case "BooleanLiteral": emit("K", con(n.value)); break;
      case "NullLiteral": emit("K", con(null)); break;
      case "RegExpLiteral": emit("K", con(new RegExp(n.pattern, n.flags))); break;
      case "Identifier": emit("GET", con(n.name)); break;
      case "ThisExpression": emit("GET", con("this")); break;
      case "FunctionExpression": case "ArrowFunctionExpression": emit("FN", fnRecord(n, name)); break;
      case "ArrayExpression": emit("ARR", args(n.elements)); break;
      case "ObjectExpression":
        for (const p of n.properties) { p.computed ? expr(p.key) : emit("K", con(p.key.name ?? p.key.value)); expr(p.value, p.key.name); }
        emit("OBJ", n.properties.length);
        break;
      case "BinaryExpression": expr(n.left); expr(n.right); emit("B" + n.operator); break;
      case "UnaryExpression":
        if (n.operator === "typeof" && n.argument.type === "Identifier") { emit("TYPEOF", con(n.argument.name)); break; }
        expr(n.argument); emit("U" + n.operator); break;
      case "AwaitExpression": expr(n.argument); emit("AWAIT"); break;
      case "ConditionalExpression": {
        expr(n.test); const a = jump("JF"); expr(n.consequent); const b = jump("J"); land(a); expr(n.alternate); land(b); break;
      }
      case "LogicalExpression": {
        expr(n.left); emit("DUP"); if (n.operator === "||") emit("U!"); const a = jump("JF"); emit("POP"); expr(n.right); land(a); break;
      }
      case "AssignmentExpression":
        target(n.left, () => { if (n.operator !== "=") { expr(n.left); expr(n.right); emit("B" + n.operator.slice(0, -1)); } else expr(n.right, n.left.name); });
        break;
      case "UpdateExpression": // as statements only, or prefix
        target(n.argument, () => { expr(n.argument); emit("K", con(1)); emit("B" + n.operator[0]); });
        break;
      case "MemberExpression": expr(n.object); key(n); emit("GETP"); break;
      case "NewExpression": expr(n.callee); emit("NEW", args(n.arguments)); break;
      case "CallExpression":
        if (n.callee.type === "MemberExpression") { expr(n.callee.object); key(n.callee); emit("CALLM", args(n.arguments)); }
        else { expr(n.callee); emit("CALL", args(n.arguments)); }
        break;
      default: throw Error("test compiler: " + n.type);
    }
  }
  const declareFns = (list) => list.forEach((s) => { if (s.type === "FunctionDeclaration") { emit("FN", fnRecord(s)); emit("DEF", con(s.id.name)); emit("POP"); } });
  const block = (list) => { declareFns(list); list.forEach(stmt); };
  function stmt(n) {
    switch (n.type) {
      case "FunctionDeclaration": case "EmptyStatement": break;
      case "ExpressionStatement": expr(n.expression); emit("POP"); break;
      case "VariableDeclaration": for (const d of n.declarations) { if (d.init) expr(d.init, d.id.name); else emit("K", con(undefined)); emit("DEF", con(d.id.name)); emit("POP"); } break;
      case "BlockStatement": block(n.body); break;
      case "ReturnStatement": if (n.argument) expr(n.argument); else emit("GET", con("undefined")); emit("RET"); break;
      case "IfStatement": {
        expr(n.test); const a = jump("JF"); stmt(n.consequent);
        if (n.alternate) { const b = jump("J"); land(a); stmt(n.alternate); land(b); } else land(a);
        break;
      }
      case "WhileStatement": case "ForStatement": {
        if (n.init) n.init.type === "VariableDeclaration" ? stmt(n.init) : (expr(n.init), emit("POP"));
        const top = code.length; let exit = null;
        if (n.test) { expr(n.test); exit = jump("JF"); }
        loops.push({ breaks: [], continues: [], tries });
        stmt(n.body);
        const l = loops.pop();
        l.continues.forEach(land);
        if (n.update) { expr(n.update); emit("POP"); }
        emit("J", top);
        if (exit !== null) land(exit);
        l.breaks.forEach(land);
        break;
      }
      case "BreakStatement": case "ContinueStatement": {
        const l = loops.at(-1);
        for (let i = tries; i > l.tries; i--) emit("ENDTRY");
        (n.type === "BreakStatement" ? l.breaks : l.continues).push(jump("J"));
        break;
      }
      case "ThrowStatement": expr(n.argument); emit("THROW"); break;
      case "TryStatement": {
        const a = jump("TRY"); tries++; stmt(n.block); tries--; emit("ENDTRY"); const b = jump("J"); land(a);
        if (n.handler.param) emit("DEF", con(n.handler.param.name));
        emit("POP"); stmt(n.handler.body); land(b); break;
      }
      default: throw Error("test compiler: " + n.type);
    }
  }
  const body = parse(source, { allowAwaitOutsideFunction: true }).program.body;
  const skip = jump("J");
  const main = code.length;
  block(body);
  const done = jump("J");
  while (pending.length) {
    const [rec, n] = pending.shift();
    rec.at = code.length;
    if (n.body.type === "BlockStatement") {
      for (const p of n.params) if (p.type === "AssignmentPattern") {
        const name = p.left.name;
        emit("GET", con(name)); emit("GET", con("undefined")); emit("B==="); const a = jump("JF"); expr(p.right); emit("SET", con(name)); emit("POP"); land(a);
      }
      const saved = loops; loops = [];
      const depth = tries; tries = 0;
      block(n.body.body);
      loops = saved; tries = depth;
      emit("GET", con("undefined"));
    } else expr(n.body);
    emit("RET");
  }
  code[skip][1] = main;
  code[done][1] = code.length;
  return { code, consts };
}

const HANDLERS = {
  K: "z.push(C(r[1]));break;",
  GET: "z.push(l(C(r[1])));break;",
  DEF: "{let v=q();s[s.length-1][C(r[1])]=v;z.push(v);break}",
  FN: "{let m=C(r[1]);z.push(__ti_callable(m,s.slice()));break}",
  CALL: "{let a=[],n=r[1]||0;for(let x=0;x<n;x++)a[n-1-x]=q();f(q(),a);break}",
  RET: "{let v=q(),r=k[k.length-1];k.length--;while(j.length&&j[j.length-1][3]>k.length)j.length--;s=r[1];z.length=r[2];p=r[0];z.push(r.length>3&&r[3]!==undefined?r[3]:v);break}",
  J: "p=r[1];break;",
  POP: "q();break;",
  // the rest is not from the real tool, see above
  SET: "{let v=q(),n=C(r[1]),i=s.length-1;for(let i=s.length-1;i>=0;i--)if(n in s[i]){s[i][n]=v;z.push(v);break}break}",
  JF: "if(!q())p=r[1];break;",
  DUP: "z.push(z[z.length-1]);break;",
  GETP: "{let n=q(),o=q();z.push(gp(o,n));break}",
  SETP: "{let v=q(),n=q(),o=q();o[n]=v;z.push(v);break}",
  CALLM: "{let a=[],n=r[1]||0;for(let x=0;x<n;x++)a[n-1-x]=q();let m=q(),o=q();f(gp(o,m),a,o);break}",
  NEW: "{let a=[],n=r[1]||0;for(let x=0;x<n;x++)a[n-1-x]=q();z.push(Reflect.construct(q(),a.map(__ti_native_wrap)));break}",
  ARR: "{let a=[];for(let x=r[1];x>0;x--)a.unshift(q());z.push(a);break}",
  OBJ: "{let o={},a=z.splice(z.length-r[1]*2,r[1]*2);for(let x=0;x<a.length;x+=2)o[a[x]]=a[x+1];z.push(o);break}",
  THROW: "throw q();",
  TRY: "j.push([r[1],s.length,z.length,k.length]);break;",
  ENDTRY: "j.length--;break;",
  AWAIT: "z.push(await q());break;",
  TYPEOF: "{let n=C(r[1]),v;for(let i=s.length-1;i>=0;i--)if(n in s[i]){v=s[i][n];break}z.push(typeof v);break}",
};
for (const op of ["+", "-", "*", "/", "%", "**", "&", "|", "^", "<<", ">>", ">>>", "<", ">", "<=", ">=", "===", "!==", "==", "!=", "in", "instanceof"]) {
  HANDLERS["B" + op] = `{let b=q(),a=q();z.push(a ${op} b);break}`;
}
for (const op of ["!", "-", "+", "~", "typeof", "void"]) HANDLERS["U" + op] = `z.push(${op} q());break;`;

export function build(source, seed = 1, handlers = {}) {
  const random = rng(seed * 7919 + 17);
  const int = (n) => Math.floor(random() * n);
  const used = new Set(fixture.match(/[A-Za-z_$][\w$]*/g));
  const fresh = (len = 2) => {
    for (;;) {
      let s = "";
      for (let i = 0; i < len; i++) s += "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"[int(52)];
      if (!used.has(s)) { used.add(s); return s; }
    }
  };
  const { code, consts } = compile(source);

  const keys = { type: fresh(), params: fresh(), address: fresh(), seed: fresh(), data: fresh(), mode: fresh(), salt: fresh(), chain: fresh() };
  const tag = 100 + int(900), mask = int(65536), V = int(2 ** 31), A0 = int(2 ** 31), slot = int(3), size = 5 + int(9);
  const ops = new Map();
  const numbers = new Set();
  const number = (op) => {
    if (!ops.has(op)) { let n; do n = 1 + int(60000); while (numbers.has(n)); numbers.add(n); ops.set(op, n); }
    return ops.get(op);
  };
  const secret = (text) => {
    const mode = int(3), salt = int(2 ** 31);
    const K = [0, 1, 2, 3].map((i) => ((Math.imul((salt ^ V ^ Math.imul(i + 1, 2654435761)) >>> 0, 2246822519) >>> 24) & 255) || i + 17);
    const data = [...text].map((c, i) => {
      const v = c.charCodeAt(0), k = K[i % 4];
      return mode === 0 ? (v ^ k) + i : mode === 1 ? (v + k + i) ^ K[(i + 1) % 4] : (v ^ (k + i)) + K[(i + 2) % 4];
    });
    return `{${JSON.stringify(keys.mode)}:${mode},${JSON.stringify(keys.data)}:${JSON.stringify(data)},${JSON.stringify(keys.salt)}:${salt}}`;
  };
  const text = (v) => {
    if (typeof v === "string") return int(2) ? secret(v) : JSON.stringify(v);
    if (v instanceof RegExp) return `{"xJ":true,"mp":${text(v.source)},"Vs":${text(v.flags)}}`;
    if (v && typeof v === "object") {
      const s = int(2 ** 31), at = v.at ^ (Math.imul((s ^ A0) >>> 0, 2654435761) ^ (s >>> 11));
      return `{"${keys.type}":${tag},"name":${JSON.stringify(v.name)},"${keys.params}":${JSON.stringify(v.params)},${v.restParam ? `"restParam":"${v.restParam}",` : ""}"${keys.address}":${at},"${keys.seed}":${s},"arrow":${v.arrow},"async":${v.async},"length":${v.length}}`;
    }
    return v === undefined ? "undefined" : String(v);
  };
  const pad = code.length;
  while (code.length % size) code.push(["POP", null]);
  for (const c of code) if (c[0] === "J" && c[1] === pad) c[1] = code.length;
  const rows = code.map(([op, arg]) => {
    const row = Array.from({ length: slot + 3 }, () => (int(2) ? int(999) : JSON.stringify(fresh())));
    row[slot] = number(op) ^ mask;
    row[slot + 1] = arg;
    return `[${row.map(String)}]`;
  });
  const blocks = [];
  for (let i = 0; i < rows.length; i += size) blocks.push(`"b${blocks.length}":[${rows.slice(i, i + size)}]`);
  const tables = `const gm=[${consts.map(text)}];const NT=[${consts.map((_, i) => `[gm,${i}]`)}];const U={${blocks}};const yq=${rows.length},Tr=[${blocks.map((_, i) => `[U,"b${i}"]`)}],EQ={};`;
  const cases = (async) => [...ops].sort((a, b) => a[1] - b[1]).map(([op, n]) => `case ${n}:${op === "AWAIT" && !async ? "throw Error('await');" : handlers[op] ?? HANDLERS[op]}`).join("");

  let out = fixture;
  const a = out.indexOf("const gm="), b = out.indexOf("const VW=");
  out = out.slice(0, a) + "/*tables*/" + out.slice(b);
  let copy = 0;
  out = out.replaceAll("933", String(tag));
  out = out.replace(/switch\(\(r\[0\]\^0\)\)\{.*?default:/g, () => `switch((r[0]^${mask})){${cases(copy++ > 0)}default:`);
  out = out.replace("r=[i[2],i[3]]", `r=[i[${slot}],i[${slot + 1}]]`)
    .replaceAll("p/7|0", `p/${size}|0`).replaceAll("p++%7", `p++%${size}`)
    .replace("V=1055006643", `V=${V}`).replace("A0=507748714", `A0=${A0}`);
  for (const [from, to] of [["IE", keys.type], ["pN", keys.params], ["Wn", keys.address], ["Hl", keys.seed], ["RV", keys.data], ["Cx", keys.mode], ["BH", keys.salt], ["jo", keys.chain]]) out = out.replaceAll(`"${from}"`, `"${to}"`);
  out = out.replace("/*tables*/", () => tables);
  // identifiers, single letters included; strings and property names stay
  const rename = new Map();
  for (const n of ["DH", "PT", "gm", "NT", "U", "yq", "Tr", "EQ", "SV", "s", "k", "j", "p", "z", "g", "bl", "l", "q", "gp", "ds", "d", "C", "ad", "f", "T", "D", "S", "V", "A0", "__ti_native_wrap", "__ti_callable", "__ti_run_callback", "__ti_run_async_callback", "__ti_call_target", "__ti_class_member"]) rename.set(n, fresh(3));
  const tokens = parse(out, { tokens: true }).tokens.filter((t) => t.type.label === "name");
  let renamed = "", last = 0;
  for (const t of tokens) {
    const before = out[t.start - 1], property = before === "." && out[t.start - 2] !== ".";
    if (property || !rename.has(t.value)) continue;
    renamed += out.slice(last, t.start) + rename.get(t.value);
    last = t.end;
  }
  out = renamed + out.slice(last);
  const PT = rename.get("PT");
  const from = out.indexOf(`${PT}=async`) + PT.length + 1, to = out.indexOf(`;if(${rename.get("DH")}(`);
  let h = 2166136261;
  for (const c of out.slice(from, to).split("")) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return out.replace("727646655", String(h >>> 0));
}
