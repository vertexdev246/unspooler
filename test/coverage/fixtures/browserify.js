(function(){function r(e,n,t){function o(i,f){if(!n[i]){if(!e[i]){var c="function"==typeof require&&require;if(!f&&c)return c(i,!0);if(u)return u(i,!0);var a=new Error("Cannot find module '"+i+"'");throw a.code="MODULE_NOT_FOUND",a}var p=n[i]={exports:{}};e[i][0].call(p.exports,function(r){var n=e[i][1][r];return o(n||r)},p,p.exports,r,e,n,t)}return n[i].exports}for(var u="function"==typeof require&&require,i=0;i<t.length;i++)o(t[i]);return o}return r})()({1:[function(require,module,exports){
module.exports={"values":[1,2,3,4]}

},{}],2:[function(require,module,exports){
var math = require("./math");
module.exports = function (label, n) { return label + ": " + n + " (" + math.add(n, 1) + " next)"; };

},{"./math":4}],3:[function(require,module,exports){
var math = require("./math");
var fmt = require("./fmt");
var data = require("./data.json");
var total = data.values.reduce(math.add, 0);
console.log(fmt("total", total));
console.log(fmt("square", math.square(total)));

},{"./data.json":1,"./fmt":2,"./math":4}],4:[function(require,module,exports){
exports.add = function (a, b) { return a + b; };
exports.square = function (x) { return x * x; };

},{}]},{},[3]);
