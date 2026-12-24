function grade(n) { if (n > 90) return "A"; else if (n > 80) { return "B"; } else if (n > 70 && n !== 75) return "C"; return n === 75 ? "special" : n < 0 ? "neg" : "F"; }
console.log([95, 85, 72, 75, 10, -1].map(grade));
function both(a, b) { if (a && b) return "both"; if (a || b) { return a ? "a" : "b"; } if (!(a || b) && a !== b) return "differ"; return "none"; }
console.log(both(1, 1), both(1, 0), both(0, 1), both(0, ""), both(0, 0));
