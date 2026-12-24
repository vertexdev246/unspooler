const arr = [5, 1, 4]; [arr[0], arr[2]] = [arr[2], arr[0]]; const o = {}; [o.x, o.y = 3, ...o.z] = arr; console.log(arr, o);
