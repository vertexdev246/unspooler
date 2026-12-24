const names = ["Ada", "Grace"];
function greet(name, times) {
  let out = "";
  for (let i = 0; i < times; i++) out += `hello ${name}! `;
  return out.trim();
}
console.log(names.map((n, i) => greet(n, i + 1)).join(" | "));
