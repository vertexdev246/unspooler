const vals = [1, "s", true, undefined, null, {}, [], () => 1, Symbol("x"), 1n];
for (const v of vals) console.log(typeof v, typeof v === "function", typeof v === "object", v == null, v === undefined);
console.log(typeof notDeclaredAnywhere, void 0);
