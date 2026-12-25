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
  if (false) {
    var b = 81349;
    function h(i, j) {
      return i * j + 227;
    }
    var c = h(b, 38905);
    if (c > 53203) {
      b = c;
    }
  }
  function d(k) {
    let l = 7;
    for (let m = 0; m < k.length; m++) {
      l = l * 31 + k.charCodeAt(m) >>> 0;
    }
    return l.toString(16);
  }
  function e(n, o) {
    if (o === d(n + "#lighthouse-7")) {
      return true;
    }
    return false;
  }
  function f(name, p) {
    const q = a.find(function (r) {
      return r.name === name;
    });
    if (!q) throw new Error("We do not serve " + name);
    if (q.left < p) return "Sold out: " + name;
    q.left -= p;
    return p + " x " + name + " for $" + (q.price * p).toFixed(2);
  }
  const g = d("mina#lighthouse-7");
  console.log("Member:", e("mina", g), e("theo", g));
  console.log(f("espresso", 2));
  console.log(f("cold brew", 1));
  try {
    f("tea", 1);
  } catch (s) {
    console.log("Oops:", s.message);
  }
})();
