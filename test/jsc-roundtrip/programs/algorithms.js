function qs(a) { if (a.length < 2) return a; const [p, ...r] = a; return [...qs(r.filter(x => x < p)), p, ...qs(r.filter(x => x >= p))]; }
function sieve(n) { const c = new Uint8Array(n + 1), out = []; for (let i = 2; i <= n; i++) { if (c[i]) continue; out.push(i); for (let j = i * i; j <= n; j += i) c[j] = 1; } return out; }
function crc(s) { let c = ~0; for (let i = 0; i < s.length; i++) { c ^= s.charCodeAt(i); for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1; } return (~c >>> 0).toString(16); }
function bs(a, t) { let lo = 0, hi = a.length - 1; while (lo <= hi) { const m = (lo + hi) >> 1; if (a[m] === t) return m; if (a[m] < t) lo = m + 1; else hi = m - 1; } return -1; }
console.log(qs([3, 1, 4, 1, 5, 9, 2, 6]), sieve(40), crc("123456789"), bs([1, 3, 5, 7, 9], 7), bs([1, 3], 4));
