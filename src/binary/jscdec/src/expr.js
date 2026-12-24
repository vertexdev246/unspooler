'use strict';
// Expression nodes are text templates with child slots, listed in evaluation order.
// e: what the node itself does when evaluated - 0 nothing (literal, local register),
// 1 reads state a call could change, 2 may run code or throw.

const ID = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set(('arguments await break case catch class const continue debugger default delete do else enum eval export extends false ' +
  'finally for function if implements import in instanceof interface let new null package private protected public return static super ' +
  'switch this throw true try typeof var void while with yield undefined NaN Infinity async').split(' '));

/** node(effect, precedence, parts, kids, mins): parts.length === kids.length + 1 */
const node = (e, p, parts, kids = [], mins = []) => ({ e, p, parts, kids, mins });

/** X(effect, prec, ...minPrec)`a ${node} b` */
const X = (e, p, ...mins) => (strings, ...values) => {
  const parts = [strings[0]], kids = [], km = [];
  let slot = 0;
  values.forEach((v, i) => {
    if (typeof v === 'string' || typeof v === 'number') parts[parts.length - 1] += v + strings[i + 1];
    else { kids.push(v); km.push(mins[slot++] ?? 2); parts.push(strings[i + 1]); }
  });
  return node(e, p, parts, kids, km);
};

const atom = (text, e = 0, p = 20) => node(e, p, [text]);
const quote = (s) => JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const lit = (v) => {
  let text = typeof v === 'string' ? quote(v) : Object.is(v, -0) ? '-0' : String(v);
  const n = atom(text, 0, typeof v === 'number' ? (v < 0 || Object.is(v, -0) ? 15 : 18) : 20);
  n.lit = v;
  return n;
};
const reg = (name) => { const n = atom(name); n.reg = name; return n; };

function print(n) {
  if (n.print) return n.print(n);
  let out = n.parts[0];
  for (let i = 0; i < n.kids.length; i++) out += wrap(n.kids[i], n.mins[i] ?? 2) + n.parts[i + 1];
  return out;
}
function wrap(n, min) {
  const s = print(n);
  return n.p < min ? '(' + s + ')' : s;
}
/** Value in a position where JavaScript would name an anonymous function after the target. */
const value = (n, targetName) => {
  if (n.fnName === undefined) return wrap(n, 2);
  if (n.fnName === targetName && targetName !== '') return n.bare ?? wrap(n, 2);
  if (n.fnName === '') return '(0, ' + wrap(n, 2) + ')';
  if (n.print) return wrap(n, 2);
  return `({ ${propName(n.fnName)}: ${wrap(n, 2)} })[${quote(n.fnName)}]`;
};
const propName = (k) => (k !== '__proto__' && ID.test(k) ? k : k === '__proto__' ? '["__proto__"]' : quote(k));

const member = (obj, key) => {
  const n = typeof key === 'string' && ID.test(key) ? X(2, 19, 19)`${obj}.${key}`
    : typeof key === 'string' ? X(2, 19, 19)`${obj}[${quote(key)}]` : X(2, 19, 19, 1)`${obj}[${key}]`;
  n.member = true;
  return n;
};

const list = (kids) => {
  const parts = [''];
  kids.forEach((_, i) => { parts[i] += i ? ', ' : ''; parts.push(''); });
  return { parts, kids };
};
/** head(args...) where head is a node and spreadLast marks a trailing ...spread */
const apply = (e, p, head, headMin, open, args, spreadLast, close = ')') => {
  const parts = ['', open], kids = [head], mins = [headMin];
  args.forEach((a, i) => {
    parts[parts.length - 1] += (i ? ', ' : '') + (spreadLast && i === args.length - 1 ? '...' : '');
    kids.push(a); mins.push(2); parts.push('');
  });
  parts[parts.length - 1] += close;
  return node(e, p, parts, kids, mins);
};

module.exports = { ID, RESERVED, node, X, atom, lit, reg, quote, print, wrap, value, propName, member, list, apply };
