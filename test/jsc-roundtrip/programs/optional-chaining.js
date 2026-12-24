const o = { a: { b() { return this.c; }, c: 7 }, z: null };
console.log(o?.a?.b(), o.q?.b.c.d, o.a.nope?.(), o.z?.[console.log("no")], o?.["a"]?.["c"], delete o?.a?.c, o.a.c);
