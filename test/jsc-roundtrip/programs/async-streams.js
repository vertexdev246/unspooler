const {EventEmitter}=require("events");const {Readable}=require("stream");
async function*lines(src){let buf="";for await(const c of src){buf+=c;let k;while((k=buf.indexOf("\n"))>=0){yield buf.slice(0,k);buf=buf.slice(k+1);}}if(buf)yield buf;}
(async function main(){let n=0;for await(const l of lines(Readable.from(["ab\nc","d\n\ne","f"]))){n++;if(l==="")continue;console.log(n,l);}
const e=new EventEmitter;const got=new Promise((ok,no)=>{e.once("x",ok);e.once("error",no);});e.emit("x",42);console.log(await got);
const rs=await Promise.allSettled([1,Promise.reject(new Error("r")),(async()=>{await 0;throw 5;})()]);console.log(rs.map(({status,value,reason})=>[status,value??reason?.message??reason]));
label:for(const a of[1,2,3]){for(const b of[1,2,3]){if(await Promise.resolve(a*b===4))break label;if(b>a)continue label;console.log(a,b);}}
try{await(async()=>{try{return await Promise.reject(new Error("in"));}finally{console.log("cleanup");}})();}catch({message:m}){console.log(m);}
return"done";})().then(console.log,console.error);
