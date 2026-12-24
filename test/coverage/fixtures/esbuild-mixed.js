(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // src/math.js
  var require_math = __commonJS({
    "src/math.js"(exports) {
      exports.add = function(a, b) {
        return a + b;
      };
      exports.square = function(x) {
        return x * x;
      };
    }
  });

  // src/esm.js
  function hi(n) {
    return "hi " + n;
  }

  // src/emain.mjs
  var m = require_math();
  console.log(hi(m.add(1, 2)));
})();
