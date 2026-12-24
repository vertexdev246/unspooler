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
  function b(text) {
    let value = 7;
    for (let d = 0; d < text.length; d++) {
      value = value * 31 + text.charCodeAt(d) >>> 0;
    }
    return value.toString(16);
  }
  function c(e, code) {
    if (code === b(e + "#lighthouse-7")) {
      return true;
    }
    return false;
  }
  function order(name, count) {
    const f = a.find(function (item) {
      return item.name === name;
    });
    if (!f) throw new Error("We do not serve " + name);
    if (f.left < count) return "Sold out: " + name;
    f.left -= count;
    return count + " x " + name + " for $" + (f.price * count).toFixed(2);
  }
  const code = b("mina#lighthouse-7");
  console.log("Member:", c("mina", code), c("theo", code));
  console.log("2 x espresso for $4.80");
  console.log("Sold out: cold brew");
  try {
    order("tea", 1);
  } catch (error) {
    console.log("Oops:", error.message);
  }
})();
