Vendored from https://github.com/8zav3/jscdec (commit f86834a), MIT-licensed per its
package.json, author 8zav3. Only the static decompiler is included. The "oracle"
that resolved unknown read-only-heap references by running an external Electron
binary was removed: nothing here executes the input or any other program.
