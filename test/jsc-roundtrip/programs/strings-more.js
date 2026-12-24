const esc = s => s.replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); console.log(esc(`<a href="x">'&'</a>`));
const tag = (s, ...v) => s.raw.join("|") + v.join(","); console.log(tag`a${1}\n${2}b`, `line1
line2 \u00e9 \u{1F600} \\ \${x}`, "\0\x07\u2028".length, 'it\'s "q"');
console.log("2024-01-02".replace(/(\d+)-(\d+)-(\d+)/, "$3/$2/$1"), /(?<y>\d{4})/u.exec("in 1999").groups.y, "aXbX".split("X"), "abc".at(-1), "x".padStart(3, "ab"));
