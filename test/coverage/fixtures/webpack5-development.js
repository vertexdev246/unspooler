/*
 * ATTENTION: The "eval" devtool has been used (maybe by default in mode: "development").
 * This devtool is neither made for production nor for readable output files.
 * It uses "eval()" calls to create a separate source file in the browser devtools.
 * If you are trying to read the output file, select a different devtool (https://webpack.js.org/configuration/devtool/)
 * or disable the default devtool with "devtool: false".
 * If you are looking for production-ready output files, see mode: "production" (https://webpack.js.org/configuration/mode/).
 */
/******/ (() => { // webpackBootstrap
/******/ 	var __webpack_modules__ = ({

/***/ "./src/fmt.js"
/*!********************!*\
  !*** ./src/fmt.js ***!
  \********************/
(module, __unused_webpack_exports, __webpack_require__) {

eval("{var math = __webpack_require__(/*! ./math */ \"./src/math.js\");\nmodule.exports = function (label, n) { return label + \": \" + n + \" (\" + math.add(n, 1) + \" next)\"; };\n\n\n//# sourceURL=webpack:///./src/fmt.js?\n}");

/***/ },

/***/ "./src/main.js"
/*!*********************!*\
  !*** ./src/main.js ***!
  \*********************/
(__unused_webpack_module, __unused_webpack_exports, __webpack_require__) {

eval("{var math = __webpack_require__(/*! ./math */ \"./src/math.js\");\nvar fmt = __webpack_require__(/*! ./fmt */ \"./src/fmt.js\");\nvar data = __webpack_require__(/*! ./data.json */ \"./src/data.json\");\nvar total = data.values.reduce(math.add, 0);\nconsole.log(fmt(\"total\", total));\nconsole.log(fmt(\"square\", math.square(total)));\n\n\n//# sourceURL=webpack:///./src/main.js?\n}");

/***/ },

/***/ "./src/math.js"
/*!*********************!*\
  !*** ./src/math.js ***!
  \*********************/
(__unused_webpack_module, exports) {

eval("{exports.add = function (a, b) { return a + b; };\nexports.square = function (x) { return x * x; };\n\n\n//# sourceURL=webpack:///./src/math.js?\n}");

/***/ },

/***/ "./src/data.json"
/*!***********************!*\
  !*** ./src/data.json ***!
  \***********************/
(module) {

"use strict";
eval("{module.exports = {\"values\":[1,2,3,4]};\n\n//# sourceURL=webpack:///./src/data.json?\n}");

/***/ }

/******/ 	});
/************************************************************************/
/******/ 	// The module cache
/******/ 	var __webpack_module_cache__ = {};
/******/ 	
/******/ 	// The require function
/******/ 	function __webpack_require__(moduleId) {
/******/ 		// Check if module is in cache
/******/ 		var cachedModule = __webpack_module_cache__[moduleId];
/******/ 		if (cachedModule !== undefined) {
/******/ 			return cachedModule.exports;
/******/ 		}
/******/ 		// Create a new module (and put it into the cache)
/******/ 		var module = __webpack_module_cache__[moduleId] = {
/******/ 			// no module.id needed
/******/ 			// no module.loaded needed
/******/ 			exports: {}
/******/ 		};
/******/ 	
/******/ 		// Execute the module function
/******/ 		if (!(moduleId in __webpack_modules__)) {
/******/ 			delete __webpack_module_cache__[moduleId];
/******/ 			var e = new Error("Cannot find module '" + moduleId + "'");
/******/ 			e.code = 'MODULE_NOT_FOUND';
/******/ 			throw e;
/******/ 		}
/******/ 		__webpack_modules__[moduleId](module, module.exports, __webpack_require__);
/******/ 	
/******/ 		// Return the exports of the module
/******/ 		return module.exports;
/******/ 	}
/******/ 	
/************************************************************************/
/******/ 	
/******/ 	// startup
/******/ 	// Load entry module and return exports
/******/ 	// This entry module can't be inlined because the eval devtool is used.
/******/ 	let __webpack_exports__ = __webpack_require__("./src/main.js");
/******/ 	
/******/ })()
;