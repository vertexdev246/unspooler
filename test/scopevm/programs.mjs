// self-written programs; each prints through console.log
export const PROGRAMS = {
  arithmetic: `
    function area(w, h) { return w * h - (w + h) % 3; }
    var total = area(3, 4) + area(5, 6) * 2;
    console.log(total, -total, ~total, total >>> 1, 2 ** 5, "x" + total);
    console.log(1 < 2, 3 === 4, 5 != 6, !total, typeof total, typeof missing);`,
  loops: `
    var out = [];
    for (var i = 0; i < 10; i++) { if (i === 2) continue; if (i > 7) break; out.push(i * i); }
    var n = 27, steps = 0;
    while (n !== 1) { n = n % 2 === 0 ? n / 2 : n * 3 + 1; steps++; }
    for (var a = 0; a < 3; a++) for (var b = 0; b < 3; b++) { if (b === a) break; out.push(a + ":" + b); }
    console.log(out.join(","), steps);`,
  closures: `
    function counter(start) { var n = start; return { up: function () { n = n + 1; return n; }, get: () => n }; }
    var c = counter(5), d = counter(10);
    c.up(); c.up(); d.up();
    console.log(c.get(), d.get());
    var compose = (f, g) => (x) => f(g(x));
    console.log(compose((x) => x + 1, (x) => x * 10)(4));`,
  objects: `
    var user = { name: "Ada", tags: ["x", "y"], "odd key": 1 };
    user.age = 36; user["tags"].push("z"); user.age += 1;
    var key = "name";
    console.log(user[key].toUpperCase().slice(0, 2), user.tags.length, JSON.stringify(user), "age" in user);
    console.log([3, 1, 2].sort((a, b) => a - b).map((x) => x * 2).join("-"), "a1b22".replace(/[0-9]+/g, "#"));`,
  exceptions: `
    function risky(n) { if (n > 2) throw new Error("too big: " + n); return n; }
    function safe(n) { try { return risky(n); } catch (e) { return e.message; } }
    console.log(safe(1), safe(3));
    var log = [];
    for (var i = 0; i < 4; i++) { try { if (i === 1) continue; if (i === 3) throw i; log.push(i); } catch (e) { log.push("caught " + e); } }
    try { null.x; } catch (e) { log.push(e instanceof TypeError); }
    console.log(log.join("|"));`,
  logic: `
    function pick(a, b, c) { return a && b || c; }
    function sign(n) { return n > 0 ? "pos" : n < 0 ? "neg" : "zero"; }
    var side = [];
    function note(x) { side.push(x); return x; }
    console.log(pick(1, 2, 3), pick(0, 2, 3), pick(1, 0, 3), sign(4), sign(-4), sign(0));
    note(0) || note(1) && note(2); if (note(3) && !note(0)) note("yes"); else note("no");
    var x, y; x = y = note(7); console.log(side.join(), x, y);`,
  functions: `
    function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
    function greet(name, mark = "!") { return "hi " + name + mark; }
    function sum(first, ...rest) { var t = first; for (var i = 0; i < rest.length; i++) t += rest[i]; return t; }
    function Point(x) { this.x = x; }
    Point.prototype.twice = function () { return this.x * 2; };
    console.log(fib(12), greet("bo"), greet("al", "?"), sum(1, 2, 3, 4), new Point(21).twice());`,
  order: `
    var log = [], o = { v: 1, bump: function (k) { this.v = this.v + k; log.push(this.v); return this.v; } };
    function id(x) { log.push("id" + x); return x; }
    var r = o.v + o.bump(2) * o.v - id(4) + o.bump(id(1));
    var arr = [id(1), o.bump(1), o.v]; var i = 0; arr[i = i + 1] = id(9) + i;
    console.log(r, log.join(), arr.join(), i);`,
  async: `
    async function load(n) { await null; if (n < 0) throw new Error("neg"); return n * 2; }
    async function run() { var t = 0; for (var i = 0; i < 3; i++) t += await load(i); try { await load(-1); } catch (e) { t = t + e.message; } return t; }
    var first = await run();
    console.log(first);`,
};
