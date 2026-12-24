const o = {}; console.log(o.f?.(1), o.g?.(1)); let i = 0; const a = [i++, i++, ++i]; a[i] = i--; console.log(a, i);
class A { constructor(...a) { this.a = a; } } class E2 extends A { constructor() { const f = () => super("arrow"); f(); this.k = 1; } } console.log(new E2()); class C extends A { constructor() { super(1); return; } } console.log(new C());
class G extends A { constructor(y, ...z) { super(...z, y); } } console.log(new G(1, 2, 3));
