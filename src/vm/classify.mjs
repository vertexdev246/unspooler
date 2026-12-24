/**
 * Generic handler classification for any try-guarded switch / handler-table VM:
 * what does the instruction at each address do? No opcode numbers or names are
 * assumed.
 */
import { Machine } from "./machine.mjs";

/**
 * @returns {{ machine: Machine, entry: number, decode: (pc:number) => object }}
 * `decode(pc)` yields the effect tree documented in machine.mjs.
 */
export function classifyHandlers(ast, options) {
  const machine = new Machine(ast, options);
  return { machine, entry: machine.root.startPc, decode: (pc) => machine.step(pc) };
}
