var out=[];for(var i=0,j=10;i<j;i+=3,j--){if(i%2)continue;out.push([i,j]);}console.log(out,i,j);
function clamp(x,lo,hi){return x<lo?lo:x>hi?hi:x;}console.log([-5,5,50].map(x=>clamp(x,0,10)));
let n=27,steps=0;do{n=n%2?3*n+1:n/2;if(++steps>1000)break;}while(n!==1);console.log(steps);
const lev=(a,b)=>{const d=[...Array(b.length+1).keys()];for(let i=1;i<=a.length;i++){let p=d[0];d[0]=i;for(let j=1;j<=b.length;j++){const t=d[j];d[j]=Math.min(d[j]+1,d[j-1]+1,p+(a[i-1]!==b[j-1]));p=t;}}return d.at(-1);};console.log(lev("kitten","sitting"),lev("","abc"));
const g={a:["b","c"],b:["d"],c:["d"],d:[]};const topo=()=>{const seen=new Set,r=[];(function v(k){if(seen.has(k))return;seen.add(k);g[k].forEach(v);r.unshift(k);})("a");return r;};console.log(topo().join(">"));
for(const k in {x:1,y:{z:2}}){if(k==="x")continue;console.log(k);}
let u=0;a:for(;;){for(;;){u++;if(u<4)continue a;if(u>6)break a;}}console.log(u,(u&=5,u|=8,u^=1,u<<=2,u>>>=1,u),void 0,typeof zzz);
