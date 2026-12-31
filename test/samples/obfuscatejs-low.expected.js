(function () {
  function checksum(text) {
    var value = 7;
    for (var d = 0; d < text.length; d++) {
      value = value * 31 + text.charCodeAt(d) >>> 0;
    }
    return value.toString(16);
  }
  function a(e, f) {
    if (f === checksum(e + "#" + PEPPER)) {
      return true;
    }
    return false;
  }
  function b(name, count) {
    var g;
    var h = menu.find(function (i) {
      return i.name === name;
    });
    if (h) {
      if (h.left < count) {
        g = "Sold out: " + name;
      } else {
        h.left = h.left - count;
        g = count + " x " + name + " for $" + (h.price * count).toFixed(2);
      }
      return g;
    }
    throw new Error("We do not serve " + name);
  }
  var PEPPER = "lighthouse-7";
  var menu = [{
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
  var c = checksum("mina#" + PEPPER);
  console.log("Member:", a("mina", c), a("theo", c));
  console.log(b("espresso", 2));
  console.log(b("cold brew", 1));
  try {
    b("tea", 1);
  } catch (j) {
    console.log("Oops:", j.message);
  }
})();
