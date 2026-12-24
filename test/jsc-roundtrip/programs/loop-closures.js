const fs = []; for (let i = 0; i < 3; i++) fs.push(() => i++);
var gs = []; for (var k = 0; k < 3; k++) gs.push(() => k);
console.log(fs.map(f => f() + f()), gs.map(f => f()));
