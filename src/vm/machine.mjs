/**
 * Turns a switch / handler-table VM into a decoder by partially evaluating its
 * own runtime: the boot code runs concretely up to the dispatch loop, after
 * which a single loop iteration can be replayed at any program counter with a
 * symbolic register file. The result of a replay *is* the meaning of the
 * instruction, so nothing here depends on opcode numbers, names, operand order
 * or on how handlers were fused, cloned or renamed.
 *
 * `step(pc)` returns a decision tree:
 *   { pre?, cond, then, else }                a symbolic branch in the handler,
 *                                             after the effects in `pre`
 *   { effects, next }                         next: number | expression
 *   { effects, ret } / { effects, thr }       terminators
 */
import { Interp, Halt, GuestThrow, LimitError, ENTRIES } from "./interp.mjs";
import { Sym, sym, isSym, same } from "./sym.mjs";

const isNode = (n) => n && typeof n.type === "string";

function visit(node, fn) {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop();
    if (fn(n) === false) continue;
    for (const key in n) {
      const v = n[key];
      if (!v || typeof v !== "object") continue;
      if (Array.isArray(v)) {
        for (let i = v.length - 1; i >= 0; i--) if (isNode(v[i])) stack.push(v[i]);
      } else if (isNode(v)) stack.push(v);
    }
  }
}

/**
 * The fetch/dispatch loop: a loop whose body guards, with try/catch, either a
 * large switch or an argument-less computed call (handler table).
 */
export function findDispatchLoop(ast, minCases = 16) {
  let found = null;
  visit(ast.program, (n) => {
    if (found) return false;
    if (n.type !== "ForStatement" && n.type !== "WhileStatement" && n.type !== "DoWhileStatement") return true;
    let hasTry = false, hasDispatch = false;
    visit(n.body, (m) => {
      if (m.type === "TryStatement" && m.handler) hasTry = true;
      if (m.type === "SwitchStatement" && m.cases.length >= minCases) hasDispatch = true;
      if (m.type === "CallExpression" && m.arguments.length === 0 && m.callee.type === "MemberExpression" && m.callee.computed) hasDispatch = true;
      return true;
    });
    if (hasTry && hasDispatch) { found = n; return false; }
    return true;
  });
  return found;
}

export class DecodeError extends Error {}

