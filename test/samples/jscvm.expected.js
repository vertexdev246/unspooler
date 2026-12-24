(function () {
  var a;
  function b(l) {
    var m = 7;
    for (var n = 0; n < l.length; n++) {
      m = m * 31 + l.charCodeAt(n) >>> 0;
    }
    return m.toString(16);
  }
  function c(o, p) {
    if (p === b(o + "#" + e)) {
      return true;
    }
    return false;
  }
  function d(q, r) {
    var s = f.find(function (t) {
      return t.name === q;
    });
    if (s) {
      if (s.left < r) {
        return "Sold out: " + q;
      }
      s.left = s.left - r;
      return r + " x " + q + " for $" + (s.price * r).toFixed(2);
    }
    throw new Error("We do not serve " + q);
  }
  var e = "lighthouse-7";
  var f = [{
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
  var g = b("mina#" + e);
  var h = c("mina", g);
  var i = c("theo", g);
  console.log("Member:", h, i);
  var j = d("espresso", 2);
  console.log(j);
  var k = d("cold brew", 1);
  console.log(k);
  try {
    d("tea", 1);
  } catch (u) {
    a = u.message;
    console.log("Oops:", a);
  }
})();
