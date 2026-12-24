const out = [];
outer: for (let i = 0; i < 5; i++) { for (let j = 0; j < 5; j++) { if (j === 3) continue outer; if (i === 3) break outer; if ((i + j) % 2) continue; out.push(i * 10 + j); } }
block: { if (out.length > 2) break block; out.push("never"); }
console.log(out);
