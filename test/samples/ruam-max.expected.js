(function () {
  function a(e) {
    var f = 7;
    for (var g = 0; g < e.length; g++) {
      f = f * 31 + e.charCodeAt(g) >>> 0;
    }
    return f.toString(16);
  }
  function b(h, i) {
    return i === a(h + "#" + ne) ? true : false;
  }
  function c(j, k) {
    var l;
    var m = Aji.find(function (n) {
      return n.name === j;
    });
    if (m) {
      if (m.left < k) {
        l = "Sold out: " + j;
      } else {
        m.left = m.left - k;
        l = k + " x " + j + " for $" + (m.price * k).toFixed(2);
      }
      return l;
    }
    throw new Error("We do not serve " + j);
  }
  var ne = "lighthouse-7";
  var Aji = [{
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
  var d = a("mina#" + ne);
  console.log("Member:", b("mina", d), b("theo", d));
  console.log(c("espresso", 2));
  console.log(c("cold brew", 1));
  try {
    c("tea", 1);
  } catch (o) {
    console.log("Oops:", o.message);
  }
})();
