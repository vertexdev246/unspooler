const k = m => {
  let z = 7;
  for (let a = 0; a < m.length; a++) {
    z = z * 31 + m.charCodeAt(a) >>> 0;
  }
  return z.toString(16);
};
const x = (b, c) => (() => {
  const ob = c === k(b + "#lighthouse-7") ? [true] : undefined;
  const aY = ob === undefined ? [false] : ob;
  return aY === undefined ? undefined : aY[0];
})();
const Z = (d, e) => {
  const f = X.find(function (O) {
    return O.name === d;
  });
  if (!f) {
    throw new Error("We do not serve " + d);
  }
  if (f.left < e) return "Sold out: " + d;
  f.left -= e;
  return e + " x " + d + " for $" + (f.price * e).toFixed(2);
};
const X = [{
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
const K = k("mina#lighthouse-7");
console.log("Member:", x("mina", K), x("theo", K));
console.log(Z("espresso", 2));
console.log(Z("cold brew", 1));
try {
  Z("tea", 1);
} catch (g) {
  console.log("Oops:", g.message);
}
