const n = "dyn"; const o = { a: 1, "b-c": 2, 3: 4, [n + 1]: 5, m() { return this.a; }, get g() { return this.a * 2; }, set g(v) { this.a = v; }, async am() {}, *gm() { yield 1; }, __proto__: { inh: 1 } };
o.g = 21; console.log(o.g, o.m(), o.inh, Object.keys(o), o["b-c"], "a" in o, delete o.a, "a" in o, o instanceof Object, [...o.gm()]);
const nested = { a: [{ b: [1, [2, { c: null }]] }], r: /ab+c/gi, u: undefined }; console.log(JSON.stringify(nested), nested.r.source, nested.r.flags, "u" in nested);
