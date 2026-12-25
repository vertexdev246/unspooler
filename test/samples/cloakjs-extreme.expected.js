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
  function d(name, k) {
    const l = a.find(function (m) {
      return m.name === name;
    });
    if (!l) throw new Error("We do not serve " + name);
    if (l.left < k) return "Sold out: " + name;
    l.left -= k;
    return k + " x " + name + " for $" + (l.price * k).toFixed(2);
  }
  const e = b("mina#lighthouse-7");
  console.log("Member:", c("mina", e), c("theo", e));
  console.log(d("espresso", 2));
  console.log(d("cold brew", 1));
  try {
    d("tea", 1);
  } catch (n) {
    console.log("Oops:", n.message);
  }
})();
