'use strict';
// Runtime support emitted (only when used) at the top of decompiled output, for V8
// operations that have no direct JavaScript spelling.
module.exports = {
  $hole: ['const $hole = Symbol("hole");'],
  $tdz: ['const $tdz = (v, name) => { if (v === $hole) throw new ReferenceError(`Cannot access \'${name}\' before initialization`); return v; };', '$hole'],
  $isObject: ['const $isObject = (v) => v !== null && (typeof v === "object" || typeof v === "function");'],
  $inc: ['const $inc = (v) => ++v;'],
  $dec: ['const $dec = (v) => --v;'],
  $toNumeric: ['const $toNumeric = (v) => v++;'],
  $toKey: ['const $toKey = (v) => Reflect.ownKeys({ [v]: 0 })[0];'],
  $def: ['const $def = (o, k, v) => { Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true }); return o; };'],
  $defNamed: ['const $defNamed = (o, k, v) => { Object.defineProperty(v, "name", { value: typeof k === "symbol" ? (k.description === undefined ? "" : `[${k.description}]`) : String(k), configurable: true }); return $def(o, k, v); };', '$def'],
  $copyProps: [`const $copyProps = (target, source, excluded = []) => {
  if (source === null || source === undefined) return target;
  const from = Object(source);
  for (const k of Reflect.ownKeys(from)) {
    if (excluded.includes(k) || !Object.getOwnPropertyDescriptor(from, k)?.enumerable) continue;
    Object.defineProperty(target, k, { value: from[k], writable: true, enumerable: true, configurable: true });
  }
  return target;
};`],
  $forInKeys: ['const $forInKeys = (o) => { const keys = []; for (const k in o) keys.push(k); return keys; };'],
  $forInNext: ['const $forInNext = (o, keys, i) => (keys[i] in Object(o) ? keys[i] : undefined);'],
  $setProto: ['const $setProto = (o, p) => { if (p === null || typeof p === "object" || typeof p === "function") Object.setPrototypeOf(o, p); };'],
  $privateGet: ['const $privateGet = (pair) => { if (!pair.get) throw new TypeError("Private accessor was defined without a getter"); return pair.get; };'],
  $privateSet: ['const $privateSet = (pair) => { if (!pair.set) throw new TypeError("Private accessor was defined without a setter"); return pair.set; };'],
  $accessor: [`const $accessor = (o, k, get, set) => {
  const d = { enumerable: true, configurable: true };
  const key = typeof k === "symbol" ? (k.description === undefined ? "" : "[" + k.description + "]") : String(k);
  for (const [kind, f] of [["get", get], ["set", set]]) {
    if (f === null) continue;
    if (f.name === kind + " ") Object.defineProperty(f, "name", { value: kind + " " + key, configurable: true });
    d[kind] = f;
  }
  Object.defineProperty(o, k, d);
};`],
  $asyncFromSync: [`const $asyncFromSync = (it) => {
  const next = it.next;
  const settle = async (r) => { if (r === null || typeof r !== "object") throw new TypeError("Iterator result is not an object"); const done = !!r.done; return { value: await r.value, done }; };
  return {
    next: async (...a) => settle(next.apply(it, a)),
    return: async (v) => { const f = it.return; if (f === undefined || f === null) return { value: await v, done: true }; return settle(f.call(it, v)); },
    throw: async (e) => { const f = it.throw; if (f === undefined || f === null) { it.return?.(); throw new TypeError("The iterator does not provide a throw method"); } return settle(f.call(it, e)); },
  };
};`],
  // a suspend point that reports how it was resumed: 0 next(), 1 return(), 2 throw()
  $point: [`const $point = (result) => {
  let started = false;
  return {
    mode: 0, sent: undefined,
    [Symbol.iterator]() { return this; },
    next(v) { if (!started) { started = true; return result; } this.sent = v; return { done: true }; },
    return(v) { this.mode = 1; this.sent = v; return { done: true, value: v }; },
    throw(e) { this.mode = 2; this.sent = e; return { done: true }; },
  };
};`],
  $Private: [`class $Private {
  constructor(name) { this.name = name; this.map = new WeakMap(); }
  check(o) { if (!this.map.has(o)) throw new TypeError(\`Cannot access private member \${this.name} from an object whose class did not declare it\`); }
  add(o, v) { if (this.map.has(o)) throw new TypeError(\`Cannot initialize \${this.name} twice on the same object\`); this.map.set(o, v); }
  get(o) { this.check(o); return this.map.get(o); }
  set(o, v) { this.check(o); this.map.set(o, v); }
  has(o) { if (o === null || (typeof o !== "object" && typeof o !== "function")) throw new TypeError("Cannot use 'in' operator on a non-object"); return this.map.has(o); }
}`],
  $unsupported: ['const $unsupported = (what) => { throw new Error("unspooler: not decompiled: " + what); };'],
};
