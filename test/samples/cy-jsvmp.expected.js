(function () {
  var a;
  var b;
  function c(m, n) {
    var o;
    var p;
    var q;
    L14: {
      o = function (t) {
        var u;
        if (t != undefined) {
          u = t;
        }
        return u.name === p;
      };
      if (m != undefined) {
        p = m;
        if (n == undefined) {
          break L14;
        }
      } else {
        if (n == undefined) {
          break L14;
        }
      }
      q = n;
    }
    var r = g.find(o);
    if (r) {
      if (r.left < q) {
        return "Sold out: " + p;
      }
      r.left = r.left - q;
      return q + " x " + p + " for $" + (q * r.price).toFixed(2);
    }
    var s = "We do not serve " + p;
    throw new Error(s);
  }
  function d(v, w) {
    var x;
    var y;
    L13: {
      if (v != undefined) {
        x = v;
        if (w == undefined) {
          break L13;
        }
      } else {
        if (w == undefined) {
          break L13;
        }
      }
      y = w;
    }
    if (y === e(x + "#" + f)) {
      return true;
    }
    return false;
  }
  function e(z) {
    var a1;
    var b1;
    var c1;
    if (z != undefined) {
      a1 = z;
    }
    var d1 = 0;
    if (d1 < a1.length) {
      b1 = 217;
      for (;;) {
        c1 = b1 + a1.charCodeAt(d1) >>> 0;
        d1 += 1;
        if (!(d1 < a1.length)) {
          break;
        }
        b1 = 31 * c1;
      }
      return c1.toString(16);
    }
    return "7";
  }
  var f = "lighthouse-7";
  var g = [{
    name: "espresso",
    price: 2.4,
    left: 12
  }, {
    name: "flat white",
    price: 3.6,
    left: 3
  }, {
    name: "cold brew",
    price: 4.1,
    left: 0
  }];
  var h = e("mina#" + f);
  var i = d("mina", h);
  var j = d("theo", h);
  console.log("Member:", i, j);
  var k = c("espresso", 2);
  console.log(k);
  var l = c("cold brew", 1);
  console.log(l);
  try {
    a = c("tea", 1);
  } catch (e1) {
    b = e1.message;
    return console.log("Oops:", b);
  }
  return a;
})();
