const o={get [`x${1}`](){return 1;},set ["y"+1](v){console.log(v);}};console.log(o.x1);o.y1=3;
