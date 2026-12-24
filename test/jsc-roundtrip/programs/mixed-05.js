function matmul(a, b) { const n = a.length, m = b[0].length, r = []; for (let i = 0; i < n; i++) { r[i] = []; for (let j = 0; j < m; j++) { let s = 0; for (let k = 0; k < b.length; k++) s += a[i][k] * b[k][j]; r[i][j] = s; } } return r; }
console.log(matmul([[1, 2], [3, 4]], [[5, 6], [7, 8]]));
function sieve(n) { const p = new Uint8Array(n + 1); const out = []; for (let i = 2; i <= n; i++) { if (p[i]) continue; out.push(i); for (let j = i * i; j <= n; j += i) p[j] = 1; } return out; } console.log(sieve(40));
function perms(a) { if (a.length <= 1) return [a]; const r = []; a.forEach((x, i) => { for (const p of perms([...a.slice(0, i), ...a.slice(i + 1)])) r.push([x, ...p]); }); return r; } console.log(perms([1, 2, 3]).map(p => p.join("")).join(" "));
let x = 10, steps = 0; while (x !== 1) { x = x % 2 ? 3 * x + 1 : x / 2; steps++; if (steps > 50) break; } console.log(steps);
const bs = (a, t) => { let lo = 0, hi = a.length - 1; while (lo <= hi) { const mid = (lo + hi) >>> 1; if (a[mid] === t) return mid; if (a[mid] < t) lo = mid + 1; else hi = mid - 1; } return -1; }; console.log(bs([1, 3, 5, 7, 9], 7), bs([1, 3], 4));
