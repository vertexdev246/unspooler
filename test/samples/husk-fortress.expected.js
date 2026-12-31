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
  function b(e) {
    let f = 7;
    for (let g = 0; g < e.length; g++) {
      f = f * 31 + e.charCodeAt(g) >>> 0;
    }
    return f.toString(16);
  }
  function vciWcl(pavVuIvh, h) {
    if (h === b(pavVuIvh + "#lighthouse-7")) {
      return true;
    }
    return false;
  }
  function c(i, j) {
    const k = a.find(function (l) {
      return l.name === i;
    });
    if (!k) throw new Error("We do not serve " + i);
    if (k.left < j) return "Sold out: " + i;
    k.left -= j;
    return j + " x " + i + " for $" + (k.price * j).toFixed(2);
  }
  const d = b("mina#lighthouse-7");
  console.log("Member:", vciWcl("mina", d), vciWcl("theo", d));
  console.log(c("espresso", 2));
  console.log(c("cold brew", 1));
  try {
    c("tea", 1);
  } catch (m) {
    console.log("Oops:", m.message);
  }
})();
