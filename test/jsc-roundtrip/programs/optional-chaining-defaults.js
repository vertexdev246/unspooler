const a={b:{c:null,d:[1,2,3],f(x){return x+this.d.length;}}};console.log(a?.b?.c?.z,a.b?.d?.[1],a.b.f?.(1),a.x?.y.z.w(),a.b["f"]?.(2),delete a?.b?.c,a);
let u=null,v=0,w="";u??=5;v||=6;w&&=7;a.b.n??=8;a.b.n+=1;a.b.d[0]**=2;a.b.d[a.b.d.length-1]<<=2;console.log(u,v,w,a.b.n,a.b.d);
const f=({x=1,y:{z=2,...r}={},...s}={},[p,,q=3,...t]=[],...rest)=>[x,z,r,s,p,q,t,rest];console.log(f(),f({x:0,y:{z:null,k:1},m:2},[1,2,undefined,4,5],6,7));
let m=1,n=2,k=3;[m,n,k]=[k,m,n];({m,n:[n]=[k],["k"+""]:k=m}={m:9});console.log(m,n,k);
const g=(a,b=()=>a,c=b())=>{a=5;return[a,b(),c];};console.log(g(1));let c=0;const h=()=>c++;const obj={[h()]:h(),[h()]:h()};console.log(obj,c);
const nested=[[1,[2,3]],[4,[5,6]]];for(const[a,[b,c]]of nested)console.log(a+b+c);console.log(((a,b)=>a??b)(undefined,"d"),(null||undefined)??"z",!!(0&&1));
const it=[10,20,30][Symbol.iterator]();const[first]=it;console.log(first,[...it]);console.log(Object.entries({a:1,b:2}).map(([k,v])=>k+v),`${`in${1+1}`}`);
