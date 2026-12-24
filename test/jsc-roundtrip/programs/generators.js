function* g(n) { const got = yield n; try { for (let i = 0; i < 3; i++) { if (i === 1) continue; yield i + got; } } finally { console.log("cleanup"); } yield* [7, 8]; return "done"; }
const it = g(5); console.log(it.next(), it.next(10), it.next(), it.next(), it.next(), it.next(), it.next());
const j = g(1); j.next(); j.next(1); console.log(j.return("early"), j.next());
function* inf() { let a = 0, b = 1; while (true) { yield a; [a, b] = [b, a + b]; } } const o = []; for (const v of inf()) { if (v > 50) break; o.push(v); } console.log(o);
