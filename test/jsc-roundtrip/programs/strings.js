const s = "hello world", n = 3; const tag = (q, ...v) => q.raw.join("|") + v.join();
console.log(s.toUpperCase(), s.slice(1, 4), s.split(" ").join("-"), `len=${s.length} ${n > 2 ? `in${n}` : ""}!`, tag`a\n${1}b${2}`);
console.log("quote\" ' ` \\ \n\t\0 \u2028 \u{1F600} é", s.replace(/o(.)/g, (m, c) => c.toUpperCase()), "a" + 1 + 2, 1 + 2 + "a", `${[1, 2]}`, "${not}");
