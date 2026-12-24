const curry=(f)=>function c(...a){return a.length>=f.length?f.apply(this,a):(...b)=>c(...a,...b);};console.log(curry((a,b,c)=>a+b*c)(1)(2,3));
