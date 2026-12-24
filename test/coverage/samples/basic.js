var secret = "open sesame";
function greet(name, times) {
  var out = [];
  for (var i = 0; i < times; i++) out.push("Hello, " + name + "! #" + (i + 1));
  return out.join(" | ");
}
function check(p) {
  if (p === secret) return "granted";
  else if (p.length > 5) return "close";
  return "denied";
}
console.log(greet("World", 3));
console.log(check("open sesame"), check("abcdefg"), check("x"));
var total = 0;
[1, 2, 3, 4, 5].forEach(function (n) { total += n * n; });
console.log("total=" + total);
