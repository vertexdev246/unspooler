(function () {
  function f0(p0) {
    var v1;
    var v2;
    var v3;
    var v0 = 0;
    if (v0 < p0.length) {
      v1 = 217;
      for (;;) {
        v2 = v1 + p0.charCodeAt(v0) >>> 0;
        v0 += 1;
        if (!(v0 < p0.length)) {
          break;
        }
        v1 = v2 * 31;
      }
      v3 = v2.toString(16);
    } else {
      v3 = "7";
    }
    return v3;
  }
  function f1(p1, p2) {
    if (p2 === f0(p1 + "#" + v4)) {
      return true;
    }
    return false;
  }
  function f2(p3, p4) {
    var v5 = v6.find(function (p5) {
      return p5.name === p3;
    });
    if (v5) {
      if (v5.left < p4) {
        return "Sold out: " + p3;
      }
      v5.left = v5.left - p4;
      return p4 + " x " + p3 + " for $" + (v5.price * p4).toFixed(2);
    }
    throw new Error("We do not serve " + p3);
  }
  var v4 = "lighthouse-7";
  var v7 = [];
  var v8 = {
    name: "espresso",
    price: 2.4,
    left: 12
  };
  v7[v7.length] = v8;
  var v9 = {
    name: "flat white",
    price: 3.6,
    left: 3
  };
  v7[v7.length] = v9;
  var v10 = {
    name: "cold brew",
    price: 4.1,
    left: 0
  };
  v7[v7.length] = v10;
  var v6 = v7;
  var v11 = f0("mina#" + v4);
  console.log("Member:", f1("mina", v11), f1("theo", v11));
  console.log(f2("espresso", 2));
  console.log(f2("cold brew", 1));
  try {
    f2("tea", 1);
  } catch (v12) {
    console.log("Oops:", v12.message);
    return;
  }
})();
