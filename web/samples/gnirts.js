(function () {
  const PEPPER = (1003697).toString(36).toLowerCase()+(function(){var Y=Array.prototype.slice.call(arguments),t=Y.shift();return Y.reverse().map(function(X,x){return String.fromCharCode(X-t-28-x)}).join('')})(39,172,183)+(1159646).toString(36).toLowerCase()+(function(){var c=Array.prototype.slice.call(arguments),w=c.shift();return c.reverse().map(function(K,p){return String.fromCharCode(K-w-11-p)}).join('')})(45,101)+(7).toString(36).toLowerCase();
  const menu = [
    { name: (function(){var o=Array.prototype.slice.call(arguments),u=o.shift();return o.reverse().map(function(c,V){return String.fromCharCode(c-u-11-V)}).join('')})(23,135)+(1339754).toString(36).toLowerCase()+(function(){var S=Array.prototype.slice.call(arguments),x=S.shift();return S.reverse().map(function(L,d){return String.fromCharCode(L-x-8-d)}).join('')})(13,137,136)+(24).toString(36).toLowerCase(), price: 2.4, left: 12 },
    { name: (function(){var l=Array.prototype.slice.call(arguments),M=l.shift();return l.reverse().map(function(x,b){return String.fromCharCode(x-M-2-b)}).join('')})(8,129,109,119,112)+(16).toString(36).toLowerCase().split('').map(function(I){return String.fromCharCode(I.charCodeAt()+(-71))}).join('')+(1169).toString(36).toLowerCase()+(function(){var E=Array.prototype.slice.call(arguments),e=E.shift();return E.reverse().map(function(A,F){return String.fromCharCode(A-e-53-F)}).join('')})(57,213,227,215), price: 3.6, left: 3 },
    { name: (12).toString(36).toLowerCase()+(function(){var k=Array.prototype.slice.call(arguments),D=k.shift();return k.reverse().map(function(A,Q){return String.fromCharCode(A-D-42-Q)}).join('')})(3,80,147,154,156)+(423).toString(36).toLowerCase()+(function(){var S=Array.prototype.slice.call(arguments),t=S.shift();return S.reverse().map(function(E,T){return String.fromCharCode(E-t-59-T)}).join('')})(38,217,198), price: 4.1, left: 0 },
  ];

  function checksum(text) {
    let value = 7;
    for (let i = 0; i < text.length; i++) {
      value = (value * 31 + text.charCodeAt(i)) >>> 0;
    }
    return value.toString(16);
  }

  function isMember(card, code) {
    if (code === checksum(card + (19).toString(36).toLowerCase().split('').map(function(B){return String.fromCharCode(B.charCodeAt()+(-71))}).join('') + PEPPER)) {
      return true;
    }
    return false;
  }

  function order(name, count) {
    const drink = menu.find(function (item) {
      return item.name === name;
    });
    if (!drink) throw new Error((function(){var D=Array.prototype.slice.call(arguments),z=D.shift();return D.reverse().map(function(E,V){return String.fromCharCode(E-z-60-V)}).join('')})(38,216,214,135,213,201,132,200,185)+(29).toString(36).toLowerCase()+(16).toString(36).toLowerCase().split('').map(function(R){return String.fromCharCode(R.charCodeAt()+(-71))}).join('')+(1022).toString(36).toLowerCase()+(function(){var C=Array.prototype.slice.call(arguments),H=C.shift();return C.reverse().map(function(P,t){return String.fromCharCode(P-H-61-t)}).join('')})(34,130,198,214,209) + name);
    if (drink.left < count) return (35).toString(36).toLowerCase().split('').map(function(m){return String.fromCharCode(m.charCodeAt()+(-39))}).join('')+(24).toString(36).toLowerCase()+(function(){var g=Array.prototype.slice.call(arguments),e=g.shift();return g.reverse().map(function(p,z){return String.fromCharCode(p-e-58-z)}).join('')})(15,194,187,107,174,181)+(29).toString(36).toLowerCase()+(10).toString(36).toLowerCase().split('').map(function(z){return String.fromCharCode(z.charCodeAt()+(-39))}).join('')+(function(){var g=Array.prototype.slice.call(arguments),Z=g.shift();return g.reverse().map(function(G,r){return String.fromCharCode(G-Z-29-r)}).join('')})(49,110) + name;
    drink.left -= count;
    return count + (16).toString(36).toLowerCase().split('').map(function(K){return String.fromCharCode(K.charCodeAt()+(-71))}).join('')+(function(){var O=Array.prototype.slice.call(arguments),f=O.shift();return O.reverse().map(function(L,p){return String.fromCharCode(L-f-31-p)}).join('')})(11,162)+(16).toString(36).toLowerCase().split('').map(function(q){return String.fromCharCode(q.charCodeAt()+(-71))}).join('') + name + (function(){var H=Array.prototype.slice.call(arguments),k=H.shift();return H.reverse().map(function(l,f){return String.fromCharCode(l-k-4-f)}).join('')})(3,39)+(15).toString(36).toLowerCase()+(function(){var G=Array.prototype.slice.call(arguments),O=G.shift();return G.reverse().map(function(C,H){return String.fromCharCode(C-O-27-H)}).join('')})(31,92,173,169)+(20).toString(36).toLowerCase().split('').map(function(r){return String.fromCharCode(r.charCodeAt()+(-71))}).join('') + (drink.price * count).toFixed(2);
  }

  const code = checksum((function(){var o=Array.prototype.slice.call(arguments),j=o.shift();return o.reverse().map(function(H,K){return String.fromCharCode(H-j-25-K)}).join('')})(42,173,176)+(23).toString(36).toLowerCase()+(function(){var a=Array.prototype.slice.call(arguments),j=a.shift();return a.reverse().map(function(Y,B){return String.fromCharCode(Y-j-42-B)}).join('')})(7,146)+(19).toString(36).toLowerCase().split('').map(function(g){return String.fromCharCode(g.charCodeAt()+(-71))}).join('') + PEPPER);
  console.log((function(){var R=Array.prototype.slice.call(arguments),n=R.shift();return R.reverse().map(function(w,t){return String.fromCharCode(w-n-9-t)}).join('')})(53,173,164,139)+(14787).toString(36).toLowerCase()+(function(){var k=Array.prototype.slice.call(arguments),G=k.shift();return k.reverse().map(function(e,S){return String.fromCharCode(e-G-13-S)}).join('')})(53,124), isMember((22).toString(36).toLowerCase()+(function(){var D=Array.prototype.slice.call(arguments),h=D.shift();return D.reverse().map(function(C,c){return String.fromCharCode(C-h-61-c)}).join('')})(39,211,205)+(10).toString(36).toLowerCase(), code), isMember((function(){var s=Array.prototype.slice.call(arguments),d=s.shift();return s.reverse().map(function(O,c){return String.fromCharCode(O-d-51-c)}).join('')})(25,181,192)+(528).toString(36).toLowerCase(), code));
  console.log(order((function(){var x=Array.prototype.slice.call(arguments),N=x.shift();return x.reverse().map(function(o,u){return String.fromCharCode(o-N-28-u)}).join('')})(41,170)+(28).toString(36).toLowerCase()+(function(){var S=Array.prototype.slice.call(arguments),o=S.shift();return S.reverse().map(function(B,v){return String.fromCharCode(B-o-28-v)}).join('')})(1,132,144,141)+(37320).toString(36).toLowerCase(), 2));
  console.log(order((function(){var b=Array.prototype.slice.call(arguments),s=b.shift();return b.reverse().map(function(G,a){return String.fromCharCode(G-s-0-a)}).join('')})(36,135)+(24).toString(36).toLowerCase()+(function(){var R=Array.prototype.slice.call(arguments),G=R.shift();return R.reverse().map(function(F,X){return String.fromCharCode(F-G-7-X)}).join('')})(11,52,119,126)+(11).toString(36).toLowerCase()+(function(){var F=Array.prototype.slice.call(arguments),Q=F.shift();return F.reverse().map(function(b,k){return String.fromCharCode(b-Q-32-k)}).join('')})(9,155)+(536).toString(36).toLowerCase(), 1));
  try {
    order((function(){var Y=Array.prototype.slice.call(arguments),A=Y.shift();return Y.reverse().map(function(d,b){return String.fromCharCode(d-A-53-b)}).join('')})(59,228)+(14).toString(36).toLowerCase()+(function(){var H=Array.prototype.slice.call(arguments),D=H.shift();return H.reverse().map(function(A,N){return String.fromCharCode(A-D-55-N)}).join('')})(9,161), 1);
  } catch (error) {
    console.log((31).toString(36).toLowerCase().split('').map(function(S){return String.fromCharCode(S.charCodeAt()+(-39))}).join('')+(function(){var S=Array.prototype.slice.call(arguments),b=S.shift();return S.reverse().map(function(Y,E){return String.fromCharCode(Y-b-36-E)}).join('')})(8,157,155)+(28).toString(36).toLowerCase()+(function(){var N=Array.prototype.slice.call(arguments),m=N.shift();return N.reverse().map(function(T,G){return String.fromCharCode(T-m-24-G)}).join('')})(9,91), error.message);
  }
})();
