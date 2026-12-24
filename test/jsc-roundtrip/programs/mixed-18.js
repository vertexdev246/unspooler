let n = 0;
const o = { get a() { return ++n; }, set a(v) { n = v; } }; o.a; o.a = 10; o.a += 5; console.log(o.a, n);
const mix = (B) => class extends B { hi() { return 1; } }; console.log(new (mix(Object))().hi());
