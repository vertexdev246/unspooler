function f(n) { switch (n) { case 0: return "zero"; case 1: return "one"; case 2: return "two"; case 3: return "three"; case 4: return "four"; case 5: return "five"; case 6: return "six"; default: return "many"; } }
for (let i = -1; i < 9; i++) console.log(i, f(i));
