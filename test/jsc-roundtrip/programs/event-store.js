class Emitter{#h=new Map();on(e,f){(this.#h.get(e)??this.#h.set(e,new Set()).get(e)).add(f);return()=>this.#h.get(e)?.delete(f);}
emit(e,...a){let n=0;for(const f of this.#h.get(e)??[]){f.apply(this,a);n++;}return n;}
once(e,f){const off=this.on(e,(...a)=>{off();f(...a);});return off;}static has(o){return #h in o;}}
class Store extends Emitter{#state;constructor(init,reducers){super();this.#state=Object.freeze({...init});this.dispatch=(type,p)=>{const next=reducers[type]?.(this.#state,p);if(next===undefined||next===this.#state)return false;const prev=this.#state;this.#state=Object.freeze({...prev,...next});this.emit("change",this.#state,prev);return true;};}get state(){return this.#state;}}
const s=new Store({n:0,log:[]},{inc:({n},by=1)=>({n:n+by}),note:(st,t)=>({log:[...st.log,t]}),noop:st=>st});
const off=s.on("change",(a,b)=>console.log(a.n-b.n,a.log.length));s.once("change",function(){console.log("once",arguments.length);});
console.log(s.dispatch("inc"),s.dispatch("inc",5),s.dispatch("note","hi"),s.dispatch("noop"),s.dispatch("zzz"));off();s.dispatch("inc",-2);console.log(s.state,Emitter.has(s),Emitter.has({}));
try{"use strict";s.state.n=9;}catch(e){console.log(e.name);}console.log(s.state.n);
