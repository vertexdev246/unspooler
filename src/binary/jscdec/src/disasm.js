'use strict';
const OPS = require('./opcodes.json');
const filterOps = (base, rm = [], addAfter = {}, addBefore = {}) => {
  const out = [];
  for (const o of base) {
    if (addBefore[o.name]) for (const x of addBefore[o.name]) out.push({ ...x });
    if (rm.includes(o.name)) continue;
    out.push({ ...o });
    if (addAfter[o.name]) for (const x of addAfter[o.name]) out.push({ ...x });
  }
  out.forEach((o, i) => (o.code = i));
  return out;
};
const OPS_W8 = filterOps(OPS, [], {
  LdaImmutableCurrentContextSlot: [{ name: 'LdaCurrentScriptContextSlot', ops: ['kIdx'], use: 'kWriteAccumulator' }],
  LdaLookupContextSlot: [{ name: 'LdaLookupScriptContextSlot', ops: ['kIdx', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
  LdaLookupContextSlotInsideTypeof: [{ name: 'LdaLookupScriptContextSlotInsideTypeof', ops: ['kIdx', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
}, {
  LdaCurrentContextSlot: [{ name: 'LdaScriptContextSlot', ops: ['kReg', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
});
const OPS_V124 = filterOps(OPS, ['JumpIfForInDoneConstant', 'JumpIfForInDone'], {
  ForInPrepare: [{ name: 'ForInContinue', ops: ['kReg', 'kReg'], use: 'kWriteAccumulator' }],
});
// V8 12.4 and older: TypeOf has no feedback-slot operand
for (const op of OPS_V124) if (op.name === 'TypeOf') op.ops = [];
const OPS_V122 = filterOps(OPS_V124, ['StaScriptContextSlot', 'StaCurrentScriptContextSlot', 'GetEnumeratedKeyedProperty']);
const OPS_V114 = filterOps(OPS_V122, ['ConstructForwardAllArgs']);
const OPS_V108 = filterOps(OPS_V114, ['ToBoolean']);
const OPS_V134 = OPS_W8;
const OPS_V138 = filterOps(OPS, ['StaScriptContextSlot', 'StaCurrentScriptContextSlot'], {
  CreateFunctionContext: [{ name: 'CreateFunctionContextWithCells', ops: ['kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
  ForInStep: [{ name: 'ForOfNext', ops: ['kReg', 'kReg', 'kReg', 'kIdx'], use: 'kNone' }],
  DefineKeyedOwnPropertyInLiteral: [{ name: 'SetPrototypeProperties', ops: ['kIdx', 'kIdx'], use: 'kReadAndClobberAccumulator' }],
}, {
  LdaContextSlot: [{ name: 'LdaContextSlotNoCell', ops: ['kReg', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
  LdaCurrentContextSlot: [{ name: 'LdaCurrentContextSlotNoCell', ops: ['kIdx'], use: 'kWriteAccumulator' }],
  StaContextSlot: [
    { name: 'StaContextSlotNoCell', ops: ['kReg', 'kIdx', 'kUImm'], use: 'kReadAccumulator' },
    { name: 'StaCurrentContextSlotNoCell', ops: ['kIdx'], use: 'kReadAccumulator' },
  ],
  LdaLookupContextSlot: [{ name: 'LdaLookupContextSlotNoCell', ops: ['kIdx', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
  LdaLookupContextSlotInsideTypeof: [{ name: 'LdaLookupContextSlotNoCellInsideTypeof', ops: ['kIdx', 'kIdx', 'kUImm'], use: 'kWriteAccumulator' }],
});
const OPS_V142_231 = filterOps(OPS_V138, [], {
  ShiftRightLogical: [
    { name: 'V8_14_2_Extra4c', ops: ['kReg', 'kIdx'], use: 'kReadWriteAccumulator' },
  ],
});
const TABLES = {
  0xa9: OPS_V108, 0xaa: OPS_V114, 0xab: OPS_V122, 0xae: OPS_V124, 0xaf: OPS,
  0xb3: OPS_W8, 0xb5: OPS_V138, 0xb6: OPS_V138, 0xb7: OPS_V142_231,
  v124: OPS_V124, w8: OPS_W8, v134: OPS_V134, v138: OPS_V138, v142: OPS_V142_231,
};
const byCode = OPS;

const SCALABLE = new Set(['kReg', 'kRegOut', 'kRegList', 'kRegOutList', 'kRegPair', 'kRegOutPair', 'kRegOutTriple', 'kRegInOut', 'kIdx', 'kUImm', 'kImm', 'kRegCount', 'kNativeContextIndex']);
const SIGNED = new Set(['kImm']);
const FIXED = { kFlag8: 1, kFlag16: 2, kIntrinsicId: 1, kRuntimeId: 2 };
const REGISTERISH = new Set(['kReg', 'kRegOut', 'kRegList', 'kRegOutList', 'kRegPair', 'kRegOutPair', 'kRegOutTriple', 'kRegInOut']);

function rd(buf, p, size, signed) {
  if (size === 1) return signed ? buf.readInt8(p) : buf.readUInt8(p);
  if (size === 2) return signed ? buf.readInt16LE(p) : buf.readUInt16LE(p);
  return signed ? buf.readInt32LE(p) : buf.readUInt32LE(p);
}

function regName(op) {
  if (op <= -7) return 'r' + (-7 - op);
  if (op >= 3) return 'a' + (op - 3);
  if (op === 2) return 'this';
  if (op === 1) return '<closure>';
  if (op === 0) return '<context>';
  return '<reg' + op + '>';
}
const regCount = (ty) => ({ kRegPair: 2, kRegOutPair: 2, kRegOutTriple: 3, kRegInOut: 1, kReg: 1, kRegOut: 1 }[ty] || 0);

function disasm(bytes, w8 = false) {
  const tbl = (bytes.opTable === 0xb3 && !(w8 || bytes.w8)) ? OPS_V134 : (TABLES[bytes.opTable] || (w8 || bytes.w8 ? OPS_W8 : byCode));
  const out = [];
  let p = 0;
  while (p < bytes.length) {
    const start = p;
    let scale = 1;
    let code = bytes[p++];
    while ((tbl[code] && (tbl[code].name === 'Wide' || tbl[code].name === 'ExtraWide'))) {
      scale = tbl[code].name === 'Wide' ? 2 : 4;
      code = bytes[p++];
    }
    const def = tbl[code];
    if (!def) throw new Error('bad opcode 0x' + code.toString(16) + ' @' + start);
    const ins = { off: start, code, name: def.name, scale, ops: [], types: def.ops, use: def.use };
    for (const ty of def.ops) {
      const size = SCALABLE.has(ty) ? scale : (FIXED[ty] || 1);
      const signed = SIGNED.has(ty) || REGISTERISH.has(ty);
      let v = rd(bytes, p, size, signed);
      if (bytes.r0 === -6 && REGISTERISH.has(ty) && v <= -6) v -= 1;
      ins.ops.push(v);
      p += size;
    }
    ins.len = p - start;
    out.push(ins);
  }
  return out;
}

const isJump = (n) => /^Jump/.test(n);
const isCondJump = (n) => /^Jump(If|Loop)/.test(n) && n !== 'JumpLoop';
function jumpTarget(ins, pool) {
  if (ins.name === 'JumpLoop') return ins.off - ins.ops[0];
  if (!isJump(ins.name)) return null;
  if (/Constant$/.test(ins.name)) {
    const e = pool[ins.ops[0]];
    return e && e.kind === 'smi' ? ins.off + e.value : null;
  }
  return ins.off + ins.ops[0];
}

module.exports = { disasm, regName, jumpTarget, isJump, isCondJump, OPS, regCount };
