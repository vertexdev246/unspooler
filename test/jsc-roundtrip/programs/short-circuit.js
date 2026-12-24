let calls = 0; const hit = v => { calls++; return v; };
console.log(hit(0) || hit("b"), hit(0) && hit("c"), hit(null) ?? hit("d"), hit(0) ?? hit("e"), calls);
const o = { a: null, b: 0, c: 3 }; o.a ??= hit(1); o.b ||= hit(2); o.c &&= hit(4); o.c ??= hit(99);
console.log(o, calls, (hit(1) && hit(0)) || (hit(2) && hit(3)), calls);
