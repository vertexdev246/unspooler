'use strict';
const PREC = { ',': 1, '=': 2, '?:': 3, '??': 4, '||': 4, '&&': 5, '|': 6, '^': 7, '&': 8, '==': 9, '!=': 9, '===': 9, '!==': 9,
  '<': 10, '>': 10, '<=': 10, '>=': 10, 'instanceof': 10, 'in': 10, '<<': 11, '>>': 11, '>>>': 11, '+': 12, '-': 12, '*': 13, '/': 13, '%': 13, '**': 14 };
const ID = /^[A-Za-z_$][\w$]*$/;
const RESERVED = new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static await'.split(' '));

const E = {
  lit: (v) => ({ k: 'lit', v }),
  id: (name) => ({ k: 'id', name }),
  undef: () => ({ k: 'undef' }),
  hole: () => ({ k: 'hole' }),
  member: (obj, prop) => ({ k: 'member', obj, prop }),
  index: (obj, key) => ({ k: 'index', obj, key }),
  call: (fn, args, recv) => ({ k: 'call', fn, args, recv }),
  new_: (fn, args) => ({ k: 'new', fn, args }),
  bin: (op, l, r) => ({ k: 'bin', op, l, r }),
  logic: (op, l, r) => ({ k: 'logic', op, l, r }),
  un: (op, e) => ({ k: 'un', op, e }),
  cond: (c, a, b) => ({ k: 'cond', c, a, b }),
  assign: (target, value, op) => ({ k: 'assign', target, value, op: op || '=' }),
  obj: (props) => ({ k: 'obj', props }),
  arr: (elems) => ({ k: 'arr', elems }),
  fn: (info) => ({ k: 'fn', info }),
  tostr: (e) => ({ k: 'tostr', e }),
  spread: (e) => ({ k: 'spread', e }),
  raw: (text) => ({ k: 'raw', text }),
  regexp: (pattern, flags) => ({ k: 'regexp', pattern, flags }),
  await_: (e) => ({ k: 'await', e }),
  yield_: (e, delegate) => ({ k: 'yield', e, delegate }),
  /** obj.key, or obj[Symbol.x] when the key is an expression */
  prop: (obj, key) => (typeof key === 'string' ? E.member(obj, key) : E.index(obj, key)),
  /** obj[key], or obj.#name for a private name */
  at: (obj, key) => (key.k === 'id' && key.name[0] === '#' ? E.member(obj, key.name) : E.index(obj, key)),
  /** the next free index of an array literal that contains a spread */
  arrayEnd: () => ({ k: 'raw', text: '/*array end*/', arrayEnd: true }),
};

const q = (s) => JSON.stringify(String(s)).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const propKey = (k) => (typeof k === 'string' && ID.test(k) ? k : (typeof k === 'number' ? String(k) : q(k)));

const NAME = /^#?[A-Za-z_$][\w$]*$/;
const plist = (info, ind = '') => info.params.map((p, i) => (info.defs?.[i] ? p + ' = ' + paren(info.defs[i], 2) : p)).join(', ');
const patStr = (s, ind) => {
  const parts = s.destruct.map((n, i) => (n === null ? '' : (s.pat.rest === i ? '...' : '') + n + (s.pat.defs[i] ? ' = ' + paren(s.pat.defs[i], 2) : '')));
  return '[' + parts.join(', ') + (parts.length && parts[parts.length - 1] === '' ? ',' : '') + ']';
};

function prec(e) {
  switch (e.k) {
    case 'bin': case 'logic': return PREC[e.op] || 10;
    case 'cond': return 3;
    case 'assign': return 2;
    case 'un': case 'await': case 'yield': return 15;
    case 'fn': return e.info && e.info.arrow ? 2 : 20;
    case 'new': return e.args ? 19 : 18;
    case 'tostr': return 20;
    default: return 20;
  }
}
const paren = (e, min, ind) => (prec(e) < min ? '(' + expr(e, ind) + ')' : expr(e, ind));

