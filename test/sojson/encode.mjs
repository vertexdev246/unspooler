/**
 * Builds small V4–V7 programs from source we wrote ourselves, following the
 * shape of the real encoder's output. Unlike the public samples these are safe to
 * run, so the tests can compare behaviour before and after.
 */
const STD = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const SWAPPED = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/";
const KEY = "k#Y1";

function rc4(text, key) {
  const s = [...Array(256).keys()];
  let j = 0;
  for (let i = 0; i < 256; i++) { j = (j + s[i] + key.charCodeAt(i % key.length)) % 256; [s[i], s[j]] = [s[j], s[i]]; }
  let i = 0, out = "";
  j = 0;
  for (const ch of text) {
    i = (i + 1) % 256;
    j = (j + s[i]) % 256;
    [s[i], s[j]] = [s[j], s[i]];
    out += String.fromCharCode(ch.charCodeAt(0) ^ s[(s[i] + s[j]) % 256]);
  }
  return out;
}
const encrypt = (text) => Buffer.from(rc4(text, KEY), "utf8").toString("base64");
const swap = (b64) => b64.replace(/=+$/, "").replace(/./g, (c) => SWAPPED[STD.indexOf(c)]);
const rotateRight = (a, n) => { const k = n % a.length; return [...a.slice(a.length - k), ...a.slice(0, a.length - k)]; };

export function encodeV4(source, marker = "jsjiami.com.v4") {
  const codes = [...source].map((c, i) => c.charCodeAt(0) + (i < source.length - 1 ? "aQz"[i % 3] : "")).join("");
  return `['${marker}']["filter"]["constructor"](((['${marker}']+[])["constructor"]['fromCharCode']['apply'](null,"${codes}"['split'](/[a-zA-Z]{1,}/))))('${marker}');`;
}

const RC4_BODY = (atob) => `var s=[],j=0x0,x,o='',t='';d=${atob}(d);for(var a=0x0,n=d['length'];a<n;a++){t+='%'+('00'+d['charCodeAt'](a)['toString'](0x10))['slice'](-0x2);}d=decodeURIComponent(t);for(var i=0x0;i<0x100;i++){s[i]=i;}for(i=0x0;i<0x100;i++){j=(j+s[i]+k['charCodeAt'](i%k['length']))%0x100;x=s[i];s[i]=s[j];s[j]=x;}i=0x0;j=0x0;for(var y=0x0;y<d['length'];y++){i=(i+0x1)%0x100;j=(j+s[i])%0x100;x=s[i];s[i]=s[j];s[j]=x;o+=String['fromCharCode'](d['charCodeAt'](y)^s[(s[i]+s[j])%0x100]);}return o;`;
const ATOB = (alphabet) => `function(q){var c='${alphabet}=';var r='';for(var b=0x0,u,v,w=0x0;v=q['charAt'](w++);~v&&(u=b%0x4?u*0x40+v:v,b++%0x4)?r+=String['fromCharCode'](0xff&u>>(-0x2*b&0x6)):0x0){v=c['indexOf'](v);}return r;}`;
const decoderV56 = (index) => `function _0xdec(_0xi,_0xk){_0xi=${index};var _0xv=_0xarr[_0xi];if(_0xdec['ready']===undefined){var _0xatob=${ATOB(STD).replace("function(q){","function(q){q=q['replace'](/=+$/,'');")};_0xdec['rc4']=function(d,k){${RC4_BODY("_0xatob")}};_0xdec['data']={};_0xdec['ready']=!![];}var _0xc=_0xdec['data'][_0xi];if(_0xc===undefined){_0xv=_0xdec['rc4'](_0xv,_0xk);_0xdec['data'][_0xi]=_0xv;}else{_0xv=_0xc;}return _0xv;};`;

/** body: (S) => source, where S(text) returns the call that decodes to text */
function collect(body, call) {
  const strings = [];
  const code = body((text) => { if (!strings.includes(text)) strings.push(text); return call(strings.indexOf(text)); });
  return { strings, code };
}

export function encodeV5(body, { rotate = 0x1f } = {}) {
  const { strings, code } = collect(body, (i) => `_0xdec('0x${i.toString(16)}','${KEY}')`);
  const arr = rotateRight(strings.map((s) => encrypt(s).replace(/=+$/, "")), rotate);
  return `;var encode_version='jsjiami.com.v5',qwert='__0xarr',_0xarr=${JSON.stringify(arr)};(function(_0xa,_0xn){var _0xr=function(_0xc){while(--_0xc){_0xa['push'](_0xa['shift']());}};_0xr(++_0xn);}(_0xarr,0x${rotate.toString(16)}));var _0xdec=${decoderV56("_0xi-0x0")}${code}` +
    `(function(_0xw,_0xb,_0xl){_0xl='al';try{_0xl+='ert';_0xb=encode_version;if(!(typeof _0xb!=='undefined'&&_0xb==='jsjiami.com.v5')){_0xw[_0xl]('删除'+'版本号');}}catch(_0xe){_0xw[_0xl]('删除版本号');}}(window));;encode_version='jsjiami.com.v5';`;
}

