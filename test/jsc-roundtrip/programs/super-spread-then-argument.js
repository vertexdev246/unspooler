class A{constructor(...a){this.a=a;}}class G extends A{constructor(y,...z){super(...z,y);}}console.log(new G(1,2,3).a);
