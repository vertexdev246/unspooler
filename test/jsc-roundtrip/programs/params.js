function f(a, b = a + 1, { c = 3, d: [e, ...g] = [4, 5, 6], ...rest } = {}, ...more) { return [a, b, c, e, g, rest, more]; }
console.log(f(1)); console.log(f(1, undefined, { c: 0, d: [7], z: 9 }, 10, 11));
function sloppy(a) { arguments[0] = 9; return a; } function strict(a) { "use strict"; arguments[0] = 9; return a; }
console.log(sloppy(1), strict(1), f.length);
