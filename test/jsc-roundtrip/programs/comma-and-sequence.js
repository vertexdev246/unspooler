let a = 0; const b = (a++, a++, a + 10); for (var i = 0, s = ""; i < 3; s += i, i++); console.log(a, b, s, (0, eval)("1+1"));
var x = x || 4; if (true) { var hoist = 1; } console.log(x, hoist);
