(function () {
  function a(f) {
    var g;
    var h;
    if (0 < f.length) {
      g = 217 + f.charCodeAt(0) >>> 0;
      for (h = 1; h < f.length; h++) {
        g = g * 31 + f.charCodeAt(h) >>> 0;
      }
      return g.toString(16);
    }
    return "7";
  }
  function b(i, j) {
    if (j === a(i + "#" + x)) {
      return true;
    }
    return false;
  }
  function c(k, l) {
    var m = d.find(function (n) {
      return n.name === k;
    });
    if (m) {
      if (m.left < l) {
        return "Sold out: " + k;
      }
      m.left = m.left - l;
      return l + " x " + k + " for $" + (m.price * l).toFixed(2);
    }
    throw new Error("We do not serve " + k);
  }
  var x = "lighthouse-7";
  var d = [{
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
  var e = a("mina#" + x);
  console.log("Member:", b("mina", e), b("theo", e));
  console.log(c("espresso", 2));
  console.log(c("cold brew", 1));
  try {
    c("tea", 1);
  } catch (o) {
    console.log("Oops:", o.message);
    return;
  }
})();
