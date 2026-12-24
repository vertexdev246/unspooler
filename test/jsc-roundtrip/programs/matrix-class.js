class Matrix{constructor(r,c,f=()=>0){this.r=r;this.c=c;this.d=Array.from({length:r},(_,i)=>Array.from({length:c},(_,j)=>f(i,j)));}
static identity(n){return new Matrix(n,n,(i,j)=>+(i===j));}
mul(o){if(this.c!==o.r)throw new RangeError(`shape ${this.c} vs ${o.r}`);const out=new Matrix(this.r,o.c);for(let i=0;i<this.r;i++)for(let j=0;j<o.c;j++){let s=0;for(let k=0;k<this.c;k++)s+=this.d[i][k]*o.d[k][j];out.d[i][j]=s;}return out;}
pow(n){let b=this,r=Matrix.identity(this.r);while(n){if(n&1)r=r.mul(b);b=b.mul(b);n>>=1;}return r;}
*[Symbol.iterator](){for(const row of this.d)yield*row;}
toString(){return this.d.map(r=>r.join(" ")).join("\n");}}
const f=new Matrix(2,2,(i,j)=>i&j?0:1);console.log(String(f.pow(10)));console.log([...f.pow(3)]);
try{f.mul(new Matrix(3,1));}catch({name,message}){console.log(name,message);}
