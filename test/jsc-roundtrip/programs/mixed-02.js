let k = "1"; const o = { k: "1", a: ["1"] }; o.k++; ++o.a[0]; const z = o.k; let q = "5"; q++; let r = q; r = r + 1; console.log(o, z, q, r, k++ + ++k);
function f(x) { let y = x; y++; return [y, x]; } console.log(f("3")); function g(x) { return ++x; } console.log(g("4")); function h(x) { const t = x; x++; return t + x; } console.log(h("4"));
function u(x, n) { const s = []; for (let i = x; i > 0; i--) s.push(() => i); for (let i = n.length; i--;) s.push(() => i); return s.map(f => f()); } console.log(u(3, "ab"));
