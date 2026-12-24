const sleep=(ms,v)=>new Promise(r=>setTimeout(r,ms,v));
async function pool(items,n,fn){const res=new Array(items.length);let next=0,active=0,peak=0;async function worker(){while(next<items.length){const i=next++;active++;peak=Math.max(peak,active);try{res[i]={ok:await fn(items[i],i)};}catch(e){res[i]={err:e.message};}finally{active--;}}}await Promise.all(Array.from({length:n},worker));return{res,peak};}
async function retry(fn,{tries=3,log=[]}={}){for(let a=1;;a++){try{return await fn(a);}catch(e){log.push(`${a}:${e.message}`);if(a>=tries)throw new Error("gave up",{cause:e});}}}
(async()=>{const r=await pool([1,2,3,4,5],2,async(x)=>{await sleep(3);if(x===3)throw new Error("three");return x*x;});console.log(JSON.stringify(r));
const log=[];console.log(await retry(async a=>{if(a<3)throw Error("no"+a);return"yes"+a;},{log}),log);
try{await retry(()=>Promise.reject(new Error("x")),{tries:2});}catch(e){console.log(e.message,e.cause?.message);}
const order=[];await Promise.all([(async()=>{order.push(1);await null;order.push(3);})(),(async()=>{order.push(2);await null;order.push(4);})()]);console.log(order);})();
