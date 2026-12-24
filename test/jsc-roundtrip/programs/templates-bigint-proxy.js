const tag=(s,...v)=>s.raw.map((x,i)=>x+(v[i]??"")).join("");console.log(tag`a\n${1}b${null}c`);
const memo=f=>{const c=new Map;return n=>c.has(n)?c.get(n):(c.set(n,f(n)),c.get(n));};const fib=memo(n=>n<2n?n:fib(n-1n)+fib(n-2n));console.log(fib(90n),-5n/2n,2n**70n);
const compose=(...f)=>x=>f.reduceRight((a,g)=>g(a),x);console.log(compose(x=>x+1,x=>x*2)(5));
const o={get full(){return this.a+this.b;},set full(v){[this.a,this.b]=v.split(" ");},a:1,b:2,["k"+1]:3,async *ag(){yield 1;},__proto__:{inh:1}};o.full="x y";console.log(o.full,o.inh,Object.keys(o));
console.log(new Date(0).toISOString(),/(?<y>\d+)-(\d)/u.exec("12-3").groups.y,"aXbX".replace(/x/gi,(m,i)=>i));
class T{static #c=0;static make(){return new this(++T.#c);}constructor(i){this.i=i;}get [Symbol.toStringTag](){return"T"+this.i;}}T.make();console.log(`${T.make()}`,new.target===undefined);
var x=1;{let x=2;{const x=3;console.log(x);}console.log(x);}console.log(x,(()=>{try{return"t";}finally{x=5;}})(),x);
const p=new Proxy({},{get:(t,k,r)=>k in t?Reflect.get(t,k,r):`no ${String(k)}`,has:()=>true});p.z=1;console.log(p.z,p.w,"q"in p);
