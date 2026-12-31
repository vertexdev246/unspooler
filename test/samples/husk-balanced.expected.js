(function () {
  const a = [{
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
  function b(f) {
    let g = 7;
    for (let h = 0; h < f.length; h++) {
      g = g * 31 + f.charCodeAt(h) >>> 0;
    }
    return g.toString(16);
  }
  function c(i, j) {
    if (j === b(i + "#lighthouse-7")) {
      return true;
    }
    return false;
  }
  function d(k, l) {
    const m = a.find(function (n) {
      return n.name === k;
    });
    if (!m) throw new Error("We do not serve " + k);
    if (m.left < l) return "Sold out: " + k;
    m.left -= l;
    return l + " x " + k + " for $" + (m.price * l).toFixed(2);
  }
  const e = b("mina#lighthouse-7");
  console.log("Member:", c("mina", e), c("theo", e));
  console.log(d("espresso", 2));
  console.log(d("cold brew", 1));
  try {
    d("tea", 1);
  } catch (o) {
    console.log("Oops:", o.message);
  }
})();
