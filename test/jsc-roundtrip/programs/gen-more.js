function* walk(t) { if (!t) return; yield* walk(t.l); yield t.v; yield* walk(t.r); }
const ins = (t, v) => !t ? { v, l: null, r: null } : v < t.v ? { ...t, l: ins(t.l, v) } : { ...t, r: ins(t.r, v) };
console.log([...walk([5, 2, 8, 1, 3].reduce(ins, null))]);
function* two() { let got; try { got = yield 1; console.log("got", got); got = yield got + 1; } catch (e) { console.log("caught", e); yield "after"; } finally { console.log("fin"); } return "done"; }
let g = two(); console.log(g.next(), g.next(5), g.throw("boom"), g.next(), g.next()); g = two(); g.next(); console.log(g.return(4), g.next());
const o = { *[Symbol.iterator]() { let [a, b] = [0, 1]; while (a < 30) { yield a; [a, b] = [b, a + b]; } } }; console.log(Math.max(...o), Array.from(o).length);
