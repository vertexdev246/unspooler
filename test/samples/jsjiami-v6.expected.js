function greet(name) {
  return "Hello, " + name;
}
function steps(out) {
  out.push(greet("wörld"));
  out.push(2);
  out.push("三");
  return out;
}
log(steps([]).join(" / "));
