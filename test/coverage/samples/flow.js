function collatz(n) {
  var steps = 0;
  while (n !== 1) {
    if (n % 2 === 0) { n = n / 2; } else { n = 3 * n + 1; }
    steps++;
  }
  return steps;
}
function kind(c) {
  switch (c) {
    case "a": case "e": case "i": case "o": case "u": return "vowel";
    case " ": return "space";
    default: return "consonant";
  }
}
var counts = {};
var text = "the quick brown fox";
for (var i = 0; i < text.length; i++) {
  var k = kind(text[i]);
  counts[k] = (counts[k] || 0) + 1;
}
console.log(JSON.stringify(counts));
outer: for (var a = 2; a < 30; a++) {
  for (var b = 2; b * b <= a; b++) if (a % b === 0) continue outer;
  console.log("prime", a, collatz(a));
}
try { null.foo(); } catch (e) { console.log("caught", e instanceof TypeError); }
finally { console.log("done"); }
