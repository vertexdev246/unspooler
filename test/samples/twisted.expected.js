var a;
var b;
var c;
var d;
var e = [{
  left: 12,
  price: 2.4,
  name: "espresso"
}, {
  left: 3,
  price: 3.6,
  name: "flat white"
}, {
  left: 0,
  price: 4.1,
  name: "cold brew"
}];
function f(t) {
  var u;
  var v;
  var w;
  var x;
  if (0 < t.length) {
    u = 217 + t.charCodeAt(0) >>> 0;
    v = 1;
    for (;;) {
      w = u;
      x = v;
      if (!(x < t.length)) {
        break;
      }
      u = w * 31 + t.charCodeAt(x) >>> 0;
      v = x + 1;
    }
    return w.toString(16);
  }
  return "7";
}
function g(y, z) {
  if (z === f(y + "#lighthouse-7")) {
    return 1;
  }
  return 0;
}
var h = e;
function i(a1, b1) {
  var c1;
  var d1;
  var e1;
  var g1;
  var h1;
  var i1;
  var j1;
  var k1;
  if (0 < h.length) {
    if (h[0].name === a1) {
      c1 = h[0];
      d1 = 1;
      for (;;) {
        e1 = c1;
        g1 = d1;
        if (!(g1 < h.length)) {
          break;
        }
        c1 = h[g1].name === a1 ? h[g1] : e1;
        d1 = g1 + 1;
      }
      if (e1) {
        if (e1.left < b1) {
          return "Sold out: " + a1;
        }
        e1.left = e1.left - b1;
        return b1 + " x " + a1 + " for $" + (e1.price * b1).toFixed(2);
      }
      return "We do not serve " + a1;
    }
    h1 = 1;
    for (;;) {
      i1 = h1;
      if (!(i1 < h.length)) {
        return "We do not serve " + a1;
      }
      if (h[i1].name === a1) {
        break;
      }
      h1 = i1 + 1;
    }
    L249: for (;;) {
      j1 = h[i1];
      for (;;) {
        k1 = j1;
        i1 += 1;
        if (!(i1 < h.length)) {
          break L249;
        }
        if (h[i1].name === a1) {
          continue L249;
        }
        j1 = k1;
      }
    }
    if (k1) {
      if (k1.left < b1) {
        return "Sold out: " + a1;
      }
      k1.left = k1.left - b1;
      return b1 + " x " + a1 + " for $" + (k1.price * b1).toFixed(2);
    }
    return "We do not serve " + a1;
  }
  return "We do not serve " + a1;
}
var j = [0];
var k = 217 + "mina#lighthouse-7".charCodeAt(...j) >>> 0;
var l = 1;
for (;;) {
  a = k;
  b = l;
  if (!(b < 17)) {
    break;
  }
  c = a * 31;
  d = [b];
  k = c + "mina#lighthouse-7".charCodeAt(...d) >>> 0;
  l = b + 1;
}
var m = a.toString(16);
var n = m;
var o = g("mina", n);
var p = g("theo", n);
console.log("Member:", o, p);
var q = i("espresso", 2);
console.log(q);
var r = i("cold brew", 1);
console.log(r);
var s = i("tea", 1);
console.log(s);
