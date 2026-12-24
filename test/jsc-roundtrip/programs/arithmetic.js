let a = 5, b = 7;
console.log(a + b, a * b, b - a, b % a, a ** 2, b / 2, a << 3, -b >> 1, -b >>> 28, a & b, a | b, a ^ b, ~a);
console.log(-a, +"12", !a, 0.1 + 0.2, 1 / 0, -1 / 0, Object.is(-0, 0), Object.is(-0 * 1, -0), NaN !== NaN);
a += 3; b -= 2; a *= b; b **= 2; a %= 7; b >>= 1;
console.log(a, b, 2 ** 40, 0xffffffff | 0, 123456789012345680000);
