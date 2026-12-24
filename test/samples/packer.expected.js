function greet(name) {
  return "Hello, " + name + "!";
}
function sum(nums) {
  return nums.reduce((a, b) => a + b, 0);
}
const nums = [1, 2, 3, 4, 5];
console.log(greet("world"));
console.log("sum =", sum(nums));
