const f = (x) => { switch (typeof x) { case "number": switch (true) { case x < 0: return "neg"; case x === 0: return "zero"; default: return "pos"; } case "string": { const l = x.length; if (l > 3) break; return "short" + l; } case "object": if (x === null) return "null"; default: return "other"; } return "long"; };
console.log([-1, 0, 5, "ab", "abcd", null, {}, true].map(f));
function g(n) { let s = ""; for (let i = 0; i < n; i++) { switch (i) { case 0: continue; case 1: s += "one"; case 2: s += "two"; break; case 3: case 4: s += i; break; case 5: return s + "!"; default: s += "?"; } s += ","; } return s; } console.log(g(3), g(5), g(9));
let k = 0; switch (++k) { default: k += 10; case 5: k += 100; break; case 7: k = -1; } console.log(k);
