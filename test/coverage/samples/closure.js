var Cipher = (function () {
  var alphabet = "abcdefghijklmnopqrstuvwxyz";
  function shift(str, k) {
    return str.split("").map(function (ch) {
      var i = alphabet.indexOf(ch);
      return i < 0 ? ch : alphabet.charAt((i + k + 26) % 26);
    }).join("");
  }
  return { enc: function (s) { return shift(s, 3); }, dec: function (s) { return shift(s, -3); } };
})();
var msg = "attack at dawn, bring snacks";
var e = Cipher.enc(msg);
console.log(e);
console.log(Cipher.dec(e) === msg ? "roundtrip ok" : "broken");
function memo(f) { var c = {}; return function (n) { return n in c ? c[n] : (c[n] = f(n)); }; }
var fact = memo(function (n) { return n < 2 ? 1 : n * fact(n - 1); });
console.log(fact(10), fact.length, typeof fact);
