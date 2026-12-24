function a(n) { for (let i = 0; i < 5; i++) { try { if (i === n) return "r" + i; if (i === 3) break; if (i % 2) continue; console.log("body", i); } finally { console.log("fin", i); if (n === 9 && i === 2) return "override"; } } return "end"; }
console.log(a(2), a(7), a(9));
function b(x) { try { if (x) throw x; return "ok"; } catch (e) { if (e > 1) throw e + 1; return "c" + e; } finally { console.log("f"); } }
for (const x of [0, 1, 2]) try { console.log(b(x)); } catch (e) { console.log("out", e); }
function c() { outer: for (const x of [1, 2, 3]) { for (const y of [1, 2, 3]) { try { if (y === 2) continue outer; if (x === 3) break outer; console.log(x, y); } finally { console.log("z"); } } } } c();
function d() { for (const x of new Set([4, 5])) { try { return x; } finally { console.log("cleanup"); } } } console.log(d());
