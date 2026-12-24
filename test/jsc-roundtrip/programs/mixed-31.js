var str = ""; for (var k in { a: 1, b: 2 }) str += k; for (var x of "hi") str += x; console.log(str, k, x);
