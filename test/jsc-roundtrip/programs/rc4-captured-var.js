// `var`s captured by closures: an earlier decompiler read their mode as `using`, which does not parse
function rc4(key, text) {
  var s = [], j = 0, i, t, out = "";
  var swap = function (a, b) { t = s[a]; s[a] = s[b]; s[b] = t; };
  for (i = 0; i < 256; i++) s[i] = i;
  for (i = 0; i < 256; i++) { j = (j + s[i] + key.charCodeAt(i % key.length)) % 256; swap(i, j); }
  i = j = 0;
  [...text].forEach(function (c) {
    i = (i + 1) % 256; j = (j + s[i]) % 256; swap(i, j);
    out += String.fromCharCode(c.charCodeAt(0) ^ s[(s[i] + s[j]) % 256]);
  });
  return out;
}
const hidden = rc4("Key", "Plaintext");
console.log(Buffer.from(hidden, "latin1").toString("hex"), rc4("Key", hidden));
