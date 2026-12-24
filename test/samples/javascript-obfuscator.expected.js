function greet(a) {
  return "Hello, " + a + "!";
}
function sum(b) {
  const c = function () {
    {
      let e = true;
      return function (f, g) {
        const h = e ? function () {
          if (g) {
            {
              const i = g.apply(f, arguments);
              g = null;
              return i;
            }
          }
        } : function () {};
        e = false;
        return h;
      };
    }
  }();
  /* obfuscator.io disableConsoleOutput: after its first run console.log/warn/info/error/… do nothing (kept: it changes behaviour) */
  const d = c(this, function () {
    let j;
    try {
      const m = Function("return (function() {}.constructor(\"return this\")( ));");
      j = m();
    } catch (n) {
      j = window;
    }
    const k = j.console = j.console || {};
    const l = ["log", "warn", "info", "error", "exception", "table", "trace"];
    for (let o = 0; o < l.length; o++) {
      const p = c.constructor.prototype.bind(c);
      const q = l[o];
      const r = k[q] || p;
      p.__proto__ = c.bind(c);
      p.toString = r.toString.bind(r);
      k[q] = p;
    }
  });
  d();
  return b.reduce((s, t) => s + t, 0);
}
const nums = [1, 2, 3, 4, 5];
console.log(greet("world"));
console.log("sum =", sum(nums));
