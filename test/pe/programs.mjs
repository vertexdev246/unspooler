/** What the test compiler is given; every program prints what it did. */
export const PROGRAMS = {
  arithmetic: `
    function mix(a, b) { return (a * 31 + b) % 97 ^ 5; }
    var total = 0;
    for (var i = 0; i < 6; i++) { total += mix(i, total); }
    console.log("total", total, typeof total);`,
  control: `
    function pick(list, limit) {
      var out = [];
      for (const x of list) {
        if (x === 2) { continue; }
        if (x > limit) { break; }
        out.push(x * 2);
      }
      return out.join("-");
    }
    function count(n) { var s = ""; while (n > 0) { n -= 1; if (n === 3) { continue; } s += n; } return s; }
    console.log(pick([1, 2, 3, 9, 4], 5), count(6), pick([], 1));`,
  objects: `
    function describe(o) { var out = []; for (const k in o) { out.push(k + "=" + o[k]); } return out.join("&"); }
    function Point(x, y) { this.x = x; this.y = y; }
    var p = new Point(3, 4);
    p.name = "p" || "q";
    console.log(describe({ a: 1, b: "two" }), describe(p), p.x > 2 && p.y > 3 ? "far" : "near");`,
  errors: `
    function load(ids) {
      var out = [];
      for (const id of ids) {
        try { if (id === 2) { throw new Error("no " + id); } out.push("ok " + id); }
        catch (e) { out.push(e.message); }
      }
      return out.join("|");
    }
    console.log(load([2, 1, 3]), load([1, 2, 2]));
    try { null.x; } catch (e) { console.log(e.name); }`,
  closures: `
    function counter(start) { var n = start; return { up: function () { n += 1; return n; }, get: function () { return n; } }; }
    var a = counter(5), b = counter(10);
    a.up(); a.up(); b.up();
    console.log(a.get(), b.get());
    var fs = [];
    for (const v of [1, 2, 3]) { fs.push(function () { return v * 10; }); }
    console.log(fs.map(function (f) { return f(); }).join());`,
};
