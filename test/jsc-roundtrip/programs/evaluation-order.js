const log = []; const t = (n, v) => { log.push(n); return v; };
const r = t("a", 1) + t("b", 2) * t("c", 3);
const o = { [t("k1", "x")]: t("v1", 1), [t("k2", "y")]: t("v2", 2) };
t("obj", o)[t("key", "z")] = t("val", 9);
const f = t("fn", (...xs) => xs.length)(t("p", 1), ...t("q", [2, 3]), t("r", 4));
let x = 1; const y = x + (x = 5) + x;
console.log(r, o, f, y, log.join());
