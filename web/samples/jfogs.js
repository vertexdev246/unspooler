
(function ($fog$0, $fog$1, $fog$2, $fog$3, $fog$4, $fog$5, $fog$6, $fog$7, $fog$8, $fog$9, $fog$10, $fog$11, $fog$12, $fog$13, $fog$14, $fog$15, $fog$16, $fog$17, $fog$18, $fog$19, $fog$20, $fog$21, $fog$22, $fog$23, $fog$24, $fog$25, $fog$26, $fog$27, $fog$28, $fog$29, $fog$30, $fog$31, $fog$32, $fog$33, $fog$34, $fog$35, $fog$36, $fog$37, $fog$53, $fog$41, $fog$42, $fog$43, $fog$50, $fog$51, $fog$49, $fog$44, $fog$46, $fog$47, $fog$48, $fog$52) {
  
if ("‮" !== $fog$53) {
  return;
}

var $fog$38 = arguments;
for (var $fog$39 = $fog$46; $fog$39 < $fog$41; $fog$39++) {
  if (typeof $fog$38[$fog$39] !== $fog$42) {
    continue;
  }
  $fog$38[$fog$39] = $fog$38[$fog$39][$fog$43]($fog$50,
    function (a) {
      return {
        '\u200c': $fog$46,
        '\u200d': $fog$47
      }[a];
    }
  )[$fog$43]($fog$51, function (a) {
    return $fog$49[$fog$44]($fog$52(a, $fog$48));
  });
}
    
  (function () {
  const PEPPER = $fog$0;
  const menu = [
    { name: $fog$1, price: $fog$2, left: $fog$3 },
    { name: $fog$4, price: $fog$5, left: $fog$6 },
    { name: $fog$7, price: $fog$8, left: $fog$9 },
  ];

  function checksum(text) {
    let value = $fog$10;
    for (let i = $fog$9; i < text[$fog$11]; i++) {
      value = (value * $fog$12 + text[$fog$13](i)) >>> $fog$9;
    }
    return value[$fog$14]($fog$15);
  }

  function isMember(card, code) {
    if (code === checksum(card + $fog$16 + PEPPER)) {
      return $fog$17;
    }
    return $fog$18;
  }

  function order(name, count) {
    const drink = menu[$fog$19](function (item) {
      return item[$fog$20] === name;
    });
    if (!drink) throw new Error($fog$21 + name);
    if (drink[$fog$22] < count) return $fog$23 + name;
    drink[$fog$22] -= count;
    return count + $fog$24 + name + $fog$25 + (drink[$fog$27] * count)[$fog$26]($fog$28);
  }

  const code = checksum($fog$29 + PEPPER);
  console[$fog$30]($fog$31, isMember($fog$32, code), isMember($fog$33, code));
  console[$fog$30](order($fog$1, $fog$28));
  console[$fog$30](order($fog$7, $fog$34));
  try {
    order($fog$35, $fog$34);
  } catch (error) {
    console[$fog$30]($fog$36, error[$fog$37]);
  }
})();

})("‍‍‌‍‍‌‌‍‍‌‍‌‌‍‍‍‌‌‍‍‍‍‍‌‍‌‌‌‍‍‍‌‍‌‌‍‍‌‍‌‌‌‍‍‌‍‍‍‍‍‍‍‌‍‌‍‍‍‍‌‌‍‍‍‍‌‌‍‌‍‌‍‌‍‍‌‍‌‍‍‌‍‍‍", "‍‍‌‌‍‌‍‍‍‍‌‌‍‍‍‍‍‌‌‌‌‍‍‍‌‌‍‌‍‍‌‌‍‌‍‍‍‍‌‌‍‍‍‍‍‌‌‍‍‍‍‌‍‍‍‍", 2.4, 12, "‍‍‌‌‍‍‌‍‍‌‍‍‌‌‍‍‌‌‌‌‍‍‍‍‌‍‌‌‌‍‌‌‌‌‌‍‍‍‌‍‍‍‍‍‌‍‌‌‌‍‍‌‍‌‌‍‍‍‍‌‍‌‌‍‍‌‌‍‌‍", 3.6, 3, "‍‍‌‌‌‍‍‍‍‌‍‍‍‍‍‍‌‍‍‌‌‍‍‌‌‍‌‌‌‍‌‌‌‌‌‍‍‌‌‌‍‌‍‍‍‌‌‍‌‍‍‌‌‍‌‍‍‍‍‌‍‍‍", 4.1, 0, 7, "‍‍‌‍‍‌‌‍‍‌‌‍‌‍‍‍‌‍‍‍‌‍‍‌‌‍‍‍‍‍‍‌‍‌‌‍‍‌‍‌‌‌", 31, "‍‍‌‌‌‍‍‍‍‌‍‌‌‌‍‍‌‌‌‌‍‍‍‍‌‌‍‌‍‌‌‌‌‍‍‍‍‌‍‍‍‍‍‍‌‌‍‌‌‍‍‌‌‍‌‍‍‌‌‌‌‌‍‍‍‍‌‍‌‌", "‍‍‍‌‍‌‌‍‍‌‍‍‍‍‍‌‍‌‌‍‍‍‍‍‌‍‌‌‍‍‍‌‌‍‌‍‍‌‍‌‌‍‍‍‌‍‍‍‌‍‍‌‌‍‍‍", 16, "‌‍‌‌‌‍‍", true, false, "‍‍‌‌‍‍‌‍‍‌‍‌‌‍‍‍‌‍‍‍‌‍‍‌‌‍‌‌", "‍‍‌‍‍‍‌‍‍‌‌‌‌‍‍‍‌‍‍‌‍‍‍‌‌‍‌‍", "‍‌‍‌‍‍‍‍‍‌‌‍‌‍‌‍‌‌‌‌‌‍‍‌‌‍‌‌‍‍‌‍‍‍‍‌‍‌‌‌‌‌‍‍‌‍‍‍‌‍‍‌‍‍‍‍‍‍‍‌‍‌‌‌‍‌‌‌‌‌‍‍‍‌‌‍‍‍‍‌‌‍‌‍‍‍‍‌‌‍‌‍‍‍‌‍‍‌‍‍‌‌‍‌‍‌‍‌‌‌‌‌", "‍‍‌‍‍‌‌‍‍‌‌‍‌‍‍‍‌‌‍‍‌‍‍‍‌‍‌‌", "‍‌‍‌‌‍‍‍‍‌‍‍‍‍‍‍‌‍‍‌‌‍‍‌‌‍‌‌‌‍‌‌‌‌‌‍‍‌‍‍‍‍‍‍‍‌‍‌‍‍‍‍‌‍‌‌‌‍‍‍‌‍‌‌‍‌‌‌‌‌", "‌‍‌‌‌‌‌‍‍‍‍‌‌‌‌‍‌‌‌‌‌", "‌‍‌‌‌‌‌‍‍‌‌‍‍‌‍‍‌‍‍‍‍‍‍‍‌‌‍‌‌‍‌‌‌‌‌‌‍‌‌‍‌‌", "‍‍‍‌‍‌‌‍‍‌‍‍‍‍‍‌‌‌‍‍‌‍‍‌‍‌‌‍‍‍‍‍‌‌‌‍‍‌‌‍‌‍‍‍‌‌‍‌‌", "‍‍‍‌‌‌‌‍‍‍‌‌‍‌‍‍‌‍‌‌‍‍‍‌‌‌‍‍‍‍‌‌‍‌‍", 2, "‍‍‌‍‍‌‍‍‍‌‍‌‌‍‍‍‌‍‍‍‌‍‍‌‌‌‌‍‌‍‌‌‌‍‍", "‍‍‌‍‍‌‌‍‍‌‍‍‍‍‍‍‌‌‍‍‍", "‍‌‌‍‍‌‍‍‍‌‌‍‌‍‍‍‌‍‍‌‍‍‍‌‌‌‍‌‍‍‌‌‍‌‍‍‍‍‌‌‍‌‌‍‍‍‌‍‌", "‍‍‌‍‍‌‍‍‍‌‍‌‌‍‍‍‌‍‍‍‌‍‍‌‌‌‌‍", "‍‍‍‌‍‌‌‍‍‌‍‌‌‌‍‍‌‌‍‌‍‍‍‌‍‍‍‍", 1, "‍‍‍‌‍‌‌‍‍‌‌‍‌‍‍‍‌‌‌‌‍", "‍‌‌‍‍‍‍‍‍‌‍‍‍‍‍‍‍‌‌‌‌‍‍‍‌‌‍‍‌‍‍‍‌‍‌", "‍‍‌‍‍‌‍‍‍‌‌‍‌‍‍‍‍‌‌‍‍‍‍‍‌‌‍‍‍‍‌‌‌‌‍‍‍‌‌‍‍‍‍‍‌‌‍‌‍", "‮", 38, "string", "replace", /./g, /.{7}/g, String, "fromCharCode", 0, 1, 2, parseInt);
     