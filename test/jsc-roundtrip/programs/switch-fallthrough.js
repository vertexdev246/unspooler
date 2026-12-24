function f(x) { const r = []; switch (x) { case "a": r.push("a"); case "b": r.push("b"); break; default: r.push("d"); case "c": { let q = x + "!"; r.push(q); } } return r.join(); }
console.log(["a", "b", "c", "z", 1].map(f));
let n = 0; for (const x of [1, 2, 3, 4]) { switch (x) { case 2: continue; case 4: n += 100; break; default: n += x; } n++; } console.log(n);
