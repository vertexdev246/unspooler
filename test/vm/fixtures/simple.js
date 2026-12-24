function add(a, b) { return a + b; }
var total = 5;
for (var i = 0; i < 3; i++) total = add(total, i);
console.log("result", total, [1, 2, 3].map(function (x) { return x * total; }).join(","));
var words = "the quick the end".split(" "), seen = {};
for (var j = 0; j < words.length; j++) seen[words[j]] = (seen[words[j]] || 0) + 1;
console.log(JSON.stringify(seen));
