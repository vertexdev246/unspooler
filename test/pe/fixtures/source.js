// Example: licence checker and shopping cart
(function () {
  const SECRET = "pepper-2024";
  const catalog = [
    { id: "apple", price: 1.25, stock: 10 },
    { id: "bread", price: 3.5, stock: 2 },
    { id: "cheese", price: 7.8, stock: 0 },
  ];

  function checksum(text) {
    let hash = 5381;
    for (let i = 0; i < text.length; i++) {
      hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
    }
    return hash.toString(16);
  }

  function isLicenseValid(user, key) {
    const expected = checksum(user + ":" + SECRET);
    if (key === expected) {
      return true;
    }
    return false;
  }

  function makeCart(owner) {
    const items = {};
    return {
      add: function (id, qty) {
        const product = catalog.find(function (p) { return p.id === id; });
        if (!product) throw new Error("Unknown product: " + id);
        if (product.stock < qty) return "Not enough stock for " + id;
        items[id] = (items[id] || 0) + qty;
        return "Added " + qty + " x " + id;
      },
      total: function () {
        let sum = 0;
        Object.keys(items).forEach(function (id) {
          const product = catalog.find(function (p) { return p.id === id; });
          sum += product.price * items[id];
        });
        return sum > 10 ? sum * 0.9 : sum;
      },
      describe: function () {
        return owner + " owes $" + this.total().toFixed(2);
      },
    };
  }

  const key = checksum("alice:" + SECRET);
  console.log("License key:", key);
  console.log("Valid:", isLicenseValid("alice", key), isLicenseValid("bob", key));

  const cart = makeCart("alice");
  console.log(cart.add("apple", 6));
  console.log(cart.add("bread", 2));
  console.log(cart.add("cheese", 1));
  try {
    cart.add("durian", 1);
  } catch (err) {
    console.log("Error:", err.message);
  }
  console.log(cart.describe());

  switch (new Date(0).getUTCFullYear()) {
    case 1970: console.log("Epoch ok"); break;
    default: console.log("Clock is odd");
  }
})();
