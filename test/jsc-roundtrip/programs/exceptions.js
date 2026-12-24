const log = [];
function f(m) { try { log.push("t" + m); if (m === 1) throw new Error("e1"); if (m === 2) return "ret"; log.push("end"); } catch ({ message }) { log.push(message); return "caught"; } finally { log.push("f"); if (m === 3) return "override"; } return "after"; }
console.log(f(0), f(1), f(2), f(3));
for (const i of [1, 2, 3]) { try { if (i === 2) continue; if (i === 3) break; log.push(i); } finally { log.push("fin" + i); } }
try { try { throw 1; } finally { log.push("inner"); } } catch { log.push("outer"); }
try { null.x; } catch (e) { log.push(e.name); } console.log(log);
