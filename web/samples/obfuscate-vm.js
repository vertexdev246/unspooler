function __vm0(bc, K, C, args) {
  const S = [];
  const L = args.slice();
  let pc = 0;
  const n = bc.length;
  while (pc < n) {
    const op = bc[pc++];
    switch (op) {
      case 10:
        S.push(S[S.length - 1]);
        break;
      case 11:
        {
          const o = bc[pc++],
            b = S.pop(),
            a = S.pop();
          switch (o) {
            case 1:
              S.push(a + b);
              break;
            case 2:
              S.push(a - b);
              break;
            case 3:
              S.push(a * b);
              break;
            case 4:
              S.push(a / b);
              break;
            case 5:
              S.push(a % b);
              break;
            case 6:
              S.push(a ** b);
              break;
            case 7:
              S.push(a == b);
              break;
            case 8:
              S.push(a === b);
              break;
            case 9:
              S.push(a != b);
              break;
            case 10:
              S.push(a !== b);
              break;
            case 11:
              S.push(a < b);
              break;
            case 12:
              S.push(a <= b);
              break;
            case 13:
              S.push(a > b);
              break;
            case 14:
              S.push(a >= b);
              break;
            case 15:
              S.push(a & b);
              break;
            case 16:
              S.push(a | b);
              break;
            case 17:
              S.push(a ^ b);
              break;
            case 18:
              S.push(a << b);
              break;
            case 19:
              S.push(a >> b);
              break;
            case 20:
              S.push(a >>> b);
              break;
          }
          break;
        }
      case 12:
        {
          const o = bc[pc++],
            a = S.pop();
          switch (o) {
            case 1:
              S.push(-a);
              break;
            case 2:
              S.push(+a);
              break;
            case 3:
              S.push(!a);
              break;
            case 4:
              S.push(~a);
              break;
            case 5:
              S.push(typeof a);
              break;
            case 6:
              S.push(void a);
              break;
            case 7:
              S.push(a == null);
              break;
          }
          break;
        }
      case 13:
        pc = bc[pc];
        break;
      case 14:
        {
          const t = bc[pc++];
          if (!S.pop()) pc = t;
          break;
        }
      case 15:
        {
          const t = bc[pc++];
          if (S.pop()) pc = t;
          break;
        }
      case 16:
        {
          let c = bc[pc++];
          const a = new Array(c);
          for (let i = c - 1; i >= 0; i--) a[i] = S.pop();
          S.push(a);
          break;
        }
      case 17:
        {
          let c = bc[pc++];
          const o = {};
          for (let i = 0; i < c; i++) {
            const v = S.pop();
            const k = S.pop();
            o[k] = v;
          }
          S.push(o);
          break;
        }
      case 18:
        {
          const k = S.pop(),
            o = S.pop();
          S.push(o[k]);
          break;
        }
      case 19:
        {
          const v = S.pop(),
            k = S.pop(),
            o = S.pop();
          o[k] = v;
          S.push(v);
          break;
        }
      case 20:
        S.push(S.pop()[K[bc[pc++]]]);
        break;
      case 21:
        {
          const nm = K[bc[pc++]],
            v = S.pop(),
            o = S.pop();
          o[nm] = v;
          S.push(v);
          break;
        }
      case 22:
        {
          let argc = bc[pc++];
          const a = new Array(argc);
          for (let i = argc - 1; i >= 0; i--) a[i] = S.pop();
          const fn = S.pop();
          S.push(fn.apply(null, a));
          break;
        }
      case 23:
        {
          const nm = K[bc[pc++]];
          let argc = bc[pc++];
          const a = new Array(argc);
          for (let i = argc - 1; i >= 0; i--) a[i] = S.pop();
          const o = S.pop();
          S.push(o[nm].apply(o, a));
          break;
        }
      case 24:
        return S.pop();
      case 25:
        return undefined;
      case 26:
        {
          const a = S[S.length - 2],
            b = S[S.length - 1];
          S.push(a);
          S.push(b);
          break;
        }
      case 1:
        S.push(K[bc[pc++]]);
        break;
      case 2:
        S.push(undefined);
        break;
      case 3:
        S.push(true);
        break;
      case 4:
        S.push(false);
        break;
      case 5:
        S.push(null);
        break;
      case 6:
        S.push(L[bc[pc++]]);
        break;
      case 7:
        L[bc[pc++]] = S.pop();
        break;
      case 8:
        S.push(C[bc[pc++]]);
        break;
      case 9:
        S.pop();
        break;
    }
  }
  return undefined;
}
function __vd(e){var o=new Array(e.length),i=0;for(;i<e.length;i++){o[i]=e[i]^((i*33977+41058)&65535);}return o;}

(function () {
  const PEPPER = "lighthouse-7";
  const menu = [{
    name: "espresso",
    price: 2.4,
    left: 12
  }, {
    name: "flat white",
    price: 3.6,
    left: 3
  }, {
    name: "cold brew",
    price: 4.1,
    left: 0
  }];
  function checksum(text) {
    return __vm0(__vd([41059, 9499, 43475, 11916, 45895, 14334, 48319, 16755, 50732, 19169, 53146, 21589, 55578, 24005, 57995, 26418, 60412, 28830, 62818, 31260, 65239, 33676, 2115, 36098, 4540, 38515, 6954, 40935, 9353, 43347, 11793, 45762, 14211, 48186, 16629, 50598, 19058, 53013, 21471, 55440, 23875, 57861, 26302, 60287, 28719, 62690, 31147, 65112, 33557, 1993, 35981, 4400, 38398, 6825, 40809, 9248, 43228, 11652, 45643, 14084, 48038, 16494]), [7, 0, "length", 31, "charCodeAt", 1, 16, "toString"], [], [text]);
  }
  function isMember(card, code) {
    return __vm0(__vd([41060, 9498, 43484, 11917, 45888, 14335, 48313, 16753, 50721, 19170, 53140, 21588, 55557, 24006, 58006, 26424, 60409, 28835, 62826, 31243, 65237, 33687, 2124, 36121, 4515]), ["#"], {
      get 0() {
        return checksum;
      },
      get 1() {
        return PEPPER;
      }
    }, [card, code]);
  }
  function order(name, count) {
    const drink = menu.find(function (item) {
      return __vm0(__vd([41060, 9499, 43456, 11917, 45902, 14335, 48307, 16761, 50738, 19194]), ["name"], {
        get 0() {
          return name;
        }
      }, [item]);
    });
    if (!drink) throw new Error("We do not serve " + name);
    if (drink.left < count) return "Sold out: " + name;
    drink.left -= count;
    return count + " x " + name + " for $" + (drink.price * count).toFixed(2);
  }
  const code = checksum("mina#" + PEPPER);
  console.log("Member:", isMember("mina", code), isMember("theo", code));
  console.log(order("espresso", 2));
  console.log(order("cold brew", 1));
  try {
    order("tea", 1);
  } catch (error) {
    console.log("Oops:", error.message);
  }
})();
