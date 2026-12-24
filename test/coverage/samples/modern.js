class Stack {
  #items = [];
  static count = 0;
  constructor(...init) { this.#items.push(...init); Stack.count++; }
  push(x) { this.#items.push(x); return this; }
  pop() { return this.#items.pop(); }
  get size() { return this.#items.length; }
}
const s = new Stack(1, 2).push(3);
const { size } = s;
console.log(`size=${size} top=${s.pop()} count=${Stack.count}`);
function* fib() { let [a, b] = [0, 1]; for (;;) { yield a; [a, b] = [b, a + b]; } }
const first = [];
for (const v of fib()) { if (first.length >= 10) break; first.push(v); }
console.log(first.join(","));
const re = /(\d{4})-(\d{2})/;
console.log("2024-03".replace(re, "$2/$1"), "héllo wörld ✓".toUpperCase());
const sq = async (x) => x * x;
(async () => {
  const all = await Promise.all([1, 2, 3].map(sq));
  console.log("async", all.reduce((a, b) => a + b, 0), all?.[0] ?? "none");
})();
