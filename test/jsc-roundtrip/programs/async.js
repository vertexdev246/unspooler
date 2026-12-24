const wait = (v, bad) => new Promise((r, j) => setTimeout(() => bad ? j(new Error(v)) : r(v), 1));
async function f() { let s = 0; for (let i = 0; i < 3; i++) s += await wait(i); try { await wait("x", true); } catch (e) { s += e.message; } finally { s += await wait("!"); } return s; }
async function* ag() { yield 1; const v = await wait(2); yield v; }
(async () => { console.log(await f()); for await (const v of ag()) console.log(v); console.log(await Promise.all([f(), wait(3)])); const arrow = async x => (await x) + 1; console.log(await arrow(wait(4))); })();
console.log("sync first");
