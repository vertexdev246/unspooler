import test from "node:test";
import assert from "node:assert/strict";
import { parse, generate } from "../../src/unspool/ast.mjs";
import { dropBoxes } from "../../src/pe/boxes.mjs";
import { measureStacks } from "../../src/pe/depth.mjs";
import { dropTwins, dropWatchdogs } from "../../src/pe/watch.mjs";

const apply = (pass, code) => { const ast = parse(code); const n = pass(ast); return { n, code: generate(ast) }; };

const BOXES = (open) => `const list = [];
const hide = (x) => { if (x && typeof x === "object") { const at = list.length; list[at] = x; return { tag: 7, at: at + 9 }; } return x; };
const open = (x) => { ${open} return x; };
const kept = hide(value); use(open(kept));`;

test("a table of objects goes if getting them back undoes hiding them", () => {
  const { n, code } = apply(dropBoxes, BOXES('if (x && typeof x === "object" && x.tag === 7) return list[x.at - 9];'));
  assert.equal(n, 1);
  assert.match(code, /kept = value;\s*use\(kept\)/);
});

test("a table that gives back something else stays", () => {
  assert.equal(apply(dropBoxes, BOXES('if (x && typeof x === "object" && x.tag === 7) return list[x.at - 8];')).n, 0);
});

const TWINS = (seed) => `let a = 5, b = ${seed};
const one = () => a = Math.imul(a ^ 3, 77) + 1 >>> 0;
const two = () => { b ^= 3; b = Math.imul(b, 77) + 1 >>> 0; return b; };
if (!(one() === two())) stop(); go();`;

test("two generators that agree are not a question", () => {
  assert.match(apply(dropTwins, TWINS(5)).code, /if \(!true\)/);
  assert.equal(apply(dropTwins, TWINS(6)).n, 0);
  assert.equal(apply(dropTwins, TWINS(5) + " show(one());").n, 0);
});

test("a check every so many steps goes, a countdown that is used stays", () => {
  const loop = (after) => `let left = 32, last = now(); while (next()) { if (--left <= 0) { left = 32; const t = now(); if (t - last > 3000) throw Error(); last = t; } step(); } ${after}`;
  assert.doesNotMatch(apply(dropWatchdogs, loop("")).code, /3000/);
  assert.equal(apply(dropWatchdogs, loop("show(left);")).n, 0);
});

test("a stack with a pointer is as long as the pointer says", () => {
  const run = (code) => new Function(code + "; return out;")();
  const program = `let stack = [], top = 0, x; const out = []; stack[top++] = 1; stack[top++] = 2; const mark = top; stack[top++] = 3; x = stack[--top]; out.push(x, stack[top - 1]); top = mark; top--; out.push(stack[top - 1], top)`;
  const { n, code } = apply(measureStacks, program);
  assert.equal(n, 1);
  assert.doesNotMatch(code, /top(\+\+|--)/);
  assert.deepEqual(run(code), run(program));
  // somebody looks above the top
  assert.equal(apply(measureStacks, program + "; out.push(stack[2])").n, 0);
});
