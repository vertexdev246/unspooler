var bytecodeVm = function () {
    'use strict';
    var __spreadArray = undefined && undefined.__spreadArray || function (to, from) {
        for (var i = 0, il = from.length, j = to.length; i < il; i++, j++)
            to[j] = from[i];
        return to;
    };
    var globalScope = 'object' == typeof globalThis ? globalThis : 'object' == typeof window ? window : self;
    (function (scope) {
        if (typeof scope.globalObject === 'undefined') {
            scope.globalObject = scope;
        }
        if (typeof scope.window === 'undefined') {
            scope.window = scope;
        }
        if (typeof scope.self === 'undefined') {
            scope.self = scope;
        }
    }(globalScope));
    var construct = 'object' == typeof Reflect && 'function' == typeof Reflect.construct ? Reflect.construct : function (n, t) {
        var i = [null];
        Array.prototype.push.apply(i, t);
        return new (Function.prototype.bind.apply(n, i))();
    };
    var decode = typeof atob === 'function' ? function (base64) {
        var binary_string = atob(base64);
        var len = binary_string.length;
        var bytes = new Uint8Array(len);
        for (var i = 0; i < len; i++) {
            bytes[i] = binary_string.charCodeAt(i);
        }
        return bytes;
    } : function (str) {
        return new Uint8Array(Buffer.from(str, 'base64'));
    };
    var __ap = Function.prototype.apply;
    function __ks(i, seed) {
        var x = seed ^ i + 2654435769 | 0;
        x = Math.imul(x ^ x >>> 16, 73244475);
        x = Math.imul(x ^ x >>> 16, 73244475);
        x = x ^ x >>> 16 | 0;
        return x & 255;
    }
    function __hash32(str) {
        var h = 2166136261 | 0;
        for (var i = 0; i < str.length; i++)
            h = Math.imul(h ^ str.charCodeAt(i), 16777619);
        return h | 0;
    }
    function describeNonCallable(value) {
        if (value === null) {
            return 'null';
        }
        if (value === undefined) {
            return 'undefined';
        }
        var type = typeof value;
        if (type === 'string') {
            return '"' + value + '"';
        }
        if (type === 'number' || type === 'bigint' || type === 'boolean') {
            return String(value);
        }
        if (type === 'symbol') {
            return value.toString();
        }
        try {
            var label = value.toString();
            if (typeof label === 'string' && label !== '[object Object]') {
                return label;
            }
        } catch (_a) {
        }
        return 'object';
    }
    function ensureCallable(fn) {
        if (typeof fn === 'function') {
            return fn;
        }
        throw new TypeError(describeNonCallable(fn) + ' is not a function');
    }
    globalScope.__bytecodeEnsureCallable = ensureCallable;
    globalScope.__bytecodeDescribeNonCallable = describeNonCallable;
    function testIsGlobalPropOrFunction(n) {
        n in globalScope || function (n) {
            throw new ReferenceError(n + ' is not defined');
        }(n);
    }
    testIsGlobalPropOrFunction.toString();
    construct.toString();
    __ap.toString();
    var __scopes =     [
        [
            0,
            -1,
            0,
            [],
            1209
        ],
        [
            1,
            0,
            0,
            [],
            0
        ],
        [
            2,
            1,
            9,
            [],
            8
        ],
        [
            3,
            2,
            12,
            [
                [
                    4,
                    1
                ],
                [
                    5,
                    2
                ],
                [
                    6,
                    3
                ],
                [
                    7,
                    4
                ],
                [
                    8,
                    5
                ],
                [
                    9,
                    6
                ],
                [
                    10,
                    7
                ],
                [
                    11,
                    8
                ]
            ],
            549
        ],
        [
            4,
            2,
            11,
            [
                [
                    4,
                    1
                ],
                [
                    5,
                    2
                ],
                [
                    6,
                    3
                ],
                [
                    7,
                    4
                ],
                [
                    8,
                    5
                ],
                [
                    9,
                    7
                ],
                [
                    10,
                    8
                ]
            ],
            667
        ],
        [
            5,
            2,
            11,
            [
                [
                    3,
                    1
                ],
                [
                    4,
                    2
                ],
                [
                    5,
                    3
                ],
                [
                    6,
                    4
                ],
                [
                    7,
                    5
                ],
                [
                    8,
                    6
                ],
                [
                    9,
                    7
                ],
                [
                    10,
                    8
                ]
            ],
            744
        ],
        [
            6,
            5,
            14,
            [
                [
                    4,
                    3
                ],
                [
                    5,
                    4
                ],
                [
                    6,
                    5
                ],
                [
                    7,
                    6
                ],
                [
                    8,
                    7
                ],
                [
                    9,
                    8
                ],
                [
                    10,
                    9
                ],
                [
                    11,
                    10
                ],
                [
                    12,
                    1
                ],
                [
                    13,
                    2
                ]
            ],
            804
        ],
        [
            7,
            6,
            15,
            [
                [
                    2,
                    4
                ],
                [
                    3,
                    5
                ],
                [
                    4,
                    6
                ],
                [
                    5,
                    7
                ],
                [
                    6,
                    8
                ],
                [
                    7,
                    9
                ],
                [
                    8,
                    10
                ],
                [
                    9,
                    11
                ],
                [
                    10,
                    12
                ],
                [
                    11,
                    13
                ],
                [
                    12,
                    1
                ],
                [
                    13,
                    2
                ],
                [
                    14,
                    3
                ]
            ],
            985
        ],
        [
            8,
            5,
            12,
            [
                [
                    2,
                    3
                ],
                [
                    3,
                    4
                ],
                [
                    4,
                    5
                ],
                [
                    5,
                    6
                ],
                [
                    6,
                    7
                ],
                [
                    7,
                    8
                ],
                [
                    8,
                    9
                ],
                [
                    9,
                    10
                ],
                [
                    10,
                    1
                ],
                [
                    11,
                    2
                ]
            ],
            1011
        ],
        [
            9,
            8,
            14,
            [
                [
                    3,
                    2
                ],
                [
                    4,
                    3
                ],
                [
                    5,
                    4
                ],
                [
                    6,
                    5
                ],
                [
                    7,
                    6
                ],
                [
                    8,
                    7
                ],
                [
                    9,
                    8
                ],
                [
                    10,
                    9
                ],
                [
                    11,
                    10
                ],
                [
                    12,
                    11
                ],
                [
                    13,
                    1
                ]
            ],
            1088
        ],
        [
            10,
            9,
            15,
            [
                [
                    2,
                    3
                ],
                [
                    3,
                    4
                ],
                [
                    4,
                    5
                ],
                [
                    5,
                    6
                ],
                [
                    6,
                    7
                ],
                [
                    7,
                    8
                ],
                [
                    8,
                    9
                ],
                [
                    9,
                    10
                ],
                [
                    10,
                    11
                ],
                [
                    11,
                    12
                ],
                [
                    12,
                    13
                ],
                [
                    13,
                    1
                ],
                [
                    14,
                    2
                ]
            ],
            1152
        ],
        [
            11,
            5,
            11,
            [
                [
                    1,
                    3
                ],
                [
                    2,
                    4
                ],
                [
                    3,
                    5
                ],
                [
                    4,
                    6
                ],
                [
                    5,
                    7
                ],
                [
                    6,
                    8
                ],
                [
                    7,
                    9
                ],
                [
                    8,
                    10
                ],
                [
                    9,
                    1
                ],
                [
                    10,
                    2
                ]
            ],
            1178
        ]
    ];;
    var __program = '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';
    var __seedBase = 2259132601;
    var __funcs =     [
        function (block) {
            var blockid = block.readI32();
            block._stack.push(block.runChild(blockid).makeFn());
        },
        function (block) {
            var index = block.readI32();
            var value = block._stack.pop();
            block._stack.push(block.definitions[index].value = value);
        },
        function (block) {
            var index = block.readI8();
            block._stack.push(block.args[index]);
        },
        function (block) {
            block._stack.push(block.isArrow ? block.lexicalArgs : block.args);
        },
        function (block) {
            var num = block.readI32();
            block._stack.push(num);
        },
        function (block) {
            var num = block.readI8();
            block._stack.push(num);
        },
        function (block) {
            var index = block.readI32();
            var value = block.definitions[index].value;
            block._stack.push(value);
        },
        function (block) {
            var str = block.readString();
            block._stack.push(str);
        },
        function (block) {
            var prop = block._stack.pop();
            var obj = block._stack.pop();
            block._stack.push(obj[prop]);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left < right);
        },
        function (block) {
            var dst = block.readI32();
            var val = block._stack.pop();
            if (!val)
                block.ip = dst;
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left << right);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left + right);
        },
        function (block) {
            var totalArgs = block.readI8();
            var args = [];
            var obj = block._stack.pop();
            var prop = block._stack.pop();
            for (var i = 0; i < totalArgs; i++)
                args[totalArgs - i - 1] = block._stack.pop();
            var fn = ensureCallable(obj[prop]);
            var val = __ap.call(fn, obj, args);
            block._stack.push(val);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left >>> right);
        },
        function (block) {
            var varid = block.readI32();
            block._stack.push(block.definitions[varid].value++);
        },
        function (block) {
            var dst = block.readI32();
            block.ip = dst;
        },
        function (block) {
            var value = block._stack.pop();
            block.returnRegister = value;
            block.U++;
        },
        function (block) {
            block.returnRegister = undefined;
            block.U++;
            block.ip = -1;
            block.S = [];
        },
        function (block) {
            var totalArgs = block.readI8();
            var args = [];
            var fn = ensureCallable(block._stack.pop());
            for (var i = 0; i < totalArgs; i++)
                args[totalArgs - i - 1] = block._stack.pop();
            var val = __ap.call(fn, globalThis, args);
            block._stack.push(val);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left === right);
        },
        function (block) {
            var bool = !!block.readI8();
            block._stack.push(bool);
        },
        function (block) {
            var props = block.readI32();
            var obj = {};
            var values = new Array(props * 2);
            for (var i = 0; i < props; i++) {
                values[(props - i) * 2 - 1] = block._stack.pop();
                values[(props - i) * 2 - 1 - 1] = block._stack.pop();
            }
            for (var i = 0; i < props * 2; i += 2) {
                obj[values[i]] = values[i + 1];
            }
            block._stack.push(obj);
        },
        function (block) {
            var val = block._stack.pop();
            block._stack.push(!val);
        },
        function (block) {
            var prop = block._stack.pop();
            testIsGlobalPropOrFunction(prop);
            block._stack.push(globalScope[prop]);
        },
        function (block) {
            var totalArgs = block.readI32();
            var args = new Array(totalArgs);
            for (var i = 0; i < totalArgs; i++)
                args[totalArgs - i - 1] = block._stack.pop();
            var obj = block._stack.pop();
            var instace = construct(obj, args);
            block._stack.push(instace);
        },
        function (block) {
            var arg = block._stack.pop();
            throw arg;
        },
        function (block) {
            var v = block._stack.pop();
            block._stack.push(v);
            block._stack.push(v);
        },
        function (block) {
            var r = block._stack.pop();
            block._stack.pop();
            block._stack.push(r);
        },
        function (block) {
            var property = block._stack.pop();
            var obj = block._stack.pop();
            var value = block._stack.pop();
            block._stack.push(obj[property] = value);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left * right);
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left > right);
        },
        function (block) {
            var num = block.readF64();
            block._stack.push(num);
        },
        function (block) {
            block._stack.push(block.scope);
        },
        function (block) {
            var elements = block.readI32();
            var arr = new Array(elements);
            for (var i = 0; i < elements; i++)
                arr[elements - i - 1] = block._stack.pop();
            block._stack.push(arr);
        },
        function (block) {
            var addr = block.readI32();
            block.k.push([
                addr,
                block._stack.length,
                0
            ]);
        },
        function (block) {
            block.k.pop();
        },
        function (block) {
            var right = block._stack.pop();
            var left = block._stack.pop();
            block._stack.push(left !== right);
        },
        function (block) {
            block._loadString();
        },
        function (block) {
            var blockid = block.readI32();
            block.runChild(blockid).makeFn().apply(block.scope);
        }
    ];;
    var strings = [];
    var enc = decode(__program);
    var __SEED = __seedBase ^ (__hash32(__program) ^ Math.imul(__funcs.length, 16777619)) | 0;
    if (typeof Object !== 'undefined' && typeof Object.freeze === 'function') {
        Object.freeze(__funcs);
    }
    var __F64__ = new Float64Array(1);
    var __U8__ = new Uint8Array(__F64__.buffer);
    var Block = function () {
        function Block(blockId, parent) {
            if (parent === void 0) {
                parent = null;
            }
            this.definitions = [];
            this.ip = 0;
            this.running = false;
            this._stack = [];
            this.S = [];
            this.inheretedDefinitions = [];
            this.M = [];
            this.returnRegister = undefined;
            this.k = [];
            this.pending = [];
            this.U = 1;
            this.I = [];
            this.isArrow = false;
            this.lexicalThis = undefined;
            this.lexicalArgs = undefined;
            this.blockId = blockId;
            var block = __scopes[blockId];
            var _blockId = block[0];
            block[1];
            var _totalDefinitions = block[2];
            var varsDefinedAboveScope = block[3];
            var _startOffset = block[4];
            this.startOffset = _startOffset;
            this.running = true;
            if (blockId !== _blockId)
                throw 'c';
            this.ip = _startOffset;
            for (var i = 0; i < _totalDefinitions; i++) {
                this.definitions[i] = { value: undefined };
            }
            this.parent = parent;
            if (this.parent) {
                for (var i = 0; i < varsDefinedAboveScope.length; i++) {
                    var _localID = varsDefinedAboveScope[i][0];
                    var _foreignId = varsDefinedAboveScope[i][1];
                    this.inheretedDefinitions.push([
                        _localID,
                        parent.definitions[_foreignId]
                    ]);
                    this.definitions[_localID] = parent.definitions[_foreignId];
                }
            }
            this.scope = globalScope;
        }
        Block.prototype._b = function (i) {
            return (enc[i] ^ __ks(i, __SEED)) & 255;
        };
        Block.prototype.readF64 = function () {
            __U8__[0] = this._b(this.ip++);
            __U8__[1] = this._b(this.ip++);
            __U8__[2] = this._b(this.ip++);
            __U8__[3] = this._b(this.ip++);
            __U8__[4] = this._b(this.ip++);
            __U8__[5] = this._b(this.ip++);
            __U8__[6] = this._b(this.ip++);
            __U8__[7] = this._b(this.ip++);
            return __F64__[0];
        };
        Block.prototype.readString = function () {
            var idx = this.readI32();
            return strings[idx];
        };
        Block.prototype.readI32 = function () {
            var a = this._b(this.ip++);
            var b = this._b(this.ip++);
            var c = this._b(this.ip++);
            var d = this._b(this.ip++);
            return a | b << 8 | c << 16 | d << 24;
        };
        Block.prototype.readI8 = function () {
            return this._b(this.ip++);
        };
        Block.prototype._loadString = function () {
            var length = this.readI8();
            if (length === 255) {
                length = this.readI32();
            }
            var str = '';
            var start = this.ip;
            for (var i = start; i < start + length; i++) {
                str += String.fromCharCode(this._b(i));
            }
            this.ip += length;
            strings.push(str);
        };
        Block.prototype.runChild = function (blockId) {
            if (__scopes[blockId][1] !== this.blockId)
                throw blockId + 'c' + this.blockId;
            return new Block(blockId, this);
        };
        Block.prototype.log = function () {
            var args = [];
            for (var _i = 0; _i < arguments.length; _i++) {
                args[_i] = arguments[_i];
            }
            var space = new Array(this.blockId * 4).join(' ');
            console.log.apply(console, __spreadArray([space], args));
        };
        Block.prototype.makeFn = function () {
            var that = this;
            return that.fn || (that.fn = function () {
                if (that.U > 0) {
                    that.U = 0;
                    that.returnRegister = undefined;
                    for (var i_1 = 0; i_1 < that.definitions.length; i_1++)
                        that.definitions[i_1] = { value: undefined };
                    for (var i_2 = 0; i_2 < that.inheretedDefinitions.length; i_2++)
                        that.definitions[that.inheretedDefinitions[i_2][0]] = that.inheretedDefinitions[i_2][1];
                    that.args = arguments;
                    that._stack = [];
                    that.k = [];
                    that.pending = [];
                    for (var i_3 = 0; i_3 < that.args.length; i_3++)
                        that._stack[that.args.length - i_3 - 1] = that.args[i_3];
                    that.scope = that.isArrow ? that.lexicalThis : this;
                    that.ip = that.startOffset;
                    return that.run();
                }
                var savedK = that.k;
                var savedPending = that.pending;
                var i = [
                    that.definitions,
                    that._stack,
                    that.startOffset,
                    that.S,
                    that.ip,
                    that.U,
                    that.scope,
                    that.args,
                    that.returnRegister,
                    that.I,
                    that.M
                ];
                that.definitions = [];
                that._stack = [];
                that.M = [];
                that.k = [];
                that.pending = [];
                that.S = [];
                that.U = 0;
                that.returnRegister = undefined;
                var scope = __scopes[that.blockId];
                for (var i_4 = 0; i_4 < scope[2]; i_4++)
                    that.definitions[i_4] = { value: undefined };
                for (var i_5 = 0; i_5 < that.inheretedDefinitions.length; i_5++)
                    that.definitions[that.inheretedDefinitions[i_5][0]] = that.inheretedDefinitions[i_5][1];
                that.args = arguments;
                that._stack = [];
                for (var i_6 = 0; i_6 < that.args.length; i_6++)
                    that._stack[that.args.length - i_6 - 1] = that.args[i_6];
                that.scope = that.isArrow ? that.lexicalThis : this;
                that.ip = scope[4];
                var f;
                try {
                    f = that.run();
                } finally {
                    that.definitions = i[0];
                    that._stack = i[1];
                    that.k = savedK;
                    that.pending = savedPending;
                    that.S = i[3];
                    that.ip = i[4];
                    that.U = i[5];
                    that.scope = i[6];
                    that.args = i[7];
                    that.returnRegister = i[8];
                    that.I = i[9];
                    that.M = i[10];
                }
                return f;
            });
        };
        Block.prototype.run = function () {
            for (; this.U < 1;) {
                try {
                    for (; this.U < 1;) {
                        __funcs[this._b(this.ip++)](this);
                    }
                } catch (err) {
                    if (this.k.length) {
                        var handler = this.k.pop();
                        this._stack.length = handler[1];
                        if (handler[2]) {
                            this.pending.push([
                                1,
                                err
                            ]);
                        } else {
                            this._stack.push(err);
                        }
                        this.ip = handler[0];
                    } else {
                        throw err;
                    }
                }
            }
            return this.returnRegister;
        };
        return Block;
    }();
    if (typeof Object !== 'undefined' && typeof Object.freeze === 'function') {
        Object.freeze(Block.prototype);
    }
    function bootstrapVm(scope) {
        if (scope === void 0) {
            scope = globalScope;
        }
        var root = new Block(0);
        return root.makeFn().apply(scope);
    }
    var vmResult = bootstrapVm();
    var vm = typeof vmResult === 'function' ? vmResult : function passthrough() {
        return vmResult;
    };
    globalScope.vm = vm;
    if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
        module.exports = vm;
    }
    return vm;
}();