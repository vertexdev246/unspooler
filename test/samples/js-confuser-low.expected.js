function a(d) {
  return "Hello, " + d + "!";
}
function b(e) {
  return e.reduce((f, g) => {
    return f + g;
  }, 0);
}
const c = [1, 2, 3, 4, 5];
console.log(a("world"));
console.log("sum =", b(c));
