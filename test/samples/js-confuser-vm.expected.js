var a;
var b;
function c(s) {
  var t = s;
  return {
    inc: function () {
      t = t + 1;
      return t;
    },
    get: function () {
      return t;
    }
  };
}
function d(u) {
  if (u === 0) {
    return "zero";
  }
  if (u !== 1) {
    if (u !== 2) {
      if (u === 3) {
        u = u + 10;
      }
      return "other" + u;
    }
  }
  return "low";
}
function e(v) {
  var w;
  var x = [];
  try {
    try {
      if (v > 1) {
        throw new Error("big " + v);
      }
      x.push("ok");
    } catch (y) {
      w = y;
      x.push("f1");
      throw w;
    }
    x.push("f1");
  } catch (z) {
    x.push(z.message);
  }
  return x.join(",");
}
function f(a1) {
  return a1 <= 1 ? 1 : a1 * f(a1 - 1);
}
var g = c(10);
g.inc();
g.inc();
var h = console;
h.log.call(h, "counter", g.get());
var i = 0;
while (i < 5) {
  console.log(d(i));
  i = i + 1;
}
console.log(e(0), "|", e(3));
var j = console;
j.log.call(j, f(6), [3, 1, 2].map(function (b1) {
  return b1 * g.get();
}).join("/"));
var k = {
  p: 1,
  q: 2,
  r: 3
};
var l = [];
for (var a in k) {
  if (a !== "q") {
    l.push.call(l, a + "=" + k[a]);
  }
}
var m = console;
m.log.call(m, l.join("&"), typeof k, "q" in k);
var n = 0;
while (true) {
  n = n + 1;
  if (n % 2 !== 0) {
    if (n > 9) {
      break;
    }
  }
}
console.log(n, n > 10 ? "big" : "small", n && "yes", "no");
var o = 0;
L118: while (o < 5) {
  b = 0;
  L138: {
    while (b < 5) {
      if (b > o) {
        break L138;
      }
      if (o === 3) {
        break L118;
      }
      b = b + 1;
    }
    console.log("row", o);
  }
  o = o + 1;
}
