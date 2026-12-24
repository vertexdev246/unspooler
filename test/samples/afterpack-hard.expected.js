const y = l => {
  let a = 7;
  for (let b = 0; b < l.length; b++) {
    a = a * 31 + l.charCodeAt(b) >>> 0;
  }
  return a.toString(16);
};
const j = (c, d) => (() => {
  const FJ = d === y(c + "#lighthouse-7") ? [true] : undefined;
  const mk = FJ === undefined ? [false] : FJ;
  return mk === undefined ? undefined : mk[0];
})();
const L = (e, f) => {
  const g = Y.find(function (A) {
    return A.name === e;
  });
  if (!g) {
    throw new Error("We do not serve " + e);
  }
  if (g.left < f) {
    return "Sold out: " + e;
  }
  g.left -= f;
  return f + " x " + e + " for $" + (g.price * f).toFixed(2);
};
const Y = [{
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
const J = y("mina#lighthouse-7");
console.log("Member:", j("mina", J), j("theo", J));
console.log(L("espresso", 2));
console.log(L("cold brew", 1));
try {
  L("tea", 1);
} catch (h) {
  console.log("Oops:", h.message);
}
