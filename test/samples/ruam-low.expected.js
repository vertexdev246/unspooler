(function () {
  function checksum(d) {
    var e = 7;
    for (var f = 0; f < d.length; f++) {
      e = e * 31 + d.charCodeAt(f) >>> 0;
    }
    return e.toString(16);
  }
  function a(g, h) {
    return h === checksum(g + "#" + PEPPER) ? true : false;
  }
  function b(name, i) {
    var j;
    var k = menu.find(function (l) {
      return l.name === name;
    });
    if (k) {
      if (k.left < i) {
        j = "Sold out: " + name;
      } else {
        k.left = k.left - i;
        j = i + " x " + name + " for $" + (k.price * i).toFixed(2);
      }
      return j;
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
  } catch (m) {
    console.log("Oops:", m.message);
  }
})();
