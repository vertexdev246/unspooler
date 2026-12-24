const fs = []; for (let i = 0, n = 3; i < n; i++) { let j = i * 2; fs.push(() => [i++, j++]); } console.log(fs.map(f => f()), fs.map(f => f()));
for (var v = 0; v < 2; v++) setTimeout(() => console.log("var", v)); { let v = "inner"; { let v = "deeper"; fs.push(() => v); } fs.push(() => v); } console.log(fs.slice(3).map(f => f()));
const memo = (fn, c = new Map()) => (x) => c.has(x) ? c.get(x) : (c.set(x, fn(x)), c.get(x)); let calls = 0; const sq = memo(x => (calls++, x * x)); console.log(sq(4), sq(4), calls);
const counter = (() => { let n = 0; return { inc: () => ++n, dec: () => n--, get n() { return n; } }; })(); counter.inc(); counter.inc(); console.log(counter.dec(), counter.n);
try { (() => { x1; let x1 = 1; })(); } catch (e) { console.log(e.name, e.message); } const compose = (...f) => x => f.reduceRight((a, g) => g(a), x); console.log(compose(x => x + 1, x => x * 2)(5));
