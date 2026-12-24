function counter(start) {
  var c = start;
  return { inc: function () { c++; return c; }, get: function () { return c; } };
}
function kind(n) {
  switch (n) { case 0: return "zero"; case 1: case 2: return "low"; case 3: n += 10; default: return "other" + n; }
}
function risky(n) {
  var log = [];
  try {
    try { if (n > 1) throw new Error("big " + n); log.push("ok"); }
    finally { log.push("f1"); }
  } catch (e) { log.push(e.message); }
  return log.join(",");
}
function fact(n) { return n <= 1 ? 1 : n * fact(n - 1); }
var a = counter(10);
a.inc(); a.inc();
console.log("counter", a.get());
for (var i = 0; i < 5; i++) console.log(kind(i));
console.log(risky(0), "|", risky(3));
console.log(fact(6), [3, 1, 2].map(function (x) { return x * a.get(); }).join("/"));
var o = { p: 1, q: 2, r: 3 }, keys = [];
for (var key in o) { if (key === "q") continue; keys.push(key + "=" + o[key]); }
console.log(keys.join("&"), typeof o, "q" in o);
var k = 0;
while (true) { k++; if (k % 2 === 0) continue; if (k > 9) break; }
console.log(k, k > 10 ? "big" : "small", k && "yes", 0 || "no");
outer: for (var x = 0; x < 5; x++) { for (var y = 0; y < 5; y++) { if (y > x) continue outer; if (x === 3) break outer; } console.log("row", x); }
