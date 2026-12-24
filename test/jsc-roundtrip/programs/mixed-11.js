label: for (var i = 0; i < 3; i++) for (var j = 0; ; j++) { if (j > 2) continue label; if (i === 2) break label; if (i === j) continue; console.log(i, j); } console.log(i, j);
