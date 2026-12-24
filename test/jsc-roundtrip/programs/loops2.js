const L = (v) => { let r = null; for (const x of v) r = { v: x, next: r }; return r; };
let o = []; for (let n = L([1, 2, 3, 4]); n; n = n.next) { if (n.v === 3) continue; o.push(n.v); } console.log(o);
o = []; for (let i = 0, j = 10; i < j; i += 2, j--) { if (i === 4) continue; o.push(i, j); } console.log(o);
o = []; outer: for (let i = 0; i < 4; i++) { let k = 0; while (true) { k++; if (k > 5) continue outer; if (k === i) { switch (k) { case 1: continue outer; case 2: break; default: break outer; } } o.push(i * 10 + k); } } console.log(o);
o = []; let q = 0; while (q < 10) { q += 3; if (q === 6) continue; if (q > 8) break; o.push(q); } console.log(o, q); do { q--; if (q % 2) continue; o.push(q); } while (q > 4); console.log(o);
for (let i = 0; i < 3; i++) { try { if (i === 1) continue; console.log("t", i); } catch { } } for (let i = 5; i--;) { if (i & 1) continue; console.log(i); } for (var w = 0; ; ) { if (++w > 3) break; } console.log(w);
for (let i = 0; i < 6; i += i ? 2 : 1) { if (i === 3) continue; setTimeout(() => console.log("c", i)); }
const obj = { a: 1, b: 2, c: 3 }; for (const k in obj) { if (k === "b") continue; for (let i = 0; i < 2; i++) { if (i) continue; console.log(k, i); } }
