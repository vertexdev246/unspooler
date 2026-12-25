var a;
function b(l) {
  var m = 7;
  for (var n = 0; n < l.length; n++) {
    m = m * 31 + l.charCodeAt(n) >>> 0;
  }
  return m.toString(16);
}
function c(o, p) {
  if (p === b(o + "#" + e)) {
    return true;
  }
  return false;
}
function d(q, r) {
  var s;
  var t = f.find(function (u) {
    return u.name === q;
  });
  if (t) {
    if (t.left < r) {
      s = "Sold out: " + q;
    } else {
      t.left = t.left - r;
      s = r + " x " + q + " for $" + (t.price * r).toFixed(2);
    }
    return s;
  }
  throw new Error("We do not serve " + q);
}
var e = "lighthouse-7";
var f = [{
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
var g = b("mina#" + e);
var h = c("mina", g);
var i = c("theo", g);
console.log("Member:", h, i);
var j = d("espresso", 2);
console.log(j);
var k = d("cold brew", 1);
console.log(k);
try {
  d("tea", 1);
} catch (v) {
  a = v.message;
  console.log("Oops:", a);
}
