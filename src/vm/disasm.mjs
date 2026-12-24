/** Readable listing of decoded instructions, generated from their effects. */
import { Sym, children } from "./sym.mjs";

export function show(e, show = showDefault) {
  if (!(e instanceof Sym)) return typeof e === "string" ? JSON.stringify(e.length > 60 ? e.slice(0, 57) + "..." : e) : String(e);
  switch (e.k) {
    case "reg": return "r" + e.i;
    case "name": return e.name;
    case "await": case "spread": return (e.k === "await" ? "await " : "...") + show(e.a);
    case "regex": return `/${e.source}/${e.flags}`;
    case "mcall": return `${show(e.thisv)}[${show(e.key)}](${e.args.map((a) => show(a)).join(", ")})`;
    case "glob": return e.name;
    case "up": return "up" + e.i;
    case "this": return "this";
    case "exc": return "<exception>";
    case "bin": return `${show(e.a)} ${e.op} ${show(e.b)}`;
    case "un": return `${e.op} ${show(e.a)}`;
    case "member": return `${show(e.obj)}[${show(e.key)}]`;
    case "delete": return `delete ${show(e.obj)}[${show(e.key)}]`;
    case "call": {
      const a = e.spread !== undefined ? "..." + show(e.spread) : e.args.map((a) => show(a)).join(", ");
      return `${show(e.fn)}(${a})` + (e.thisv === null ? "" : ` this=${show(e.thisv)}`);
    }
    case "new": return `new ${show(e.fn)}(${e.spread !== undefined ? "..." + show(e.spread) : e.args.map((a) => show(a)).join(", ")})`;
    case "arr": return `[${e.elems.map((a) => show(a)).join(", ")}]`;
    case "obj": return `{${e.entries.map(([k, v]) => show(k) + ": " + show(v)).join(", ")}}`;
    case "fn": if (e.info.params) return `function ${e.info.name}(${e.info.params.join(", ")}) @${e.info.startPc}`;
      return `closure @${e.info.startPc} (params=${e.info.paramCount}, regs=${e.info.regCount})`;
    case "forin": return `keys(${show(e.src)})`;
    default: return e.k + "(" + children(e).map((a) => show(a)).join(", ") + ")";
  }
}

function showDefault(e) { return show(e); }

function lines(tree) {
  if (tree.cond !== undefined) {
    const inner = (t) => lines(t).join("; ");
    const pre = tree.pre ? lines({ effects: tree.pre }) : [];
    return [...pre, `if ${show(tree.cond)} { ${inner(tree.then)} } else { ${inner(tree.else)} }`];
  }
  const out = tree.effects.map((x) => {
    switch (x.t) {
      case "set": return `r${x.dst} = ${show(x.val)}`;
      case "setGlobal": return `${x.name} = ${show(x.val)}`;
      case "setUp": return `up${x.i} = ${show(x.val)}`;
      case "setProp": return `${show(x.obj)}[${show(x.key)}] = ${show(x.val)}`;
      case "tryPush": return `try_push ${x.rec.join(", ")}`;
      case "tryPop": return "try_pop";
      case "defGet": case "defSet": return `${x.t} ${show(x.obj)}[${show(x.key)}] ${show(x.fn)}`;
      default: return x.t;
    }
  });
  if ("ret" in tree) out.push(`return ${show(tree.ret)}`);
  if ("thr" in tree) out.push(`throw ${show(tree.thr)}`);
  return out;
}

export function disassemble(machine, pcs, limit = 20000) {
  const sorted = [...pcs].sort((a, b) => a - b);
  const out = [];
  for (const pc of sorted) {
    const tree = machine.seen.get(pc);
    if (!tree) continue;
    const text = lines(tree);
    if (typeof tree.next === "number") text.push(`-> ${tree.next}`);
    else if (tree.next !== undefined) text.push(`-> ${show(tree.next)}`);
    out.push(`${String(pc).padStart(6)}:  ${text.join("; ")}`);
    if (out.length >= limit) { out.push("  ... (truncated)"); break; }
  }
  return out.join("\n");
}