function expr(e, ind = '') {
  switch (e.k) {
    case 'lit': {
      const v = e.v;
      if (typeof v === 'string') return q(v);
      if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
      return String(v);
    }
    case 'id': return e.name;
    case 'undef': return 'undefined';
    case 'hole': return '/*hole*/undefined';
    case 'raw': return e.text;
    case 'regexp': return '/' + e.pattern + '/' + e.flags;
    case 'tagged': return callee(e, ind) + '`' + e.raw.map((r, i) => r + (i < e.args.length ? '${' + expr(e.args[i], ind) + '}' : '')).join('') + '`';
    case 'member': return paren(e.obj, 19, ind) + (e.opt ? '?.' : (NAME.test(e.prop) ? '.' : '')) + (NAME.test(e.prop) ? e.prop : '[' + q(e.prop) + ']');
    case 'index': return paren(e.obj, 19, ind) + (e.opt ? '?.' : '') + '[' + expr(e.key, ind) + ']';
    case 'call':
      if (e.recv) return callee(e, ind) + (e.opt ? '?' : '') + '.call(' + [e.recv, ...e.args].map(a => expr(a, ind)).join(', ') + ')';
      return callee(e, ind) + (e.opt ? '?.' : '') + '(' + e.args.map(a => expr(a, ind)).join(', ') + ')';
    case 'new': return 'new ' + (callsInside(e.fn) ? '(' + expr(e.fn, ind) + ')' : paren(e.fn, 19, ind)) + '(' + e.args.map(a => expr(a, ind)).join(', ') + ')';
    case 'bin': case 'logic': {
      if (e.step) return '(n => ' + e.op + e.op + 'n)(' + expr(e.l, ind) + ')'; // ++ on a value that may be a string or bigint
      if (e.op === '??' || e.op === '&&' || e.op === '||') {
        const mixed = (x) => x.k === 'logic' && (x.op === '??') !== (e.op === '??');
        if (mixed(e.l) || mixed(e.r)) return [e.l, e.r].map(x => (mixed(x) || prec(x) <= PREC[e.op] && !(x === e.l && x.op === e.op) ? '(' + expr(x, ind) + ')' : expr(x, ind))).join(' ' + e.op + ' ');
      }
      const p = PREC[e.op] || 10;
      const left = e.op === '**' ? (e.l.k === 'un' || e.l.k === 'await' || (e.l.k === 'lit' && (e.l.v < 0 || Object.is(e.l.v, -0))) ? '(' + expr(e.l, ind) + ')' : paren(e.l, p + 1, ind)) : paren(e.l, p, ind);
      const assoc = (e.op === '&&' || e.op === '||') && e.r.k === 'logic' && e.r.op === e.op;
      const right = e.op === '**' || assoc ? paren(e.r, p, ind) : paren(e.r, p + 1, ind);
      return left + ' ' + e.op + ' ' + right;
    }
    case 'tonum': return '(n => n++)(' + expr(e.e, ind) + ')'; // ToNumeric keeps bigints, unlike unary +
    case 'un': return e.post ? paren(e.e, 16, ind) + e.op : (e.op.length > 1 && /[a-z]/.test(e.op) ? e.op + ' ' : e.op) + paren(e.e, 15, ind);
    case 'cond': return paren(e.c, 4, ind) + ' ? ' + paren(e.a, 2, ind) + ' : ' + paren(e.b, 2, ind);
    case 'assign': return expr(e.target, ind) + ' ' + e.op + ' ' + paren(e.value, 2, ind);
    case 'await': return 'await ' + paren(e.e, 15, ind);
    case 'yield': return 'yield' + (e.delegate ? '*' : '') + (e.e ? ' ' + paren(e.e, 2, ind) : '');
    case 'seq': return e.elems.map(x => paren(x, 2, ind)).join(', ');
    case 'spread': return '...' + paren(e.e, 2, ind);
    case 'tostr': return 'String(' + expr(e.e, ind) + ')';
    case 'tmpl': return '`' + e.parts.map(p => (typeof p === 'string' ? p.replace(/[`\\]|\$\{/g, '\\$&').replace(/\r/g, '\\r').replace(/\n/g, '\\n') : '${' + expr(p, ind) + '}')).join('') + '`';
    case 'arr': return '[' + e.elems.map(x => (x ? expr(x, ind) : '')).join(', ') + (e.elems.length && !e.elems[e.elems.length - 1] ? ',' : '') + ']';
    case 'obj': {
      if (!e.props.length) return '{}';
      const i2 = ind + '  ';
      return '{\n' + e.props.map(p => i2 + prop(p, i2)).join(',\n') + '\n' + ind + '}';
    }
    case 'fn': return fnExpr(e.info, ind);
    default: return '/*?' + e.k + '*/';
  }
}
/** `new a.b()()` would construct a.b, so a constructor that comes from a call needs parentheses. */
const callsInside = (e) => e.k === 'call' || e.k === 'tagged' || ((e.k === 'member' || e.k === 'index') && callsInside(e.obj));
function callee(e, ind) {
  const f = e.fn;
  if (f.k === 'member' || f.k === 'index') {
    if (e.bare && !e.recv && !(f.obj.k === 'id' && f.obj.name === 'super')) return '(0, ' + expr(f, ind) + ')'; // called without a receiver
    return expr(f, ind);
  }
  if (f.k === 'fn') return '(' + expr(f, ind) + ')';
  return paren(f, 19, ind);
}
function prop(p, ind) {
  if (p.kind === 'spread') return '...' + expr(p.value, ind);
  if (!p.value) return (p.computed ? '[' + expr(p.key, ind) + ']' : propKey(p.key)) + ': undefined /* unresolved */';
  const k = p.computed ? '[' + expr(p.key, ind) + ']' : propKey(p.key);
  if (p.kind === 'get' || p.kind === 'set') return p.kind + ' ' + k + fnTail(p.value.info, ind);
  if (p.value.k === 'fn' && p.value.info.method) return (p.value.info.async ? 'async ' : '') + (p.value.info.generator ? '*' : '') + k + fnTail(p.value.info, ind);
  if (p.value.k === 'id' && !p.computed && p.key === p.value.name) return k;
  return k + ': ' + paren(p.value, 2, ind);
}
function fnTail(info, ind) {
  const params = plist(info, ind);
  return '(' + params + ') ' + fnBlock(info, ind);
}
function fnExpr(info, ind) {
  const pre = info.async ? 'async ' : '';
  if (info.arrow) {
    const ps = info.params.length === 1 && ID.test(info.params[0]) && !info.defs?.[0] ? info.params[0] : '(' + plist(info, ind) + ')';
    const b = info.body;
    if (!info.directive && b.length === 1 && b[0].t === 'return' && b[0].e && b[0].e.k !== 'obj') { const v = paren(b[0].e, 3, ind); return pre + ps + ' => ' + (v[0] === '{' ? '(' + v + ')' : v); }
    return pre + ps + ' => ' + fnBlock(info, ind);
  }
  if (info.isClass) return classExpr(info, ind);
  const tail = '(' + plist(info, ind) + ') ' + fnBlock(info, ind);
  // a name the body mentions but does not bind belongs to an outer variable; do not shadow it
  const named = info.name && ID.test(info.name) && (info.selfName || !new RegExp('(?<![\\w$])' + info.name.replace(/\$/g, '\\$') + '(?![\\w$])').test(tail));
  return pre + 'function' + (info.generator ? '*' : '') + (named ? ' ' + info.name : '') + tail;
}
/** The initialiser function V8 makes out of a class's fields and static blocks, as class members again. */
function fieldLines(init, isStatic, ind, names) {
  const lines = [], pre = ind + (isStatic ? 'static ' : '');
  let pending = [];
  const flushBlock = () => { if (pending.length) lines.push(pre + block(pending, ind)); pending = []; };
  for (const s of init.body) {
    if (s.t !== 'field') { pending.push(s); continue; }
    const computed = s.key.computedField ? names?.find(m => m.field === s.key.name)?.key ?? s.key : s.key;
    const key = typeof s.key !== 'string' ? '[' + expr(computed, ind) + ']' : s.key[0] === '#' ? s.key : propKey(s.key);
    let value = paren(s.e, 2, ind);
    if (isStatic) flushBlock();
    else if (pending.length) { value = '(() => ' + block([...pending, { t: 'return', e: s.e }], ind) + ')()'; pending = []; }
    lines.push(pre + key + (s.e.k === 'undef' ? '' : ' = ' + value) + ';');
  }
  if (isStatic) flushBlock();
  return lines;
}
function classExpr(info, ind) {
  const i2 = ind + '  ';
  const ext = info.superClass ? ' extends ' + expr(info.superClass, ind) : '';
  const lines = [];
  if (!/^Default/.test(info.kind) && (info.body.length || info.params.length)) {
    lines.push(i2 + 'constructor(' + plist(info, ind) + ') ' + block(info.body, i2));
  }
  if (info.fieldsInit) lines.push(...fieldLines(info.fieldsInit, false, i2, info.methods));
  for (const m of info.methods || []) {
    if (!m.fn) continue; // a computed field name, printed with its field
    const fn = m.fn.info;
    const st = m.static ? 'static ' : '';
    const as = fn.async ? 'async ' : '';
    const gn = fn.generator ? '*' : '';
    const gs = fn.kind && /Getter/.test(fn.kind) ? 'get ' : fn.kind && /Setter/.test(fn.kind) ? 'set ' : '';
    const k = m.computed ? '[' + expr(m.key, i2) + ']' : (m.key[0] === '#' ? m.key : propKey(m.key));
    lines.push(i2 + st + gs + as + gn + k + '(' + plist(fn, i2) + ') ' + block(fn.body, i2));
  }
  if (info.staticInit) lines.push(...fieldLines(info.staticInit, true, i2, info.methods));
  return 'class' + (info.name ? ' ' + info.name : '') + ext + ' {\n' + lines.join('\n') + '\n' + ind + '}';
}

function fnBlock(info, ind) {
  const b = block(info.body, ind);
  if (!info.directive) return b;
  return '{\n' + ind + '  "use strict";\n' + (b === '{}' ? ind + '}' : b.slice(2));
}
function block(stmts, ind = '') {
  if (!stmts.length) return '{}';
  const i2 = ind + '  ';
  return '{\n' + stmts.map(s => stmt(s, i2)).filter(x => x !== null).join('\n') + '\n' + ind + '}';
}
function stmt(s, ind) {
  const e = (x) => expr(x, ind);
  switch (s.t) {
    case 'expr': { const v = e(s.e); return ind + (/^(\{|(async )?function\b|class\b|let\s*\[)/.test(v) ? '(' + v + ')' : v) + ';'; }
    case 'var':
      if (s.e && s.e.k === 'fn' && s.e.info.isClass && (!s.e.info.name || s.e.info.name === s.name) && ID.test(s.name)) {
        s.e.info.name = s.name;
        return ind + classExpr(s.e.info, ind);
      }
      return ind + s.kind + ' ' + (s.pat ? patStr(s, ind) : s.name) + (s.e ? ' = ' + paren(s.e, 2, ind) : '') + ';';
    case 'decl': return ind + s.kind + ' ' + s.names.join(', ') + ';';
    case 'fndecl': return ind + (s.info.async ? 'async ' : '') + 'function' + (s.info.generator ? '*' : '') + ' ' + s.info.name + '(' + plist(s.info, ind) + ') ' + fnBlock(s.info, ind);
    case 'return': return ind + (s.e ? 'return ' + e(s.e) : 'return') + ';';
    case 'throw': return ind + 'throw ' + e(s.e) + ';';
    case 'break': return ind + (s.label ? 'break ' + s.label : 'break') + ';';
    case 'continue': return ind + (s.label ? 'continue ' + s.label : 'continue') + ';';
    case 'if': {
      let out = ind + 'if (' + e(s.c) + ') ' + block(s.a, ind);
      if (s.b && s.b.length) {
        if (s.b.length === 1 && s.b[0].t === 'if') out += ' else ' + stmt(s.b[0], ind).trimStart();
        else out += ' else ' + block(s.b, ind);
      }
      return out;
    }
    case 'while': return ind + (s.label ? s.label + ': ' : '') + 'while (' + e(s.c) + ') ' + block(s.body, ind);
    case 'dowhile': return ind + (s.label ? s.label + ': ' : '') + 'do ' + block(s.body, ind) + ' while (' + e(s.c) + ');';
    case 'for': return ind + (s.label ? s.label + ': ' : '') + 'for (' + (s.init ? 'let ' + s.init.name + ' = ' + paren(s.init.e, 2, ind) : '') + '; ' + (s.c ? e(s.c) : '') + '; ' + (s.update ? e(s.update) : '') + ') ' + block(s.body, ind);
    case 'forin': return ind + (s.label ? s.label + ': ' : '') + 'for ' + (s.isAwait ? 'await ' : '') + '(' + s.decl + ' ' + (s.pat ? patStr(s, ind) : s.name) + ' ' + (s.of ? 'of' : 'in') + ' ' + e(s.e) + ') ' + block(s.body, ind);
    case 'try': {
      let o = ind + 'try ' + block(s.body, ind);
      if (s.catchBody) o += ' catch' + (s.param ? ' (' + s.param + ')' : '') + ' ' + block(s.catchBody, ind);
      if (s.finallyBody) o += ' finally ' + block(s.finallyBody, ind);
      return o;
    }
    case 'switch': {
      const i2 = ind + '  ';
      return ind + (s.label ? s.label + ': ' : '') + 'switch (' + e(s.d) + ') {\n' + s.cases.map(c => i2 + (c.test ? 'case ' + e(c.test) : 'default') + ':' + (c.body.some(b => b.t === 'decl' || b.t === 'var' || b.t === 'fndecl') ? ' ' + block(c.body, i2) : '\n' + c.body.map(b => stmt(b, i2 + '  ')).join('\n'))).join('\n') + '\n' + ind + '}';
    }
    case 'comment': return ind + '/* ' + s.text + ' */';
    case 'label': return ind + s.name + ':';
    case 'goto': return ind + '/* goto ' + s.name + ' */';
    case 'empty': return null;
    default: return ind + '/* ?stmt ' + s.t + ' */';
  }
}
module.exports = { E, expr, stmt, block, prec, ID, PREC, q };
