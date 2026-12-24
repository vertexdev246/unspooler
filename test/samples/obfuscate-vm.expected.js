(function () {
  const PEPPER = "lighthouse-7";
  const menu = [{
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
  function checksum(text) {
    var a = 7;
    for (var b = 0; b < text.length; b++) {
      a = a * 31 + text.charCodeAt(b) >>> 0;
    }
    return a.toString(16);
  }
  function isMember(card, code) {
    if (code === checksum(card + "#" + PEPPER)) {
      return true;
    }
    return false;
  }
  function order(name, count) {
    const drink = menu.find(function (item) {
      return item.name === name;
    });
    if (!drink) throw new Error("We do not serve " + name);
    if (drink.left < count) return "Sold out: " + name;
    drink.left -= count;
    return count + " x " + name + " for $" + (drink.price * count).toFixed(2);
  }
  const code = checksum("mina#" + PEPPER);
  console.log("Member:", isMember("mina", code), isMember("theo", code));
  console.log(order("espresso", 2));
  console.log(order("cold brew", 1));
  try {
    order("tea", 1);
  } catch (error) {
    console.log("Oops:", error.message);
  }
})();
