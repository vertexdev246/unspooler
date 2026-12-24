let t = 0;
for (let i = 0; i < 10; i++) { if (i % 2) continue; if (i > 7) break; t += i; }
let j = 0; while (j < 5) j++;
do { t++; } while (t < 20);
for (let a = 0, b = 10; a < b; a += 2, b--) t += a * b;
for (;;) { if (++j > 9) break; }
console.log(t, j);