/** the {paramCount, regCount, startPc, …} record inside a closure */
function fnRecord(closure) {
  for (const [k, v] of Object.entries(closure)) {
    if (k === "prototype" || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const values = Object.values(v);
    if (values.length >= 3 && values.every((x) => typeof x === "number" || typeof x === "boolean")) return v;
  }
  return null;
}

export class Machine {
  constructor(ast, { maxSteps, deadline } = {}) {
    const loop = findDispatchLoop(ast);
    if (!loop) throw new DecodeError("no VM dispatch loop found");
    const I = (this.I = new Interp({ maxSteps, deadline }));
    I.haltLoop = loop;
    const run = I.program(ast);
    let halt = null;
    try {
      run();
    } catch (e) {
      if (!(e instanceof Halt)) throw e;
      halt = e.value;
    }
    if (!halt) throw new DecodeError("VM boot never reached the dispatch loop");
    this.env = halt.env;
    this.body = halt.body;
    this.cache = new Map();
    this.seen = new Map(); // every instruction ever decoded, for listings
    this.upTemplate = null;
    this.locate();
    this.probe();
    this.prepare();
  }

  /** find the flat slot array, the VM object and the root closure record */
  locate() {
    const seen = new Set();
    const queue = [];
    for (let e = this.env; e; e = e.p) for (const v of e.v) queue.push(v);
    const objects = [];
    while (queue.length && seen.size < 20000) {
      const v = queue.shift();
      if (!v || typeof v !== "object" || seen.has(v) || ArrayBuffer.isView(v)) continue;
      seen.add(v);
      objects.push(v);
      if (Array.isArray(v)) { if (v.length < 64) queue.push(...v); }
      else if (!(v instanceof WeakMap) && v !== this.I.globalObject) queue.push(...Object.values(v));
    }
    const isClosure = (o) =>
      o && typeof o === "object" && !Array.isArray(o) &&
      Object.prototype.hasOwnProperty.call(o, "prototype") &&
      Object.values(o).some(Array.isArray);
    // the VM object holds the register file next to bytecode and constants
    for (const o of objects) {
      if (Array.isArray(o)) continue;
      const arrays = Object.values(o).filter((v) => Array.isArray(v) || ArrayBuffer.isView(v));
      if (arrays.length < 2) continue;
      for (const a of arrays) {
        const slot = Array.isArray(a) ? a.findIndex(isClosure) : -1;
        if (slot >= 0) { this.vm = o; this.regs = a; this.closureSlot = slot; break; }
      }
      if (this.vm) break;
    }
    if (!this.vm) throw new DecodeError("could not locate the VM register file");
    const root = this.regs[this.closureSlot];
    const fn = fnRecord(root);
    if (!fn) throw new DecodeError("unrecognised root function record");
    const [paramCount, regCount, startPc] = Object.values(fn);
    this.root = { startPc, paramCount, regCount, hasRest: 0, captures: [] };
    this.upKeys = Object.keys(root).filter((k) => Array.isArray(root[k]));
    this.base = this.regs.length - regCount;
  }

  /** one instrumented iteration to learn the PC slot and the bytecode array */
  probe() {
    const I = this.I, regs = this.regs, start = this.root.startPc;
    const saved = { get: I.get, set: I.set };
    let pcSlot = -1, code = null;
    const snapshot = regs.slice();
    const vmSnap = { ...this.vm };
    I.get = function (o, k) {
      if (!code && pcSlot >= 0 && o !== regs && k === start && (Array.isArray(o) || ArrayBuffer.isView(o))) code = o;
      return saved.get.call(this, o, k);
    };
    I.set = function (o, k, v) {
      if (o === regs && pcSlot < 0 && k < this.hdrLimit && regs[k] === start && v === start + 1) pcSlot = k;
      return saved.set.call(this, o, k, v);
    };
    I.hdrLimit = this.base;
    try {
      this.body(this.env);
    } catch (e) {
      if (!(e instanceof GuestThrow)) throw e;
    } finally {
      I.get = saved.get;
      I.set = saved.set;
    }
    if (pcSlot < 0 || !code) throw new DecodeError("could not identify the program counter / bytecode");
    this.pcSlot = pcSlot;
    this.code = code;
    for (let i = 0; i < snapshot.length; i++) regs[i] = snapshot[i];
    regs.length = snapshot.length;
    Object.assign(this.vm, vmSnap);
    this.clearScratchArrays();
  }

  clearScratchArrays() {
    for (const k in this.vm) {
      const v = this.vm[k];
      if (Array.isArray(v) && v !== this.regs && this.scratch?.has(k)) v.length = 0;
    }
  }

  prepare() {
    const I = this.I, regs = this.regs;
    // arrays that are empty at boot are per-run scratch space (open upvalues)
    this.scratch = new Set(Object.keys(this.vm).filter((k) => Array.isArray(this.vm[k]) && this.vm[k] !== this.regs && this.vm[k] !== this.code && this.vm[k].length === 0));
    this.header = regs.slice(0, this.base);
    this.header[0] = undefined;
    for (let i = 1; i < this.base; i++) if (this.header[i] === undefined) this.header[i] = sym("hdr", { i });
    this.vmSnapshot = Object.entries(this.vm);
    const root = regs[this.closureSlot];
    this.parentUps = [];
    const dummy = Object.assign(Object.create(Object.getPrototypeOf(root)), root);
    for (const k of this.upKeys) dummy[k] = this.parentUps;
    this.header[this.closureSlot] = dummy;
    this.upCache = new Map();
    this.patched = new Set();
    this.fetched = new Set();
    this.ends = new Map(); // pc -> address following the instruction

    I.regs = regs;
    I.code = this.code;
    I.base = this.base;
    const self = this;
    I.hooks = {
      parentUps: this.parentUps,
      parentUp: (k) => self.fakeUpvalue(k),
      getHeader: (k) => regs[k],
      setHeader() {},
      getCode: (k) => { self.fetched.add(Number(k)); return self.code[k]; },
      setCode: (k) => {
        // a real patch stays inside the program; data that merely reads like
        // one has wild operands, and must not be allowed to run away
        const i = Number(k);
        if (!(i >= 0 && i < self.code.length) || ++self.writes > self.code.length) {
          throw new DecodeError("patch outside the program");
        }
        self.patched.add(i);
        if (self.undo && !self.undo.has(i)) self.undo.set(i, self.code[i]);
        return true;
      },
      getProp: (o, k) => sym("member", { obj: o, key: k }),
      setProp: (o, k, v) => self.effects.push({ t: "setProp", obj: o, key: k, val: self.expr(v) }),
      setReg: (k, v) => self.setReg(k, v),
      setGlobal: (name, v) => self.effects.push({ t: "setGlobal", name, val: self.expr(v) }),
      defineProp: (o, k, d) => {
        const t = d?.get !== undefined ? "defGet" : "defSet";
        self.effects.push({ t, obj: o, key: k, fn: self.expr(t === "defGet" ? d.get : d.set) });
      },
      debugger: () => self.effects.push({ t: "debugger" }),
      method: (o, k, args) => self.method(o, k, args),
    };
  }

  /** stand-in for an upvalue inherited from the enclosing function */
  fakeUpvalue(index) {
    let u = this.upCache.get(index);
    if (u) return u;
    const t = this.upTemplate;
    if (!t) throw new DecodeError("upvalue read before any closure captured one");
    const I = this.I;
    // a copy of a real (still open) upvalue whose "register file" is a cell
    // where any read or write means an upvalue operation
    const cell = new Proxy([], {
      get: () => sym("up", { i: index }),
      set: (_, k, v) => {
        this.effects.push({ t: "setUp", i: index, val: this.expr(v) });
        return true;
      },
    });
    u = Object.create(Object.getPrototypeOf(t.obj));
    Object.assign(u, t.values);
    u[t.regsKey] = cell;
    Object.defineProperty(u, "upIndex", { value: index, enumerable: false });
    I.tick();
    this.upCache.set(index, u);
    return u;
  }

  describeUpvalue(u) {
    if (u && u.upIndex !== undefined) return { up: u.upIndex };
    const regsKey = Object.keys(u).find((k) => u[k] === this.regs);
    // open upvalues are registered by absolute slot; else take the number
    let slot;
    for (const k of this.scratch) {
      const i = Array.isArray(this.vm[k]) ? this.vm[k].indexOf(u) : -1;
      if (i >= this.base) { slot = i; break; }
    }
    slot ??= Object.values(u).find((v) => typeof v === "number" && v >= this.base);
    if (slot === undefined || !regsKey) throw new DecodeError("unrecognised upvalue record");
    this.upTemplate ??= { regsKey, obj: u, values: { ...u } };
    return { local: slot - this.base };
  }

  closureInfo(shell) {
    const closure = this.I.lastMapValue.get(shell);
    if (!closure) throw new DecodeError("unrecognised function value in VM register");
    const fn = fnRecord(closure);
    const arrays = Object.values(closure).filter(Array.isArray);
    // the capture list holds upvalue records; other arrays are decoys
    const isUpvalue = (u) => u && typeof u === "object" && (u.upIndex !== undefined || Object.values(u).includes(this.regs));
    const ups = arrays.find((a) => a.length && a.every(isUpvalue)) ?? (arrays.length ? [] : null);
    if (!fn || !ups) throw new DecodeError("unrecognised closure record");
    const [paramCount, regCount, startPc, hasRest] = Object.values(fn);
    return { startPc, paramCount, regCount, hasRest: hasRest ? 1 : 0, captures: ups.map((u) => this.describeUpvalue(u)) };
  }

  /** runtime value -> IR expression */
  expr(v) {
    if (v instanceof Sym) return v.k === "hdr" ? sym("this") : v;
    if (v === null || typeof v !== "object" && typeof v !== "function") return v;
    if (typeof v === "function") {
      if (v.guest) return sym("fn", { info: this.closureInfo(v) });
      throw new DecodeError("host function stored in a VM register");
    }
    if (Array.isArray(v)) return sym("arr", { elems: v.map((x) => this.expr(x)) });
    const entries = v[ENTRIES];
    const own = Object.entries(v);
    if (!entries && this.I.symLoop && own.length === 2) return sym("forin", { src: this.reads[0] });
    const all = own.map(([k, x]) => [k, this.expr(x)]);
    if (entries) for (const [k, x] of entries) all.push([this.expr(k), this.expr(x)]);
    return sym("obj", { entries: all });
  }

  setReg(k, v) {
    if (k === 0) { this.returned = { value: this.expr(v) }; return; }
    const i = k - this.base;
    const e = this.expr(v);
    this.effects.push({ t: "set", dst: i, val: e });
  }

  method(o, k, args) {
    if (o.k === "hdr" && k === "push") { this.effects.push({ t: "tryPush", rec: Object.values(args[0]) }); return 1; }
    if (o.k === "hdr" && k === "pop") { this.effects.push({ t: "tryPop" }); return undefined; }
    if (k === null) return sym("call", this.callShape(o, null, args));
    if (k === "apply") return sym("call", this.callShape(o, args[0], args[1] ?? []));
    if (k === "call") return sym("call", this.callShape(o, args[0], args.slice(1)));
    return sym("mcall", { thisv: o, key: k, args: args.map((a) => this.expr(a)) });
  }

  callShape(fn, thisv, args) {
    const shape = { fn: this.expr(fn), thisv: this.expr(thisv) };
    if (args instanceof Sym) shape.spread = args;
    else shape.args = args.map((a) => this.expr(a));
    return shape;
  }

  runPath(pc, choices, conds, marks) {
    const I = this.I, regs = this.regs;
    for (let i = 0; i < this.base; i++) regs[i] = this.header[i];
    for (const [k, v] of this.vmSnapshot) this.vm[k] = v;
    this.clearScratchArrays();
    regs[this.pcSlot] = pc;
    this.effects = [];
    this.reads = [];
    this.returned = null;
    I.symLoop = false;
    let taken = 0;
    I.decide = (cond) => {
      // exception-handler lists are created on first use: assume it exists, so
      // that the push below is observed in program order
      if (cond.k === "un" && cond.op === "!" && cond.a?.k === "hdr") return false;
      if (cond.k === "member" || cond.k === "bin" || cond.k === "reg" || cond.k === "un" || cond.k === "call") this.reads.push(...regsOf(cond));
      if (taken === choices.length) choices.push(true);
      conds[taken] = cond;
      marks[taken] = this.effects.length;
      return choices[taken++];
    };
    let thrown = null;
    try {
      this.body(this.env);
    } catch (e) {
      if (!(e instanceof GuestThrow)) throw e;
      if (!(e.value instanceof Sym)) throw new DecodeError(`runtime rejected instruction at pc ${pc}: ${e.value?.message ?? e.value}`);
      thrown = { value: this.expr(e.value) };
    }
    if (this.returned) {
      const dead = (x) => x.t === "set" && x.val === undefined;
      for (let i = 0; i < marks.length; i++) marks[i] -= this.effects.slice(0, marks[i]).filter(dead).length;
      const effects = this.effects.filter((x) => !dead(x));
      return { effects, ret: this.returned.value };
    }
    if (thrown) return { effects: this.effects, thr: thrown.value };
    // exception records are pushed onto a fresh list in an empty header slot
    for (let i = 1; i < this.base; i++) {
      if (Array.isArray(regs[i]) && this.header[i] !== regs[i]) {
        for (const rec of regs[i]) this.effects.push({ t: "tryPush", rec: Object.values(rec) });
      }
    }
    const next = regs[this.pcSlot];
    return { effects: this.effects, next: next instanceof Sym ? this.expr(next) : next };
  }

  /**
   * Every instruction, found by following static targets and falling through,
   * with only the real control edges. Lets data-flow see code that is reached
   * through jumps nobody has resolved yet.
   */
  sweep() {
    if (this.swept) return this.swept;
    const graph = (this.swept = new Map());
    const work = [this.root.startPc];
    this.starts = new Set(work);
    // looking ahead may run patches out of order (or misread data as one):
    // whatever it writes is rolled back afterwards
    this.undo = new Map();
    while (work.length) {
      const pc = work.pop();
      if (graph.has(pc) || !(pc >= 0 && pc < this.code.length)) continue;
      let tree;
      try {
        tree = this.step(pc);
      } catch (e) {
        if (e instanceof LimitError) throw e;
        continue; // data or a decoy between instructions
      }
      const succ = new Set();
      graph.set(pc, { succ, tree });
      work.push(this.ends.get(pc));
      const follow = (t) => {
        if (t.cond !== undefined) { follow(t.then); follow(t.else); return; }
        for (const x of t.effects) {
          if (x.t === "tryPush") for (const r of x.rec.length === 2 ? [x.rec[0]] : [x.rec[0], x.rec[3]]) succ.add(r);
          if (x.t === "set" && x.val?.k === "fn") {
            work.push(x.val.info.startPc);
            this.starts.add(x.val.info.startPc);
          }
        }
        if (typeof t.next === "number") succ.add(t.next);
      };
      follow(tree);
      for (const s of succ) work.push(s);
    }
    if (this.undo.size) {
      for (const [i, v] of this.undo) this.code[i] = v;
      this.cache.clear();
    }
    this.undo = null;
    return graph;
  }

  /** the swept instructions of the function starting at `startPc` */
  functionCode(startPc) {
    const swept = this.sweep();
    const order = (this.sweptOrder ||= [...swept.keys()].sort((a, b) => a - b));
    let lo = 0, hi = order.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (order[mid] < startPc) lo = mid + 1;
      else hi = mid;
    }
    const end = this.functionEnd(startPc), out = [];
    for (let i = lo; i < order.length && order[i] < end; i++) out.push([order[i], swept.get(order[i])]);
    return out;
  }

  /** functions are laid out one after another */
  functionEnd(startPc) {
    let end = this.code.length;
    for (const s of this.starts) if (s > startPc && s < end) end = s;
    return end;
  }

  /** decode the instruction at `pc` (cached until a patch rewrites it) */
  step(pc) {
    const hit = this.cache.get(pc);
    if (hit) return hit;
    this.I.tick();
    if (!(pc >= 0 && pc < this.code.length)) throw new DecodeError(`jump outside the bytecode (pc ${pc})`);
    this.patched.clear();
    this.fetched = new Set();
    this.writes = 0;
    const paths = [];
    const choices = [];
    for (;;) {
      const conds = [], marks = [];
      const leaf = this.runPath(pc, choices, conds, marks);
      paths.push({ leaf, choices: choices.slice(), conds, marks });
      while (choices.length && !choices[choices.length - 1]) choices.pop();
      if (!choices.length) break;
      choices[choices.length - 1] = false;
      if (paths.length > 64) throw new DecodeError(`handler at pc ${pc} branches too much to analyse`);
    }
    // FOR_IN_SETUP guards against null sources; the key-walking path is the
    // one that describes the instruction
    const forin = paths.find((p) => p.leaf.effects.some((x) => x.t === "set" && x.val?.k === "forin"));
    const tree = forin ? forin.leaf : buildTree(paths, 0, 0);
    this.seen.set(pc, tree);
    let end = pc;
    while (this.fetched.has(end)) end++;
    this.ends.set(pc, end);
    if (this.patched.size) {
      // drop what was decoded from the old words (an instruction can begin a
      // few words before a patched slot); patching again would change nothing
      for (const p of this.patched) {
        for (let q = p; q > p - 24 && q >= 0; q--) this.cache.delete(q);
      }
    }
    this.cache.set(pc, tree);
    return tree;
  }
}

function regsOf(e, out = []) {
  if (!isSym(e)) return out;
  if (e.k === "reg") out.push(e);
  else for (const v of Object.values(e)) if (isSym(v)) regsOf(v, out);
  return out;
}

/** `done` effects were already emitted by enclosing branch nodes */
function buildTree(paths, depth, done) {
  const first = paths[0].leaf;
  if (paths.every((p) => p === paths[0] || same(p.leaf, first))) {
    return done ? { ...first, effects: first.effects.slice(done) } : first;
  }
  const yes = paths.filter((p) => p.choices[depth] === true);
  const no = paths.filter((p) => p.choices[depth] === false);
  if (!yes.length || !no.length) return buildTree(paths, depth + 1, done);
  const mark = paths[0].marks[depth];
  const node = { cond: paths[0].conds[depth], then: buildTree(yes, depth + 1, mark), else: buildTree(no, depth + 1, mark) };
  if (mark > done) node.pre = first.effects.slice(done, mark);
  return node;
}
