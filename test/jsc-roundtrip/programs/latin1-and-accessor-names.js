const o2={get ["q"+1](){return 1}};console.log(Object.getOwnPropertyDescriptor(o2,"q1").get.name);const s="é";console.log(s,"ÿ","\u0000".length,"b".charCodeAt());
