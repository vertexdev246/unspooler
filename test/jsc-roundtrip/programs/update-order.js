let i = 3; const o = { n: 1, m: { k: 5 } }; const a = [10, 20, 30];
console.log(i++, i, ++i, i--, --i, i++ + ++i);
console.log(o.n++, o.n, ++o.n, o["m"].k--, o.m.k, a[1]++, a[1], --a[0]);
let j = 0; a[j++] = j++; console.log(a, j);
