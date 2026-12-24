'use strict';
/**
 * Backward liveness over the bytecode's real control flow (jumps, jump tables,
 * loop back edges and exception handlers): which registers, and whether the
 * accumulator, may still be read on entry to each instruction.
 */
const READS_ACC = new Set(['kReadAccumulator', 'kReadWriteAccumulator', 'kReadAndClobberAccumulator', 'kReadAccumulatorWriteShortStar']);
const WRITES_ACC = new Set(['kWriteAccumulator', 'kReadWriteAccumulator', 'kClobberAccumulator', 'kReadAndClobberAccumulator']);
const EXITS = new Set(['Return', 'Throw', 'ReThrow', 'Abort']);
const span = { kReg: 1, kRegInOut: 1, kRegPair: 2, kRegOut: 1, kRegOutPair: 2, kRegOutTriple: 3 };

function access(ins) {
  const use = [], def = [];
  if (ins.name === 'SuspendGenerator' || ins.name === 'ResumeGenerator') return { use, def }; // saves and restores the same values
  const add = (list, op, n) => { for (let j = 0; j < n; j++) if (op - j <= -7) list.push(-7 - (op - j)); };
  ins.types.forEach((t, k) => {
    if (t === 'kRegList') add(use, ins.ops[k], ins.ops[k + 1]);
    else if (t === 'kRegOutList') add(def, ins.ops[k], ins.ops[k + 1]);
    else if (span[t]) {
      if (!/Out/.test(t) || t === 'kRegInOut') add(use, ins.ops[k], span[t]);
      if (/Out/.test(t)) add(def, ins.ops[k], span[t]);
    }
  });
  if (/^Star\d+$/.test(ins.name)) def.push(Number(ins.name.slice(4)));
  return { use, def };
}

/** @param fn { insns, at: offset -> index, handlers, jt(ins), switchTargets(ins) } */
function liveness(fn) {
  const { insns, at, handlers } = fn;
  const n = insns.length;
  const acc = insns.map(access);
  const succ = insns.map((ins, i) => {
    const out = [];
    const to = (off) => { const k = at.get(off); if (k !== undefined) out.push(k); };
    if (EXITS.has(ins.name)) return out;
    if (ins.name === 'JumpLoop') { to(fn.jt(ins)); return out; }
    if (/^Jump/.test(ins.name)) to(fn.jt(ins));
    if (ins.name === 'SwitchOnSmiNoFeedback') fn.switchTargets(ins).forEach((t) => to(t.off));
    if (!/^Jump(Constant)?$/.test(ins.name) && i + 1 < n) out.push(i + 1);
    return out;
  });
  const exc = insns.map((ins) => handlers.filter((h) => ins.off >= h.start && ins.off < h.end).map((h) => ({ i: at.get(h.handler), ctx: -7 - h.ctxReg })));
  const regs = Array.from({ length: n }, () => new Set());
  const accIn = new Array(n).fill(false);
  for (let changed = true; changed;) {
    changed = false;
    for (let i = n - 1; i >= 0; i--) {
      const ins = insns[i], live = new Set();
      let a = false;
      for (const s of succ[i]) { for (const r of regs[s]) live.add(r); a = a || accIn[s]; }
      for (const r of acc[i].def) live.delete(r);
      for (const r of acc[i].use) live.add(r);
      for (const h of exc[i]) if (h.i !== undefined) for (const r of regs[h.i]) live.add(r);
      if (WRITES_ACC.has(ins.use)) a = false;
      if (READS_ACC.has(ins.use)) a = true;
      if (live.size !== regs[i].size || a !== accIn[i]) { regs[i] = live; accIn[i] = a; changed = true; }
    }
  }
  return { regs, acc: accIn, access: acc };
}
module.exports = { liveness };
