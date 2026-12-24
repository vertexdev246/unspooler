const a = [1, 2], o = { x: 1, y: 2 };
console.log([0, ...a, 3, ..."hi"], { ...o, y: 3, ...{ z: 4 } }, Math.max(...a, 7), new Date(...[2020, 0, 5]).getDate(), [, 1, , 2].length, 1 in [, 1], 0 in [, 1]);
