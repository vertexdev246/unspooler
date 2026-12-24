class A { constructor(x) { this.x = x; } get dbl() { return this.x * 2; } set dbl(v) { this.x = v / 2; } static make(x) { return new this(x); } hi() { return "A" + this.x; } ["comp" + 1]() { return "c"; } }
class B extends A { constructor(x) { super(x + 1); this.y = x; } hi() { return super.hi() + "B" + this.y; } static make(x) { return super.make(x * 10); } }
const b = B.make(2); b.dbl = 100; console.log(b.hi(), b.dbl, b.comp1(), b instanceof A, B.name, Object.getOwnPropertyNames(B.prototype));
class D extends A {} console.log(new D(4).hi()); try { A(); } catch (e) { console.log(e.name); }
