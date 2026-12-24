function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }
const sq = x => x * x; const named = function fact(n) { return n ? n * fact(n - 1) : 1; };
console.log(fib(12), sq(9), [1, 2, 3].map(sq), named(6), hoisted(2)); function hoisted(a, b) { return [a, b, arguments.length]; }
console.log((function () { return typeof this; })(), (() => 5)(), fib.length, fib.name);
