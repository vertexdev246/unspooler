function a(b, c) {
  if (b) {
    if (c == "__proto__") {
      return null;
    }
    if (b.hasOwnProperty(c)) {
      return b;
    }
    return a(Object.getPrototypeOf(b), c);
  }
  return null;
}
(function () {
  function order(name, count) {
    var j;
    var k;
    var l;
    var drink = null;
    for (var i = 0; i < menu.length; i++) {
      if (menu[i].name === name) {
        drink = menu[i];
      }
    }
    if (drink) {
      if (drink.left < count) {
        return "Sold out: " + name;
      }
      j = drink.left - count;
      k = drink;
      l = a(k, "left");
      if (l) {
        l.left = j;
      } else {
        k.left = j;
      }
      return count + " x " + name + " for $" + (drink.price * count).toFixed(2);
    }
    return "We do not serve " + name;
  }
  function isMember(m, n) {
    if (code === checksum(m + "#" + PEPPER)) {
      return true;
    }
    return false;
  }
  function checksum(text) {
    var value = 7;
    for (var o = 0; o < text.length; o++) {
      value = value * 31 + text.charCodeAt(o) >>> 0;
    }
    return value.toString(16);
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
  var code = checksum("mina#" + PEPPER);
  var d = isMember("mina", code);
  var e = isMember("theo", code);
  console.log("Member:", d, e);
  var f = order("espresso", 2);
  console.log(f);
  var g = order("cold brew", 1);
  console.log(g);
  var h = order("tea", 1);
  console.log(h);
})();
