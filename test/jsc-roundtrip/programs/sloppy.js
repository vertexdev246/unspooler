function args() { arguments[0] = 9; return [arguments.length, ...arguments]; } console.log(args(1, 2));
function F(x) { if (!new.target) return new F(x); this.x = x; } F.prototype.hi = function () { return "hi " + this.x; }; console.log(F(3).hi(), typeof F, F.name, F.length);
var hoisted = typeof later; function later() {} console.log(hoisted, void 0 === undefined, (function () { return typeof this; })());
const o = { f() { return this === o; }, "a-b": 1, get [`x${1}`]() { return 1; }, async *g() {}, n: null, u: undefined }; console.log(o.f(), (0, o.f)(), o["a-b"], o.x1, Object.keys(o));
const fact = function me(n) { return n < 2 ? 1 : n * me(n - 1); }; console.log(fact(6), fact.name);
console.log([1, , 3].length, 1 in [1, , 3], delete o.n, "n" in o, -(-1), +"3", !!"", ~5, 2 ** 10, 7 % -3, -7 >>> 28, 1 / -0);
