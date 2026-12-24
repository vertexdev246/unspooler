function*take(n,it){let i=0;for(const x of it){if(i++>=n)return"cut";yield x;}return"all";}function*nat(){let n=0;try{while(true){const r=yield n++;if(r)n=r;}}finally{console.log("nat closed",n);}}
console.log([...take(3,nat())]);const g=nat();g.next();console.log(g.next(10).value,g.next().value,g.return("r"));const t=take(9,[1]);t.next();console.log(t.next());
const co=f=>(...a)=>new Promise((ok,no)=>{const g=f(...a);const step=(m,v)=>{let r;try{r=g[m](v);}catch(e){return no(e);}r.done?ok(r.value):Promise.resolve(r.value).then(v=>step("next",v),e=>step("throw",e));};step("next");});
co(function*(a){let s=a;for(let i=0;i<3;i++)s+=yield Promise.resolve(i);try{yield Promise.reject("bad");}catch(e){s+=e;}return s;})(10).then(console.log);
function f(n){try{if(n===0)return"zero";if(n===1)throw"one";try{if(n===2)throw"two";}finally{if(n===2)return"override";}return"end";}catch(e){return"c:"+e;}finally{console.log("f",n);}}console.log([0,1,2,3].map(f));
function lp(){let s="";for(let i=0;i<5;i++){try{if(i===1)continue;if(i===3)break;s+=i;}finally{s+="f";}}return s;}console.log(lp());
const nest=()=>{try{try{throw new Error("a");}catch(e){throw new Error("b",{cause:e});}finally{console.log("fi");}}catch(e){return[e.message,e.cause.message];}};console.log(nest());
