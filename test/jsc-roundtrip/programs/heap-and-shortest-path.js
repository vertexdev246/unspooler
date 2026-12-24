const enc=s=>{let r="";for(let i=0;i<s.length;){let j=i;while(j<s.length&&s[j]===s[i])j++;r+=(j-i>1?j-i:"")+s[i];i=j;}return r;};const dec=s=>s.replace(/(\d+)(\D)/g,(_,n,c)=>c.repeat(n));console.log(enc("aaabccdddd"),dec(enc("aaabccdddd")));
class Heap{constructor(c=(a,b)=>a-b){this.a=[];this.c=c;}push(v){const a=this.a;let i=a.push(v)-1;while(i>0){const p=(i-1)>>1;if(this.c(a[i],a[p])>=0)break;[a[i],a[p]]=[a[p],a[i]];i=p;}return this;}
pop(){const a=this.a;if(!a.length)return;const top=a[0],l=a.pop();if(a.length){a[0]=l;let i=0;for(;;){let m=i;const L=2*i+1,R=L+1;if(L<a.length&&this.c(a[L],a[m])<0)m=L;if(R<a.length&&this.c(a[R],a[m])<0)m=R;if(m===i)break;[a[i],a[m]]=[a[m],a[i]];i=m;}}return top;}}
const h=new Heap;for(const x of[5,3,8,1,9,2])h.push(x);const r=[];let v;while((v=h.pop())!==undefined)r.push(v);console.log(r);
const dijkstra=(g,s)=>{const d={[s]:0},q=new Heap((a,b)=>a[0]-b[0]).push([0,s]);for(let e;(e=q.pop());){const[c,u]=e;if(c>d[u])continue;for(const[w,k]of Object.entries(g[u]||{})){const n=c+k;if(!(w in d)||n<d[w]){d[w]=n;q.push([n,w]);}}}return d;};console.log(dijkstra({a:{b:7,c:1},c:{b:2,d:9},b:{d:1}},"a"));
let hash=5381;for(const ch of"hello world")hash=((hash<<5)+hash+ch.charCodeAt(0))|0;console.log(hash>>>0,(hash>>>0).toString(16));
var e1=0;try{try{throw new TypeError("a");}catch(e){e1++;throw e;}finally{e1+=10;}}catch(e){console.log(e instanceof TypeError,e1);}
console.log([3,1,2].sort((a,b)=>b-a),[..."héllo€"].length,isNaN("x")||null,0||""||"z",0??1,-0===0,1/-0,.1+.2);
