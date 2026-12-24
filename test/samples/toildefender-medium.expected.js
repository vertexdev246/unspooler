(function () {
  function b(d, e) {
    const f = c.find(function (g) {
      return g.name === d;
    });
    if (!f) throw new Error("We do not serve " + d);
    if (f.left < e) return "Sold out: " + d;
    f.left -= e;
    return e + " x " + d + " for $" + (f.price * e).toFixed(2);
  }
  const c = [{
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
  console.log("Member:", true, false);
  console.log(b("espresso", 2));
  console.log(b("cold brew", 1));
  try {
    b("tea", 1);
  } catch (a) {
    console.log("Oops:", a.message);
  }
})();
