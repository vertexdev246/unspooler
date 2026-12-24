const path = require("path"); module.exports = { join: (...p) => path.posix.join(...p) }; exports.unused = 1;
console.log(module.exports.join("a", "..", "b"), typeof __filename, typeof __dirname, this === undefined);
