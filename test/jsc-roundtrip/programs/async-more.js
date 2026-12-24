const sleep = (ms, v) => new Promise(r => setTimeout(r, ms, v));
async function* gen(n) { try { for (let i = 0; i < n; i++) yield sleep(1, i); } finally { console.log("gen closed"); } }
async function* all() { yield* gen(2); yield* [7, 8]; return 1; }
async function first(n) { for await (const v of gen(5)) { if (v === n) return "found " + v; } return "none"; }
async function retry(fn, n) { for (let i = 1; ; i++) { try { return await fn(i); } catch (e) { if (i >= n) throw e; await sleep(1); } } }
class Svc { #log = []; async run(x) { this.#log.push(x); await null; return this.#log.length; } static async make() { const s = new Svc(); await s.run(1); return s; } }
(async () => { console.log(await first(2)); console.log(await first(9)); for await (const x of all()) console.log(x); for await (const x of [sleep(1, "p"), "q"]) console.log(x);
console.log(await retry(async i => { if (i < 3) throw new Error("no" + i); return i; }, 4)); await retry(() => Promise.reject(new Error("never")), 2).catch(e => console.log(e.message)); const s = await Svc.make(); console.log(await s.run(2));
const { a, b: [c] } = await sleep(1, { a: 1, b: [2] }); console.log(a, c, (await Promise.allSettled([sleep(1), Promise.reject(3)])).map(x => x.status)); })();
