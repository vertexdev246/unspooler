function* walk(t,d=0){if(!t)return 0;const l=yield*walk(t.l,d+1);yield[d,t.v];const r=yield*walk(t.r,d+1);return l+r+1;}
const ins=(t,v)=>t?v<t.v?{...t,l:ins(t.l,v)}:{...t,r:ins(t.r,v)}:{v};const t=[5,2,8,1,9,3].reduce(ins,null);
const it=walk(t);let s,c=[];while(!(s=it.next()).done)c.push(s.value.join(":"));console.log(c.join(),s.value);
function* two(){try{const x=yield 1;console.log("got",x);yield x*2;}catch(e){console.log("caught",e);yield"rec";}finally{console.log("fin");}}
let q=two();q.next();console.log(q.next(4),q.throw("boom"),q.next());q=two();q.next();console.log(q.return(7),q.next());
const zip=(...xs)=>{const its=xs.map(x=>x[Symbol.iterator]());return{*[Symbol.iterator](){for(;;){const r=its.map(i=>i.next());if(r.some(x=>x.done))return;yield r.map(({value})=>value);}}};};
for(const[a,b,z="d"]of zip([1,2,3],"ab"))console.log(a,b,z);
const {a:{b:[,sec]=[]}={},...rest}={a:{b:[1,2]},p:1,q:2};console.log(sec,rest);
