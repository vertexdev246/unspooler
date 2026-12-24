const out = []; const closed = [];
const it = { [Symbol.iterator]() { let n = 0; return { next: () => ({ value: n, done: n++ > 5 }), return() { closed.push("closed"); return {}; } }; } };
for (const v of it) { if (v === 1) continue; if (v === 4) break; out.push(v); }
for (const [k, v] of new Map([["a", 1], ["b", 2]])) out.push(k + v);
for (const ch of "h\u{1F600}i") out.push(ch.length);
try { for (const v of it) throw new Error("stop" + v); } catch (e) { out.push(e.message); }
console.log(out, closed);