export function encodeV6(body, { rotate = 0x25, junk = "jHsWjiMami.SQcom.Wv6D==" } = {}) {
  const { strings, code } = collect(body, (i) => `_0xdec('${i % 2 ? "\u202e" : "\u202b"}${i.toString(16)}','${KEY}')`);
  const arr = [...rotateRight(strings.map(encrypt), rotate), junk];
  return `var _0xod0='jsjiami.com.v6',_0xod0_=['\u202e_0xod0'],_0xarr=[_0xod0,${JSON.stringify(arr).slice(1)};if(function(_0xa,_0xn,_0xm){function _0xr(_0xc,_0xb,_0xj,_0xs,_0xp){_0xb=_0xb>>0x8,_0xp='po';var _0xsh='shift',_0xpu='push';if(_0xb<_0xc){while(--_0xc){_0xs=_0xa[_0xsh]();if(_0xb===_0xc){_0xb=_0xs;_0xj=_0xa[_0xp+'p']();}else if(_0xb&&_0xj['replace'](/[HWMSQD=]/g,'')===_0xb){_0xa[_0xpu](_0xs);}}_0xa[_0xpu](_0xa[_0xsh]());}return 0xeec1b;};return _0xr(++_0xn,_0xm)>>_0xn^_0xm;}(_0xarr,0x${rotate.toString(16)},0x${(rotate << 8).toString(16)}),_0xarr){_0xod0_=_0xarr['length']^0x${rotate.toString(16)};};${decoderV56("~~'0x'['concat'](_0xi['slice'](0x1))")}${code};_0xod0='jsjiami.com.v6';`;
}

export function encodeV7(body, { rotate = 5, targetOffset = 0 } = {}) {
  const base = 0x1a0;
  const { strings, code } = collect(body, (i) => `_0xW(0x${(i + base).toString(16)},'${KEY}')`);
  const sums = ["31pad", "7tail", "1200xyz"];
  const at = sums.map((s) => strings.push(s) - 1 + base);
  const target = -31 / 1 + (7 / 2) * (1200 / 3) + targetOffset;
  const inner = rotateRight(strings.map((s) => swap(encrypt(s))), rotate);
  const [head, tail] = [inner.slice(0, 2), inner.slice(2)];
  const p = (n) => `parseInt(_0xq(0x${at[n].toString(16)},'${KEY}'))`;
  return `var version_='jsjiami.com.v7';const _0xW=_0xdec;(function(_0xa,_0xb,_0xt,_0xd,_0xj,_0xs,_0xp){return _0xa=_0xa>>0x4,_0xs='hs',_0xp='hs',function(_0xT,_0xB,_0xg,_0xe,_0xx){const _0xq=_0xdec;_0xe='tfi',_0xs=_0xe+_0xs,_0xx='up',_0xp+=_0xx,_0xs=_0xg(_0xs),_0xp=_0xg(_0xp),_0xg=0x0;const _0xarr=_0xT();while(!![]&&--_0xd+_0xB){try{_0xe=-${p(0)}/0x1+${p(1)}/0x2*(${p(2)}/0x3);}catch(_0xerr){_0xe=_0xg;}finally{_0xx=_0xarr[_0xs]();if(_0xa<=_0xd)_0xg?_0xj?_0xe=_0xx:_0xj=_0xx:_0xg=_0xx;else{if(_0xg==_0xj['replace'](/[HWMSQD=]/g,'')){if(_0xe===_0xB){_0xarr['un'+_0xs](_0xx);break;}_0xarr[_0xp](_0xx);}}}}}(_0xt,_0xb,function(_0xz){return _0xz['split']('')['reverse']()['join']('');});}(0xcb0,${target},_0xtab,0xcd),_0xtab)&&(version_=_0xtab);` +
    code +
    `function _0xdec(_0xm,_0xn){const _0xl=_0xtab();return _0xdec=function(_0xi,_0xk){_0xi=_0xi-0x${base.toString(16)};let _0xv=_0xl[_0xi];if(_0xdec['ready']===undefined){var _0xatob=${ATOB(SWAPPED)};_0xdec['rc4']=function(d,k){${RC4_BODY("_0xatob")}},_0xm=arguments,_0xdec['ready']=!![];}const _0xf=_0xl[0x0],_0xh=_0xi+_0xf,_0xc=_0xm[_0xh];return!_0xc?(_0xv=_0xdec['rc4'](_0xv,_0xk),_0xm[_0xh]=_0xv):_0xv=_0xc,_0xv;},_0xdec(_0xm,_0xn);}` +
    `function _0xtab(){const _0xo=(function(){return[version_,'jHsWjiMami.SQcom.Wv7D==',...${JSON.stringify(head)}].concat((function(){return ${JSON.stringify(tail)};}()));}());_0xtab=function(){return _0xo;};return _0xtab();};var version_='jsjiami.com.v7';`;
}

/** what the encoder does to a body: string storage, operator storage, a dead branch, a flattened block */
export const PROGRAM = (S) => `var _0xo={'aBcDe':function(_0x1,_0x2){return _0x1+_0x2;},'fGhIj':${S("Hello, ")},'kLmNo':function(_0x3,_0x4){return _0x3!==_0x4;},'pQrSt':${S("PLbQk")}};` +
  `function greet(name){if(_0xo[${S("kLmNo")}](_0xo['pQrSt'],_0xo[${S("pQrSt")}])){return ${S("never")};}else{return _0xo[${S("aBcDe")}](_0xo['fGhIj'],name);}}` +
  `function steps(out){{const _0xs=${S("2|0|1")}[${S("split")}]('|');let _0xi=0x0;while(!![]){switch(_0xs[_0xi++]){case'0':out[${S("push")}](0x2);continue;case'1':out['push'](${S("三")});continue;case'2':out['push'](greet(${S("wörld")}));continue;}break;}}return out;}` +
  `log(steps([])[${S("join")}](${S(" / ")}));`;
export const PLAIN = "log('Hello, wörld / 2 / 三');";
