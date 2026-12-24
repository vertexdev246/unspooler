var a = 2, b = 2; try { null.x; } catch { console.log("n"); } finally { a = 0; } console.log(a || (b && "t"));
function f(x, y, z) { console.log(x || (y && "t"), x && (y || "t"), (x || y) && z, (x && y) || z, x ?? (y && z)); } f(0, 1, 2); f(1, 0, 2); f(null, 0, 3); f(1, 2, 0);
