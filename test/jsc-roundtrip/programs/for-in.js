const o = { b: 1, a: 2, 3: "x", 1: "y" }; const ks = [];
for (const k in o) { if (k === "a") continue; ks.push(k + o[k]); }
for (const k in Object.create({ inherited: 1 }, { own: { value: 1, enumerable: true } })) ks.push(k);
for (const k in null) ks.push("no");
console.log(ks);
