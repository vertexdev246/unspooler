class P { #n = 1; pub = this.#n + 1; static count = 5; static #s = 6; static { P.extra = P.#s + 1; } #priv() { return this.#n * 10; } get n() { return this.#n; } bump() { this.#n++; return this.#priv(); } static has(o) { return #n in o; } fn = () => this.pub; }
const p = new P(); const { fn } = p; console.log(p.pub, P.count, P.extra, p.bump(), p.n, P.has(p), P.has({}), fn());
