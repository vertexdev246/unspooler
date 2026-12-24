function F(x) { if (!new.target) return 1; return this; }
class A { constructor() { this.k = new.target.name; } } class B extends A { } console.log(F(1), new B().k);
class C extends A { constructor() { super(); this.z = new.target === C; } } console.log(new C());
const g = () => { q; let q = 1; }; try { g(); } catch (e) { console.log(e.name); }
