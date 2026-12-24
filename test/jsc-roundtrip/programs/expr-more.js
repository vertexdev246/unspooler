const log = []; const t = (n, v) => (log.push(n), v); const o = { a: { b: 1 }, c: [1, 2] };
o[t("k", "z")] = t("v", 1) + t("w", 2); t("x", o).a.b += t("y", 5); o.c[t("i", 0)]++; o.q ??= t("q", 4); o.q ||= t("no", 5); o.q &&= t("r", 6); console.log(log.join(), JSON.stringify(o));
let a = 5; const r = a++ + ++a - a-- * --a; console.log(r, a); let b = (a = 3, a + 1); console.log(a > 2 ? b > 5 ? "x" : "y" : "z", a & 1 || b, (a && 0 || null) ?? "d");
console.log(o?.a?.["b"], o.nope?.x.y.z, o.nope?.(), delete o?.a, "a" in o, o.c?.map?.(x => x * 2)); let i = 0; do { if (i === 2) continue; i += 2; } while (++i < 9); console.log(i);
const { x = 1, y: { z = 2, ...yr } = { w: 3 }, ...rest } = { q: 1, s: 2 }; console.log(x, z, yr, rest); (({ a, b = a }, [c, d = c] = [7]) => console.log(a, b, c, d))({ a: 1 });
console.log(((a, b) => a <= b)(1, NaN), !(1 > NaN), 0.1 + 0.2, 1e21, -0, [NaN].includes(NaN), 5 / 0, 9007199254740993n * 2n, 0xffffffff | 0);
