(function () {
  let a;
  let b;
  let c;
  function d(g) {
    let value = 7;
    for (let i = 0; i < g.length; i++) {
      value = value * 31 + g.charCodeAt(i) >>> 0;
    }
    return value.toString(16);
  }
  function e(h, j) {
    if (j === d(h + "#" + a)) {
      return true;
    }
    return false;
  }
  function f(k, l) {
    let m;
    m = b.find(function (n) {
      return n.name === k;
    });
    if (!m) throw new Error("We do not serve " + k);
    if (m.left < l) return "Sold out: " + k;
    m.left -= l;
    return l + " x " + k + " for $" + (m.price * l).toFixed(2);
  }
  a = "lighthouse-7";
  b = [{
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
  c = d("mina#" + a);
  console.log("Member:", e("mina", c), e("theo", c));
  console.log(f("espresso", 2));
  console.log(f("cold brew", 1));
  try {
    f("tea", 1);
  } catch (o) {
    console.log("Oops:", o.message);
  }
})();
