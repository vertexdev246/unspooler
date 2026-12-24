/**
 * The VM's own data, asked from the VM: its setup code (tables and decoders)
 * runs in the QuickJS sandbox and answers "which instruction is at address n",
 * "what is constant n", "where does this function start". No encoding has to be
 * understood here, so per-build ciphers and key names do not matter.
 */
import { createRequire } from "module";
import * as t from "@babel/types";
import { sandboxSession } from "../unspool/sandbox.mjs";
import { VmError, isId, visit } from "./find.mjs";
import { sym } from "../vm/sym.mjs";

const generate = createRequire(import.meta.url)("@babel/generator").default;
const source = (n) => generate(n, { comments: false }).code;

const MAX_INSTRUCTIONS = 400_000;

// inside the sandbox: values -> JSON that keeps what JSON cannot say
const PACK = `const __pack=(()=>{const A=Array.isArray,K=Object.keys;const go=(v,d)=>{
if(d>40)throw Error("too deep");
if(v===undefined)return["u"];if(v===null)return["z"];
const y=typeof v;
if(y==="string"||y==="boolean")return["v",v];
if(y==="number")return Number.isFinite(v)&&!(v===0&&1/v<0)?["v",v]:["n",v===0?"-0":String(v)];
if(y==="bigint")return["i",String(v)];
if(v instanceof RegExp)return["r",v.source,v.flags];
if(A(v))return["a",v.map(x=>go(x,d+1))];
if(y==="object")return["o",K(v).map(k=>[k,go(v[k],d+1)])];
throw Error("not data")};return v=>JSON.stringify(go(v,0))})();`;

function unpack([k, a, b]) {
  switch (k) {
    case "u": return undefined;
    case "z": return null;
    case "v": return a;
    case "n": return Number(a);
    case "i": return BigInt(a);
    case "r": return sym("regex", { source: a, flags: b });
    case "a": return a.map(unpack);
    default: {
      const o = {};
      for (const [key, v] of a) Object.defineProperty(o, key, { value: unpack(v), enumerable: true, writable: true, configurable: true });
      return o;
    }
  }
}

/** a concrete argument, written back as source */
function literal(v) {
  if (v === undefined) return "undefined";
  if (typeof v === "bigint") return `${v}n`;
  if (typeof v === "number") return Object.is(v, -0) ? "-0" : String(v);
  if (Array.isArray(v)) return `[${v.map(literal).join(",")}]`;
  if (v && typeof v === "object") return `{${Object.entries(v).map(([k, x]) => `[${JSON.stringify(k)}]:${literal(x)}`).join(",")}}`;
  return JSON.stringify(v);
}

export function withData(QuickJS, vm, fn) {
  const { loop, setup, state, call } = vm;
  const constants = new Set();
  for (const s of setup) {
    if (s.type === "VariableDeclaration") for (const d of s.declarations) if (isId(d.id) && !Object.values(state).includes(d.id.name)) constants.add(d.id.name);
  }
  const locals = loop.fetch.flatMap((s) => s.declarations.map((d) => d.id.name));
  // everything lives in one function scope; a direct eval inside it is the way in
  const program = `globalThis.__ask=(()=>{${setup.map(source).join("\n")}
${PACK}
return (__q)=>eval(__q)})();"ok"`;
  // only values the handlers can see are worth keeping: drop the raw block tables
  const used = new Set();
  for (const c of loop.cases) for (const s of c.consequent) visit(s, (n) => { if (isId(n)) used.add(n.name); return true; });
  const kept = locals.filter((n) => used.has(n));

  return sandboxSession(QuickJS, program, (evaluate) => {
    const ask = (js) => unpack(JSON.parse(evaluate(`__ask(${JSON.stringify(js)})`)));
    let end;
    try {
      end = ask(`__pack(${source(loop.end)})`);
    } catch (e) {
      throw new VmError(`the VM's tables could not be read (${e.message})`);
    }
    if (!Number.isInteger(end) || end < 1 || end > MAX_INSTRUCTIONS) throw new VmError("implausible program size");
    const fetch = `${loop.fetch.map(source).join("")}`;
    const program = [];
    for (let from = 0; from < end; from += 2000) {
      const to = Math.min(end, from + 2000);
      program.push(...ask(`(()=>{const o=[];for(let i=${from};i<${to};i++){${state.pc}=i;${fetch}o.push([${source(loop.op)},[${kept.join(",")}]])}return __pack(o)})()`));
    }
    const memo = new Map();
    const cached = (js) => {
      // packed text is kept rather than the value: handlers may modify objects
      if (!memo.has(js)) {
        try {
          memo.set(js, evaluate(`__ask(${JSON.stringify(js)})`));
        } catch (e) {
          throw new VmError(`a handler uses runtime data that could not be read (${e.message})`);
        }
      }
      return unpack(JSON.parse(memo.get(js)));
    };
    const data = {
      end,
      isConstant: (name) => constants.has(name),
      evaluate: (node) => cached(`__pack(${source(node)})`),
      call: (name, args) => cached(`__pack(${name}(${args.map(literal).join(",")}))`),
      instruction(pc) {
        const hit = program[pc];
        if (!hit) throw new VmError(`jump outside the bytecode (${pc})`);
        return { op: hit[0], locals: Object.fromEntries(kept.map((n, i) => [n, structuredClone(hit[1][i])])) };
      },
      functionInfo(record) {
        const { params, rest, address, param } = call.record;
        const start = cached(`__pack(((${param})=>(${source(address)}))(${literal(record)}))`);
        if (!Number.isInteger(start) || start < 0 || start >= end) throw new VmError("unreadable function address");
        const list = record[params];
        if (!list.every((x) => typeof x === "string")) throw new VmError("unreadable parameter list");
        return {
          startPc: start, params: list, rest: rest && typeof record[rest] === "string" ? record[rest] : null,
          arrow: !!record.arrow, async: !!record.async, generator: !!record.generator,
          name: typeof record.name === "string" ? record.name : "",
        };
      },
    };
    return fn(data);
  }, { timeoutMs: 20_000 });
}
