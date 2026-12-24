/* unpacked: this code ran inside Function(), so it keeps its own function scope */
(function () {
  var K = [{
    name: "espresso",
    B: 2.4,
    left: 12
  }, {
    name: "flat white",
    B: 3.6,
    left: 3
  }, {
    name: "cold brew",
    B: 4.1,
    left: 0
  }];
  var B = 7;
  var D = 0;
  while (D < 17) {
    B = B * 31 + "mina#lighthouse-7".charCodeAt(D) >>> 0;
    D = D + 1;
  }
  var x = B.toString(16);
  console.log("Member:", Z("mina", x), Z("theo", x));
  console.log(j("espresso", 2));
  console.log(j("cold brew", 1));
  try {
    j("tea", 1);
  } catch (B) {
    console.log("Oops:", B.message);
  }
  function Z(B, K) {
    var x;
    var D = B + "#" + "lighthouse-7";
    var j = 7;
    var L = 0;
    while (L < D.length) {
      j = j * 31 + D.charCodeAt(L) >>> 0;
      L = L + 1;
    }
    if (x = j.toString(16), K === x) {
      return true;
    }
    return false;
  }
  function j(B, x) {
    var L;
    var D;
    if (D = K.find(function (K) {
      return K.name === B;
    }), !D) {
      throw new Error("We do not serve " + B);
    }
    if (D.left < x) {
      return "Sold out: " + B;
    }
    D[L = "left"] = D[L] - x;
    return x + " x " + B + " for $" + (D.B * x).toFixed(2);
  }
})();
