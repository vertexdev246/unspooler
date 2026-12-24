const { a, b: { c = 5, ...r }, ...rest } = { a: 1, b: { d: 2, e: 3 }, f: 4, g: 5 };
let [x, , y = 9, ...z] = [1, 2, undefined, 4, 5]; [x, y] = [y, x]; const key = "dyn"; const { [key]: dyn, missing = "dflt" } = { dyn: 42 };
console.log(a, c, r, rest, x, y, z, dyn, missing);
const o = {}; ({ p: o.q, s: [o.t] } = { p: 1, s: [2] }); console.log(o);
try { const { u } = null; } catch (e) { console.log(e instanceof TypeError); }
