function r(s, { type, payload: { by = 1, item } = {} }) { return [type, by, item]; } console.log(r(1, { type: 2 }));
