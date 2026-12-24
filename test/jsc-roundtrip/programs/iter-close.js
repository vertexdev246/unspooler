const mk = (n) => ({ [Symbol.iterator]() { let i = 0; return { next: () => ({ value: i, done: i++ >= n }), return() { console.log("closed", i); return {}; } }; } });
for (const x of mk(5)) { if (x === 2) break; console.log(x); }
const [p, q] = mk(5); console.log(p, q); const [r, ...s] = mk(3); console.log(r, s);
try { for (const x of mk(3)) throw new Error("t" + x); } catch (e) { console.log(e.message); }
function f() { for (const x of mk(4)) if (x === 1) return x; } console.log(f());
let m, n; [m, n = 9] = [1]; [m, n] = [n, m]; console.log(m, n); ({ m, k: n = 4, ...globalThis.rest } = { m: 5, z: 1 }); console.log(m, n, globalThis.rest);
