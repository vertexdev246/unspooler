function counter() { let n = 0; return { inc: () => ++n, dec() { return --n; }, get value() { return n; }, post: () => n++ }; }
const a = counter(), b = counter(); a.inc(); a.inc(); b.dec(); console.log(a.post(), a.value, b.value);
let shared = 1; { let shared = 2; const f = () => shared; shared = 3; console.log(f()); } console.log(shared);
const add = x => y => z => x + y * z; console.log(add(1)(2)(3));
