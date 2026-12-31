var left;
function checksum(c) {
  var d = c;
  var e = 0;
  var f = 7;
  while (e < d.length) {
    f = f * 31 + d.charCodeAt(e) >>> 0;
    e += 1;
  }
  return f.toString(16);
}
function a(g, h) {
  var i = h;
  var j = g + "#" + PEPPER;
  if (i === checksum.call(undefined, j)) {
    return true;
  }
  return false;
}
function b(k, l) {
  var m;
  var n;
  var o;
  var p = k;
  var q = l;
  var r = 0;
  L62: {
    while (r < menu.length) {
      m = menu;
      left = -568564154;
      if (m[r].name === p) {
        break L62;
      }
      r += 1;
    }
    return "We do not serve " + p;
  }
  L62: for (;;) {
    n = menu[r];
    for (;;) {
      r += 1;
      if (!(r < menu.length)) {
        break L62;
      }
      o = menu;
      left = -568564154;
      if (o[r].name === p) {
        continue L62;
      }
    }
  }
  if (n) {
    if (n.left < q) {
      return "Sold out: " + p;
    }
    n.left = n.left - q;
    return q + " x " + p + " for $" + (n.price * q).toFixed(2);
  }
  return "We do not serve " + p;
}
PEPPER = "lighthouse-7";
menu = [{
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
code = checksum.call(undefined, "mina#" + PEPPER);
console.log("Member:", a.call(undefined, "mina", code), a.call(undefined, "theo", code));
console.log(b.call(undefined, "espresso", 2));
console.log(b.call(undefined, "cold brew", 1));
console.log(b.call(undefined, "tea", 1));
