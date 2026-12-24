class Q { #n = 2; get #twice() { return this.#n * 2; } set #twice(v) { this.#n = v; } static #make() { return new Q(); } static go() { const q = Q.#make(); q.#twice = 21; return q.#twice; } }
console.log(Q.go());
