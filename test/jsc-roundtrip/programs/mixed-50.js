(async()=>{ let fh = null; try { fh = { a: 1, close() { console.log("closed"); } }; } finally { await fh?.close(); } })();
