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
  "src/math.js"(exports2) {
    exports2.add = function(a, b) {
      return a + b;
    };
    exports2.square = function(x) {
      return x * x;
    };
  }
});

// src/fmt.js
var require_fmt = __commonJS({
  "src/fmt.js"(exports2, module2) {
    var math2 = require_math();
    module2.exports = function(label, n) {
      return label + ": " + n + " (" + math2.add(n, 1) + " next)";
    };
  }
});

// src/data.json
var require_data = __commonJS({
  "src/data.json"(exports2, module2) {
    module2.exports = { values: [1, 2, 3, 4] };
  }
});

// src/main.js
var math = require_math();
var fmt = require_fmt();
var data = require_data();
var total = data.values.reduce(math.add, 0);
console.log(fmt("total", total));
console.log(fmt("square", math.square(total)));
