"use client";
import { i as __toESM, r as __require, t as __commonJSMin } from "./chunk-YKewjYmz.js";
import { t as require_react } from "./react.js";
import { C as useQueryClient, M as QueryClient, h as useQuery, i as useMutation, r as useInfiniteQuery, x as QueryClientProvider } from "./lib-BzVr_cXX.js";
//#region ../../node_modules/stackframe/stackframe.js
var require_stackframe = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	(function(root, factory) {
		"use strict";
		/* istanbul ignore next */
		if (typeof define === "function" && define.amd) define("stackframe", [], factory);
		else if (typeof exports === "object") module.exports = factory();
		else root.StackFrame = factory();
	})(exports, function() {
		"use strict";
		function _isNumber(n) {
			return !isNaN(parseFloat(n)) && isFinite(n);
		}
		function _capitalize(str) {
			return str.charAt(0).toUpperCase() + str.substring(1);
		}
		function _getter(p) {
			return function() {
				return this[p];
			};
		}
		var booleanProps = [
			"isConstructor",
			"isEval",
			"isNative",
			"isToplevel"
		];
		var numericProps = ["columnNumber", "lineNumber"];
		var stringProps = [
			"fileName",
			"functionName",
			"source"
		];
		var props = booleanProps.concat(numericProps, stringProps, ["args"], ["evalOrigin"]);
		function StackFrame(obj) {
			if (!obj) return;
			for (var i = 0; i < props.length; i++) if (obj[props[i]] !== void 0) this["set" + _capitalize(props[i])](obj[props[i]]);
		}
		StackFrame.prototype = {
			getArgs: function() {
				return this.args;
			},
			setArgs: function(v) {
				if (Object.prototype.toString.call(v) !== "[object Array]") throw new TypeError("Args must be an Array");
				this.args = v;
			},
			getEvalOrigin: function() {
				return this.evalOrigin;
			},
			setEvalOrigin: function(v) {
				if (v instanceof StackFrame) this.evalOrigin = v;
				else if (v instanceof Object) this.evalOrigin = new StackFrame(v);
				else throw new TypeError("Eval Origin must be an Object or StackFrame");
			},
			toString: function() {
				var fileName = this.getFileName() || "";
				var lineNumber = this.getLineNumber() || "";
				var columnNumber = this.getColumnNumber() || "";
				var functionName = this.getFunctionName() || "";
				if (this.getIsEval()) {
					if (fileName) return "[eval] (" + fileName + ":" + lineNumber + ":" + columnNumber + ")";
					return "[eval]:" + lineNumber + ":" + columnNumber;
				}
				if (functionName) return functionName + " (" + fileName + ":" + lineNumber + ":" + columnNumber + ")";
				return fileName + ":" + lineNumber + ":" + columnNumber;
			}
		};
		StackFrame.fromString = function StackFrame$$fromString(str) {
			var argsStartIndex = str.indexOf("(");
			var argsEndIndex = str.lastIndexOf(")");
			var functionName = str.substring(0, argsStartIndex);
			var args = str.substring(argsStartIndex + 1, argsEndIndex).split(",");
			var locationString = str.substring(argsEndIndex + 1);
			if (locationString.indexOf("@") === 0) {
				var parts = /@(.+?)(?::(\d+))?(?::(\d+))?$/.exec(locationString, "");
				var fileName = parts[1];
				var lineNumber = parts[2];
				var columnNumber = parts[3];
			}
			return new StackFrame({
				functionName,
				args: args || void 0,
				fileName,
				lineNumber: lineNumber || void 0,
				columnNumber: columnNumber || void 0
			});
		};
		for (var i = 0; i < booleanProps.length; i++) {
			StackFrame.prototype["get" + _capitalize(booleanProps[i])] = _getter(booleanProps[i]);
			StackFrame.prototype["set" + _capitalize(booleanProps[i])] = (function(p) {
				return function(v) {
					this[p] = Boolean(v);
				};
			})(booleanProps[i]);
		}
		for (var j = 0; j < numericProps.length; j++) {
			StackFrame.prototype["get" + _capitalize(numericProps[j])] = _getter(numericProps[j]);
			StackFrame.prototype["set" + _capitalize(numericProps[j])] = (function(p) {
				return function(v) {
					if (!_isNumber(v)) throw new TypeError(p + " must be a Number");
					this[p] = Number(v);
				};
			})(numericProps[j]);
		}
		for (var k = 0; k < stringProps.length; k++) {
			StackFrame.prototype["get" + _capitalize(stringProps[k])] = _getter(stringProps[k]);
			StackFrame.prototype["set" + _capitalize(stringProps[k])] = (function(p) {
				return function(v) {
					this[p] = String(v);
				};
			})(stringProps[k]);
		}
		return StackFrame;
	});
}));
//#endregion
//#region ../../node_modules/@refinedev/devtools-shared/dist/index.mjs
var import_error_stack_parser = /* @__PURE__ */ __toESM((/* @__PURE__ */ __commonJSMin(((exports, module) => {
	(function(root, factory) {
		"use strict";
		/* istanbul ignore next */
		if (typeof define === "function" && define.amd) define("error-stack-parser", ["stackframe"], factory);
		else if (typeof exports === "object") module.exports = factory(require_stackframe());
		else root.ErrorStackParser = factory(root.StackFrame);
	})(exports, function ErrorStackParser(StackFrame) {
		"use strict";
		var FIREFOX_SAFARI_STACK_REGEXP = /(^|@)\S+:\d+/;
		var CHROME_IE_STACK_REGEXP = /^\s*at .*(\S+:\d+|\(native\))/m;
		var SAFARI_NATIVE_CODE_REGEXP = /^(eval@)?(\[native code])?$/;
		return {
			parse: function ErrorStackParser$$parse(error) {
				if (typeof error.stacktrace !== "undefined" || typeof error["opera#sourceloc"] !== "undefined") return this.parseOpera(error);
				else if (error.stack && error.stack.match(CHROME_IE_STACK_REGEXP)) return this.parseV8OrIE(error);
				else if (error.stack) return this.parseFFOrSafari(error);
				else throw new Error("Cannot parse given Error object");
			},
			extractLocation: function ErrorStackParser$$extractLocation(urlLike) {
				if (urlLike.indexOf(":") === -1) return [urlLike];
				var parts = /(.+?)(?::(\d+))?(?::(\d+))?$/.exec(urlLike.replace(/[()]/g, ""));
				return [
					parts[1],
					parts[2] || void 0,
					parts[3] || void 0
				];
			},
			parseV8OrIE: function ErrorStackParser$$parseV8OrIE(error) {
				return error.stack.split("\n").filter(function(line) {
					return !!line.match(CHROME_IE_STACK_REGEXP);
				}, this).map(function(line) {
					if (line.indexOf("(eval ") > -1) line = line.replace(/eval code/g, "eval").replace(/(\(eval at [^()]*)|(,.*$)/g, "");
					var sanitizedLine = line.replace(/^\s+/, "").replace(/\(eval code/g, "(").replace(/^.*?\s+/, "");
					var location = sanitizedLine.match(/ (\(.+\)$)/);
					sanitizedLine = location ? sanitizedLine.replace(location[0], "") : sanitizedLine;
					var locationParts = this.extractLocation(location ? location[1] : sanitizedLine);
					return new StackFrame({
						functionName: location && sanitizedLine || void 0,
						fileName: ["eval", "<anonymous>"].indexOf(locationParts[0]) > -1 ? void 0 : locationParts[0],
						lineNumber: locationParts[1],
						columnNumber: locationParts[2],
						source: line
					});
				}, this);
			},
			parseFFOrSafari: function ErrorStackParser$$parseFFOrSafari(error) {
				return error.stack.split("\n").filter(function(line) {
					return !line.match(SAFARI_NATIVE_CODE_REGEXP);
				}, this).map(function(line) {
					if (line.indexOf(" > eval") > -1) line = line.replace(/ line (\d+)(?: > eval line \d+)* > eval:\d+:\d+/g, ":$1");
					if (line.indexOf("@") === -1 && line.indexOf(":") === -1) return new StackFrame({ functionName: line });
					else {
						var functionNameRegex = /((.*".+"[^@]*)?[^@]*)(?:@)/;
						var matches = line.match(functionNameRegex);
						var functionName = matches && matches[1] ? matches[1] : void 0;
						var locationParts = this.extractLocation(line.replace(functionNameRegex, ""));
						return new StackFrame({
							functionName,
							fileName: locationParts[0],
							lineNumber: locationParts[1],
							columnNumber: locationParts[2],
							source: line
						});
					}
				}, this);
			},
			parseOpera: function ErrorStackParser$$parseOpera(e) {
				if (!e.stacktrace || e.message.indexOf("\n") > -1 && e.message.split("\n").length > e.stacktrace.split("\n").length) return this.parseOpera9(e);
				else if (!e.stack) return this.parseOpera10(e);
				else return this.parseOpera11(e);
			},
			parseOpera9: function ErrorStackParser$$parseOpera9(e) {
				var lineRE = /Line (\d+).*script (?:in )?(\S+)/i;
				var lines = e.message.split("\n");
				var result = [];
				for (var i = 2, len = lines.length; i < len; i += 2) {
					var match = lineRE.exec(lines[i]);
					if (match) result.push(new StackFrame({
						fileName: match[2],
						lineNumber: match[1],
						source: lines[i]
					}));
				}
				return result;
			},
			parseOpera10: function ErrorStackParser$$parseOpera10(e) {
				var lineRE = /Line (\d+).*script (?:in )?(\S+)(?:: In function (\S+))?$/i;
				var lines = e.stacktrace.split("\n");
				var result = [];
				for (var i = 0, len = lines.length; i < len; i += 2) {
					var match = lineRE.exec(lines[i]);
					if (match) result.push(new StackFrame({
						functionName: match[3] || void 0,
						fileName: match[2],
						lineNumber: match[1],
						source: lines[i]
					}));
				}
				return result;
			},
			parseOpera11: function ErrorStackParser$$parseOpera11(error) {
				return error.stack.split("\n").filter(function(line) {
					return !!line.match(FIREFOX_SAFARI_STACK_REGEXP) && !line.match(/^Error created at/);
				}, this).map(function(line) {
					var tokens = line.split("@");
					var locationParts = this.extractLocation(tokens.pop());
					var functionCall = tokens.shift() || "";
					var functionName = functionCall.replace(/<anonymous function(: (\w+))?>/, "$2").replace(/\([^)]*\)/g, "") || void 0;
					var argsRaw;
					if (functionCall.match(/\(([^)]*)\)/)) argsRaw = functionCall.replace(/^[^(]+\(([^)]*)\)$/, "$1");
					return new StackFrame({
						functionName,
						args: argsRaw === void 0 || argsRaw === "[arguments not available]" ? void 0 : argsRaw.split(","),
						fileName: locationParts[0],
						lineNumber: locationParts[1],
						columnNumber: locationParts[2],
						source: line
					});
				}, this);
			}
		};
	});
})))(), 1);
var import_react = /* @__PURE__ */ __toESM(require_react(), 1);
var c = ((t) => (t.RELOAD = "devtools:reload", t.DEVTOOLS_INIT = "devtools:init", t.DEVTOOLS_ALREADY_CONNECTED = "devtools:already-connected", t.ACTIVITY = "devtools:send-activity", t.DEVTOOLS_ACTIVITY_UPDATE = "devtools:activity-update", t.DEVTOOLS_CONNECTED_APP = "devtools:connected-app", t.DEVTOOLS_DISCONNECTED_APP = "devtools:disconnected-app", t.DEVTOOLS_HIGHLIGHT_IN_MONITOR = "devtools:highlight-in-monitor", t.DEVTOOLS_HIGHLIGHT_IN_MONITOR_ACTION = "devtools:highlight-in-monitor-action", t.DEVTOOLS_LOGIN_SUCCESS = "devtools:login-success", t.DEVTOOLS_DISPLAY_LOGIN_FAILURE = "devtools:display-login-failure", t.DEVTOOLS_LOGIN_FAILURE = "devtools:login-failure", t.DEVTOOLS_RELOAD_AFTER_LOGIN = "devtools:reload-after-login", t.DEVTOOLS_INVALIDATE_QUERY = "devtools:invalidate-query", t.DEVTOOLS_INVALIDATE_QUERY_ACTION = "devtools:invalidate-query-action", t))(c || {}), T$1 = {
	useCan: "access-control",
	useLog: "audit-log",
	useLogList: "audit-log",
	useCreate: "data",
	useCreateMany: "data",
	useCustom: "data",
	useCustomMutation: "data",
	useDelete: "data",
	useDeleteMany: "data",
	useInfiniteList: "data",
	useList: "data",
	useMany: "data",
	useOne: "data",
	useUpdate: "data",
	useUpdateMany: "data",
	useForgotPassword: "auth",
	useGetIdentity: "auth",
	useIsAuthenticated: "auth",
	useLogin: "auth",
	useLogout: "auth",
	useOnError: "auth",
	usePermissions: "auth",
	useRegister: "auth",
	useUpdatePassword: "auth"
};
Object.entries(T$1).reduce((e, [o, s]) => (e[s] || (e[s] = []), e[s].push(o), e), {});
async function d$1(e, o, s) {
	if (e.readyState !== e.OPEN) {
		await new Promise((n) => {
			let r = () => {
				e.send(JSON.stringify({
					event: o,
					payload: s
				})), n(), e.removeEventListener("open", r);
			};
			e.addEventListener("open", r);
		});
		return;
	}
	e.send(JSON.stringify({
		event: o,
		payload: s
	}));
}
var p$1 = import_react.createContext({
	__devtools: !1,
	httpUrl: "http://localhost:5001",
	wsUrl: "ws://localhost:5001",
	ws: null
});
function _(e, o, s) {
	let n = (r) => {
		let { event: i, payload: y } = JSON.parse(r.data);
		o === i && s(y);
	};
	return e.addEventListener("message", n), () => {
		e.removeEventListener("message", n);
	};
}
//#endregion
//#region ../../node_modules/@refinedev/devtools-internal/dist/index.mjs
var T = "renderWithHooks", y = (r) => {
	let e = r.findIndex((n) => n.functionName === T);
	return e !== -1 ? r.slice(0, e) : r;
};
var f = /\/refine\/packages\/(?<name>.*?)\//;
var d = (r) => r ? !!r.match(f) : !1;
var m = (r) => {
	var o;
	if (!r) return;
	let e = r.match(f), n = (o = e == null ? void 0 : e.groups) == null ? void 0 : o.name;
	if (n) return `@refinedev/${n}`;
};
function p(r) {
	try {
		let e = /* @__PURE__ */ new Error();
		return y(import_error_stack_parser.default.parse(e)).map((t) => ({
			file: t.fileName,
			line: t.lineNumber,
			column: t.columnNumber,
			function: t.functionName,
			isRefine: d(t.fileName),
			packageName: m(t.fileName)
		})).filter((t) => t.function).filter((t) => !(r != null && r.includes(t.function ?? ""))).slice(1);
	} catch {
		return [];
	}
}
var E = (r, e) => {
	if (T$1[r] === "auth") return null;
	if (r === "useCan") return e ? "key[1].resource" : "key[1]";
	if (T$1[r] === "audit-log") return r === "useLog" ? "variables.resource" : "key[1]";
	if (T$1[r] === "data") {
		if (r === "useCustom" || r === "useCustomMutation") return null;
		switch (r) {
			case "useList":
			case "useInfiniteList":
			case "useOne":
			case "useMany": return e ? "key[1]" : "key[2]";
			case "useCreate":
			case "useCreateMany":
			case "useDelete":
			case "useDeleteMany":
			case "useUpdate":
			case "useUpdateMany": return "variables.resource";
		}
	}
	return null;
};
function k$1(r, e, n, o) {
	return {
		hookName: r,
		trace: p(o).slice(1),
		resourcePath: E(r, e),
		legacyKey: e,
		resourceName: n
	};
}
var l = (r, e) => {
	let n = e == null ? void 0 : e.map((s) => `${s.file}:${s.line}:${s.column}#${s.function}-${s.packageName}-${s.isRefine ? 1 : 0}`);
	return JSON.stringify([...r ?? [], ...n ?? []]);
}, g = (r) => (e) => {
	var o;
	if (!((o = e == null ? void 0 : e.meta) != null && o.trace)) return;
	let n = e == null ? void 0 : e.meta;
	new Promise((s) => {
		var t, a;
		d$1(r, c.ACTIVITY, {
			type: "mutation",
			identifier: l(e == null ? void 0 : e.options.mutationKey, (t = e == null ? void 0 : e.meta) == null ? void 0 : t.trace),
			key: e == null ? void 0 : e.options.mutationKey,
			status: e == null ? void 0 : e.state.status,
			state: e == null ? void 0 : e.state,
			variables: (a = e == null ? void 0 : e.state) == null ? void 0 : a.variables,
			...n
		}), s();
	});
}, R = (r) => (e) => {
	var o;
	if (!((o = e == null ? void 0 : e.meta) != null && o.trace)) return;
	let n = e == null ? void 0 : e.meta;
	new Promise((s) => {
		var t;
		d$1(r, c.ACTIVITY, {
			type: "query",
			identifier: l(e.queryKey, (t = e.meta) == null ? void 0 : t.trace),
			key: e.queryKey,
			status: e.state.status,
			state: e.state,
			...n
		}), s();
	});
}, C = (r) => {
	let { ws: e } = (0, import_react.useContext)(p$1), n = import_react.useRef(), o = import_react.useRef();
	return import_react.useEffect(() => {
		if (!e) return () => 0;
		let s = r.getQueryCache(), t = R(e);
		return s.getAll().forEach(t), n.current = s.subscribe(({ query: a, type: c }) => (c === "added" || c === "updated") && t(a)), () => {
			var a;
			(a = n.current) == null || a.call(n);
		};
	}, [e, r]), import_react.useEffect(() => {
		if (!e) return () => 0;
		let s = r.getMutationCache(), t = g(e);
		return s.getAll().forEach(t), o.current = s.subscribe(({ mutation: a, type: c }) => (c === "added" || c === "updated") && t(a)), () => {
			var a;
			(a = o.current) == null || a.call(o);
		};
	}, [e, r]), import_react.useEffect(() => e ? _(e, c.DEVTOOLS_INVALIDATE_QUERY_ACTION, ({ queryKey: t }) => {
		t && r.invalidateQueries(t);
	}) : () => 0, [e, r]), {};
};
//#endregion
//#region ../../node_modules/lodash-es/_freeGlobal.js
/** Detect free variable `global` from Node.js. */
var freeGlobal = typeof global == "object" && global && global.Object === Object && global;
//#endregion
//#region ../../node_modules/lodash-es/_root.js
/** Detect free variable `self`. */
var freeSelf = typeof self == "object" && self && self.Object === Object && self;
/** Used as a reference to the global object. */
var root = freeGlobal || freeSelf || Function("return this")();
//#endregion
//#region ../../node_modules/lodash-es/_Symbol.js
/** Built-in value references. */
var Symbol$1 = root.Symbol;
//#endregion
//#region ../../node_modules/lodash-es/_getRawTag.js
/** Used for built-in method references. */
var objectProto$3 = Object.prototype;
/** Used to check objects for own properties. */
var hasOwnProperty$8 = objectProto$3.hasOwnProperty;
/**
* Used to resolve the
* [`toStringTag`](http://ecma-international.org/ecma-262/7.0/#sec-object.prototype.tostring)
* of values.
*/
var nativeObjectToString$1 = objectProto$3.toString;
/** Built-in value references. */
var symToStringTag$1 = Symbol$1 ? Symbol$1.toStringTag : void 0;
/**
* A specialized version of `baseGetTag` which ignores `Symbol.toStringTag` values.
*
* @private
* @param {*} value The value to query.
* @returns {string} Returns the raw `toStringTag`.
*/
function getRawTag(value) {
	var isOwn = hasOwnProperty$8.call(value, symToStringTag$1), tag = value[symToStringTag$1];
	try {
		value[symToStringTag$1] = void 0;
		var unmasked = true;
	} catch (e) {}
	var result = nativeObjectToString$1.call(value);
	if (unmasked) if (isOwn) value[symToStringTag$1] = tag;
	else delete value[symToStringTag$1];
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_objectToString.js
/**
* Used to resolve the
* [`toStringTag`](http://ecma-international.org/ecma-262/7.0/#sec-object.prototype.tostring)
* of values.
*/
var nativeObjectToString = Object.prototype.toString;
/**
* Converts `value` to a string using `Object.prototype.toString`.
*
* @private
* @param {*} value The value to convert.
* @returns {string} Returns the converted string.
*/
function objectToString(value) {
	return nativeObjectToString.call(value);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseGetTag.js
/** `Object#toString` result references. */
var nullTag = "[object Null]", undefinedTag = "[object Undefined]";
/** Built-in value references. */
var symToStringTag = Symbol$1 ? Symbol$1.toStringTag : void 0;
/**
* The base implementation of `getTag` without fallbacks for buggy environments.
*
* @private
* @param {*} value The value to query.
* @returns {string} Returns the `toStringTag`.
*/
function baseGetTag(value) {
	if (value == null) return value === void 0 ? undefinedTag : nullTag;
	return symToStringTag && symToStringTag in Object(value) ? getRawTag(value) : objectToString(value);
}
//#endregion
//#region ../../node_modules/lodash-es/isObject.js
/**
* Checks if `value` is the
* [language type](http://www.ecma-international.org/ecma-262/7.0/#sec-ecmascript-language-types)
* of `Object`. (e.g. arrays, functions, objects, regexes, `new Number(0)`, and `new String('')`)
*
* @static
* @memberOf _
* @since 0.1.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is an object, else `false`.
* @example
*
* _.isObject({});
* // => true
*
* _.isObject([1, 2, 3]);
* // => true
*
* _.isObject(_.noop);
* // => true
*
* _.isObject(null);
* // => false
*/
function isObject(value) {
	var type = typeof value;
	return value != null && (type == "object" || type == "function");
}
//#endregion
//#region ../../node_modules/lodash-es/isFunction.js
/** `Object#toString` result references. */
var asyncTag = "[object AsyncFunction]", funcTag$1 = "[object Function]", genTag = "[object GeneratorFunction]", proxyTag = "[object Proxy]";
/**
* Checks if `value` is classified as a `Function` object.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a function, else `false`.
* @example
*
* _.isFunction(_);
* // => true
*
* _.isFunction(/abc/);
* // => false
*/
function isFunction(value) {
	if (!isObject(value)) return false;
	var tag = baseGetTag(value);
	return tag == funcTag$1 || tag == genTag || tag == asyncTag || tag == proxyTag;
}
//#endregion
//#region ../../node_modules/lodash-es/_coreJsData.js
/** Used to detect overreaching core-js shims. */
var coreJsData = root["__core-js_shared__"];
//#endregion
//#region ../../node_modules/lodash-es/_isMasked.js
/** Used to detect methods masquerading as native. */
var maskSrcKey = function() {
	var uid = /[^.]+$/.exec(coreJsData && coreJsData.keys && coreJsData.keys.IE_PROTO || "");
	return uid ? "Symbol(src)_1." + uid : "";
}();
/**
* Checks if `func` has its source masked.
*
* @private
* @param {Function} func The function to check.
* @returns {boolean} Returns `true` if `func` is masked, else `false`.
*/
function isMasked(func) {
	return !!maskSrcKey && maskSrcKey in func;
}
//#endregion
//#region ../../node_modules/lodash-es/_toSource.js
/** Used to resolve the decompiled source of functions. */
var funcToString$1 = Function.prototype.toString;
/**
* Converts `func` to its source code.
*
* @private
* @param {Function} func The function to convert.
* @returns {string} Returns the source code.
*/
function toSource(func) {
	if (func != null) {
		try {
			return funcToString$1.call(func);
		} catch (e) {}
		try {
			return func + "";
		} catch (e) {}
	}
	return "";
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsNative.js
/**
* Used to match `RegExp`
* [syntax characters](http://ecma-international.org/ecma-262/7.0/#sec-patterns).
*/
var reRegExpChar = /[\\^$.*+?()[\]{}|]/g;
/** Used to detect host constructors (Safari). */
var reIsHostCtor = /^\[object .+?Constructor\]$/;
/** Used for built-in method references. */
var funcProto = Function.prototype, objectProto$2 = Object.prototype;
/** Used to resolve the decompiled source of functions. */
var funcToString = funcProto.toString;
/** Used to check objects for own properties. */
var hasOwnProperty$7 = objectProto$2.hasOwnProperty;
/** Used to detect if a method is native. */
var reIsNative = RegExp("^" + funcToString.call(hasOwnProperty$7).replace(reRegExpChar, "\\$&").replace(/hasOwnProperty|(function).*?(?=\\\()| for .+?(?=\\\])/g, "$1.*?") + "$");
/**
* The base implementation of `_.isNative` without bad shim checks.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a native function,
*  else `false`.
*/
function baseIsNative(value) {
	if (!isObject(value) || isMasked(value)) return false;
	return (isFunction(value) ? reIsNative : reIsHostCtor).test(toSource(value));
}
//#endregion
//#region ../../node_modules/lodash-es/_getValue.js
/**
* Gets the value at `key` of `object`.
*
* @private
* @param {Object} [object] The object to query.
* @param {string} key The key of the property to get.
* @returns {*} Returns the property value.
*/
function getValue(object, key) {
	return object == null ? void 0 : object[key];
}
//#endregion
//#region ../../node_modules/lodash-es/_getNative.js
/**
* Gets the native function at `key` of `object`.
*
* @private
* @param {Object} object The object to query.
* @param {string} key The key of the method to get.
* @returns {*} Returns the function if it's native, else `undefined`.
*/
function getNative(object, key) {
	var value = getValue(object, key);
	return baseIsNative(value) ? value : void 0;
}
//#endregion
//#region ../../node_modules/lodash-es/_nativeCreate.js
var nativeCreate = getNative(Object, "create");
//#endregion
//#region ../../node_modules/lodash-es/_hashClear.js
/**
* Removes all key-value entries from the hash.
*
* @private
* @name clear
* @memberOf Hash
*/
function hashClear() {
	this.__data__ = nativeCreate ? nativeCreate(null) : {};
	this.size = 0;
}
//#endregion
//#region ../../node_modules/lodash-es/_hashDelete.js
/**
* Removes `key` and its value from the hash.
*
* @private
* @name delete
* @memberOf Hash
* @param {Object} hash The hash to modify.
* @param {string} key The key of the value to remove.
* @returns {boolean} Returns `true` if the entry was removed, else `false`.
*/
function hashDelete(key) {
	var result = this.has(key) && delete this.__data__[key];
	this.size -= result ? 1 : 0;
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_hashGet.js
/** Used to stand-in for `undefined` hash values. */
var HASH_UNDEFINED$2 = "__lodash_hash_undefined__";
/** Used to check objects for own properties. */
var hasOwnProperty$6 = Object.prototype.hasOwnProperty;
/**
* Gets the hash value for `key`.
*
* @private
* @name get
* @memberOf Hash
* @param {string} key The key of the value to get.
* @returns {*} Returns the entry value.
*/
function hashGet(key) {
	var data = this.__data__;
	if (nativeCreate) {
		var result = data[key];
		return result === HASH_UNDEFINED$2 ? void 0 : result;
	}
	return hasOwnProperty$6.call(data, key) ? data[key] : void 0;
}
//#endregion
//#region ../../node_modules/lodash-es/_hashHas.js
/** Used to check objects for own properties. */
var hasOwnProperty$5 = Object.prototype.hasOwnProperty;
/**
* Checks if a hash value for `key` exists.
*
* @private
* @name has
* @memberOf Hash
* @param {string} key The key of the entry to check.
* @returns {boolean} Returns `true` if an entry for `key` exists, else `false`.
*/
function hashHas(key) {
	var data = this.__data__;
	return nativeCreate ? data[key] !== void 0 : hasOwnProperty$5.call(data, key);
}
//#endregion
//#region ../../node_modules/lodash-es/_hashSet.js
/** Used to stand-in for `undefined` hash values. */
var HASH_UNDEFINED$1 = "__lodash_hash_undefined__";
/**
* Sets the hash `key` to `value`.
*
* @private
* @name set
* @memberOf Hash
* @param {string} key The key of the value to set.
* @param {*} value The value to set.
* @returns {Object} Returns the hash instance.
*/
function hashSet(key, value) {
	var data = this.__data__;
	this.size += this.has(key) ? 0 : 1;
	data[key] = nativeCreate && value === void 0 ? HASH_UNDEFINED$1 : value;
	return this;
}
//#endregion
//#region ../../node_modules/lodash-es/_Hash.js
/**
* Creates a hash object.
*
* @private
* @constructor
* @param {Array} [entries] The key-value pairs to cache.
*/
function Hash(entries) {
	var index = -1, length = entries == null ? 0 : entries.length;
	this.clear();
	while (++index < length) {
		var entry = entries[index];
		this.set(entry[0], entry[1]);
	}
}
Hash.prototype.clear = hashClear;
Hash.prototype["delete"] = hashDelete;
Hash.prototype.get = hashGet;
Hash.prototype.has = hashHas;
Hash.prototype.set = hashSet;
//#endregion
//#region ../../node_modules/lodash-es/_listCacheClear.js
/**
* Removes all key-value entries from the list cache.
*
* @private
* @name clear
* @memberOf ListCache
*/
function listCacheClear() {
	this.__data__ = [];
	this.size = 0;
}
//#endregion
//#region ../../node_modules/lodash-es/eq.js
/**
* Performs a
* [`SameValueZero`](http://ecma-international.org/ecma-262/7.0/#sec-samevaluezero)
* comparison between two values to determine if they are equivalent.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to compare.
* @param {*} other The other value to compare.
* @returns {boolean} Returns `true` if the values are equivalent, else `false`.
* @example
*
* var object = { 'a': 1 };
* var other = { 'a': 1 };
*
* _.eq(object, object);
* // => true
*
* _.eq(object, other);
* // => false
*
* _.eq('a', 'a');
* // => true
*
* _.eq('a', Object('a'));
* // => false
*
* _.eq(NaN, NaN);
* // => true
*/
function eq(value, other) {
	return value === other || value !== value && other !== other;
}
//#endregion
//#region ../../node_modules/lodash-es/_assocIndexOf.js
/**
* Gets the index at which the `key` is found in `array` of key-value pairs.
*
* @private
* @param {Array} array The array to inspect.
* @param {*} key The key to search for.
* @returns {number} Returns the index of the matched value, else `-1`.
*/
function assocIndexOf(array, key) {
	var length = array.length;
	while (length--) if (eq(array[length][0], key)) return length;
	return -1;
}
//#endregion
//#region ../../node_modules/lodash-es/_listCacheDelete.js
/** Built-in value references. */
var splice = Array.prototype.splice;
/**
* Removes `key` and its value from the list cache.
*
* @private
* @name delete
* @memberOf ListCache
* @param {string} key The key of the value to remove.
* @returns {boolean} Returns `true` if the entry was removed, else `false`.
*/
function listCacheDelete(key) {
	var data = this.__data__, index = assocIndexOf(data, key);
	if (index < 0) return false;
	if (index == data.length - 1) data.pop();
	else splice.call(data, index, 1);
	--this.size;
	return true;
}
//#endregion
//#region ../../node_modules/lodash-es/_listCacheGet.js
/**
* Gets the list cache value for `key`.
*
* @private
* @name get
* @memberOf ListCache
* @param {string} key The key of the value to get.
* @returns {*} Returns the entry value.
*/
function listCacheGet(key) {
	var data = this.__data__, index = assocIndexOf(data, key);
	return index < 0 ? void 0 : data[index][1];
}
//#endregion
//#region ../../node_modules/lodash-es/_listCacheHas.js
/**
* Checks if a list cache value for `key` exists.
*
* @private
* @name has
* @memberOf ListCache
* @param {string} key The key of the entry to check.
* @returns {boolean} Returns `true` if an entry for `key` exists, else `false`.
*/
function listCacheHas(key) {
	return assocIndexOf(this.__data__, key) > -1;
}
//#endregion
//#region ../../node_modules/lodash-es/_listCacheSet.js
/**
* Sets the list cache `key` to `value`.
*
* @private
* @name set
* @memberOf ListCache
* @param {string} key The key of the value to set.
* @param {*} value The value to set.
* @returns {Object} Returns the list cache instance.
*/
function listCacheSet(key, value) {
	var data = this.__data__, index = assocIndexOf(data, key);
	if (index < 0) {
		++this.size;
		data.push([key, value]);
	} else data[index][1] = value;
	return this;
}
//#endregion
//#region ../../node_modules/lodash-es/_ListCache.js
/**
* Creates an list cache object.
*
* @private
* @constructor
* @param {Array} [entries] The key-value pairs to cache.
*/
function ListCache(entries) {
	var index = -1, length = entries == null ? 0 : entries.length;
	this.clear();
	while (++index < length) {
		var entry = entries[index];
		this.set(entry[0], entry[1]);
	}
}
ListCache.prototype.clear = listCacheClear;
ListCache.prototype["delete"] = listCacheDelete;
ListCache.prototype.get = listCacheGet;
ListCache.prototype.has = listCacheHas;
ListCache.prototype.set = listCacheSet;
//#endregion
//#region ../../node_modules/lodash-es/_Map.js
var Map$1 = getNative(root, "Map");
//#endregion
//#region ../../node_modules/lodash-es/_mapCacheClear.js
/**
* Removes all key-value entries from the map.
*
* @private
* @name clear
* @memberOf MapCache
*/
function mapCacheClear() {
	this.size = 0;
	this.__data__ = {
		"hash": new Hash(),
		"map": new (Map$1 || ListCache)(),
		"string": new Hash()
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_isKeyable.js
/**
* Checks if `value` is suitable for use as unique object key.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is suitable, else `false`.
*/
function isKeyable(value) {
	var type = typeof value;
	return type == "string" || type == "number" || type == "symbol" || type == "boolean" ? value !== "__proto__" : value === null;
}
//#endregion
//#region ../../node_modules/lodash-es/_getMapData.js
/**
* Gets the data for `map`.
*
* @private
* @param {Object} map The map to query.
* @param {string} key The reference key.
* @returns {*} Returns the map data.
*/
function getMapData(map, key) {
	var data = map.__data__;
	return isKeyable(key) ? data[typeof key == "string" ? "string" : "hash"] : data.map;
}
//#endregion
//#region ../../node_modules/lodash-es/_mapCacheDelete.js
/**
* Removes `key` and its value from the map.
*
* @private
* @name delete
* @memberOf MapCache
* @param {string} key The key of the value to remove.
* @returns {boolean} Returns `true` if the entry was removed, else `false`.
*/
function mapCacheDelete(key) {
	var result = getMapData(this, key)["delete"](key);
	this.size -= result ? 1 : 0;
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_mapCacheGet.js
/**
* Gets the map value for `key`.
*
* @private
* @name get
* @memberOf MapCache
* @param {string} key The key of the value to get.
* @returns {*} Returns the entry value.
*/
function mapCacheGet(key) {
	return getMapData(this, key).get(key);
}
//#endregion
//#region ../../node_modules/lodash-es/_mapCacheHas.js
/**
* Checks if a map value for `key` exists.
*
* @private
* @name has
* @memberOf MapCache
* @param {string} key The key of the entry to check.
* @returns {boolean} Returns `true` if an entry for `key` exists, else `false`.
*/
function mapCacheHas(key) {
	return getMapData(this, key).has(key);
}
//#endregion
//#region ../../node_modules/lodash-es/_mapCacheSet.js
/**
* Sets the map `key` to `value`.
*
* @private
* @name set
* @memberOf MapCache
* @param {string} key The key of the value to set.
* @param {*} value The value to set.
* @returns {Object} Returns the map cache instance.
*/
function mapCacheSet(key, value) {
	var data = getMapData(this, key), size = data.size;
	data.set(key, value);
	this.size += data.size == size ? 0 : 1;
	return this;
}
//#endregion
//#region ../../node_modules/lodash-es/_MapCache.js
/**
* Creates a map cache object to store key-value pairs.
*
* @private
* @constructor
* @param {Array} [entries] The key-value pairs to cache.
*/
function MapCache(entries) {
	var index = -1, length = entries == null ? 0 : entries.length;
	this.clear();
	while (++index < length) {
		var entry = entries[index];
		this.set(entry[0], entry[1]);
	}
}
MapCache.prototype.clear = mapCacheClear;
MapCache.prototype["delete"] = mapCacheDelete;
MapCache.prototype.get = mapCacheGet;
MapCache.prototype.has = mapCacheHas;
MapCache.prototype.set = mapCacheSet;
//#endregion
//#region ../../node_modules/lodash-es/_setCacheAdd.js
/** Used to stand-in for `undefined` hash values. */
var HASH_UNDEFINED = "__lodash_hash_undefined__";
/**
* Adds `value` to the array cache.
*
* @private
* @name add
* @memberOf SetCache
* @alias push
* @param {*} value The value to cache.
* @returns {Object} Returns the cache instance.
*/
function setCacheAdd(value) {
	this.__data__.set(value, HASH_UNDEFINED);
	return this;
}
//#endregion
//#region ../../node_modules/lodash-es/_setCacheHas.js
/**
* Checks if `value` is in the array cache.
*
* @private
* @name has
* @memberOf SetCache
* @param {*} value The value to search for.
* @returns {boolean} Returns `true` if `value` is found, else `false`.
*/
function setCacheHas(value) {
	return this.__data__.has(value);
}
//#endregion
//#region ../../node_modules/lodash-es/_SetCache.js
/**
*
* Creates an array cache object to store unique values.
*
* @private
* @constructor
* @param {Array} [values] The values to cache.
*/
function SetCache(values) {
	var index = -1, length = values == null ? 0 : values.length;
	this.__data__ = new MapCache();
	while (++index < length) this.add(values[index]);
}
SetCache.prototype.add = SetCache.prototype.push = setCacheAdd;
SetCache.prototype.has = setCacheHas;
//#endregion
//#region ../../node_modules/lodash-es/_baseFindIndex.js
/**
* The base implementation of `_.findIndex` and `_.findLastIndex` without
* support for iteratee shorthands.
*
* @private
* @param {Array} array The array to inspect.
* @param {Function} predicate The function invoked per iteration.
* @param {number} fromIndex The index to search from.
* @param {boolean} [fromRight] Specify iterating from right to left.
* @returns {number} Returns the index of the matched value, else `-1`.
*/
function baseFindIndex(array, predicate, fromIndex, fromRight) {
	var length = array.length, index = fromIndex + (fromRight ? 1 : -1);
	while (fromRight ? index-- : ++index < length) if (predicate(array[index], index, array)) return index;
	return -1;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsNaN.js
/**
* The base implementation of `_.isNaN` without support for number objects.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is `NaN`, else `false`.
*/
function baseIsNaN(value) {
	return value !== value;
}
//#endregion
//#region ../../node_modules/lodash-es/_strictIndexOf.js
/**
* A specialized version of `_.indexOf` which performs strict equality
* comparisons of values, i.e. `===`.
*
* @private
* @param {Array} array The array to inspect.
* @param {*} value The value to search for.
* @param {number} fromIndex The index to search from.
* @returns {number} Returns the index of the matched value, else `-1`.
*/
function strictIndexOf(array, value, fromIndex) {
	var index = fromIndex - 1, length = array.length;
	while (++index < length) if (array[index] === value) return index;
	return -1;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIndexOf.js
/**
* The base implementation of `_.indexOf` without `fromIndex` bounds checks.
*
* @private
* @param {Array} array The array to inspect.
* @param {*} value The value to search for.
* @param {number} fromIndex The index to search from.
* @returns {number} Returns the index of the matched value, else `-1`.
*/
function baseIndexOf(array, value, fromIndex) {
	return value === value ? strictIndexOf(array, value, fromIndex) : baseFindIndex(array, baseIsNaN, fromIndex);
}
//#endregion
//#region ../../node_modules/lodash-es/_arrayIncludes.js
/**
* A specialized version of `_.includes` for arrays without support for
* specifying an index to search from.
*
* @private
* @param {Array} [array] The array to inspect.
* @param {*} target The value to search for.
* @returns {boolean} Returns `true` if `target` is found, else `false`.
*/
function arrayIncludes(array, value) {
	return !!(array == null ? 0 : array.length) && baseIndexOf(array, value, 0) > -1;
}
//#endregion
//#region ../../node_modules/lodash-es/_arrayIncludesWith.js
/**
* This function is like `arrayIncludes` except that it accepts a comparator.
*
* @private
* @param {Array} [array] The array to inspect.
* @param {*} target The value to search for.
* @param {Function} comparator The comparator invoked per element.
* @returns {boolean} Returns `true` if `target` is found, else `false`.
*/
function arrayIncludesWith(array, value, comparator) {
	var index = -1, length = array == null ? 0 : array.length;
	while (++index < length) if (comparator(value, array[index])) return true;
	return false;
}
//#endregion
//#region ../../node_modules/lodash-es/_arrayMap.js
/**
* A specialized version of `_.map` for arrays without support for iteratee
* shorthands.
*
* @private
* @param {Array} [array] The array to iterate over.
* @param {Function} iteratee The function invoked per iteration.
* @returns {Array} Returns the new mapped array.
*/
function arrayMap(array, iteratee) {
	var index = -1, length = array == null ? 0 : array.length, result = Array(length);
	while (++index < length) result[index] = iteratee(array[index], index, array);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseUnary.js
/**
* The base implementation of `_.unary` without support for storing metadata.
*
* @private
* @param {Function} func The function to cap arguments for.
* @returns {Function} Returns the new capped function.
*/
function baseUnary(func) {
	return function(value) {
		return func(value);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_cacheHas.js
/**
* Checks if a `cache` value for `key` exists.
*
* @private
* @param {Object} cache The cache to query.
* @param {string} key The key of the entry to check.
* @returns {boolean} Returns `true` if an entry for `key` exists, else `false`.
*/
function cacheHas(cache, key) {
	return cache.has(key);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseDifference.js
/** Used as the size to enable large array optimizations. */
var LARGE_ARRAY_SIZE$2 = 200;
/**
* The base implementation of methods like `_.difference` without support
* for excluding multiple arrays or iteratee shorthands.
*
* @private
* @param {Array} array The array to inspect.
* @param {Array} values The values to exclude.
* @param {Function} [iteratee] The iteratee invoked per element.
* @param {Function} [comparator] The comparator invoked per element.
* @returns {Array} Returns the new array of filtered values.
*/
function baseDifference(array, values, iteratee, comparator) {
	var index = -1, includes = arrayIncludes, isCommon = true, length = array.length, result = [], valuesLength = values.length;
	if (!length) return result;
	if (iteratee) values = arrayMap(values, baseUnary(iteratee));
	if (comparator) {
		includes = arrayIncludesWith;
		isCommon = false;
	} else if (values.length >= LARGE_ARRAY_SIZE$2) {
		includes = cacheHas;
		isCommon = false;
		values = new SetCache(values);
	}
	outer: while (++index < length) {
		var value = array[index], computed = iteratee == null ? value : iteratee(value);
		value = comparator || value !== 0 ? value : 0;
		if (isCommon && computed === computed) {
			var valuesIndex = valuesLength;
			while (valuesIndex--) if (values[valuesIndex] === computed) continue outer;
			result.push(value);
		} else if (!includes(values, computed, comparator)) result.push(value);
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_arrayPush.js
/**
* Appends the elements of `values` to `array`.
*
* @private
* @param {Array} array The array to modify.
* @param {Array} values The values to append.
* @returns {Array} Returns `array`.
*/
function arrayPush(array, values) {
	var index = -1, length = values.length, offset = array.length;
	while (++index < length) array[offset + index] = values[index];
	return array;
}
//#endregion
//#region ../../node_modules/lodash-es/isObjectLike.js
/**
* Checks if `value` is object-like. A value is object-like if it's not `null`
* and has a `typeof` result of "object".
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is object-like, else `false`.
* @example
*
* _.isObjectLike({});
* // => true
*
* _.isObjectLike([1, 2, 3]);
* // => true
*
* _.isObjectLike(_.noop);
* // => false
*
* _.isObjectLike(null);
* // => false
*/
function isObjectLike(value) {
	return value != null && typeof value == "object";
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsArguments.js
/** `Object#toString` result references. */
var argsTag$2 = "[object Arguments]";
/**
* The base implementation of `_.isArguments`.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is an `arguments` object,
*/
function baseIsArguments(value) {
	return isObjectLike(value) && baseGetTag(value) == argsTag$2;
}
//#endregion
//#region ../../node_modules/lodash-es/isArguments.js
/** Used for built-in method references. */
var objectProto$1 = Object.prototype;
/** Used to check objects for own properties. */
var hasOwnProperty$4 = objectProto$1.hasOwnProperty;
/** Built-in value references. */
var propertyIsEnumerable$1 = objectProto$1.propertyIsEnumerable;
/**
* Checks if `value` is likely an `arguments` object.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is an `arguments` object,
*  else `false`.
* @example
*
* _.isArguments(function() { return arguments; }());
* // => true
*
* _.isArguments([1, 2, 3]);
* // => false
*/
var isArguments = baseIsArguments(function() {
	return arguments;
}()) ? baseIsArguments : function(value) {
	return isObjectLike(value) && hasOwnProperty$4.call(value, "callee") && !propertyIsEnumerable$1.call(value, "callee");
};
//#endregion
//#region ../../node_modules/lodash-es/isArray.js
/**
* Checks if `value` is classified as an `Array` object.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is an array, else `false`.
* @example
*
* _.isArray([1, 2, 3]);
* // => true
*
* _.isArray(document.body.children);
* // => false
*
* _.isArray('abc');
* // => false
*
* _.isArray(_.noop);
* // => false
*/
var isArray = Array.isArray;
//#endregion
//#region ../../node_modules/lodash-es/_isFlattenable.js
/** Built-in value references. */
var spreadableSymbol = Symbol$1 ? Symbol$1.isConcatSpreadable : void 0;
/**
* Checks if `value` is a flattenable `arguments` object or array.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is flattenable, else `false`.
*/
function isFlattenable(value) {
	return isArray(value) || isArguments(value) || !!(spreadableSymbol && value && value[spreadableSymbol]);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseFlatten.js
/**
* The base implementation of `_.flatten` with support for restricting flattening.
*
* @private
* @param {Array} array The array to flatten.
* @param {number} depth The maximum recursion depth.
* @param {boolean} [predicate=isFlattenable] The function invoked per iteration.
* @param {boolean} [isStrict] Restrict to values that pass `predicate` checks.
* @param {Array} [result=[]] The initial result value.
* @returns {Array} Returns the new flattened array.
*/
function baseFlatten(array, depth, predicate, isStrict, result) {
	var index = -1, length = array.length;
	predicate || (predicate = isFlattenable);
	result || (result = []);
	while (++index < length) {
		var value = array[index];
		if (depth > 0 && predicate(value)) if (depth > 1) baseFlatten(value, depth - 1, predicate, isStrict, result);
		else arrayPush(result, value);
		else if (!isStrict) result[result.length] = value;
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/identity.js
/**
* This method returns the first argument it receives.
*
* @static
* @since 0.1.0
* @memberOf _
* @category Util
* @param {*} value Any value.
* @returns {*} Returns `value`.
* @example
*
* var object = { 'a': 1 };
*
* console.log(_.identity(object) === object);
* // => true
*/
function identity(value) {
	return value;
}
//#endregion
//#region ../../node_modules/lodash-es/_apply.js
/**
* A faster alternative to `Function#apply`, this function invokes `func`
* with the `this` binding of `thisArg` and the arguments of `args`.
*
* @private
* @param {Function} func The function to invoke.
* @param {*} thisArg The `this` binding of `func`.
* @param {Array} args The arguments to invoke `func` with.
* @returns {*} Returns the result of `func`.
*/
function apply(func, thisArg, args) {
	switch (args.length) {
		case 0: return func.call(thisArg);
		case 1: return func.call(thisArg, args[0]);
		case 2: return func.call(thisArg, args[0], args[1]);
		case 3: return func.call(thisArg, args[0], args[1], args[2]);
	}
	return func.apply(thisArg, args);
}
//#endregion
//#region ../../node_modules/lodash-es/_overRest.js
var nativeMax$3 = Math.max;
/**
* A specialized version of `baseRest` which transforms the rest array.
*
* @private
* @param {Function} func The function to apply a rest parameter to.
* @param {number} [start=func.length-1] The start position of the rest parameter.
* @param {Function} transform The rest array transform.
* @returns {Function} Returns the new function.
*/
function overRest(func, start, transform) {
	start = nativeMax$3(start === void 0 ? func.length - 1 : start, 0);
	return function() {
		var args = arguments, index = -1, length = nativeMax$3(args.length - start, 0), array = Array(length);
		while (++index < length) array[index] = args[start + index];
		index = -1;
		var otherArgs = Array(start + 1);
		while (++index < start) otherArgs[index] = args[index];
		otherArgs[start] = transform(array);
		return apply(func, this, otherArgs);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/constant.js
/**
* Creates a function that returns `value`.
*
* @static
* @memberOf _
* @since 2.4.0
* @category Util
* @param {*} value The value to return from the new function.
* @returns {Function} Returns the new constant function.
* @example
*
* var objects = _.times(2, _.constant({ 'a': 1 }));
*
* console.log(objects);
* // => [{ 'a': 1 }, { 'a': 1 }]
*
* console.log(objects[0] === objects[1]);
* // => true
*/
function constant(value) {
	return function() {
		return value;
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_defineProperty.js
var defineProperty = function() {
	try {
		var func = getNative(Object, "defineProperty");
		func({}, "", {});
		return func;
	} catch (e) {}
}();
//#endregion
//#region ../../node_modules/lodash-es/_baseSetToString.js
/**
* The base implementation of `setToString` without support for hot loop shorting.
*
* @private
* @param {Function} func The function to modify.
* @param {Function} string The `toString` result.
* @returns {Function} Returns `func`.
*/
var baseSetToString = !defineProperty ? identity : function(func, string) {
	return defineProperty(func, "toString", {
		"configurable": true,
		"enumerable": false,
		"value": constant(string),
		"writable": true
	});
};
//#endregion
//#region ../../node_modules/lodash-es/_shortOut.js
/** Used to detect hot functions by number of calls within a span of milliseconds. */
var HOT_COUNT = 800, HOT_SPAN = 16;
var nativeNow = Date.now;
/**
* Creates a function that'll short out and invoke `identity` instead
* of `func` when it's called `HOT_COUNT` or more times in `HOT_SPAN`
* milliseconds.
*
* @private
* @param {Function} func The function to restrict.
* @returns {Function} Returns the new shortable function.
*/
function shortOut(func) {
	var count = 0, lastCalled = 0;
	return function() {
		var stamp = nativeNow(), remaining = HOT_SPAN - (stamp - lastCalled);
		lastCalled = stamp;
		if (remaining > 0) {
			if (++count >= HOT_COUNT) return arguments[0];
		} else count = 0;
		return func.apply(void 0, arguments);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_setToString.js
/**
* Sets the `toString` method of `func` to return `string`.
*
* @private
* @param {Function} func The function to modify.
* @param {Function} string The `toString` result.
* @returns {Function} Returns `func`.
*/
var setToString = shortOut(baseSetToString);
//#endregion
//#region ../../node_modules/lodash-es/_baseRest.js
/**
* The base implementation of `_.rest` which doesn't validate or coerce arguments.
*
* @private
* @param {Function} func The function to apply a rest parameter to.
* @param {number} [start=func.length-1] The start position of the rest parameter.
* @returns {Function} Returns the new function.
*/
function baseRest(func, start) {
	return setToString(overRest(func, start, identity), func + "");
}
//#endregion
//#region ../../node_modules/lodash-es/isLength.js
/** Used as references for various `Number` constants. */
var MAX_SAFE_INTEGER$1 = 9007199254740991;
/**
* Checks if `value` is a valid array-like length.
*
* **Note:** This method is loosely based on
* [`ToLength`](http://ecma-international.org/ecma-262/7.0/#sec-tolength).
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a valid length, else `false`.
* @example
*
* _.isLength(3);
* // => true
*
* _.isLength(Number.MIN_VALUE);
* // => false
*
* _.isLength(Infinity);
* // => false
*
* _.isLength('3');
* // => false
*/
function isLength(value) {
	return typeof value == "number" && value > -1 && value % 1 == 0 && value <= MAX_SAFE_INTEGER$1;
}
//#endregion
//#region ../../node_modules/lodash-es/isArrayLike.js
/**
* Checks if `value` is array-like. A value is considered array-like if it's
* not a function and has a `value.length` that's an integer greater than or
* equal to `0` and less than or equal to `Number.MAX_SAFE_INTEGER`.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is array-like, else `false`.
* @example
*
* _.isArrayLike([1, 2, 3]);
* // => true
*
* _.isArrayLike(document.body.children);
* // => true
*
* _.isArrayLike('abc');
* // => true
*
* _.isArrayLike(_.noop);
* // => false
*/
function isArrayLike(value) {
	return value != null && isLength(value.length) && !isFunction(value);
}
//#endregion
//#region ../../node_modules/lodash-es/isArrayLikeObject.js
/**
* This method is like `_.isArrayLike` except that it also checks if `value`
* is an object.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is an array-like object,
*  else `false`.
* @example
*
* _.isArrayLikeObject([1, 2, 3]);
* // => true
*
* _.isArrayLikeObject(document.body.children);
* // => true
*
* _.isArrayLikeObject('abc');
* // => false
*
* _.isArrayLikeObject(_.noop);
* // => false
*/
function isArrayLikeObject(value) {
	return isObjectLike(value) && isArrayLike(value);
}
//#endregion
//#region ../../node_modules/lodash-es/last.js
/**
* Gets the last element of `array`.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Array
* @param {Array} array The array to query.
* @returns {*} Returns the last element of `array`.
* @example
*
* _.last([1, 2, 3]);
* // => 3
*/
function last(array) {
	var length = array == null ? 0 : array.length;
	return length ? array[length - 1] : void 0;
}
//#endregion
//#region ../../node_modules/lodash-es/differenceWith.js
/**
* This method is like `_.difference` except that it accepts `comparator`
* which is invoked to compare elements of `array` to `values`. The order and
* references of result values are determined by the first array. The comparator
* is invoked with two arguments: (arrVal, othVal).
*
* **Note:** Unlike `_.pullAllWith`, this method returns a new array.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Array
* @param {Array} array The array to inspect.
* @param {...Array} [values] The values to exclude.
* @param {Function} [comparator] The comparator invoked per element.
* @returns {Array} Returns the new array of filtered values.
* @example
*
* var objects = [{ 'x': 1, 'y': 2 }, { 'x': 2, 'y': 1 }];
*
* _.differenceWith(objects, [{ 'x': 1, 'y': 2 }], _.isEqual);
* // => [{ 'x': 2, 'y': 1 }]
*/
var differenceWith = baseRest(function(array, values) {
	var comparator = last(values);
	if (isArrayLikeObject(comparator)) comparator = void 0;
	return isArrayLikeObject(array) ? baseDifference(array, baseFlatten(values, 1, isArrayLikeObject, true), void 0, comparator) : [];
});
//#endregion
//#region ../../node_modules/lodash-es/_Set.js
var Set$1 = getNative(root, "Set");
//#endregion
//#region ../../node_modules/lodash-es/noop.js
/**
* This method returns `undefined`.
*
* @static
* @memberOf _
* @since 2.3.0
* @category Util
* @example
*
* _.times(2, _.noop);
* // => [undefined, undefined]
*/
function noop() {}
//#endregion
//#region ../../node_modules/lodash-es/_setToArray.js
/**
* Converts `set` to an array of its values.
*
* @private
* @param {Object} set The set to convert.
* @returns {Array} Returns the values.
*/
function setToArray(set) {
	var index = -1, result = Array(set.size);
	set.forEach(function(value) {
		result[++index] = value;
	});
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_createSet.js
/**
* Creates a set object of `values`.
*
* @private
* @param {Array} values The values to add to the set.
* @returns {Object} Returns the new set.
*/
var createSet = !(Set$1 && 1 / setToArray(new Set$1([, -0]))[1] == Infinity) ? noop : function(values) {
	return new Set$1(values);
};
//#endregion
//#region ../../node_modules/lodash-es/_baseUniq.js
/** Used as the size to enable large array optimizations. */
var LARGE_ARRAY_SIZE$1 = 200;
/**
* The base implementation of `_.uniqBy` without support for iteratee shorthands.
*
* @private
* @param {Array} array The array to inspect.
* @param {Function} [iteratee] The iteratee invoked per element.
* @param {Function} [comparator] The comparator invoked per element.
* @returns {Array} Returns the new duplicate free array.
*/
function baseUniq(array, iteratee, comparator) {
	var index = -1, includes = arrayIncludes, length = array.length, isCommon = true, result = [], seen = result;
	if (comparator) {
		isCommon = false;
		includes = arrayIncludesWith;
	} else if (length >= LARGE_ARRAY_SIZE$1) {
		var set = iteratee ? null : createSet(array);
		if (set) return setToArray(set);
		isCommon = false;
		includes = cacheHas;
		seen = new SetCache();
	} else seen = iteratee ? [] : result;
	outer: while (++index < length) {
		var value = array[index], computed = iteratee ? iteratee(value) : value;
		value = comparator || value !== 0 ? value : 0;
		if (isCommon && computed === computed) {
			var seenIndex = seen.length;
			while (seenIndex--) if (seen[seenIndex] === computed) continue outer;
			if (iteratee) seen.push(computed);
			result.push(value);
		} else if (!includes(seen, computed, comparator)) {
			if (seen !== result) seen.push(computed);
			result.push(value);
		}
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/unionWith.js
/**
* This method is like `_.union` except that it accepts `comparator` which
* is invoked to compare elements of `arrays`. Result values are chosen from
* the first array in which the value occurs. The comparator is invoked
* with two arguments: (arrVal, othVal).
*
* @static
* @memberOf _
* @since 4.0.0
* @category Array
* @param {...Array} [arrays] The arrays to inspect.
* @param {Function} [comparator] The comparator invoked per element.
* @returns {Array} Returns the new array of combined values.
* @example
*
* var objects = [{ 'x': 1, 'y': 2 }, { 'x': 2, 'y': 1 }];
* var others = [{ 'x': 1, 'y': 1 }, { 'x': 1, 'y': 2 }];
*
* _.unionWith(objects, others, _.isEqual);
* // => [{ 'x': 1, 'y': 2 }, { 'x': 2, 'y': 1 }, { 'x': 1, 'y': 1 }]
*/
var unionWith = baseRest(function(arrays) {
	var comparator = last(arrays);
	comparator = typeof comparator == "function" ? comparator : void 0;
	return baseUniq(baseFlatten(arrays, 1, isArrayLikeObject, true), void 0, comparator);
});
//#endregion
//#region ../../node_modules/es-errors/type.js
var require_type = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./type')} */
	module.exports = TypeError;
}));
//#endregion
//#region (ignored) ../../node_modules/object-inspect/util.inspect.js
var require_util_inspect = /* @__PURE__ */ __commonJSMin((() => {}));
//#endregion
//#region ../../node_modules/object-inspect/index.js
var require_object_inspect = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var hasMap = typeof Map === "function" && Map.prototype;
	var mapSizeDescriptor = Object.getOwnPropertyDescriptor && hasMap ? Object.getOwnPropertyDescriptor(Map.prototype, "size") : null;
	var mapSize = hasMap && mapSizeDescriptor && typeof mapSizeDescriptor.get === "function" ? mapSizeDescriptor.get : null;
	var mapForEach = hasMap && Map.prototype.forEach;
	var hasSet = typeof Set === "function" && Set.prototype;
	var setSizeDescriptor = Object.getOwnPropertyDescriptor && hasSet ? Object.getOwnPropertyDescriptor(Set.prototype, "size") : null;
	var setSize = hasSet && setSizeDescriptor && typeof setSizeDescriptor.get === "function" ? setSizeDescriptor.get : null;
	var setForEach = hasSet && Set.prototype.forEach;
	var weakMapHas = typeof WeakMap === "function" && WeakMap.prototype ? WeakMap.prototype.has : null;
	var weakSetHas = typeof WeakSet === "function" && WeakSet.prototype ? WeakSet.prototype.has : null;
	var weakRefDeref = typeof WeakRef === "function" && WeakRef.prototype ? WeakRef.prototype.deref : null;
	var booleanValueOf = Boolean.prototype.valueOf;
	var objectToString = Object.prototype.toString;
	var functionToString = Function.prototype.toString;
	var $match = String.prototype.match;
	var $slice = String.prototype.slice;
	var $replace = String.prototype.replace;
	var $toUpperCase = String.prototype.toUpperCase;
	var $toLowerCase = String.prototype.toLowerCase;
	var $test = RegExp.prototype.test;
	var $concat = Array.prototype.concat;
	var $join = Array.prototype.join;
	var $arrSlice = Array.prototype.slice;
	var $floor = Math.floor;
	var bigIntValueOf = typeof BigInt === "function" ? BigInt.prototype.valueOf : null;
	var gOPS = Object.getOwnPropertySymbols;
	var symToString = typeof Symbol === "function" && typeof Symbol.iterator === "symbol" ? Symbol.prototype.toString : null;
	var hasShammedSymbols = typeof Symbol === "function" && typeof Symbol.iterator === "object";
	var toStringTag = typeof Symbol === "function" && Symbol.toStringTag && (typeof Symbol.toStringTag === hasShammedSymbols ? "object" : "symbol") ? Symbol.toStringTag : null;
	var isEnumerable = Object.prototype.propertyIsEnumerable;
	var gPO = (typeof Reflect === "function" ? Reflect.getPrototypeOf : Object.getPrototypeOf) || ([].__proto__ === Array.prototype ? function(O) {
		return O.__proto__;
	} : null);
	function addNumericSeparator(num, str) {
		if (num === Infinity || num === -Infinity || num !== num || num && num > -1e3 && num < 1e3 || $test.call(/e/, str)) return str;
		var sepRegex = /[0-9](?=(?:[0-9]{3})+(?![0-9]))/g;
		if (typeof num === "number") {
			var int = num < 0 ? -$floor(-num) : $floor(num);
			if (int !== num) {
				var intStr = String(int);
				var dec = $slice.call(str, intStr.length + 1);
				return $replace.call(intStr, sepRegex, "$&_") + "." + $replace.call($replace.call(dec, /([0-9]{3})/g, "$&_"), /_$/, "");
			}
		}
		return $replace.call(str, sepRegex, "$&_");
	}
	var utilInspect = require_util_inspect();
	var inspectCustom = utilInspect.custom;
	var inspectSymbol = isSymbol(inspectCustom) ? inspectCustom : null;
	var quotes = {
		__proto__: null,
		"double": "\"",
		single: "'"
	};
	var quoteREs = {
		__proto__: null,
		"double": /(["\\])/g,
		single: /(['\\])/g
	};
	module.exports = function inspect_(obj, options, depth, seen) {
		var opts = options || {};
		if (has(opts, "quoteStyle") && !has(quotes, opts.quoteStyle)) throw new TypeError("option \"quoteStyle\" must be \"single\" or \"double\"");
		if (has(opts, "maxStringLength") && (typeof opts.maxStringLength === "number" ? opts.maxStringLength < 0 && opts.maxStringLength !== Infinity : opts.maxStringLength !== null)) throw new TypeError("option \"maxStringLength\", if provided, must be a positive integer, Infinity, or `null`");
		var customInspect = has(opts, "customInspect") ? opts.customInspect : true;
		if (typeof customInspect !== "boolean" && customInspect !== "symbol") throw new TypeError("option \"customInspect\", if provided, must be `true`, `false`, or `'symbol'`");
		if (has(opts, "indent") && opts.indent !== null && opts.indent !== "	" && !(parseInt(opts.indent, 10) === opts.indent && opts.indent > 0)) throw new TypeError("option \"indent\" must be \"\\t\", an integer > 0, or `null`");
		if (has(opts, "numericSeparator") && typeof opts.numericSeparator !== "boolean") throw new TypeError("option \"numericSeparator\", if provided, must be `true` or `false`");
		var numericSeparator = opts.numericSeparator;
		if (typeof obj === "undefined") return "undefined";
		if (obj === null) return "null";
		if (typeof obj === "boolean") return obj ? "true" : "false";
		if (typeof obj === "string") return inspectString(obj, opts);
		if (typeof obj === "number") {
			if (obj === 0) return Infinity / obj > 0 ? "0" : "-0";
			var str = String(obj);
			return numericSeparator ? addNumericSeparator(obj, str) : str;
		}
		if (typeof obj === "bigint") {
			var bigIntStr = String(obj) + "n";
			return numericSeparator ? addNumericSeparator(obj, bigIntStr) : bigIntStr;
		}
		var maxDepth = typeof opts.depth === "undefined" ? 5 : opts.depth;
		if (typeof depth === "undefined") depth = 0;
		if (depth >= maxDepth && maxDepth > 0 && typeof obj === "object") return isArray(obj) ? "[Array]" : "[Object]";
		var indent = getIndent(opts, depth);
		if (typeof seen === "undefined") seen = [];
		else if (indexOf(seen, obj) >= 0) return "[Circular]";
		function inspect(value, from, noIndent) {
			if (from) {
				seen = $arrSlice.call(seen);
				seen.push(from);
			}
			if (noIndent) {
				var newOpts = { depth: opts.depth };
				if (has(opts, "quoteStyle")) newOpts.quoteStyle = opts.quoteStyle;
				return inspect_(value, newOpts, depth + 1, seen);
			}
			return inspect_(value, opts, depth + 1, seen);
		}
		if (typeof obj === "function" && !isRegExp(obj)) {
			var name = nameOf(obj);
			var keys = arrObjKeys(obj, inspect);
			return "[Function" + (name ? ": " + name : " (anonymous)") + "]" + (keys.length > 0 ? " { " + $join.call(keys, ", ") + " }" : "");
		}
		if (isSymbol(obj)) {
			var symString = hasShammedSymbols ? $replace.call(String(obj), /^(Symbol\(.*\))_[^)]*$/, "$1") : symToString.call(obj);
			return typeof obj === "object" && !hasShammedSymbols ? markBoxed(symString) : symString;
		}
		if (isElement(obj)) {
			var s = "<" + $toLowerCase.call(String(obj.nodeName));
			var attrs = obj.attributes || [];
			for (var i = 0; i < attrs.length; i++) s += " " + attrs[i].name + "=" + wrapQuotes(quote(attrs[i].value), "double", opts);
			s += ">";
			if (obj.childNodes && obj.childNodes.length) s += "...";
			s += "</" + $toLowerCase.call(String(obj.nodeName)) + ">";
			return s;
		}
		if (isArray(obj)) {
			if (obj.length === 0) return "[]";
			var xs = arrObjKeys(obj, inspect);
			if (indent && !singleLineValues(xs)) return "[" + indentedJoin(xs, indent) + "]";
			return "[ " + $join.call(xs, ", ") + " ]";
		}
		if (isError(obj)) {
			var parts = arrObjKeys(obj, inspect);
			if (!("cause" in Error.prototype) && "cause" in obj && !isEnumerable.call(obj, "cause")) return "{ [" + String(obj) + "] " + $join.call($concat.call("[cause]: " + inspect(obj.cause), parts), ", ") + " }";
			if (parts.length === 0) return "[" + String(obj) + "]";
			return "{ [" + String(obj) + "] " + $join.call(parts, ", ") + " }";
		}
		if (typeof obj === "object" && customInspect) {
			if (inspectSymbol && typeof obj[inspectSymbol] === "function" && utilInspect) return utilInspect(obj, { depth: maxDepth - depth });
			else if (customInspect !== "symbol" && typeof obj.inspect === "function") return obj.inspect();
		}
		if (isMap(obj)) {
			var mapParts = [];
			if (mapForEach) mapForEach.call(obj, function(value, key) {
				mapParts.push(inspect(key, obj, true) + " => " + inspect(value, obj));
			});
			return collectionOf("Map", mapSize.call(obj), mapParts, indent);
		}
		if (isSet(obj)) {
			var setParts = [];
			if (setForEach) setForEach.call(obj, function(value) {
				setParts.push(inspect(value, obj));
			});
			return collectionOf("Set", setSize.call(obj), setParts, indent);
		}
		if (isWeakMap(obj)) return weakCollectionOf("WeakMap");
		if (isWeakSet(obj)) return weakCollectionOf("WeakSet");
		if (isWeakRef(obj)) return weakCollectionOf("WeakRef");
		if (isNumber(obj)) return markBoxed(inspect(Number(obj)));
		if (isBigInt(obj)) return markBoxed(inspect(bigIntValueOf.call(obj)));
		if (isBoolean(obj)) return markBoxed(booleanValueOf.call(obj));
		if (isString(obj)) return markBoxed(inspect(String(obj)));
		if (typeof window !== "undefined" && obj === window) return "{ [object Window] }";
		if (typeof globalThis !== "undefined" && obj === globalThis || typeof global !== "undefined" && obj === global) return "{ [object globalThis] }";
		if (!isDate(obj) && !isRegExp(obj)) {
			var ys = arrObjKeys(obj, inspect);
			var isPlainObject = gPO ? gPO(obj) === Object.prototype : obj instanceof Object || obj.constructor === Object;
			var protoTag = obj instanceof Object ? "" : "null prototype";
			var stringTag = !isPlainObject && toStringTag && Object(obj) === obj && toStringTag in obj ? $slice.call(toStr(obj), 8, -1) : protoTag ? "Object" : "";
			var tag = (isPlainObject || typeof obj.constructor !== "function" ? "" : obj.constructor.name ? obj.constructor.name + " " : "") + (stringTag || protoTag ? "[" + $join.call($concat.call([], stringTag || [], protoTag || []), ": ") + "] " : "");
			if (ys.length === 0) return tag + "{}";
			if (indent) return tag + "{" + indentedJoin(ys, indent) + "}";
			return tag + "{ " + $join.call(ys, ", ") + " }";
		}
		return String(obj);
	};
	function wrapQuotes(s, defaultStyle, opts) {
		var quoteChar = quotes[opts.quoteStyle || defaultStyle];
		return quoteChar + s + quoteChar;
	}
	function quote(s) {
		return $replace.call(String(s), /"/g, "&quot;");
	}
	function canTrustToString(obj) {
		return !toStringTag || !(typeof obj === "object" && (toStringTag in obj || typeof obj[toStringTag] !== "undefined"));
	}
	function isArray(obj) {
		return toStr(obj) === "[object Array]" && canTrustToString(obj);
	}
	function isDate(obj) {
		return toStr(obj) === "[object Date]" && canTrustToString(obj);
	}
	function isRegExp(obj) {
		return toStr(obj) === "[object RegExp]" && canTrustToString(obj);
	}
	function isError(obj) {
		return toStr(obj) === "[object Error]" && canTrustToString(obj);
	}
	function isString(obj) {
		return toStr(obj) === "[object String]" && canTrustToString(obj);
	}
	function isNumber(obj) {
		return toStr(obj) === "[object Number]" && canTrustToString(obj);
	}
	function isBoolean(obj) {
		return toStr(obj) === "[object Boolean]" && canTrustToString(obj);
	}
	function isSymbol(obj) {
		if (hasShammedSymbols) return obj && typeof obj === "object" && obj instanceof Symbol;
		if (typeof obj === "symbol") return true;
		if (!obj || typeof obj !== "object" || !symToString) return false;
		try {
			symToString.call(obj);
			return true;
		} catch (e) {}
		return false;
	}
	function isBigInt(obj) {
		if (!obj || typeof obj !== "object" || !bigIntValueOf) return false;
		try {
			bigIntValueOf.call(obj);
			return true;
		} catch (e) {}
		return false;
	}
	var hasOwn = Object.prototype.hasOwnProperty || function(key) {
		return key in this;
	};
	function has(obj, key) {
		return hasOwn.call(obj, key);
	}
	function toStr(obj) {
		return objectToString.call(obj);
	}
	function nameOf(f) {
		if (f.name) return f.name;
		var m = $match.call(functionToString.call(f), /^function\s*([\w$]+)/);
		if (m) return m[1];
		return null;
	}
	function indexOf(xs, x) {
		if (xs.indexOf) return xs.indexOf(x);
		for (var i = 0, l = xs.length; i < l; i++) if (xs[i] === x) return i;
		return -1;
	}
	function isMap(x) {
		if (!mapSize || !x || typeof x !== "object") return false;
		try {
			mapSize.call(x);
			try {
				setSize.call(x);
			} catch (s) {
				return true;
			}
			return x instanceof Map;
		} catch (e) {}
		return false;
	}
	function isWeakMap(x) {
		if (!weakMapHas || !x || typeof x !== "object") return false;
		try {
			weakMapHas.call(x, weakMapHas);
			try {
				weakSetHas.call(x, weakSetHas);
			} catch (s) {
				return true;
			}
			return x instanceof WeakMap;
		} catch (e) {}
		return false;
	}
	function isWeakRef(x) {
		if (!weakRefDeref || !x || typeof x !== "object") return false;
		try {
			weakRefDeref.call(x);
			return true;
		} catch (e) {}
		return false;
	}
	function isSet(x) {
		if (!setSize || !x || typeof x !== "object") return false;
		try {
			setSize.call(x);
			try {
				mapSize.call(x);
			} catch (m) {
				return true;
			}
			return x instanceof Set;
		} catch (e) {}
		return false;
	}
	function isWeakSet(x) {
		if (!weakSetHas || !x || typeof x !== "object") return false;
		try {
			weakSetHas.call(x, weakSetHas);
			try {
				weakMapHas.call(x, weakMapHas);
			} catch (s) {
				return true;
			}
			return x instanceof WeakSet;
		} catch (e) {}
		return false;
	}
	function isElement(x) {
		if (!x || typeof x !== "object") return false;
		if (typeof HTMLElement !== "undefined" && x instanceof HTMLElement) return true;
		return typeof x.nodeName === "string" && typeof x.getAttribute === "function";
	}
	function inspectString(str, opts) {
		if (str.length > opts.maxStringLength) {
			var remaining = str.length - opts.maxStringLength;
			var trailer = "... " + remaining + " more character" + (remaining > 1 ? "s" : "");
			return inspectString($slice.call(str, 0, opts.maxStringLength), opts) + trailer;
		}
		var quoteRE = quoteREs[opts.quoteStyle || "single"];
		quoteRE.lastIndex = 0;
		return wrapQuotes($replace.call($replace.call(str, quoteRE, "\\$1"), /[\x00-\x1f]/g, lowbyte), "single", opts);
	}
	function lowbyte(c) {
		var n = c.charCodeAt(0);
		var x = {
			8: "b",
			9: "t",
			10: "n",
			12: "f",
			13: "r"
		}[n];
		if (x) return "\\" + x;
		return "\\x" + (n < 16 ? "0" : "") + $toUpperCase.call(n.toString(16));
	}
	function markBoxed(str) {
		return "Object(" + str + ")";
	}
	function weakCollectionOf(type) {
		return type + " { ? }";
	}
	function collectionOf(type, size, entries, indent) {
		var joinedEntries = indent ? indentedJoin(entries, indent) : $join.call(entries, ", ");
		return type + " (" + size + ") {" + joinedEntries + "}";
	}
	function singleLineValues(xs) {
		for (var i = 0; i < xs.length; i++) if (indexOf(xs[i], "\n") >= 0) return false;
		return true;
	}
	function getIndent(opts, depth) {
		var baseIndent;
		if (opts.indent === "	") baseIndent = "	";
		else if (typeof opts.indent === "number" && opts.indent > 0) baseIndent = $join.call(Array(opts.indent + 1), " ");
		else return null;
		return {
			base: baseIndent,
			prev: $join.call(Array(depth + 1), baseIndent)
		};
	}
	function indentedJoin(xs, indent) {
		if (xs.length === 0) return "";
		var lineJoiner = "\n" + indent.prev + indent.base;
		return lineJoiner + $join.call(xs, "," + lineJoiner) + "\n" + indent.prev;
	}
	function arrObjKeys(obj, inspect) {
		var isArr = isArray(obj);
		var xs = [];
		if (isArr) {
			xs.length = obj.length;
			for (var i = 0; i < obj.length; i++) xs[i] = has(obj, i) ? inspect(obj[i], obj) : "";
		}
		var syms = typeof gOPS === "function" ? gOPS(obj) : [];
		var symMap;
		if (hasShammedSymbols) {
			symMap = {};
			for (var k = 0; k < syms.length; k++) symMap["$" + syms[k]] = syms[k];
		}
		for (var key in obj) {
			if (!has(obj, key)) continue;
			if (isArr && String(Number(key)) === key && key < obj.length) continue;
			if (hasShammedSymbols && symMap["$" + key] instanceof Symbol) continue;
			else if ($test.call(/[^\w$]/, key)) xs.push(inspect(key, obj) + ": " + inspect(obj[key], obj));
			else xs.push(key + ": " + inspect(obj[key], obj));
		}
		if (typeof gOPS === "function") {
			for (var j = 0; j < syms.length; j++) if (isEnumerable.call(obj, syms[j])) xs.push("[" + inspect(syms[j]) + "]: " + inspect(obj[syms[j]], obj));
		}
		return xs;
	}
}));
//#endregion
//#region ../../node_modules/side-channel-list/index.js
var require_side_channel_list = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var inspect = require_object_inspect();
	var $TypeError = require_type();
	/** @type {import('./list.d.ts').listGetNode} */
	var listGetNode = function(list, key, isDelete) {
		/** @type {typeof list | NonNullable<(typeof list)['next']>} */
		var prev = list;
		/** @type {(typeof list)['next']} */
		var curr;
		for (; (curr = prev.next) != null; prev = curr) if (curr.key === key) {
			prev.next = curr.next;
			if (!isDelete) {
				curr.next = list.next;
				list.next = curr;
			}
			return curr;
		}
	};
	/** @type {import('./list.d.ts').listGet} */
	var listGet = function(objects, key) {
		if (!objects) return;
		var node = listGetNode(objects, key);
		return node && node.value;
	};
	/** @type {import('./list.d.ts').listSet} */
	var listSet = function(objects, key, value) {
		var node = listGetNode(objects, key);
		if (node) node.value = value;
		else objects.next = {
			key,
			next: objects.next,
			value
		};
	};
	/** @type {import('./list.d.ts').listHas} */
	var listHas = function(objects, key) {
		if (!objects) return false;
		return !!listGetNode(objects, key);
	};
	/** @type {import('./list.d.ts').listDelete} */
	var listDelete = function(objects, key) {
		if (objects) return listGetNode(objects, key, true);
	};
	/** @type {import('.')} */
	module.exports = function getSideChannelList() {
		/** @typedef {ReturnType<typeof getSideChannelList>} Channel */
		/** @typedef {Parameters<Channel['get']>[0]} K */
		/** @typedef {Parameters<Channel['set']>[1]} V */
		/** @type {import('./list.d.ts').RootNode<V, K> | undefined} */ var $o;
		/** @type {Channel} */
		var channel = {
			assert: function(key) {
				if (!channel.has(key)) throw new $TypeError("Side channel does not contain " + inspect(key));
			},
			"delete": function(key) {
				var deletedNode = listDelete($o, key);
				if (deletedNode && $o && !$o.next) $o = void 0;
				return !!deletedNode;
			},
			get: function(key) {
				return listGet($o, key);
			},
			has: function(key) {
				return listHas($o, key);
			},
			set: function(key, value) {
				if (!$o) $o = { next: void 0 };
				listSet($o, key, value);
			}
		};
		return channel;
	};
}));
//#endregion
//#region ../../node_modules/es-object-atoms/index.js
var require_es_object_atoms = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('.')} */
	module.exports = Object;
}));
//#endregion
//#region ../../node_modules/es-errors/index.js
var require_es_errors = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('.')} */
	module.exports = Error;
}));
//#endregion
//#region ../../node_modules/es-errors/eval.js
var require_eval = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./eval')} */
	module.exports = EvalError;
}));
//#endregion
//#region ../../node_modules/es-errors/range.js
var require_range = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./range')} */
	module.exports = RangeError;
}));
//#endregion
//#region ../../node_modules/es-errors/ref.js
var require_ref = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./ref')} */
	module.exports = ReferenceError;
}));
//#endregion
//#region ../../node_modules/es-errors/syntax.js
var require_syntax = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./syntax')} */
	module.exports = SyntaxError;
}));
//#endregion
//#region ../../node_modules/es-errors/uri.js
var require_uri = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./uri')} */
	module.exports = URIError;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/abs.js
var require_abs = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./abs')} */
	module.exports = Math.abs;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/floor.js
var require_floor = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./floor')} */
	module.exports = Math.floor;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/max.js
var require_max = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./max')} */
	module.exports = Math.max;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/min.js
var require_min = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./min')} */
	module.exports = Math.min;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/pow.js
var require_pow = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./pow')} */
	module.exports = Math.pow;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/round.js
var require_round = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./round')} */
	module.exports = Math.round;
}));
//#endregion
//#region ../../node_modules/math-intrinsics/isNaN.js
var require_isNaN = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./isNaN')} */
	module.exports = Number.isNaN || function isNaN(a) {
		return a !== a;
	};
}));
//#endregion
//#region ../../node_modules/math-intrinsics/sign.js
var require_sign = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var $isNaN = require_isNaN();
	/** @type {import('./sign')} */
	module.exports = function sign(number) {
		if ($isNaN(number) || number === 0) return number;
		return number < 0 ? -1 : 1;
	};
}));
//#endregion
//#region ../../node_modules/gopd/gOPD.js
var require_gOPD = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./gOPD')} */
	module.exports = Object.getOwnPropertyDescriptor;
}));
//#endregion
//#region ../../node_modules/gopd/index.js
var require_gopd = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('.')} */
	var $gOPD = require_gOPD();
	if ($gOPD) try {
		$gOPD([], "length");
	} catch (e) {
		$gOPD = null;
	}
	module.exports = $gOPD;
}));
//#endregion
//#region ../../node_modules/es-define-property/index.js
var require_es_define_property = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('.')} */
	var $defineProperty = Object.defineProperty || false;
	if ($defineProperty) try {
		$defineProperty({}, "a", { value: 1 });
	} catch (e) {
		$defineProperty = false;
	}
	module.exports = $defineProperty;
}));
//#endregion
//#region ../../node_modules/has-symbols/shams.js
var require_shams = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./shams')} */
	module.exports = function hasSymbols() {
		if (typeof Symbol !== "function" || typeof Object.getOwnPropertySymbols !== "function") return false;
		if (typeof Symbol.iterator === "symbol") return true;
		/** @type {{ [k in symbol]?: unknown }} */
		var obj = {};
		var sym = Symbol("test");
		var symObj = Object(sym);
		if (typeof sym === "string") return false;
		if (Object.prototype.toString.call(sym) !== "[object Symbol]") return false;
		if (Object.prototype.toString.call(symObj) !== "[object Symbol]") return false;
		var symVal = 42;
		obj[sym] = symVal;
		for (var _ in obj) return false;
		if (typeof Object.keys === "function" && Object.keys(obj).length !== 0) return false;
		if (typeof Object.getOwnPropertyNames === "function" && Object.getOwnPropertyNames(obj).length !== 0) return false;
		var syms = Object.getOwnPropertySymbols(obj);
		if (syms.length !== 1 || syms[0] !== sym) return false;
		if (!Object.prototype.propertyIsEnumerable.call(obj, sym)) return false;
		if (typeof Object.getOwnPropertyDescriptor === "function") {
			var descriptor = Object.getOwnPropertyDescriptor(obj, sym);
			if (descriptor.value !== symVal || descriptor.enumerable !== true) return false;
		}
		return true;
	};
}));
//#endregion
//#region ../../node_modules/has-symbols/index.js
var require_has_symbols = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var origSymbol = typeof Symbol !== "undefined" && Symbol;
	var hasSymbolSham = require_shams();
	/** @type {import('.')} */
	module.exports = function hasNativeSymbols() {
		if (typeof origSymbol !== "function") return false;
		if (typeof Symbol !== "function") return false;
		if (typeof origSymbol("foo") !== "symbol") return false;
		if (typeof Symbol("bar") !== "symbol") return false;
		return hasSymbolSham();
	};
}));
//#endregion
//#region ../../node_modules/get-proto/Reflect.getPrototypeOf.js
var require_Reflect_getPrototypeOf = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./Reflect.getPrototypeOf')} */
	module.exports = typeof Reflect !== "undefined" && Reflect.getPrototypeOf || null;
}));
//#endregion
//#region ../../node_modules/get-proto/Object.getPrototypeOf.js
var require_Object_getPrototypeOf = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./Object.getPrototypeOf')} */
	module.exports = require_es_object_atoms().getPrototypeOf || null;
}));
//#endregion
//#region ../../node_modules/function-bind/implementation.js
var require_implementation = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var ERROR_MESSAGE = "Function.prototype.bind called on incompatible ";
	var toStr = Object.prototype.toString;
	var max = Math.max;
	var funcType = "[object Function]";
	var concatty = function concatty(a, b) {
		var arr = [];
		for (var i = 0; i < a.length; i += 1) arr[i] = a[i];
		for (var j = 0; j < b.length; j += 1) arr[j + a.length] = b[j];
		return arr;
	};
	var slicy = function slicy(arrLike, offset) {
		var arr = [];
		for (var i = offset || 0, j = 0; i < arrLike.length; i += 1, j += 1) arr[j] = arrLike[i];
		return arr;
	};
	var joiny = function(arr, joiner) {
		var str = "";
		for (var i = 0; i < arr.length; i += 1) {
			str += arr[i];
			if (i + 1 < arr.length) str += joiner;
		}
		return str;
	};
	module.exports = function bind(that) {
		var target = this;
		if (typeof target !== "function" || toStr.apply(target) !== funcType) throw new TypeError(ERROR_MESSAGE + target);
		var args = slicy(arguments, 1);
		var bound;
		var binder = function() {
			if (this instanceof bound) {
				var result = target.apply(this, concatty(args, arguments));
				if (Object(result) === result) return result;
				return this;
			}
			return target.apply(that, concatty(args, arguments));
		};
		var boundLength = max(0, target.length - args.length);
		var boundArgs = [];
		for (var i = 0; i < boundLength; i++) boundArgs[i] = "$" + i;
		bound = Function("binder", "return function (" + joiny(boundArgs, ",") + "){ return binder.apply(this,arguments); }")(binder);
		if (target.prototype) {
			var Empty = function Empty() {};
			Empty.prototype = target.prototype;
			bound.prototype = new Empty();
			Empty.prototype = null;
		}
		return bound;
	};
}));
//#endregion
//#region ../../node_modules/function-bind/index.js
var require_function_bind = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var implementation = require_implementation();
	module.exports = Function.prototype.bind || implementation;
}));
//#endregion
//#region ../../node_modules/call-bind-apply-helpers/functionCall.js
var require_functionCall = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./functionCall')} */
	module.exports = Function.prototype.call;
}));
//#endregion
//#region ../../node_modules/call-bind-apply-helpers/functionApply.js
var require_functionApply = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./functionApply')} */
	module.exports = Function.prototype.apply;
}));
//#endregion
//#region ../../node_modules/call-bind-apply-helpers/reflectApply.js
var require_reflectApply = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/** @type {import('./reflectApply')} */
	module.exports = typeof Reflect !== "undefined" && Reflect && Reflect.apply;
}));
//#endregion
//#region ../../node_modules/call-bind-apply-helpers/actualApply.js
var require_actualApply = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var bind = require_function_bind();
	var $apply = require_functionApply();
	var $call = require_functionCall();
	/** @type {import('./actualApply')} */
	module.exports = require_reflectApply() || bind.call($call, $apply);
}));
//#endregion
//#region ../../node_modules/call-bind-apply-helpers/index.js
var require_call_bind_apply_helpers = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var bind = require_function_bind();
	var $TypeError = require_type();
	var $call = require_functionCall();
	var $actualApply = require_actualApply();
	/** @type {(args: [Function, thisArg?: unknown, ...args: unknown[]]) => Function} TODO FIXME, find a way to use import('.') */
	module.exports = function callBindBasic(args) {
		if (args.length < 1 || typeof args[0] !== "function") throw new $TypeError("a function is required");
		return $actualApply(bind, $call, args);
	};
}));
//#endregion
//#region ../../node_modules/dunder-proto/get.js
var require_get = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var callBind = require_call_bind_apply_helpers();
	var gOPD = require_gopd();
	var hasProtoAccessor;
	try {
		hasProtoAccessor = [].__proto__ === Array.prototype;
	} catch (e) {
		if (!e || typeof e !== "object" || !("code" in e) || e.code !== "ERR_PROTO_ACCESS") throw e;
	}
	var desc = !!hasProtoAccessor && gOPD && gOPD(Object.prototype, "__proto__");
	var $Object = Object;
	var $getPrototypeOf = $Object.getPrototypeOf;
	/** @type {import('./get')} */
	module.exports = desc && typeof desc.get === "function" ? callBind([desc.get]) : typeof $getPrototypeOf === "function" ? function getDunder(value) {
		return $getPrototypeOf(value == null ? value : $Object(value));
	} : false;
}));
//#endregion
//#region ../../node_modules/get-proto/index.js
var require_get_proto = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var reflectGetProto = require_Reflect_getPrototypeOf();
	var originalGetProto = require_Object_getPrototypeOf();
	var getDunderProto = require_get();
	/** @type {import('.')} */
	module.exports = reflectGetProto ? function getProto(O) {
		return reflectGetProto(O);
	} : originalGetProto ? function getProto(O) {
		if (!O || typeof O !== "object" && typeof O !== "function") throw new TypeError("getProto: not an object");
		return originalGetProto(O);
	} : getDunderProto ? function getProto(O) {
		return getDunderProto(O);
	} : null;
}));
//#endregion
//#region ../../node_modules/hasown/index.js
var require_hasown = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var call = Function.prototype.call;
	var $hasOwn = Object.prototype.hasOwnProperty;
	/** @type {import('.')} */
	module.exports = require_function_bind().call(call, $hasOwn);
}));
//#endregion
//#region ../../node_modules/get-intrinsic/index.js
var require_get_intrinsic = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var undefined;
	var $Object = require_es_object_atoms();
	var $Error = require_es_errors();
	var $EvalError = require_eval();
	var $RangeError = require_range();
	var $ReferenceError = require_ref();
	var $SyntaxError = require_syntax();
	var $TypeError = require_type();
	var $URIError = require_uri();
	var abs = require_abs();
	var floor = require_floor();
	var max = require_max();
	var min = require_min();
	var pow = require_pow();
	var round = require_round();
	var sign = require_sign();
	var $Function = Function;
	var getEvalledConstructor = function(expressionSyntax) {
		try {
			return $Function("\"use strict\"; return (" + expressionSyntax + ").constructor;")();
		} catch (e) {}
	};
	var $gOPD = require_gopd();
	var $defineProperty = require_es_define_property();
	var throwTypeError = function() {
		throw new $TypeError();
	};
	var ThrowTypeError = $gOPD ? function() {
		try {
			arguments.callee;
			return throwTypeError;
		} catch (calleeThrows) {
			try {
				return $gOPD(arguments, "callee").get;
			} catch (gOPDthrows) {
				return throwTypeError;
			}
		}
	}() : throwTypeError;
	var hasSymbols = require_has_symbols()();
	var getProto = require_get_proto();
	var $ObjectGPO = require_Object_getPrototypeOf();
	var $ReflectGPO = require_Reflect_getPrototypeOf();
	var $apply = require_functionApply();
	var $call = require_functionCall();
	var needsEval = {};
	var TypedArray = typeof Uint8Array === "undefined" || !getProto ? undefined : getProto(Uint8Array);
	var INTRINSICS = {
		__proto__: null,
		"%AggregateError%": typeof AggregateError === "undefined" ? undefined : AggregateError,
		"%Array%": Array,
		"%ArrayBuffer%": typeof ArrayBuffer === "undefined" ? undefined : ArrayBuffer,
		"%ArrayIteratorPrototype%": hasSymbols && getProto ? getProto([][Symbol.iterator]()) : undefined,
		"%AsyncFromSyncIteratorPrototype%": undefined,
		"%AsyncFunction%": needsEval,
		"%AsyncGenerator%": needsEval,
		"%AsyncGeneratorFunction%": needsEval,
		"%AsyncIteratorPrototype%": needsEval,
		"%Atomics%": typeof Atomics === "undefined" ? undefined : Atomics,
		"%BigInt%": typeof BigInt === "undefined" ? undefined : BigInt,
		"%BigInt64Array%": typeof BigInt64Array === "undefined" ? undefined : BigInt64Array,
		"%BigUint64Array%": typeof BigUint64Array === "undefined" ? undefined : BigUint64Array,
		"%Boolean%": Boolean,
		"%DataView%": typeof DataView === "undefined" ? undefined : DataView,
		"%Date%": Date,
		"%decodeURI%": decodeURI,
		"%decodeURIComponent%": decodeURIComponent,
		"%encodeURI%": encodeURI,
		"%encodeURIComponent%": encodeURIComponent,
		"%Error%": $Error,
		"%eval%": eval,
		"%EvalError%": $EvalError,
		"%Float16Array%": typeof Float16Array === "undefined" ? undefined : Float16Array,
		"%Float32Array%": typeof Float32Array === "undefined" ? undefined : Float32Array,
		"%Float64Array%": typeof Float64Array === "undefined" ? undefined : Float64Array,
		"%FinalizationRegistry%": typeof FinalizationRegistry === "undefined" ? undefined : FinalizationRegistry,
		"%Function%": $Function,
		"%GeneratorFunction%": needsEval,
		"%Int8Array%": typeof Int8Array === "undefined" ? undefined : Int8Array,
		"%Int16Array%": typeof Int16Array === "undefined" ? undefined : Int16Array,
		"%Int32Array%": typeof Int32Array === "undefined" ? undefined : Int32Array,
		"%isFinite%": isFinite,
		"%isNaN%": isNaN,
		"%IteratorPrototype%": hasSymbols && getProto ? getProto(getProto([][Symbol.iterator]())) : undefined,
		"%JSON%": typeof JSON === "object" ? JSON : undefined,
		"%Map%": typeof Map === "undefined" ? undefined : Map,
		"%MapIteratorPrototype%": typeof Map === "undefined" || !hasSymbols || !getProto ? undefined : getProto((/* @__PURE__ */ new Map())[Symbol.iterator]()),
		"%Math%": Math,
		"%Number%": Number,
		"%Object%": $Object,
		"%Object.getOwnPropertyDescriptor%": $gOPD,
		"%parseFloat%": parseFloat,
		"%parseInt%": parseInt,
		"%Promise%": typeof Promise === "undefined" ? undefined : Promise,
		"%Proxy%": typeof Proxy === "undefined" ? undefined : Proxy,
		"%RangeError%": $RangeError,
		"%ReferenceError%": $ReferenceError,
		"%Reflect%": typeof Reflect === "undefined" ? undefined : Reflect,
		"%RegExp%": RegExp,
		"%Set%": typeof Set === "undefined" ? undefined : Set,
		"%SetIteratorPrototype%": typeof Set === "undefined" || !hasSymbols || !getProto ? undefined : getProto((/* @__PURE__ */ new Set())[Symbol.iterator]()),
		"%SharedArrayBuffer%": typeof SharedArrayBuffer === "undefined" ? undefined : SharedArrayBuffer,
		"%String%": String,
		"%StringIteratorPrototype%": hasSymbols && getProto ? getProto(""[Symbol.iterator]()) : undefined,
		"%Symbol%": hasSymbols ? Symbol : undefined,
		"%SyntaxError%": $SyntaxError,
		"%ThrowTypeError%": ThrowTypeError,
		"%TypedArray%": TypedArray,
		"%TypeError%": $TypeError,
		"%Uint8Array%": typeof Uint8Array === "undefined" ? undefined : Uint8Array,
		"%Uint8ClampedArray%": typeof Uint8ClampedArray === "undefined" ? undefined : Uint8ClampedArray,
		"%Uint16Array%": typeof Uint16Array === "undefined" ? undefined : Uint16Array,
		"%Uint32Array%": typeof Uint32Array === "undefined" ? undefined : Uint32Array,
		"%URIError%": $URIError,
		"%WeakMap%": typeof WeakMap === "undefined" ? undefined : WeakMap,
		"%WeakRef%": typeof WeakRef === "undefined" ? undefined : WeakRef,
		"%WeakSet%": typeof WeakSet === "undefined" ? undefined : WeakSet,
		"%Function.prototype.call%": $call,
		"%Function.prototype.apply%": $apply,
		"%Object.defineProperty%": $defineProperty,
		"%Object.getPrototypeOf%": $ObjectGPO,
		"%Math.abs%": abs,
		"%Math.floor%": floor,
		"%Math.max%": max,
		"%Math.min%": min,
		"%Math.pow%": pow,
		"%Math.round%": round,
		"%Math.sign%": sign,
		"%Reflect.getPrototypeOf%": $ReflectGPO
	};
	if (getProto) try {
		null.error;
	} catch (e) {
		INTRINSICS["%Error.prototype%"] = getProto(getProto(e));
	}
	var doEval = function doEval(name) {
		var value;
		if (name === "%AsyncFunction%") value = getEvalledConstructor("async function () {}");
		else if (name === "%GeneratorFunction%") value = getEvalledConstructor("function* () {}");
		else if (name === "%AsyncGeneratorFunction%") value = getEvalledConstructor("async function* () {}");
		else if (name === "%AsyncGenerator%") {
			var fn = doEval("%AsyncGeneratorFunction%");
			if (fn) value = fn.prototype;
		} else if (name === "%AsyncIteratorPrototype%") {
			var gen = doEval("%AsyncGenerator%");
			if (gen && getProto) value = getProto(gen.prototype);
		}
		INTRINSICS[name] = value;
		return value;
	};
	var LEGACY_ALIASES = {
		__proto__: null,
		"%ArrayBufferPrototype%": ["ArrayBuffer", "prototype"],
		"%ArrayPrototype%": ["Array", "prototype"],
		"%ArrayProto_entries%": [
			"Array",
			"prototype",
			"entries"
		],
		"%ArrayProto_forEach%": [
			"Array",
			"prototype",
			"forEach"
		],
		"%ArrayProto_keys%": [
			"Array",
			"prototype",
			"keys"
		],
		"%ArrayProto_values%": [
			"Array",
			"prototype",
			"values"
		],
		"%AsyncFunctionPrototype%": ["AsyncFunction", "prototype"],
		"%AsyncGenerator%": ["AsyncGeneratorFunction", "prototype"],
		"%AsyncGeneratorPrototype%": [
			"AsyncGeneratorFunction",
			"prototype",
			"prototype"
		],
		"%BooleanPrototype%": ["Boolean", "prototype"],
		"%DataViewPrototype%": ["DataView", "prototype"],
		"%DatePrototype%": ["Date", "prototype"],
		"%ErrorPrototype%": ["Error", "prototype"],
		"%EvalErrorPrototype%": ["EvalError", "prototype"],
		"%Float32ArrayPrototype%": ["Float32Array", "prototype"],
		"%Float64ArrayPrototype%": ["Float64Array", "prototype"],
		"%FunctionPrototype%": ["Function", "prototype"],
		"%Generator%": ["GeneratorFunction", "prototype"],
		"%GeneratorPrototype%": [
			"GeneratorFunction",
			"prototype",
			"prototype"
		],
		"%Int8ArrayPrototype%": ["Int8Array", "prototype"],
		"%Int16ArrayPrototype%": ["Int16Array", "prototype"],
		"%Int32ArrayPrototype%": ["Int32Array", "prototype"],
		"%JSONParse%": ["JSON", "parse"],
		"%JSONStringify%": ["JSON", "stringify"],
		"%MapPrototype%": ["Map", "prototype"],
		"%NumberPrototype%": ["Number", "prototype"],
		"%ObjectPrototype%": ["Object", "prototype"],
		"%ObjProto_toString%": [
			"Object",
			"prototype",
			"toString"
		],
		"%ObjProto_valueOf%": [
			"Object",
			"prototype",
			"valueOf"
		],
		"%PromisePrototype%": ["Promise", "prototype"],
		"%PromiseProto_then%": [
			"Promise",
			"prototype",
			"then"
		],
		"%Promise_all%": ["Promise", "all"],
		"%Promise_reject%": ["Promise", "reject"],
		"%Promise_resolve%": ["Promise", "resolve"],
		"%RangeErrorPrototype%": ["RangeError", "prototype"],
		"%ReferenceErrorPrototype%": ["ReferenceError", "prototype"],
		"%RegExpPrototype%": ["RegExp", "prototype"],
		"%SetPrototype%": ["Set", "prototype"],
		"%SharedArrayBufferPrototype%": ["SharedArrayBuffer", "prototype"],
		"%StringPrototype%": ["String", "prototype"],
		"%SymbolPrototype%": ["Symbol", "prototype"],
		"%SyntaxErrorPrototype%": ["SyntaxError", "prototype"],
		"%TypedArrayPrototype%": ["TypedArray", "prototype"],
		"%TypeErrorPrototype%": ["TypeError", "prototype"],
		"%Uint8ArrayPrototype%": ["Uint8Array", "prototype"],
		"%Uint8ClampedArrayPrototype%": ["Uint8ClampedArray", "prototype"],
		"%Uint16ArrayPrototype%": ["Uint16Array", "prototype"],
		"%Uint32ArrayPrototype%": ["Uint32Array", "prototype"],
		"%URIErrorPrototype%": ["URIError", "prototype"],
		"%WeakMapPrototype%": ["WeakMap", "prototype"],
		"%WeakSetPrototype%": ["WeakSet", "prototype"]
	};
	var bind = require_function_bind();
	var hasOwn = require_hasown();
	var $concat = bind.call($call, Array.prototype.concat);
	var $spliceApply = bind.call($apply, Array.prototype.splice);
	var $replace = bind.call($call, String.prototype.replace);
	var $strSlice = bind.call($call, String.prototype.slice);
	var $exec = bind.call($call, RegExp.prototype.exec);
	var rePropName = /[^%.[\]]+|\[(?:(-?\d+(?:\.\d+)?)|(["'])((?:(?!\2)[^\\]|\\.)*?)\2)\]|(?=(?:\.|\[\])(?:\.|\[\]|%$))/g;
	var reEscapeChar = /\\(\\)?/g;
	var stringToPath = function stringToPath(string) {
		var first = $strSlice(string, 0, 1);
		var last = $strSlice(string, -1);
		if (first === "%" && last !== "%") throw new $SyntaxError("invalid intrinsic syntax, expected closing `%`");
		else if (last === "%" && first !== "%") throw new $SyntaxError("invalid intrinsic syntax, expected opening `%`");
		var result = [];
		$replace(string, rePropName, function(match, number, quote, subString) {
			result[result.length] = quote ? $replace(subString, reEscapeChar, "$1") : number || match;
		});
		return result;
	};
	var getBaseIntrinsic = function getBaseIntrinsic(name, allowMissing) {
		var intrinsicName = name;
		var alias;
		if (hasOwn(LEGACY_ALIASES, intrinsicName)) {
			alias = LEGACY_ALIASES[intrinsicName];
			intrinsicName = "%" + alias[0] + "%";
		}
		if (hasOwn(INTRINSICS, intrinsicName)) {
			var value = INTRINSICS[intrinsicName];
			if (value === needsEval) value = doEval(intrinsicName);
			if (typeof value === "undefined" && !allowMissing) throw new $TypeError("intrinsic " + name + " exists, but is not available. Please file an issue!");
			return {
				alias,
				name: intrinsicName,
				value
			};
		}
		throw new $SyntaxError("intrinsic " + name + " does not exist!");
	};
	module.exports = function GetIntrinsic(name, allowMissing) {
		if (typeof name !== "string" || name.length === 0) throw new $TypeError("intrinsic name must be a non-empty string");
		if (arguments.length > 1 && typeof allowMissing !== "boolean") throw new $TypeError("\"allowMissing\" argument must be a boolean");
		if ($exec(/^%?[^%]*%?$/, name) === null) throw new $SyntaxError("`%` may not be present anywhere but at the beginning and end of the intrinsic name");
		var parts = stringToPath(name);
		var intrinsicBaseName = parts.length > 0 ? parts[0] : "";
		var intrinsic = getBaseIntrinsic("%" + intrinsicBaseName + "%", allowMissing);
		var intrinsicRealName = intrinsic.name;
		var value = intrinsic.value;
		var skipFurtherCaching = false;
		var alias = intrinsic.alias;
		if (alias) {
			intrinsicBaseName = alias[0];
			$spliceApply(parts, $concat([0, 1], alias));
		}
		for (var i = 1, isOwn = true; i < parts.length; i += 1) {
			var part = parts[i];
			var first = $strSlice(part, 0, 1);
			var last = $strSlice(part, -1);
			if ((first === "\"" || first === "'" || first === "`" || last === "\"" || last === "'" || last === "`") && first !== last) throw new $SyntaxError("property names with quotes must have matching quotes");
			if (part === "constructor" || !isOwn) skipFurtherCaching = true;
			intrinsicBaseName += "." + part;
			intrinsicRealName = "%" + intrinsicBaseName + "%";
			if (hasOwn(INTRINSICS, intrinsicRealName)) value = INTRINSICS[intrinsicRealName];
			else if (value != null) {
				if (!(part in value)) {
					if (!allowMissing) throw new $TypeError("base intrinsic for " + name + " exists, but the property is not available.");
					return;
				}
				if ($gOPD && i + 1 >= parts.length) {
					var desc = $gOPD(value, part);
					isOwn = !!desc;
					if (isOwn && "get" in desc && !("originalValue" in desc.get)) value = desc.get;
					else value = value[part];
				} else {
					isOwn = hasOwn(value, part);
					value = value[part];
				}
				if (isOwn && !skipFurtherCaching) INTRINSICS[intrinsicRealName] = value;
			}
		}
		return value;
	};
}));
//#endregion
//#region ../../node_modules/call-bound/index.js
var require_call_bound = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var GetIntrinsic = require_get_intrinsic();
	var callBindBasic = require_call_bind_apply_helpers();
	/** @type {(thisArg: string, searchString: string, position?: number) => number} */
	var $indexOf = callBindBasic([GetIntrinsic("%String.prototype.indexOf%")]);
	/** @type {import('.')} */
	module.exports = function callBoundIntrinsic(name, allowMissing) {
		var intrinsic = GetIntrinsic(name, !!allowMissing);
		if (typeof intrinsic === "function" && $indexOf(name, ".prototype.") > -1) return callBindBasic([intrinsic]);
		return intrinsic;
	};
}));
//#endregion
//#region ../../node_modules/side-channel-map/index.js
var require_side_channel_map = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var GetIntrinsic = require_get_intrinsic();
	var callBound = require_call_bound();
	var inspect = require_object_inspect();
	var $TypeError = require_type();
	var $Map = GetIntrinsic("%Map%", true);
	/** @type {<K, V>(thisArg: Map<K, V>, key: K) => V} */
	var $mapGet = callBound("Map.prototype.get", true);
	/** @type {<K, V>(thisArg: Map<K, V>, key: K, value: V) => void} */
	var $mapSet = callBound("Map.prototype.set", true);
	/** @type {<K, V>(thisArg: Map<K, V>, key: K) => boolean} */
	var $mapHas = callBound("Map.prototype.has", true);
	/** @type {<K, V>(thisArg: Map<K, V>, key: K) => boolean} */
	var $mapDelete = callBound("Map.prototype.delete", true);
	/** @type {<K, V>(thisArg: Map<K, V>) => number} */
	var $mapSize = callBound("Map.prototype.size", true);
	/** @type {import('.')} */
	module.exports = !!$Map && function getSideChannelMap() {
		/** @typedef {ReturnType<typeof getSideChannelMap>} Channel */
		/** @typedef {Parameters<Channel['get']>[0]} K */
		/** @typedef {Parameters<Channel['set']>[1]} V */
		/** @type {Map<K, V> | undefined} */ var $m;
		/** @type {Channel} */
		var channel = {
			assert: function(key) {
				if (!channel.has(key)) throw new $TypeError("Side channel does not contain " + inspect(key));
			},
			"delete": function(key) {
				if ($m) {
					var result = $mapDelete($m, key);
					if ($mapSize($m) === 0) $m = void 0;
					return result;
				}
				return false;
			},
			get: function(key) {
				if ($m) return $mapGet($m, key);
			},
			has: function(key) {
				if ($m) return $mapHas($m, key);
				return false;
			},
			set: function(key, value) {
				if (!$m) $m = new $Map();
				$mapSet($m, key, value);
			}
		};
		return channel;
	};
}));
//#endregion
//#region ../../node_modules/side-channel-weakmap/index.js
var require_side_channel_weakmap = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var GetIntrinsic = require_get_intrinsic();
	var callBound = require_call_bound();
	var inspect = require_object_inspect();
	var getSideChannelMap = require_side_channel_map();
	var $TypeError = require_type();
	var $WeakMap = GetIntrinsic("%WeakMap%", true);
	/** @type {<K extends object, V>(thisArg: WeakMap<K, V>, key: K) => V} */
	var $weakMapGet = callBound("WeakMap.prototype.get", true);
	/** @type {<K extends object, V>(thisArg: WeakMap<K, V>, key: K, value: V) => void} */
	var $weakMapSet = callBound("WeakMap.prototype.set", true);
	/** @type {<K extends object, V>(thisArg: WeakMap<K, V>, key: K) => boolean} */
	var $weakMapHas = callBound("WeakMap.prototype.has", true);
	/** @type {<K extends object, V>(thisArg: WeakMap<K, V>, key: K) => boolean} */
	var $weakMapDelete = callBound("WeakMap.prototype.delete", true);
	/** @type {import('.')} */
	module.exports = $WeakMap ? function getSideChannelWeakMap() {
		/** @typedef {ReturnType<typeof getSideChannelWeakMap>} Channel */
		/** @typedef {Parameters<Channel['get']>[0]} K */
		/** @typedef {Parameters<Channel['set']>[1]} V */
		/** @type {WeakMap<K & object, V> | undefined} */ var $wm;
		/** @type {Channel | undefined} */ var $m;
		/** @type {Channel} */
		var channel = {
			assert: function(key) {
				if (!channel.has(key)) throw new $TypeError("Side channel does not contain " + inspect(key));
			},
			"delete": function(key) {
				if ($WeakMap && key && (typeof key === "object" || typeof key === "function")) {
					if ($wm) return $weakMapDelete($wm, key);
				} else if (getSideChannelMap) {
					if ($m) return $m["delete"](key);
				}
				return false;
			},
			get: function(key) {
				if ($WeakMap && key && (typeof key === "object" || typeof key === "function")) {
					if ($wm) return $weakMapGet($wm, key);
				}
				return $m && $m.get(key);
			},
			has: function(key) {
				if ($WeakMap && key && (typeof key === "object" || typeof key === "function")) {
					if ($wm) return $weakMapHas($wm, key);
				}
				return !!$m && $m.has(key);
			},
			set: function(key, value) {
				if ($WeakMap && key && (typeof key === "object" || typeof key === "function")) {
					if (!$wm) $wm = new $WeakMap();
					$weakMapSet($wm, key, value);
				} else if (getSideChannelMap) {
					if (!$m) $m = getSideChannelMap();
					/** @type {NonNullable<typeof $m>} */ $m.set(key, value);
				}
			}
		};
		return channel;
	} : getSideChannelMap;
}));
//#endregion
//#region ../../node_modules/side-channel/index.js
var require_side_channel = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var $TypeError = require_type();
	var inspect = require_object_inspect();
	var getSideChannelList = require_side_channel_list();
	var getSideChannelMap = require_side_channel_map();
	var makeChannel = require_side_channel_weakmap() || getSideChannelMap || getSideChannelList;
	/** @type {import('.')} */
	module.exports = function getSideChannel() {
		/** @typedef {ReturnType<typeof getSideChannel>} Channel */
		/** @type {Channel | undefined} */ var $channelData;
		/** @type {Channel} */
		var channel = {
			assert: function(key) {
				if (!channel.has(key)) throw new $TypeError("Side channel does not contain " + (key && Object(key) === key ? "the given object key" : inspect(key)));
			},
			"delete": function(key) {
				return !!$channelData && $channelData["delete"](key);
			},
			get: function(key) {
				return $channelData && $channelData.get(key);
			},
			has: function(key) {
				return !!$channelData && $channelData.has(key);
			},
			set: function(key, value) {
				if (!$channelData) $channelData = makeChannel();
				$channelData.set(key, value);
			}
		};
		return channel;
	};
}));
//#endregion
//#region ../../node_modules/qs/lib/formats.js
var require_formats = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var replace = String.prototype.replace;
	var percentTwenties = /%20/g;
	var Format = {
		RFC1738: "RFC1738",
		RFC3986: "RFC3986"
	};
	module.exports = {
		"default": Format.RFC3986,
		formatters: {
			RFC1738: function(value) {
				return replace.call(value, percentTwenties, "+");
			},
			RFC3986: function(value) {
				return String(value);
			}
		},
		RFC1738: Format.RFC1738,
		RFC3986: Format.RFC3986
	};
}));
//#endregion
//#region ../../node_modules/qs/lib/utils.js
var require_utils = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var formats = require_formats();
	var getSideChannel = require_side_channel();
	var defineProperty = require_es_define_property();
	var has = Object.prototype.hasOwnProperty;
	var isArray = Array.isArray;
	var overflowChannel = getSideChannel();
	var markOverflow = function markOverflow(obj, maxIndex) {
		overflowChannel.set(obj, maxIndex);
		return obj;
	};
	var isOverflow = function isOverflow(obj) {
		return overflowChannel.has(obj);
	};
	var getMaxIndex = function getMaxIndex(obj) {
		return overflowChannel.get(obj);
	};
	var setMaxIndex = function setMaxIndex(obj, maxIndex) {
		overflowChannel.set(obj, maxIndex);
	};
	var hexTable = function() {
		var array = [];
		for (var i = 0; i < 256; ++i) array[array.length] = "%" + ((i < 16 ? "0" : "") + i.toString(16)).toUpperCase();
		return array;
	}();
	var compactQueue = function compactQueue(queue) {
		while (queue.length > 1) {
			var item = queue.pop();
			var obj = item.obj[item.prop];
			if (isArray(obj)) {
				var compacted = [];
				for (var j = 0; j < obj.length; ++j) if (typeof obj[j] !== "undefined") compacted[compacted.length] = obj[j];
				item.obj[item.prop] = compacted;
			}
		}
	};
	var arrayToObject = function arrayToObject(source, options) {
		var obj = options && options.plainObjects ? { __proto__: null } : {};
		for (var i = 0; i < source.length; ++i) if (typeof source[i] !== "undefined") obj[i] = source[i];
		return obj;
	};
	var setProperty = function setProperty(obj, key, value) {
		if (key === "__proto__" && defineProperty) defineProperty(obj, key, {
			configurable: true,
			enumerable: true,
			value,
			writable: true
		});
		else obj[key] = value;
	};
	var merge = function merge(target, source, options) {
		if (!source) return target;
		if (typeof source !== "object" && typeof source !== "function") {
			if (isArray(target)) {
				var nextIndex = target.length;
				if (options && typeof options.arrayLimit === "number" && nextIndex >= options.arrayLimit) {
					if (options.throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
					return markOverflow(arrayToObject(target.concat(source), options), nextIndex);
				}
				target[nextIndex] = source;
			} else if (target && typeof target === "object") {
				if (isOverflow(target)) {
					var newIndex = getMaxIndex(target) + 1;
					target[newIndex] = source;
					setMaxIndex(target, newIndex);
				} else if (options && options.strictMerge) return [target, source];
				else if (options && (options.plainObjects || options.allowPrototypes) || !has.call(Object.prototype, source)) target[source] = true;
			} else return [target, source];
			return target;
		}
		if (!target || typeof target !== "object") {
			if (isOverflow(source)) {
				var sourceKeys = Object.keys(source);
				var result = options && options.plainObjects ? {
					__proto__: null,
					0: target
				} : { 0: target };
				for (var m = 0; m < sourceKeys.length; m++) {
					var oldKey = parseInt(sourceKeys[m], 10);
					result[oldKey + 1] = source[sourceKeys[m]];
				}
				return markOverflow(result, getMaxIndex(source) + 1);
			}
			var combined = [target].concat(source);
			if (options && typeof options.arrayLimit === "number" && combined.length > options.arrayLimit) {
				if (options.throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
				return markOverflow(arrayToObject(combined, options), combined.length - 1);
			}
			return combined;
		}
		var mergeTarget = target;
		if (isArray(target) && !isArray(source)) mergeTarget = arrayToObject(target, options);
		if (isArray(target) && isArray(source)) {
			source.forEach(function(item, i) {
				if (has.call(target, i)) {
					var targetItem = target[i];
					if (targetItem && typeof targetItem === "object" && item && typeof item === "object") target[i] = merge(targetItem, item, options);
					else target[target.length] = item;
				} else target[i] = item;
			});
			if (options && typeof options.arrayLimit === "number" && target.length > options.arrayLimit) {
				if (options.throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
				return markOverflow(arrayToObject(target, options), target.length - 1);
			}
			return target;
		}
		return Object.keys(source).reduce(function(acc, key) {
			var value = source[key];
			if (has.call(acc, key)) setProperty(acc, key, merge(acc[key], value, options));
			else setProperty(acc, key, value);
			if (isOverflow(source) && !isOverflow(acc)) markOverflow(acc, getMaxIndex(source));
			if (isOverflow(acc)) {
				var keyNum = parseInt(key, 10);
				if (String(keyNum) === key && keyNum >= 0 && keyNum > getMaxIndex(acc)) setMaxIndex(acc, keyNum);
			}
			return acc;
		}, mergeTarget);
	};
	var assign = function assignSingleSource(target, source) {
		return Object.keys(source).reduce(function(acc, key) {
			setProperty(acc, key, source[key]);
			return acc;
		}, target);
	};
	var decode = function(str, defaultDecoder, charset) {
		var strWithoutPlus = str.replace(/\+/g, " ");
		if (charset === "iso-8859-1") return strWithoutPlus.replace(/%[0-9a-f]{2}/gi, unescape);
		try {
			return decodeURIComponent(strWithoutPlus);
		} catch (e) {
			return strWithoutPlus;
		}
	};
	var limit = 1024;
	module.exports = {
		arrayToObject,
		assign,
		combine: function combine(a, b, arrayLimit, plainObjects, throwOnLimitExceeded) {
			if (isOverflow(a)) {
				if (throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + arrayLimit + " element" + (arrayLimit === 1 ? "" : "s") + " allowed in an array.");
				var newIndex = getMaxIndex(a) + 1;
				a[newIndex] = b;
				setMaxIndex(a, newIndex);
				return a;
			}
			var result = [].concat(a, b);
			if (result.length > arrayLimit) {
				if (throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + arrayLimit + " element" + (arrayLimit === 1 ? "" : "s") + " allowed in an array.");
				return markOverflow(arrayToObject(result, { plainObjects }), result.length - 1);
			}
			return result;
		},
		compact: function compact(value) {
			var queue = [{
				obj: { o: value },
				prop: "o"
			}];
			var refs = getSideChannel();
			for (var i = 0; i < queue.length; ++i) {
				var item = queue[i];
				var obj = item.obj[item.prop];
				var keys = Object.keys(obj);
				for (var j = 0; j < keys.length; ++j) {
					var key = keys[j];
					var val = obj[key];
					if (typeof val === "object" && val !== null && !refs.has(val)) {
						queue[queue.length] = {
							obj,
							prop: key
						};
						refs.set(val, true);
					}
				}
			}
			compactQueue(queue);
			return value;
		},
		decode,
		encode: function encode(str, defaultEncoder, charset, kind, format) {
			if (str.length === 0) return str;
			var string = str;
			if (typeof str === "symbol") string = Symbol.prototype.toString.call(str);
			else if (typeof str !== "string") string = String(str);
			if (charset === "iso-8859-1") return escape(string).replace(/%u[0-9a-f]{4}/gi, function($0) {
				return "%26%23" + parseInt($0.slice(2), 16) + "%3B";
			});
			var out = "";
			for (var j = 0; j < string.length; j += limit) {
				var segment = string.length >= limit ? string.slice(j, j + limit) : string;
				if (j + limit < string.length) {
					var last = segment.charCodeAt(segment.length - 1);
					if (last >= 55296 && last <= 56319) {
						segment = segment.slice(0, -1);
						j -= 1;
					}
				}
				var arr = [];
				for (var i = 0; i < segment.length; ++i) {
					var c = segment.charCodeAt(i);
					if (c === 45 || c === 46 || c === 95 || c === 126 || c >= 48 && c <= 57 || c >= 65 && c <= 90 || c >= 97 && c <= 122 || format === formats.RFC1738 && (c === 40 || c === 41)) {
						arr[arr.length] = segment.charAt(i);
						continue;
					}
					if (c < 128) {
						arr[arr.length] = hexTable[c];
						continue;
					}
					if (c < 2048) {
						arr[arr.length] = hexTable[192 | c >> 6] + hexTable[128 | c & 63];
						continue;
					}
					if (c < 55296 || c >= 57344) {
						arr[arr.length] = hexTable[224 | c >> 12] + hexTable[128 | c >> 6 & 63] + hexTable[128 | c & 63];
						continue;
					}
					i += 1;
					c = 65536 + ((c & 1023) << 10 | segment.charCodeAt(i) & 1023);
					arr[arr.length] = hexTable[240 | c >> 18] + hexTable[128 | c >> 12 & 63] + hexTable[128 | c >> 6 & 63] + hexTable[128 | c & 63];
				}
				out += arr.join("");
			}
			return out;
		},
		isBuffer: function isBuffer(obj) {
			if (!obj || typeof obj !== "object") return false;
			return !!(obj.constructor && obj.constructor.isBuffer && obj.constructor.isBuffer(obj));
		},
		isOverflow,
		isRegExp: function isRegExp(obj) {
			return Object.prototype.toString.call(obj) === "[object RegExp]";
		},
		markOverflow,
		maybeMap: function maybeMap(val, fn) {
			if (isArray(val)) {
				var mapped = [];
				for (var i = 0; i < val.length; i += 1) mapped[mapped.length] = fn(val[i]);
				return mapped;
			}
			return fn(val);
		},
		merge
	};
}));
//#endregion
//#region ../../node_modules/qs/lib/stringify.js
var require_stringify = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var getSideChannel = require_side_channel();
	var utils = require_utils();
	var formats = require_formats();
	var has = Object.prototype.hasOwnProperty;
	var arrayPrefixGenerators = {
		brackets: function brackets(prefix) {
			return prefix + "[]";
		},
		comma: "comma",
		indices: function indices(prefix, key) {
			return prefix + "[" + key + "]";
		},
		repeat: function repeat(prefix) {
			return prefix;
		}
	};
	var isArray = Array.isArray;
	var push = Array.prototype.push;
	var pushToArray = function(arr, valueOrArray) {
		push.apply(arr, isArray(valueOrArray) ? valueOrArray : [valueOrArray]);
	};
	var toISO = Date.prototype.toISOString;
	var defaultFormat = formats["default"];
	var defaults = {
		addQueryPrefix: false,
		allowDots: false,
		allowEmptyArrays: false,
		arrayFormat: "indices",
		charset: "utf-8",
		charsetSentinel: false,
		commaRoundTrip: false,
		delimiter: "&",
		encode: true,
		encodeDotInKeys: false,
		encoder: utils.encode,
		encodeValuesOnly: false,
		filter: void 0,
		format: defaultFormat,
		formatter: formats.formatters[defaultFormat],
		indices: false,
		serializeDate: function serializeDate(date) {
			return toISO.call(date);
		},
		skipNulls: false,
		strictNullHandling: false
	};
	var isNonNullishPrimitive = function isNonNullishPrimitive(v) {
		return typeof v === "string" || typeof v === "number" || typeof v === "boolean" || typeof v === "symbol" || typeof v === "bigint";
	};
	var sentinel = {};
	var stringify = function stringify(object, prefix, generateArrayPrefix, commaRoundTrip, allowEmptyArrays, strictNullHandling, skipNulls, encodeDotInKeys, encoder, filter, sort, allowDots, serializeDate, format, formatter, encodeValuesOnly, charset, sideChannel) {
		var obj = object;
		var tmpSc = sideChannel;
		var step = 0;
		var findFlag = false;
		while ((tmpSc = tmpSc.get(sentinel)) !== void 0 && !findFlag) {
			var pos = tmpSc.get(object);
			step += 1;
			if (typeof pos !== "undefined") if (pos === step) throw new RangeError("Cyclic object value");
			else findFlag = true;
			if (typeof tmpSc.get(sentinel) === "undefined") step = 0;
		}
		if (typeof filter === "function") obj = filter(prefix, obj);
		else if (obj instanceof Date) obj = serializeDate(obj);
		else if (generateArrayPrefix === "comma" && isArray(obj)) obj = utils.maybeMap(obj, function(value) {
			if (value instanceof Date) return serializeDate(value);
			return value;
		});
		if (obj === null) {
			if (strictNullHandling) return formatter(encoder && !encodeValuesOnly ? encoder(prefix, defaults.encoder, charset, "key", format) : prefix);
			obj = "";
		}
		if (isNonNullishPrimitive(obj) || utils.isBuffer(obj)) {
			if (encoder) return [formatter(encodeValuesOnly ? prefix : encoder(prefix, defaults.encoder, charset, "key", format)) + "=" + formatter(encoder(obj, defaults.encoder, charset, "value", format))];
			return [formatter(prefix) + "=" + formatter(String(obj))];
		}
		var values = [];
		if (typeof obj === "undefined") return values;
		var objKeys;
		if (generateArrayPrefix === "comma" && isArray(obj)) {
			if (encodeValuesOnly && encoder) obj = utils.maybeMap(obj, function(v) {
				return v == null ? v : encoder(v);
			});
			objKeys = [{ value: obj.length > 0 ? obj.join(",") || null : void 0 }];
		} else if (isArray(filter)) objKeys = filter;
		else {
			var keys = Object.keys(obj);
			objKeys = sort ? keys.sort(sort) : keys;
		}
		var encodedPrefix = encodeDotInKeys ? String(prefix).replace(/\./g, "%2E") : String(prefix);
		var adjustedPrefix = commaRoundTrip && isArray(obj) && obj.length === 1 ? encodedPrefix + "[]" : encodedPrefix;
		if (allowEmptyArrays && isArray(obj) && obj.length === 0) return adjustedPrefix + "[]";
		for (var j = 0; j < objKeys.length; ++j) {
			var key = objKeys[j];
			var value = typeof key === "object" && key && typeof key.value !== "undefined" ? key.value : obj[key];
			if (skipNulls && value === null) continue;
			var encodedKey = allowDots && encodeDotInKeys ? String(key).replace(/\./g, "%2E") : String(key);
			var keyPrefix = isArray(obj) ? typeof generateArrayPrefix === "function" ? generateArrayPrefix(adjustedPrefix, encodedKey) : adjustedPrefix : adjustedPrefix + (allowDots ? "." + encodedKey : "[" + encodedKey + "]");
			sideChannel.set(object, step);
			var valueSideChannel = getSideChannel();
			valueSideChannel.set(sentinel, sideChannel);
			pushToArray(values, stringify(value, keyPrefix, generateArrayPrefix, commaRoundTrip, allowEmptyArrays, strictNullHandling, skipNulls, encodeDotInKeys, generateArrayPrefix === "comma" && encodeValuesOnly && isArray(obj) ? null : encoder, filter, sort, allowDots, serializeDate, format, formatter, encodeValuesOnly, charset, valueSideChannel));
		}
		return values;
	};
	var normalizeStringifyOptions = function normalizeStringifyOptions(opts) {
		if (!opts) return defaults;
		if (typeof opts.allowEmptyArrays !== "undefined" && typeof opts.allowEmptyArrays !== "boolean") throw new TypeError("`allowEmptyArrays` option can only be `true` or `false`, when provided");
		if (typeof opts.encodeDotInKeys !== "undefined" && typeof opts.encodeDotInKeys !== "boolean") throw new TypeError("`encodeDotInKeys` option can only be `true` or `false`, when provided");
		if (opts.encoder !== null && typeof opts.encoder !== "undefined" && typeof opts.encoder !== "function") throw new TypeError("Encoder has to be a function.");
		var charset = opts.charset || defaults.charset;
		if (typeof opts.charset !== "undefined" && opts.charset !== "utf-8" && opts.charset !== "iso-8859-1") throw new TypeError("The charset option must be either utf-8, iso-8859-1, or undefined");
		var format = formats["default"];
		if (typeof opts.format !== "undefined") {
			if (!has.call(formats.formatters, opts.format)) throw new TypeError("Unknown format option provided.");
			format = opts.format;
		}
		var formatter = formats.formatters[format];
		var filter = defaults.filter;
		if (typeof opts.filter === "function" || isArray(opts.filter)) filter = opts.filter;
		var arrayFormat;
		if (opts.arrayFormat in arrayPrefixGenerators) arrayFormat = opts.arrayFormat;
		else if ("indices" in opts) arrayFormat = opts.indices ? "indices" : "repeat";
		else arrayFormat = defaults.arrayFormat;
		if ("commaRoundTrip" in opts && typeof opts.commaRoundTrip !== "boolean") throw new TypeError("`commaRoundTrip` must be a boolean, or absent");
		var allowDots = typeof opts.allowDots === "undefined" ? opts.encodeDotInKeys === true ? true : defaults.allowDots : !!opts.allowDots;
		return {
			addQueryPrefix: typeof opts.addQueryPrefix === "boolean" ? opts.addQueryPrefix : defaults.addQueryPrefix,
			allowDots,
			allowEmptyArrays: typeof opts.allowEmptyArrays === "boolean" ? !!opts.allowEmptyArrays : defaults.allowEmptyArrays,
			arrayFormat,
			charset,
			charsetSentinel: typeof opts.charsetSentinel === "boolean" ? opts.charsetSentinel : defaults.charsetSentinel,
			commaRoundTrip: !!opts.commaRoundTrip,
			delimiter: typeof opts.delimiter === "undefined" ? defaults.delimiter : opts.delimiter,
			encode: typeof opts.encode === "boolean" ? opts.encode : defaults.encode,
			encodeDotInKeys: typeof opts.encodeDotInKeys === "boolean" ? opts.encodeDotInKeys : defaults.encodeDotInKeys,
			encoder: typeof opts.encoder === "function" ? opts.encoder : defaults.encoder,
			encodeValuesOnly: typeof opts.encodeValuesOnly === "boolean" ? opts.encodeValuesOnly : defaults.encodeValuesOnly,
			filter,
			format,
			formatter,
			serializeDate: typeof opts.serializeDate === "function" ? opts.serializeDate : defaults.serializeDate,
			skipNulls: typeof opts.skipNulls === "boolean" ? opts.skipNulls : defaults.skipNulls,
			sort: typeof opts.sort === "function" ? opts.sort : null,
			strictNullHandling: typeof opts.strictNullHandling === "boolean" ? opts.strictNullHandling : defaults.strictNullHandling
		};
	};
	module.exports = function(object, opts) {
		var obj = object;
		var options = normalizeStringifyOptions(opts);
		var objKeys;
		var filter;
		if (typeof options.filter === "function") {
			filter = options.filter;
			obj = filter("", obj);
		} else if (isArray(options.filter)) {
			filter = options.filter;
			objKeys = filter;
		}
		var keys = [];
		if (typeof obj !== "object" || obj === null) return "";
		var generateArrayPrefix = arrayPrefixGenerators[options.arrayFormat];
		var commaRoundTrip = generateArrayPrefix === "comma" && options.commaRoundTrip;
		if (!objKeys) objKeys = Object.keys(obj);
		if (options.sort) objKeys.sort(options.sort);
		var sideChannel = getSideChannel();
		for (var i = 0; i < objKeys.length; ++i) {
			var key = objKeys[i];
			if (typeof key === "undefined" || key === null) continue;
			var value = obj[key];
			if (options.skipNulls && value === null) continue;
			pushToArray(keys, stringify(value, key, generateArrayPrefix, commaRoundTrip, options.allowEmptyArrays, options.strictNullHandling, options.skipNulls, options.encodeDotInKeys, options.encode ? options.encoder : null, options.filter, options.sort, options.allowDots, options.serializeDate, options.format, options.formatter, options.encodeValuesOnly, options.charset, sideChannel));
		}
		var joined = keys.join(options.delimiter);
		var prefix = options.addQueryPrefix === true ? "?" : "";
		if (options.charsetSentinel) if (options.charset === "iso-8859-1") prefix += "utf8=%26%2310003%3B" + options.delimiter;
		else prefix += "utf8=%E2%9C%93" + options.delimiter;
		return joined.length > 0 ? prefix + joined : "";
	};
}));
//#endregion
//#region ../../node_modules/qs/lib/parse.js
var require_parse = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var utils = require_utils();
	var has = Object.prototype.hasOwnProperty;
	var isArray = Array.isArray;
	var defaults = {
		allowDots: false,
		allowEmptyArrays: false,
		allowPrototypes: false,
		allowSparse: false,
		arrayLimit: 20,
		charset: "utf-8",
		charsetSentinel: false,
		comma: false,
		decodeDotInKeys: false,
		decoder: utils.decode,
		delimiter: "&",
		depth: 5,
		duplicates: "combine",
		ignoreQueryPrefix: false,
		interpretNumericEntities: false,
		parameterLimit: 1e3,
		parseArrays: true,
		plainObjects: false,
		strictDepth: false,
		strictMerge: true,
		strictNullHandling: false,
		throwOnLimitExceeded: false
	};
	var interpretNumericEntities = function(str) {
		return str.replace(/&#(\d+);/g, function($0, numberStr) {
			return String.fromCharCode(parseInt(numberStr, 10));
		});
	};
	var parseArrayValue = function(val, options, currentArrayLength, isFlatArrayValue) {
		if (val && typeof val === "string" && options.comma && val.indexOf(",") > -1) {
			if (isFlatArrayValue && options.throwOnLimitExceeded) {
				var commaCount = 0;
				var commaIndex = val.indexOf(",");
				while (commaIndex > -1) {
					commaCount += 1;
					if (commaCount >= options.arrayLimit) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
					commaIndex = val.indexOf(",", commaIndex + 1);
				}
			}
			return val.split(",");
		}
		if (options.throwOnLimitExceeded && currentArrayLength >= options.arrayLimit) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
		return val;
	};
	var isoSentinel = "utf8=%26%2310003%3B";
	var charsetSentinel = "utf8=%E2%9C%93";
	var parseValues = function parseQueryStringValues(str, options) {
		var obj = { __proto__: null };
		var cleanStr = options.ignoreQueryPrefix ? str.replace(/^\?/, "") : str;
		cleanStr = cleanStr.replace(/%5B/gi, "[").replace(/%5D/gi, "]");
		var limit = options.parameterLimit === Infinity ? void 0 : options.parameterLimit;
		var parts = cleanStr.split(options.delimiter, options.throwOnLimitExceeded && typeof limit !== "undefined" ? limit + 1 : limit);
		if (options.throwOnLimitExceeded && typeof limit !== "undefined" && parts.length > limit) throw new RangeError("Parameter limit exceeded. Only " + limit + " parameter" + (limit === 1 ? "" : "s") + " allowed.");
		var skipIndex = -1;
		var i;
		var charset = options.charset;
		if (options.charsetSentinel) {
			for (i = 0; i < parts.length; ++i) if (parts[i].indexOf("utf8=") === 0) {
				if (parts[i] === charsetSentinel) charset = "utf-8";
				else if (parts[i] === isoSentinel) charset = "iso-8859-1";
				skipIndex = i;
				i = parts.length;
			}
		}
		for (i = 0; i < parts.length; ++i) {
			if (i === skipIndex) continue;
			var part = parts[i];
			var bracketEqualsPos = part.indexOf("]=");
			var pos = bracketEqualsPos === -1 ? part.indexOf("=") : bracketEqualsPos + 1;
			var key;
			var val;
			if (pos === -1) {
				key = options.decoder(part, defaults.decoder, charset, "key");
				val = options.strictNullHandling ? null : "";
			} else {
				key = options.decoder(part.slice(0, pos), defaults.decoder, charset, "key");
				if (key !== null) val = utils.maybeMap(parseArrayValue(part.slice(pos + 1), options, isArray(obj[key]) ? obj[key].length : 0, part.indexOf("[]=") === -1), function(encodedVal) {
					return options.decoder(encodedVal, defaults.decoder, charset, "value");
				});
			}
			if (val && options.interpretNumericEntities && charset === "iso-8859-1") val = interpretNumericEntities(String(val));
			if (part.indexOf("[]=") > -1) val = isArray(val) ? [val] : val;
			if (options.comma && isArray(val) && val.length > options.arrayLimit) val = utils.combine([], val, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
			if (key !== null) {
				var existing = has.call(obj, key);
				if (existing && (options.duplicates === "combine" || part.indexOf("[]=") > -1)) obj[key] = utils.combine(obj[key], val, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
				else if (!existing || options.duplicates === "last") obj[key] = val;
			}
		}
		return obj;
	};
	var parseObject = function(chain, val, options, valuesParsed) {
		var currentArrayLength = 0;
		if (chain.length > 0 && chain[chain.length - 1] === "[]") {
			var parentKey = chain.slice(0, -1).join("");
			currentArrayLength = Array.isArray(val) && val[parentKey] ? val[parentKey].length : 0;
		}
		var leaf = valuesParsed ? val : parseArrayValue(val, options, currentArrayLength);
		for (var i = chain.length - 1; i >= 0; --i) {
			var obj;
			var root = chain[i];
			if (root === "[]" && options.parseArrays) if (utils.isOverflow(leaf)) obj = leaf;
			else obj = options.allowEmptyArrays && (leaf === "" || options.strictNullHandling && leaf === null) ? [] : utils.combine([], leaf, options.arrayLimit, options.plainObjects, options.throwOnLimitExceeded);
			else {
				obj = options.plainObjects ? { __proto__: null } : {};
				var cleanRoot = root.charAt(0) === "[" && root.charAt(root.length - 1) === "]" ? root.slice(1, -1) : root;
				var decodedRoot = options.decodeDotInKeys ? cleanRoot.replace(/%2E/g, ".") : cleanRoot;
				var index = parseInt(decodedRoot, 10);
				var isValidArrayIndex = !isNaN(index) && root !== decodedRoot && String(index) === decodedRoot && index >= 0 && options.parseArrays;
				if (!options.parseArrays && decodedRoot === "") obj = { 0: leaf };
				else if (isValidArrayIndex && index < options.arrayLimit) {
					obj = [];
					obj[index] = leaf;
				} else if (isValidArrayIndex && options.throwOnLimitExceeded) throw new RangeError("Array limit exceeded. Only " + options.arrayLimit + " element" + (options.arrayLimit === 1 ? "" : "s") + " allowed in an array.");
				else if (isValidArrayIndex) {
					obj[index] = leaf;
					utils.markOverflow(obj, index);
				} else if (decodedRoot !== "__proto__") obj[decodedRoot] = leaf;
			}
			leaf = obj;
		}
		return leaf;
	};
	var splitKeyIntoSegments = function splitKeyIntoSegments(originalKey, options) {
		var key = options.allowDots ? originalKey.replace(/\.([^.[]+)/g, "[$1]") : originalKey;
		if (options.depth <= 0) {
			if (!options.plainObjects && has.call(Object.prototype, key)) {
				if (!options.allowPrototypes) return;
			}
			return [key];
		}
		var segments = [];
		var first = key.indexOf("[");
		var parent = first >= 0 ? key.slice(0, first) : key;
		if (parent) {
			if (!options.plainObjects && has.call(Object.prototype, parent)) {
				if (!options.allowPrototypes) return;
			}
			segments[segments.length] = parent;
		}
		var n = key.length;
		var open = first;
		var collected = 0;
		while (open >= 0 && collected < options.depth) {
			var level = 1;
			var i = open + 1;
			var close = -1;
			while (i < n && close < 0) {
				var cu = key.charCodeAt(i);
				if (cu === 91) level += 1;
				else if (cu === 93) {
					level -= 1;
					if (level === 0) close = i;
				}
				i += 1;
			}
			if (close < 0) {
				segments[segments.length] = "[" + key.slice(open) + "]";
				return segments;
			}
			var seg = key.slice(open, close + 1);
			var content = seg.slice(1, -1);
			if (!options.plainObjects && has.call(Object.prototype, content) && !options.allowPrototypes) return;
			segments[segments.length] = seg;
			collected += 1;
			open = key.indexOf("[", close + 1);
		}
		if (open >= 0) {
			if (options.strictDepth === true) throw new RangeError("Input depth exceeded depth option of " + options.depth + " and strictDepth is true");
			segments[segments.length] = "[" + key.slice(open) + "]";
		}
		return segments;
	};
	var parseKeys = function parseQueryStringKeys(givenKey, val, options, valuesParsed) {
		if (!givenKey) return;
		var keys = splitKeyIntoSegments(givenKey, options);
		if (!keys) return;
		return parseObject(keys, val, options, valuesParsed);
	};
	var normalizeParseOptions = function normalizeParseOptions(opts) {
		if (!opts) return defaults;
		if (typeof opts.allowEmptyArrays !== "undefined" && typeof opts.allowEmptyArrays !== "boolean") throw new TypeError("`allowEmptyArrays` option can only be `true` or `false`, when provided");
		if (typeof opts.decodeDotInKeys !== "undefined" && typeof opts.decodeDotInKeys !== "boolean") throw new TypeError("`decodeDotInKeys` option can only be `true` or `false`, when provided");
		if (opts.decoder !== null && typeof opts.decoder !== "undefined" && typeof opts.decoder !== "function") throw new TypeError("Decoder has to be a function.");
		if (typeof opts.charset !== "undefined" && opts.charset !== "utf-8" && opts.charset !== "iso-8859-1") throw new TypeError("The charset option must be either utf-8, iso-8859-1, or undefined");
		if (typeof opts.throwOnLimitExceeded !== "undefined" && typeof opts.throwOnLimitExceeded !== "boolean") throw new TypeError("`throwOnLimitExceeded` option must be a boolean");
		var charset = typeof opts.charset === "undefined" ? defaults.charset : opts.charset;
		var duplicates = typeof opts.duplicates === "undefined" ? defaults.duplicates : opts.duplicates;
		if (duplicates !== "combine" && duplicates !== "first" && duplicates !== "last") throw new TypeError("The duplicates option must be either combine, first, or last");
		return {
			allowDots: typeof opts.allowDots === "undefined" ? opts.decodeDotInKeys === true ? true : defaults.allowDots : !!opts.allowDots,
			allowEmptyArrays: typeof opts.allowEmptyArrays === "boolean" ? !!opts.allowEmptyArrays : defaults.allowEmptyArrays,
			allowPrototypes: typeof opts.allowPrototypes === "boolean" ? opts.allowPrototypes : defaults.allowPrototypes,
			allowSparse: typeof opts.allowSparse === "boolean" ? opts.allowSparse : defaults.allowSparse,
			arrayLimit: typeof opts.arrayLimit === "number" ? opts.arrayLimit : defaults.arrayLimit,
			charset,
			charsetSentinel: typeof opts.charsetSentinel === "boolean" ? opts.charsetSentinel : defaults.charsetSentinel,
			comma: typeof opts.comma === "boolean" ? opts.comma : defaults.comma,
			decodeDotInKeys: typeof opts.decodeDotInKeys === "boolean" ? opts.decodeDotInKeys : defaults.decodeDotInKeys,
			decoder: typeof opts.decoder === "function" ? opts.decoder : defaults.decoder,
			delimiter: typeof opts.delimiter === "string" || utils.isRegExp(opts.delimiter) ? opts.delimiter : defaults.delimiter,
			depth: typeof opts.depth === "number" || opts.depth === false ? +opts.depth : defaults.depth,
			duplicates,
			ignoreQueryPrefix: opts.ignoreQueryPrefix === true,
			interpretNumericEntities: typeof opts.interpretNumericEntities === "boolean" ? opts.interpretNumericEntities : defaults.interpretNumericEntities,
			parameterLimit: typeof opts.parameterLimit === "number" ? opts.parameterLimit : defaults.parameterLimit,
			parseArrays: opts.parseArrays !== false,
			plainObjects: typeof opts.plainObjects === "boolean" ? opts.plainObjects : defaults.plainObjects,
			strictDepth: typeof opts.strictDepth === "boolean" ? !!opts.strictDepth : defaults.strictDepth,
			strictMerge: typeof opts.strictMerge === "boolean" ? !!opts.strictMerge : defaults.strictMerge,
			strictNullHandling: typeof opts.strictNullHandling === "boolean" ? opts.strictNullHandling : defaults.strictNullHandling,
			throwOnLimitExceeded: typeof opts.throwOnLimitExceeded === "boolean" ? opts.throwOnLimitExceeded : false
		};
	};
	module.exports = function(str, opts) {
		var options = normalizeParseOptions(opts);
		if (str === "" || str === null || typeof str === "undefined") return options.plainObjects ? { __proto__: null } : {};
		var tempObj = typeof str === "string" ? parseValues(str, options) : str;
		var obj = options.plainObjects ? { __proto__: null } : {};
		var keys = Object.keys(tempObj);
		for (var i = 0; i < keys.length; ++i) {
			var key = keys[i];
			var newObj = parseKeys(key, tempObj[key], options, typeof str === "string");
			obj = utils.merge(obj, newObj, options);
		}
		if (options.allowSparse === true) return obj;
		return utils.compact(obj);
	};
}));
//#endregion
//#region ../../node_modules/qs/lib/index.js
var require_lib = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var stringify = require_stringify();
	var parse = require_parse();
	module.exports = {
		formats: require_formats(),
		parse,
		stringify
	};
}));
//#endregion
//#region ../../node_modules/warn-once/index.js
var require_warn_once = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var warnings = /* @__PURE__ */ new Set();
	function warnOnce(condition, ...rest) {
		if (condition) {
			const key = rest.join(" ");
			if (warnings.has(key)) return;
			warnings.add(key);
			console.warn(...rest);
		}
	}
	module.exports = warnOnce;
}));
//#endregion
//#region ../../node_modules/lodash-es/_baseAssignValue.js
var import_lib = /* @__PURE__ */ __toESM(require_lib(), 1);
var import_warn_once = /* @__PURE__ */ __toESM(require_warn_once(), 1);
/**
* The base implementation of `assignValue` and `assignMergeValue` without
* value checks.
*
* @private
* @param {Object} object The object to modify.
* @param {string} key The key of the property to assign.
* @param {*} value The value to assign.
*/
function baseAssignValue(object, key, value) {
	if (key == "__proto__" && defineProperty) defineProperty(object, key, {
		"configurable": true,
		"enumerable": true,
		"value": value,
		"writable": true
	});
	else object[key] = value;
}
//#endregion
//#region ../../node_modules/lodash-es/fromPairs.js
/**
* The inverse of `_.toPairs`; this method returns an object composed
* from key-value `pairs`.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Array
* @param {Array} pairs The key-value pairs.
* @returns {Object} Returns the new object.
* @example
*
* _.fromPairs([['a', 1], ['b', 2]]);
* // => { 'a': 1, 'b': 2 }
*/
function fromPairs(pairs) {
	var index = -1, length = pairs == null ? 0 : pairs.length, result = {};
	while (++index < length) {
		var pair = pairs[index];
		baseAssignValue(result, pair[0], pair[1]);
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_arrayFilter.js
/**
* A specialized version of `_.filter` for arrays without support for
* iteratee shorthands.
*
* @private
* @param {Array} [array] The array to iterate over.
* @param {Function} predicate The function invoked per iteration.
* @returns {Array} Returns the new filtered array.
*/
function arrayFilter(array, predicate) {
	var index = -1, length = array == null ? 0 : array.length, resIndex = 0, result = [];
	while (++index < length) {
		var value = array[index];
		if (predicate(value, index, array)) result[resIndex++] = value;
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseProperty.js
/**
* The base implementation of `_.property` without support for deep paths.
*
* @private
* @param {string} key The key of the property to get.
* @returns {Function} Returns the new accessor function.
*/
function baseProperty(key) {
	return function(object) {
		return object == null ? void 0 : object[key];
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_baseTimes.js
/**
* The base implementation of `_.times` without support for iteratee shorthands
* or max array length checks.
*
* @private
* @param {number} n The number of times to invoke `iteratee`.
* @param {Function} iteratee The function invoked per iteration.
* @returns {Array} Returns the array of results.
*/
function baseTimes(n, iteratee) {
	var index = -1, result = Array(n);
	while (++index < n) result[index] = iteratee(index);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/unzip.js
var nativeMax$2 = Math.max;
/**
* This method is like `_.zip` except that it accepts an array of grouped
* elements and creates an array regrouping the elements to their pre-zip
* configuration.
*
* @static
* @memberOf _
* @since 1.2.0
* @category Array
* @param {Array} array The array of grouped elements to process.
* @returns {Array} Returns the new array of regrouped elements.
* @example
*
* var zipped = _.zip(['a', 'b'], [1, 2], [true, false]);
* // => [['a', 1, true], ['b', 2, false]]
*
* _.unzip(zipped);
* // => [['a', 'b'], [1, 2], [true, false]]
*/
function unzip(array) {
	if (!(array && array.length)) return [];
	var length = 0;
	array = arrayFilter(array, function(group) {
		if (isArrayLikeObject(group)) {
			length = nativeMax$2(group.length, length);
			return true;
		}
	});
	return baseTimes(length, function(index) {
		return arrayMap(array, baseProperty(index));
	});
}
//#endregion
//#region ../../node_modules/lodash-es/zip.js
/**
* Creates an array of grouped elements, the first of which contains the
* first elements of the given arrays, the second of which contains the
* second elements of the given arrays, and so on.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Array
* @param {...Array} [arrays] The arrays to process.
* @returns {Array} Returns the new array of grouped elements.
* @example
*
* _.zip(['a', 'b'], [1, 2], [true, false]);
* // => [['a', 1, true], ['b', 2, false]]
*/
var zip = baseRest(unzip);
//#endregion
//#region ../../node_modules/lodash-es/now.js
var import_pluralize = /* @__PURE__ */ __toESM((/* @__PURE__ */ __commonJSMin(((exports, module) => {
	(function(root, pluralize) {
		/* istanbul ignore else */
		if (typeof __require === "function" && typeof exports === "object" && typeof module === "object") module.exports = pluralize();
		else if (typeof define === "function" && define.amd) define(function() {
			return pluralize();
		});
		else root.pluralize = pluralize();
	})(exports, function() {
		var pluralRules = [];
		var singularRules = [];
		var uncountables = {};
		var irregularPlurals = {};
		var irregularSingles = {};
		/**
		* Sanitize a pluralization rule to a usable regular expression.
		*
		* @param  {(RegExp|string)} rule
		* @return {RegExp}
		*/
		function sanitizeRule(rule) {
			if (typeof rule === "string") return new RegExp("^" + rule + "$", "i");
			return rule;
		}
		/**
		* Pass in a word token to produce a function that can replicate the case on
		* another word.
		*
		* @param  {string}   word
		* @param  {string}   token
		* @return {Function}
		*/
		function restoreCase(word, token) {
			if (word === token) return token;
			if (word === word.toLowerCase()) return token.toLowerCase();
			if (word === word.toUpperCase()) return token.toUpperCase();
			if (word[0] === word[0].toUpperCase()) return token.charAt(0).toUpperCase() + token.substr(1).toLowerCase();
			return token.toLowerCase();
		}
		/**
		* Interpolate a regexp string.
		*
		* @param  {string} str
		* @param  {Array}  args
		* @return {string}
		*/
		function interpolate(str, args) {
			return str.replace(/\$(\d{1,2})/g, function(match, index) {
				return args[index] || "";
			});
		}
		/**
		* Replace a word using a rule.
		*
		* @param  {string} word
		* @param  {Array}  rule
		* @return {string}
		*/
		function replace(word, rule) {
			return word.replace(rule[0], function(match, index) {
				var result = interpolate(rule[1], arguments);
				if (match === "") return restoreCase(word[index - 1], result);
				return restoreCase(match, result);
			});
		}
		/**
		* Sanitize a word by passing in the word and sanitization rules.
		*
		* @param  {string}   token
		* @param  {string}   word
		* @param  {Array}    rules
		* @return {string}
		*/
		function sanitizeWord(token, word, rules) {
			if (!token.length || uncountables.hasOwnProperty(token)) return word;
			var len = rules.length;
			while (len--) {
				var rule = rules[len];
				if (rule[0].test(word)) return replace(word, rule);
			}
			return word;
		}
		/**
		* Replace a word with the updated word.
		*
		* @param  {Object}   replaceMap
		* @param  {Object}   keepMap
		* @param  {Array}    rules
		* @return {Function}
		*/
		function replaceWord(replaceMap, keepMap, rules) {
			return function(word) {
				var token = word.toLowerCase();
				if (keepMap.hasOwnProperty(token)) return restoreCase(word, token);
				if (replaceMap.hasOwnProperty(token)) return restoreCase(word, replaceMap[token]);
				return sanitizeWord(token, word, rules);
			};
		}
		/**
		* Check if a word is part of the map.
		*/
		function checkWord(replaceMap, keepMap, rules, bool) {
			return function(word) {
				var token = word.toLowerCase();
				if (keepMap.hasOwnProperty(token)) return true;
				if (replaceMap.hasOwnProperty(token)) return false;
				return sanitizeWord(token, token, rules) === token;
			};
		}
		/**
		* Pluralize or singularize a word based on the passed in count.
		*
		* @param  {string}  word      The word to pluralize
		* @param  {number}  count     How many of the word exist
		* @param  {boolean} inclusive Whether to prefix with the number (e.g. 3 ducks)
		* @return {string}
		*/
		function pluralize(word, count, inclusive) {
			var pluralized = count === 1 ? pluralize.singular(word) : pluralize.plural(word);
			return (inclusive ? count + " " : "") + pluralized;
		}
		/**
		* Pluralize a word.
		*
		* @type {Function}
		*/
		pluralize.plural = replaceWord(irregularSingles, irregularPlurals, pluralRules);
		/**
		* Check if a word is plural.
		*
		* @type {Function}
		*/
		pluralize.isPlural = checkWord(irregularSingles, irregularPlurals, pluralRules);
		/**
		* Singularize a word.
		*
		* @type {Function}
		*/
		pluralize.singular = replaceWord(irregularPlurals, irregularSingles, singularRules);
		/**
		* Check if a word is singular.
		*
		* @type {Function}
		*/
		pluralize.isSingular = checkWord(irregularPlurals, irregularSingles, singularRules);
		/**
		* Add a pluralization rule to the collection.
		*
		* @param {(string|RegExp)} rule
		* @param {string}          replacement
		*/
		pluralize.addPluralRule = function(rule, replacement) {
			pluralRules.push([sanitizeRule(rule), replacement]);
		};
		/**
		* Add a singularization rule to the collection.
		*
		* @param {(string|RegExp)} rule
		* @param {string}          replacement
		*/
		pluralize.addSingularRule = function(rule, replacement) {
			singularRules.push([sanitizeRule(rule), replacement]);
		};
		/**
		* Add an uncountable word rule.
		*
		* @param {(string|RegExp)} word
		*/
		pluralize.addUncountableRule = function(word) {
			if (typeof word === "string") {
				uncountables[word.toLowerCase()] = true;
				return;
			}
			pluralize.addPluralRule(word, "$0");
			pluralize.addSingularRule(word, "$0");
		};
		/**
		* Add an irregular word definition.
		*
		* @param {string} single
		* @param {string} plural
		*/
		pluralize.addIrregularRule = function(single, plural) {
			plural = plural.toLowerCase();
			single = single.toLowerCase();
			irregularSingles[single] = plural;
			irregularPlurals[plural] = single;
		};
		/**
		* Irregular rules.
		*/
		[
			["I", "we"],
			["me", "us"],
			["he", "they"],
			["she", "they"],
			["them", "them"],
			["myself", "ourselves"],
			["yourself", "yourselves"],
			["itself", "themselves"],
			["herself", "themselves"],
			["himself", "themselves"],
			["themself", "themselves"],
			["is", "are"],
			["was", "were"],
			["has", "have"],
			["this", "these"],
			["that", "those"],
			["echo", "echoes"],
			["dingo", "dingoes"],
			["volcano", "volcanoes"],
			["tornado", "tornadoes"],
			["torpedo", "torpedoes"],
			["genus", "genera"],
			["viscus", "viscera"],
			["stigma", "stigmata"],
			["stoma", "stomata"],
			["dogma", "dogmata"],
			["lemma", "lemmata"],
			["schema", "schemata"],
			["anathema", "anathemata"],
			["ox", "oxen"],
			["axe", "axes"],
			["die", "dice"],
			["yes", "yeses"],
			["foot", "feet"],
			["eave", "eaves"],
			["goose", "geese"],
			["tooth", "teeth"],
			["quiz", "quizzes"],
			["human", "humans"],
			["proof", "proofs"],
			["carve", "carves"],
			["valve", "valves"],
			["looey", "looies"],
			["thief", "thieves"],
			["groove", "grooves"],
			["pickaxe", "pickaxes"],
			["passerby", "passersby"]
		].forEach(function(rule) {
			return pluralize.addIrregularRule(rule[0], rule[1]);
		});
		/**
		* Pluralization rules.
		*/
		[
			[/s?$/i, "s"],
			[/[^\u0000-\u007F]$/i, "$0"],
			[/([^aeiou]ese)$/i, "$1"],
			[/(ax|test)is$/i, "$1es"],
			[/(alias|[^aou]us|t[lm]as|gas|ris)$/i, "$1es"],
			[/(e[mn]u)s?$/i, "$1s"],
			[/([^l]ias|[aeiou]las|[ejzr]as|[iu]am)$/i, "$1"],
			[/(alumn|syllab|vir|radi|nucle|fung|cact|stimul|termin|bacill|foc|uter|loc|strat)(?:us|i)$/i, "$1i"],
			[/(alumn|alg|vertebr)(?:a|ae)$/i, "$1ae"],
			[/(seraph|cherub)(?:im)?$/i, "$1im"],
			[/(her|at|gr)o$/i, "$1oes"],
			[/(agend|addend|millenni|dat|extrem|bacteri|desiderat|strat|candelabr|errat|ov|symposi|curricul|automat|quor)(?:a|um)$/i, "$1a"],
			[/(apheli|hyperbat|periheli|asyndet|noumen|phenomen|criteri|organ|prolegomen|hedr|automat)(?:a|on)$/i, "$1a"],
			[/sis$/i, "ses"],
			[/(?:(kni|wi|li)fe|(ar|l|ea|eo|oa|hoo)f)$/i, "$1$2ves"],
			[/([^aeiouy]|qu)y$/i, "$1ies"],
			[/([^ch][ieo][ln])ey$/i, "$1ies"],
			[/(x|ch|ss|sh|zz)$/i, "$1es"],
			[/(matr|cod|mur|sil|vert|ind|append)(?:ix|ex)$/i, "$1ices"],
			[/\b((?:tit)?m|l)(?:ice|ouse)$/i, "$1ice"],
			[/(pe)(?:rson|ople)$/i, "$1ople"],
			[/(child)(?:ren)?$/i, "$1ren"],
			[/eaux$/i, "$0"],
			[/m[ae]n$/i, "men"],
			["thou", "you"]
		].forEach(function(rule) {
			return pluralize.addPluralRule(rule[0], rule[1]);
		});
		/**
		* Singularization rules.
		*/
		[
			[/s$/i, ""],
			[/(ss)$/i, "$1"],
			[/(wi|kni|(?:after|half|high|low|mid|non|night|[^\w]|^)li)ves$/i, "$1fe"],
			[/(ar|(?:wo|[ae])l|[eo][ao])ves$/i, "$1f"],
			[/ies$/i, "y"],
			[/\b([pl]|zomb|(?:neck|cross)?t|coll|faer|food|gen|goon|group|lass|talk|goal|cut)ies$/i, "$1ie"],
			[/\b(mon|smil)ies$/i, "$1ey"],
			[/\b((?:tit)?m|l)ice$/i, "$1ouse"],
			[/(seraph|cherub)im$/i, "$1"],
			[/(x|ch|ss|sh|zz|tto|go|cho|alias|[^aou]us|t[lm]as|gas|(?:her|at|gr)o|[aeiou]ris)(?:es)?$/i, "$1"],
			[/(analy|diagno|parenthe|progno|synop|the|empha|cri|ne)(?:sis|ses)$/i, "$1sis"],
			[/(movie|twelve|abuse|e[mn]u)s$/i, "$1"],
			[/(test)(?:is|es)$/i, "$1is"],
			[/(alumn|syllab|vir|radi|nucle|fung|cact|stimul|termin|bacill|foc|uter|loc|strat)(?:us|i)$/i, "$1us"],
			[/(agend|addend|millenni|dat|extrem|bacteri|desiderat|strat|candelabr|errat|ov|symposi|curricul|quor)a$/i, "$1um"],
			[/(apheli|hyperbat|periheli|asyndet|noumen|phenomen|criteri|organ|prolegomen|hedr|automat)a$/i, "$1on"],
			[/(alumn|alg|vertebr)ae$/i, "$1a"],
			[/(cod|mur|sil|vert|ind)ices$/i, "$1ex"],
			[/(matr|append)ices$/i, "$1ix"],
			[/(pe)(rson|ople)$/i, "$1rson"],
			[/(child)ren$/i, "$1"],
			[/(eau)x?$/i, "$1"],
			[/men$/i, "man"]
		].forEach(function(rule) {
			return pluralize.addSingularRule(rule[0], rule[1]);
		});
		/**
		* Uncountable rules.
		*/
		[
			"adulthood",
			"advice",
			"agenda",
			"aid",
			"aircraft",
			"alcohol",
			"ammo",
			"analytics",
			"anime",
			"athletics",
			"audio",
			"bison",
			"blood",
			"bream",
			"buffalo",
			"butter",
			"carp",
			"cash",
			"chassis",
			"chess",
			"clothing",
			"cod",
			"commerce",
			"cooperation",
			"corps",
			"debris",
			"diabetes",
			"digestion",
			"elk",
			"energy",
			"equipment",
			"excretion",
			"expertise",
			"firmware",
			"flounder",
			"fun",
			"gallows",
			"garbage",
			"graffiti",
			"hardware",
			"headquarters",
			"health",
			"herpes",
			"highjinks",
			"homework",
			"housework",
			"information",
			"jeans",
			"justice",
			"kudos",
			"labour",
			"literature",
			"machinery",
			"mackerel",
			"mail",
			"media",
			"mews",
			"moose",
			"music",
			"mud",
			"manga",
			"news",
			"only",
			"personnel",
			"pike",
			"plankton",
			"pliers",
			"police",
			"pollution",
			"premises",
			"rain",
			"research",
			"rice",
			"salmon",
			"scissors",
			"series",
			"sewage",
			"shambles",
			"shrimp",
			"software",
			"species",
			"staff",
			"swine",
			"tennis",
			"traffic",
			"transportation",
			"trout",
			"tuna",
			"wealth",
			"welfare",
			"whiting",
			"wildebeest",
			"wildlife",
			"you",
			/pok[eé]mon$/i,
			/[^aeiou]ese$/i,
			/deer$/i,
			/fish$/i,
			/measles$/i,
			/o[iu]s$/i,
			/pox$/i,
			/sheep$/i
		].forEach(pluralize.addUncountableRule);
		return pluralize;
	});
})))(), 1);
/**
* Gets the timestamp of the number of milliseconds that have elapsed since
* the Unix epoch (1 January 1970 00:00:00 UTC).
*
* @static
* @memberOf _
* @since 2.4.0
* @category Date
* @returns {number} Returns the timestamp.
* @example
*
* _.defer(function(stamp) {
*   console.log(_.now() - stamp);
* }, _.now());
* // => Logs the number of milliseconds it took for the deferred invocation.
*/
var now = function() {
	return root.Date.now();
};
//#endregion
//#region ../../node_modules/lodash-es/_trimmedEndIndex.js
/** Used to match a single whitespace character. */
var reWhitespace = /\s/;
/**
* Used by `_.trim` and `_.trimEnd` to get the index of the last non-whitespace
* character of `string`.
*
* @private
* @param {string} string The string to inspect.
* @returns {number} Returns the index of the last non-whitespace character.
*/
function trimmedEndIndex(string) {
	var index = string.length;
	while (index-- && reWhitespace.test(string.charAt(index)));
	return index;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseTrim.js
/** Used to match leading whitespace. */
var reTrimStart = /^\s+/;
/**
* The base implementation of `_.trim`.
*
* @private
* @param {string} string The string to trim.
* @returns {string} Returns the trimmed string.
*/
function baseTrim(string) {
	return string ? string.slice(0, trimmedEndIndex(string) + 1).replace(reTrimStart, "") : string;
}
//#endregion
//#region ../../node_modules/lodash-es/isSymbol.js
/** `Object#toString` result references. */
var symbolTag$1 = "[object Symbol]";
/**
* Checks if `value` is classified as a `Symbol` primitive or object.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a symbol, else `false`.
* @example
*
* _.isSymbol(Symbol.iterator);
* // => true
*
* _.isSymbol('abc');
* // => false
*/
function isSymbol(value) {
	return typeof value == "symbol" || isObjectLike(value) && baseGetTag(value) == symbolTag$1;
}
//#endregion
//#region ../../node_modules/lodash-es/toNumber.js
/** Used as references for various `Number` constants. */
var NAN = NaN;
/** Used to detect bad signed hexadecimal string values. */
var reIsBadHex = /^[-+]0x[0-9a-f]+$/i;
/** Used to detect binary string values. */
var reIsBinary = /^0b[01]+$/i;
/** Used to detect octal string values. */
var reIsOctal = /^0o[0-7]+$/i;
/** Built-in method references without a dependency on `root`. */
var freeParseInt = parseInt;
/**
* Converts `value` to a number.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to process.
* @returns {number} Returns the number.
* @example
*
* _.toNumber(3.2);
* // => 3.2
*
* _.toNumber(Number.MIN_VALUE);
* // => 5e-324
*
* _.toNumber(Infinity);
* // => Infinity
*
* _.toNumber('3.2');
* // => 3.2
*/
function toNumber(value) {
	if (typeof value == "number") return value;
	if (isSymbol(value)) return NAN;
	if (isObject(value)) {
		var other = typeof value.valueOf == "function" ? value.valueOf() : value;
		value = isObject(other) ? other + "" : other;
	}
	if (typeof value != "string") return value === 0 ? value : +value;
	value = baseTrim(value);
	var isBinary = reIsBinary.test(value);
	return isBinary || reIsOctal.test(value) ? freeParseInt(value.slice(2), isBinary ? 2 : 8) : reIsBadHex.test(value) ? NAN : +value;
}
//#endregion
//#region ../../node_modules/lodash-es/debounce.js
/** Error message constants. */
var FUNC_ERROR_TEXT$1 = "Expected a function";
var nativeMax$1 = Math.max, nativeMin = Math.min;
/**
* Creates a debounced function that delays invoking `func` until after `wait`
* milliseconds have elapsed since the last time the debounced function was
* invoked. The debounced function comes with a `cancel` method to cancel
* delayed `func` invocations and a `flush` method to immediately invoke them.
* Provide `options` to indicate whether `func` should be invoked on the
* leading and/or trailing edge of the `wait` timeout. The `func` is invoked
* with the last arguments provided to the debounced function. Subsequent
* calls to the debounced function return the result of the last `func`
* invocation.
*
* **Note:** If `leading` and `trailing` options are `true`, `func` is
* invoked on the trailing edge of the timeout only if the debounced function
* is invoked more than once during the `wait` timeout.
*
* If `wait` is `0` and `leading` is `false`, `func` invocation is deferred
* until to the next tick, similar to `setTimeout` with a timeout of `0`.
*
* See [David Corbacho's article](https://css-tricks.com/debouncing-throttling-explained-examples/)
* for details over the differences between `_.debounce` and `_.throttle`.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Function
* @param {Function} func The function to debounce.
* @param {number} [wait=0] The number of milliseconds to delay.
* @param {Object} [options={}] The options object.
* @param {boolean} [options.leading=false]
*  Specify invoking on the leading edge of the timeout.
* @param {number} [options.maxWait]
*  The maximum time `func` is allowed to be delayed before it's invoked.
* @param {boolean} [options.trailing=true]
*  Specify invoking on the trailing edge of the timeout.
* @returns {Function} Returns the new debounced function.
* @example
*
* // Avoid costly calculations while the window size is in flux.
* jQuery(window).on('resize', _.debounce(calculateLayout, 150));
*
* // Invoke `sendMail` when clicked, debouncing subsequent calls.
* jQuery(element).on('click', _.debounce(sendMail, 300, {
*   'leading': true,
*   'trailing': false
* }));
*
* // Ensure `batchLog` is invoked once after 1 second of debounced calls.
* var debounced = _.debounce(batchLog, 250, { 'maxWait': 1000 });
* var source = new EventSource('/stream');
* jQuery(source).on('message', debounced);
*
* // Cancel the trailing debounced invocation.
* jQuery(window).on('popstate', debounced.cancel);
*/
function debounce(func, wait, options) {
	var lastArgs, lastThis, maxWait, result, timerId, lastCallTime, lastInvokeTime = 0, leading = false, maxing = false, trailing = true;
	if (typeof func != "function") throw new TypeError(FUNC_ERROR_TEXT$1);
	wait = toNumber(wait) || 0;
	if (isObject(options)) {
		leading = !!options.leading;
		maxing = "maxWait" in options;
		maxWait = maxing ? nativeMax$1(toNumber(options.maxWait) || 0, wait) : maxWait;
		trailing = "trailing" in options ? !!options.trailing : trailing;
	}
	function invokeFunc(time) {
		var args = lastArgs, thisArg = lastThis;
		lastArgs = lastThis = void 0;
		lastInvokeTime = time;
		result = func.apply(thisArg, args);
		return result;
	}
	function leadingEdge(time) {
		lastInvokeTime = time;
		timerId = setTimeout(timerExpired, wait);
		return leading ? invokeFunc(time) : result;
	}
	function remainingWait(time) {
		var timeSinceLastCall = time - lastCallTime, timeSinceLastInvoke = time - lastInvokeTime, timeWaiting = wait - timeSinceLastCall;
		return maxing ? nativeMin(timeWaiting, maxWait - timeSinceLastInvoke) : timeWaiting;
	}
	function shouldInvoke(time) {
		var timeSinceLastCall = time - lastCallTime, timeSinceLastInvoke = time - lastInvokeTime;
		return lastCallTime === void 0 || timeSinceLastCall >= wait || timeSinceLastCall < 0 || maxing && timeSinceLastInvoke >= maxWait;
	}
	function timerExpired() {
		var time = now();
		if (shouldInvoke(time)) return trailingEdge(time);
		timerId = setTimeout(timerExpired, remainingWait(time));
	}
	function trailingEdge(time) {
		timerId = void 0;
		if (trailing && lastArgs) return invokeFunc(time);
		lastArgs = lastThis = void 0;
		return result;
	}
	function cancel() {
		if (timerId !== void 0) clearTimeout(timerId);
		lastInvokeTime = 0;
		lastArgs = lastCallTime = lastThis = timerId = void 0;
	}
	function flush() {
		return timerId === void 0 ? result : trailingEdge(now());
	}
	function debounced() {
		var time = now(), isInvoking = shouldInvoke(time);
		lastArgs = arguments;
		lastThis = this;
		lastCallTime = time;
		if (isInvoking) {
			if (timerId === void 0) return leadingEdge(lastCallTime);
			if (maxing) {
				clearTimeout(timerId);
				timerId = setTimeout(timerExpired, wait);
				return invokeFunc(lastCallTime);
			}
		}
		if (timerId === void 0) timerId = setTimeout(timerExpired, wait);
		return result;
	}
	debounced.cancel = cancel;
	debounced.flush = flush;
	return debounced;
}
//#endregion
//#region ../../node_modules/lodash-es/_stackClear.js
/**
* Removes all key-value entries from the stack.
*
* @private
* @name clear
* @memberOf Stack
*/
function stackClear() {
	this.__data__ = new ListCache();
	this.size = 0;
}
//#endregion
//#region ../../node_modules/lodash-es/_stackDelete.js
/**
* Removes `key` and its value from the stack.
*
* @private
* @name delete
* @memberOf Stack
* @param {string} key The key of the value to remove.
* @returns {boolean} Returns `true` if the entry was removed, else `false`.
*/
function stackDelete(key) {
	var data = this.__data__, result = data["delete"](key);
	this.size = data.size;
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_stackGet.js
/**
* Gets the stack value for `key`.
*
* @private
* @name get
* @memberOf Stack
* @param {string} key The key of the value to get.
* @returns {*} Returns the entry value.
*/
function stackGet(key) {
	return this.__data__.get(key);
}
//#endregion
//#region ../../node_modules/lodash-es/_stackHas.js
/**
* Checks if a stack value for `key` exists.
*
* @private
* @name has
* @memberOf Stack
* @param {string} key The key of the entry to check.
* @returns {boolean} Returns `true` if an entry for `key` exists, else `false`.
*/
function stackHas(key) {
	return this.__data__.has(key);
}
//#endregion
//#region ../../node_modules/lodash-es/_stackSet.js
/** Used as the size to enable large array optimizations. */
var LARGE_ARRAY_SIZE = 200;
/**
* Sets the stack `key` to `value`.
*
* @private
* @name set
* @memberOf Stack
* @param {string} key The key of the value to set.
* @param {*} value The value to set.
* @returns {Object} Returns the stack cache instance.
*/
function stackSet(key, value) {
	var data = this.__data__;
	if (data instanceof ListCache) {
		var pairs = data.__data__;
		if (!Map$1 || pairs.length < LARGE_ARRAY_SIZE - 1) {
			pairs.push([key, value]);
			this.size = ++data.size;
			return this;
		}
		data = this.__data__ = new MapCache(pairs);
	}
	data.set(key, value);
	this.size = data.size;
	return this;
}
//#endregion
//#region ../../node_modules/lodash-es/_Stack.js
/**
* Creates a stack cache object to store key-value pairs.
*
* @private
* @constructor
* @param {Array} [entries] The key-value pairs to cache.
*/
function Stack(entries) {
	this.size = (this.__data__ = new ListCache(entries)).size;
}
Stack.prototype.clear = stackClear;
Stack.prototype["delete"] = stackDelete;
Stack.prototype.get = stackGet;
Stack.prototype.has = stackHas;
Stack.prototype.set = stackSet;
//#endregion
//#region ../../node_modules/lodash-es/_arraySome.js
/**
* A specialized version of `_.some` for arrays without support for iteratee
* shorthands.
*
* @private
* @param {Array} [array] The array to iterate over.
* @param {Function} predicate The function invoked per iteration.
* @returns {boolean} Returns `true` if any element passes the predicate check,
*  else `false`.
*/
function arraySome(array, predicate) {
	var index = -1, length = array == null ? 0 : array.length;
	while (++index < length) if (predicate(array[index], index, array)) return true;
	return false;
}
//#endregion
//#region ../../node_modules/lodash-es/_equalArrays.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG$5 = 1, COMPARE_UNORDERED_FLAG$3 = 2;
/**
* A specialized version of `baseIsEqualDeep` for arrays with support for
* partial deep comparisons.
*
* @private
* @param {Array} array The array to compare.
* @param {Array} other The other array to compare.
* @param {number} bitmask The bitmask flags. See `baseIsEqual` for more details.
* @param {Function} customizer The function to customize comparisons.
* @param {Function} equalFunc The function to determine equivalents of values.
* @param {Object} stack Tracks traversed `array` and `other` objects.
* @returns {boolean} Returns `true` if the arrays are equivalent, else `false`.
*/
function equalArrays(array, other, bitmask, customizer, equalFunc, stack) {
	var isPartial = bitmask & COMPARE_PARTIAL_FLAG$5, arrLength = array.length, othLength = other.length;
	if (arrLength != othLength && !(isPartial && othLength > arrLength)) return false;
	var arrStacked = stack.get(array);
	var othStacked = stack.get(other);
	if (arrStacked && othStacked) return arrStacked == other && othStacked == array;
	var index = -1, result = true, seen = bitmask & COMPARE_UNORDERED_FLAG$3 ? new SetCache() : void 0;
	stack.set(array, other);
	stack.set(other, array);
	while (++index < arrLength) {
		var arrValue = array[index], othValue = other[index];
		if (customizer) var compared = isPartial ? customizer(othValue, arrValue, index, other, array, stack) : customizer(arrValue, othValue, index, array, other, stack);
		if (compared !== void 0) {
			if (compared) continue;
			result = false;
			break;
		}
		if (seen) {
			if (!arraySome(other, function(othValue, othIndex) {
				if (!cacheHas(seen, othIndex) && (arrValue === othValue || equalFunc(arrValue, othValue, bitmask, customizer, stack))) return seen.push(othIndex);
			})) {
				result = false;
				break;
			}
		} else if (!(arrValue === othValue || equalFunc(arrValue, othValue, bitmask, customizer, stack))) {
			result = false;
			break;
		}
	}
	stack["delete"](array);
	stack["delete"](other);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_Uint8Array.js
/** Built-in value references. */
var Uint8Array$1 = root.Uint8Array;
//#endregion
//#region ../../node_modules/lodash-es/_mapToArray.js
/**
* Converts `map` to its key-value pairs.
*
* @private
* @param {Object} map The map to convert.
* @returns {Array} Returns the key-value pairs.
*/
function mapToArray(map) {
	var index = -1, result = Array(map.size);
	map.forEach(function(value, key) {
		result[++index] = [key, value];
	});
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_equalByTag.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG$4 = 1, COMPARE_UNORDERED_FLAG$2 = 2;
/** `Object#toString` result references. */
var boolTag$1 = "[object Boolean]", dateTag$1 = "[object Date]", errorTag$1 = "[object Error]", mapTag$2 = "[object Map]", numberTag$1 = "[object Number]", regexpTag$1 = "[object RegExp]", setTag$2 = "[object Set]", stringTag$1 = "[object String]", symbolTag = "[object Symbol]";
var arrayBufferTag$1 = "[object ArrayBuffer]", dataViewTag$2 = "[object DataView]";
/** Used to convert symbols to primitives and strings. */
var symbolProto$1 = Symbol$1 ? Symbol$1.prototype : void 0, symbolValueOf = symbolProto$1 ? symbolProto$1.valueOf : void 0;
/**
* A specialized version of `baseIsEqualDeep` for comparing objects of
* the same `toStringTag`.
*
* **Note:** This function only supports comparing values with tags of
* `Boolean`, `Date`, `Error`, `Number`, `RegExp`, or `String`.
*
* @private
* @param {Object} object The object to compare.
* @param {Object} other The other object to compare.
* @param {string} tag The `toStringTag` of the objects to compare.
* @param {number} bitmask The bitmask flags. See `baseIsEqual` for more details.
* @param {Function} customizer The function to customize comparisons.
* @param {Function} equalFunc The function to determine equivalents of values.
* @param {Object} stack Tracks traversed `object` and `other` objects.
* @returns {boolean} Returns `true` if the objects are equivalent, else `false`.
*/
function equalByTag(object, other, tag, bitmask, customizer, equalFunc, stack) {
	switch (tag) {
		case dataViewTag$2:
			if (object.byteLength != other.byteLength || object.byteOffset != other.byteOffset) return false;
			object = object.buffer;
			other = other.buffer;
		case arrayBufferTag$1:
			if (object.byteLength != other.byteLength || !equalFunc(new Uint8Array$1(object), new Uint8Array$1(other))) return false;
			return true;
		case boolTag$1:
		case dateTag$1:
		case numberTag$1: return eq(+object, +other);
		case errorTag$1: return object.name == other.name && object.message == other.message;
		case regexpTag$1:
		case stringTag$1: return object == other + "";
		case mapTag$2: var convert = mapToArray;
		case setTag$2:
			var isPartial = bitmask & COMPARE_PARTIAL_FLAG$4;
			convert || (convert = setToArray);
			if (object.size != other.size && !isPartial) return false;
			var stacked = stack.get(object);
			if (stacked) return stacked == other;
			bitmask |= COMPARE_UNORDERED_FLAG$2;
			stack.set(object, other);
			var result = equalArrays(convert(object), convert(other), bitmask, customizer, equalFunc, stack);
			stack["delete"](object);
			return result;
		case symbolTag: if (symbolValueOf) return symbolValueOf.call(object) == symbolValueOf.call(other);
	}
	return false;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseGetAllKeys.js
/**
* The base implementation of `getAllKeys` and `getAllKeysIn` which uses
* `keysFunc` and `symbolsFunc` to get the enumerable property names and
* symbols of `object`.
*
* @private
* @param {Object} object The object to query.
* @param {Function} keysFunc The function to get the keys of `object`.
* @param {Function} symbolsFunc The function to get the symbols of `object`.
* @returns {Array} Returns the array of property names and symbols.
*/
function baseGetAllKeys(object, keysFunc, symbolsFunc) {
	var result = keysFunc(object);
	return isArray(object) ? result : arrayPush(result, symbolsFunc(object));
}
//#endregion
//#region ../../node_modules/lodash-es/stubArray.js
/**
* This method returns a new empty array.
*
* @static
* @memberOf _
* @since 4.13.0
* @category Util
* @returns {Array} Returns the new empty array.
* @example
*
* var arrays = _.times(2, _.stubArray);
*
* console.log(arrays);
* // => [[], []]
*
* console.log(arrays[0] === arrays[1]);
* // => false
*/
function stubArray() {
	return [];
}
//#endregion
//#region ../../node_modules/lodash-es/_getSymbols.js
/** Built-in value references. */
var propertyIsEnumerable = Object.prototype.propertyIsEnumerable;
var nativeGetSymbols = Object.getOwnPropertySymbols;
/**
* Creates an array of the own enumerable symbols of `object`.
*
* @private
* @param {Object} object The object to query.
* @returns {Array} Returns the array of symbols.
*/
var getSymbols = !nativeGetSymbols ? stubArray : function(object) {
	if (object == null) return [];
	object = Object(object);
	return arrayFilter(nativeGetSymbols(object), function(symbol) {
		return propertyIsEnumerable.call(object, symbol);
	});
};
//#endregion
//#region ../../node_modules/lodash-es/stubFalse.js
/**
* This method returns `false`.
*
* @static
* @memberOf _
* @since 4.13.0
* @category Util
* @returns {boolean} Returns `false`.
* @example
*
* _.times(2, _.stubFalse);
* // => [false, false]
*/
function stubFalse() {
	return false;
}
//#endregion
//#region ../../node_modules/lodash-es/isBuffer.js
/** Detect free variable `exports`. */
var freeExports$1 = typeof exports == "object" && exports && !exports.nodeType && exports;
/** Detect free variable `module`. */
var freeModule$1 = freeExports$1 && typeof module == "object" && module && !module.nodeType && module;
/** Built-in value references. */
var Buffer$1 = freeModule$1 && freeModule$1.exports === freeExports$1 ? root.Buffer : void 0;
/**
* Checks if `value` is a buffer.
*
* @static
* @memberOf _
* @since 4.3.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a buffer, else `false`.
* @example
*
* _.isBuffer(new Buffer(2));
* // => true
*
* _.isBuffer(new Uint8Array(2));
* // => false
*/
var isBuffer = (Buffer$1 ? Buffer$1.isBuffer : void 0) || stubFalse;
//#endregion
//#region ../../node_modules/lodash-es/_isIndex.js
/** Used as references for various `Number` constants. */
var MAX_SAFE_INTEGER = 9007199254740991;
/** Used to detect unsigned integer values. */
var reIsUint = /^(?:0|[1-9]\d*)$/;
/**
* Checks if `value` is a valid array-like index.
*
* @private
* @param {*} value The value to check.
* @param {number} [length=MAX_SAFE_INTEGER] The upper bounds of a valid index.
* @returns {boolean} Returns `true` if `value` is a valid index, else `false`.
*/
function isIndex(value, length) {
	var type = typeof value;
	length = length == null ? MAX_SAFE_INTEGER : length;
	return !!length && (type == "number" || type != "symbol" && reIsUint.test(value)) && value > -1 && value % 1 == 0 && value < length;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsTypedArray.js
/** `Object#toString` result references. */
var argsTag$1 = "[object Arguments]", arrayTag$1 = "[object Array]", boolTag = "[object Boolean]", dateTag = "[object Date]", errorTag = "[object Error]", funcTag = "[object Function]", mapTag$1 = "[object Map]", numberTag = "[object Number]", objectTag$2 = "[object Object]", regexpTag = "[object RegExp]", setTag$1 = "[object Set]", stringTag = "[object String]", weakMapTag$1 = "[object WeakMap]";
var arrayBufferTag = "[object ArrayBuffer]", dataViewTag$1 = "[object DataView]", float32Tag = "[object Float32Array]", float64Tag = "[object Float64Array]", int8Tag = "[object Int8Array]", int16Tag = "[object Int16Array]", int32Tag = "[object Int32Array]", uint8Tag = "[object Uint8Array]", uint8ClampedTag = "[object Uint8ClampedArray]", uint16Tag = "[object Uint16Array]", uint32Tag = "[object Uint32Array]";
/** Used to identify `toStringTag` values of typed arrays. */
var typedArrayTags = {};
typedArrayTags[float32Tag] = typedArrayTags[float64Tag] = typedArrayTags[int8Tag] = typedArrayTags[int16Tag] = typedArrayTags[int32Tag] = typedArrayTags[uint8Tag] = typedArrayTags[uint8ClampedTag] = typedArrayTags[uint16Tag] = typedArrayTags[uint32Tag] = true;
typedArrayTags[argsTag$1] = typedArrayTags[arrayTag$1] = typedArrayTags[arrayBufferTag] = typedArrayTags[boolTag] = typedArrayTags[dataViewTag$1] = typedArrayTags[dateTag] = typedArrayTags[errorTag] = typedArrayTags[funcTag] = typedArrayTags[mapTag$1] = typedArrayTags[numberTag] = typedArrayTags[objectTag$2] = typedArrayTags[regexpTag] = typedArrayTags[setTag$1] = typedArrayTags[stringTag] = typedArrayTags[weakMapTag$1] = false;
/**
* The base implementation of `_.isTypedArray` without Node.js optimizations.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a typed array, else `false`.
*/
function baseIsTypedArray(value) {
	return isObjectLike(value) && isLength(value.length) && !!typedArrayTags[baseGetTag(value)];
}
//#endregion
//#region ../../node_modules/lodash-es/_nodeUtil.js
/** Detect free variable `exports`. */
var freeExports = typeof exports == "object" && exports && !exports.nodeType && exports;
/** Detect free variable `module`. */
var freeModule = freeExports && typeof module == "object" && module && !module.nodeType && module;
/** Detect free variable `process` from Node.js. */
var freeProcess = freeModule && freeModule.exports === freeExports && freeGlobal.process;
/** Used to access faster Node.js helpers. */
var nodeUtil = function() {
	try {
		var types = freeModule && freeModule.require && freeModule.require("util").types;
		if (types) return types;
		return freeProcess && freeProcess.binding && freeProcess.binding("util");
	} catch (e) {}
}();
//#endregion
//#region ../../node_modules/lodash-es/isTypedArray.js
var nodeIsTypedArray = nodeUtil && nodeUtil.isTypedArray;
/**
* Checks if `value` is classified as a typed array.
*
* @static
* @memberOf _
* @since 3.0.0
* @category Lang
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a typed array, else `false`.
* @example
*
* _.isTypedArray(new Uint8Array);
* // => true
*
* _.isTypedArray([]);
* // => false
*/
var isTypedArray = nodeIsTypedArray ? baseUnary(nodeIsTypedArray) : baseIsTypedArray;
//#endregion
//#region ../../node_modules/lodash-es/_arrayLikeKeys.js
/** Used to check objects for own properties. */
var hasOwnProperty$3 = Object.prototype.hasOwnProperty;
/**
* Creates an array of the enumerable property names of the array-like `value`.
*
* @private
* @param {*} value The value to query.
* @param {boolean} inherited Specify returning inherited property names.
* @returns {Array} Returns the array of property names.
*/
function arrayLikeKeys(value, inherited) {
	var isArr = isArray(value), isArg = !isArr && isArguments(value), isBuff = !isArr && !isArg && isBuffer(value), isType = !isArr && !isArg && !isBuff && isTypedArray(value), skipIndexes = isArr || isArg || isBuff || isType, result = skipIndexes ? baseTimes(value.length, String) : [], length = result.length;
	for (var key in value) if ((inherited || hasOwnProperty$3.call(value, key)) && !(skipIndexes && (key == "length" || isBuff && (key == "offset" || key == "parent") || isType && (key == "buffer" || key == "byteLength" || key == "byteOffset") || isIndex(key, length)))) result.push(key);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_isPrototype.js
/** Used for built-in method references. */
var objectProto = Object.prototype;
/**
* Checks if `value` is likely a prototype object.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` is a prototype, else `false`.
*/
function isPrototype(value) {
	var Ctor = value && value.constructor;
	return value === (typeof Ctor == "function" && Ctor.prototype || objectProto);
}
//#endregion
//#region ../../node_modules/lodash-es/_overArg.js
/**
* Creates a unary function that invokes `func` with its argument transformed.
*
* @private
* @param {Function} func The function to wrap.
* @param {Function} transform The argument transform.
* @returns {Function} Returns the new function.
*/
function overArg(func, transform) {
	return function(arg) {
		return func(transform(arg));
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_nativeKeys.js
var nativeKeys = overArg(Object.keys, Object);
//#endregion
//#region ../../node_modules/lodash-es/_baseKeys.js
/** Used to check objects for own properties. */
var hasOwnProperty$2 = Object.prototype.hasOwnProperty;
/**
* The base implementation of `_.keys` which doesn't treat sparse arrays as dense.
*
* @private
* @param {Object} object The object to query.
* @returns {Array} Returns the array of property names.
*/
function baseKeys(object) {
	if (!isPrototype(object)) return nativeKeys(object);
	var result = [];
	for (var key in Object(object)) if (hasOwnProperty$2.call(object, key) && key != "constructor") result.push(key);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/keys.js
/**
* Creates an array of the own enumerable property names of `object`.
*
* **Note:** Non-object values are coerced to objects. See the
* [ES spec](http://ecma-international.org/ecma-262/7.0/#sec-object.keys)
* for more details.
*
* @static
* @since 0.1.0
* @memberOf _
* @category Object
* @param {Object} object The object to query.
* @returns {Array} Returns the array of property names.
* @example
*
* function Foo() {
*   this.a = 1;
*   this.b = 2;
* }
*
* Foo.prototype.c = 3;
*
* _.keys(new Foo);
* // => ['a', 'b'] (iteration order is not guaranteed)
*
* _.keys('hi');
* // => ['0', '1']
*/
function keys(object) {
	return isArrayLike(object) ? arrayLikeKeys(object) : baseKeys(object);
}
//#endregion
//#region ../../node_modules/lodash-es/_getAllKeys.js
/**
* Creates an array of own enumerable property names and symbols of `object`.
*
* @private
* @param {Object} object The object to query.
* @returns {Array} Returns the array of property names and symbols.
*/
function getAllKeys(object) {
	return baseGetAllKeys(object, keys, getSymbols);
}
//#endregion
//#region ../../node_modules/lodash-es/_equalObjects.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG$3 = 1;
/** Used to check objects for own properties. */
var hasOwnProperty$1 = Object.prototype.hasOwnProperty;
/**
* A specialized version of `baseIsEqualDeep` for objects with support for
* partial deep comparisons.
*
* @private
* @param {Object} object The object to compare.
* @param {Object} other The other object to compare.
* @param {number} bitmask The bitmask flags. See `baseIsEqual` for more details.
* @param {Function} customizer The function to customize comparisons.
* @param {Function} equalFunc The function to determine equivalents of values.
* @param {Object} stack Tracks traversed `object` and `other` objects.
* @returns {boolean} Returns `true` if the objects are equivalent, else `false`.
*/
function equalObjects(object, other, bitmask, customizer, equalFunc, stack) {
	var isPartial = bitmask & COMPARE_PARTIAL_FLAG$3, objProps = getAllKeys(object), objLength = objProps.length;
	if (objLength != getAllKeys(other).length && !isPartial) return false;
	var index = objLength;
	while (index--) {
		var key = objProps[index];
		if (!(isPartial ? key in other : hasOwnProperty$1.call(other, key))) return false;
	}
	var objStacked = stack.get(object);
	var othStacked = stack.get(other);
	if (objStacked && othStacked) return objStacked == other && othStacked == object;
	var result = true;
	stack.set(object, other);
	stack.set(other, object);
	var skipCtor = isPartial;
	while (++index < objLength) {
		key = objProps[index];
		var objValue = object[key], othValue = other[key];
		if (customizer) var compared = isPartial ? customizer(othValue, objValue, key, other, object, stack) : customizer(objValue, othValue, key, object, other, stack);
		if (!(compared === void 0 ? objValue === othValue || equalFunc(objValue, othValue, bitmask, customizer, stack) : compared)) {
			result = false;
			break;
		}
		skipCtor || (skipCtor = key == "constructor");
	}
	if (result && !skipCtor) {
		var objCtor = object.constructor, othCtor = other.constructor;
		if (objCtor != othCtor && "constructor" in object && "constructor" in other && !(typeof objCtor == "function" && objCtor instanceof objCtor && typeof othCtor == "function" && othCtor instanceof othCtor)) result = false;
	}
	stack["delete"](object);
	stack["delete"](other);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_DataView.js
var DataView$1 = getNative(root, "DataView");
//#endregion
//#region ../../node_modules/lodash-es/_Promise.js
var Promise$1 = getNative(root, "Promise");
//#endregion
//#region ../../node_modules/lodash-es/_WeakMap.js
var WeakMap$1 = getNative(root, "WeakMap");
//#endregion
//#region ../../node_modules/lodash-es/_getTag.js
/** `Object#toString` result references. */
var mapTag = "[object Map]", objectTag$1 = "[object Object]", promiseTag = "[object Promise]", setTag = "[object Set]", weakMapTag = "[object WeakMap]";
var dataViewTag = "[object DataView]";
/** Used to detect maps, sets, and weakmaps. */
var dataViewCtorString = toSource(DataView$1), mapCtorString = toSource(Map$1), promiseCtorString = toSource(Promise$1), setCtorString = toSource(Set$1), weakMapCtorString = toSource(WeakMap$1);
/**
* Gets the `toStringTag` of `value`.
*
* @private
* @param {*} value The value to query.
* @returns {string} Returns the `toStringTag`.
*/
var getTag = baseGetTag;
if (DataView$1 && getTag(new DataView$1(/* @__PURE__ */ new ArrayBuffer(1))) != dataViewTag || Map$1 && getTag(new Map$1()) != mapTag || Promise$1 && getTag(Promise$1.resolve()) != promiseTag || Set$1 && getTag(new Set$1()) != setTag || WeakMap$1 && getTag(new WeakMap$1()) != weakMapTag) getTag = function(value) {
	var result = baseGetTag(value), Ctor = result == objectTag$1 ? value.constructor : void 0, ctorString = Ctor ? toSource(Ctor) : "";
	if (ctorString) switch (ctorString) {
		case dataViewCtorString: return dataViewTag;
		case mapCtorString: return mapTag;
		case promiseCtorString: return promiseTag;
		case setCtorString: return setTag;
		case weakMapCtorString: return weakMapTag;
	}
	return result;
};
var _getTag_default = getTag;
//#endregion
//#region ../../node_modules/lodash-es/_baseIsEqualDeep.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG$2 = 1;
/** `Object#toString` result references. */
var argsTag = "[object Arguments]", arrayTag = "[object Array]", objectTag = "[object Object]";
/** Used to check objects for own properties. */
var hasOwnProperty = Object.prototype.hasOwnProperty;
/**
* A specialized version of `baseIsEqual` for arrays and objects which performs
* deep comparisons and tracks traversed objects enabling objects with circular
* references to be compared.
*
* @private
* @param {Object} object The object to compare.
* @param {Object} other The other object to compare.
* @param {number} bitmask The bitmask flags. See `baseIsEqual` for more details.
* @param {Function} customizer The function to customize comparisons.
* @param {Function} equalFunc The function to determine equivalents of values.
* @param {Object} [stack] Tracks traversed `object` and `other` objects.
* @returns {boolean} Returns `true` if the objects are equivalent, else `false`.
*/
function baseIsEqualDeep(object, other, bitmask, customizer, equalFunc, stack) {
	var objIsArr = isArray(object), othIsArr = isArray(other), objTag = objIsArr ? arrayTag : _getTag_default(object), othTag = othIsArr ? arrayTag : _getTag_default(other);
	objTag = objTag == argsTag ? objectTag : objTag;
	othTag = othTag == argsTag ? objectTag : othTag;
	var objIsObj = objTag == objectTag, othIsObj = othTag == objectTag, isSameTag = objTag == othTag;
	if (isSameTag && isBuffer(object)) {
		if (!isBuffer(other)) return false;
		objIsArr = true;
		objIsObj = false;
	}
	if (isSameTag && !objIsObj) {
		stack || (stack = new Stack());
		return objIsArr || isTypedArray(object) ? equalArrays(object, other, bitmask, customizer, equalFunc, stack) : equalByTag(object, other, objTag, bitmask, customizer, equalFunc, stack);
	}
	if (!(bitmask & COMPARE_PARTIAL_FLAG$2)) {
		var objIsWrapped = objIsObj && hasOwnProperty.call(object, "__wrapped__"), othIsWrapped = othIsObj && hasOwnProperty.call(other, "__wrapped__");
		if (objIsWrapped || othIsWrapped) {
			var objUnwrapped = objIsWrapped ? object.value() : object, othUnwrapped = othIsWrapped ? other.value() : other;
			stack || (stack = new Stack());
			return equalFunc(objUnwrapped, othUnwrapped, bitmask, customizer, stack);
		}
	}
	if (!isSameTag) return false;
	stack || (stack = new Stack());
	return equalObjects(object, other, bitmask, customizer, equalFunc, stack);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsEqual.js
/**
* The base implementation of `_.isEqual` which supports partial comparisons
* and tracks traversed objects.
*
* @private
* @param {*} value The value to compare.
* @param {*} other The other value to compare.
* @param {boolean} bitmask The bitmask flags.
*  1 - Unordered comparison
*  2 - Partial comparison
* @param {Function} [customizer] The function to customize comparisons.
* @param {Object} [stack] Tracks traversed `value` and `other` objects.
* @returns {boolean} Returns `true` if the values are equivalent, else `false`.
*/
function baseIsEqual(value, other, bitmask, customizer, stack) {
	if (value === other) return true;
	if (value == null || other == null || !isObjectLike(value) && !isObjectLike(other)) return value !== value && other !== other;
	return baseIsEqualDeep(value, other, bitmask, customizer, baseIsEqual, stack);
}
//#endregion
//#region ../../node_modules/lodash-es/isEqual.js
/**
* Performs a deep comparison between two values to determine if they are
* equivalent.
*
* **Note:** This method supports comparing arrays, array buffers, booleans,
* date objects, error objects, maps, numbers, `Object` objects, regexes,
* sets, strings, symbols, and typed arrays. `Object` objects are compared
* by their own, not inherited, enumerable properties. Functions and DOM
* nodes are compared by strict equality, i.e. `===`.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Lang
* @param {*} value The value to compare.
* @param {*} other The other value to compare.
* @returns {boolean} Returns `true` if the values are equivalent, else `false`.
* @example
*
* var object = { 'a': 1 };
* var other = { 'a': 1 };
*
* _.isEqual(object, other);
* // => true
*
* object === other;
* // => false
*/
function isEqual(value, other) {
	return baseIsEqual(value, other);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseSlice.js
var import_papaparse_min = /* @__PURE__ */ __toESM((/* @__PURE__ */ __commonJSMin(((exports, module) => {
	/* @license
	Papa Parse
	v5.5.4
	https://github.com/mholt/PapaParse
	License: MIT
	*/
	((e, t) => {
		"function" == typeof define && define.amd ? define([], t) : "object" == typeof module && "undefined" != typeof exports ? module.exports = t() : e.Papa = t();
	})(exports, function r() {
		var n = "undefined" != typeof self ? self : "undefined" != typeof window ? window : void 0 !== n ? n : {};
		var d, s = !n.document && !!n.postMessage, a = n.IS_PAPA_WORKER || !1, o = {}, h = 0, v = {};
		function P(e) {
			return 65279 === e.charCodeAt(0) ? e.slice(1) : e;
		}
		function u(e) {
			this._handle = null, this._finished = !1, this._completed = !1, this._halted = !1, this._input = null, this._baseIndex = 0, this._partialLine = "", this._rowCount = 0, this._start = 0, this._nextChunk = null, this.isFirstChunk = !0, this._completeResults = {
				data: [],
				errors: [],
				meta: {}
			}, function(e) {
				var t = b(e);
				t.chunkSize = parseInt(t.chunkSize), e.step || e.chunk || (t.chunkSize = null);
				this._handle = new i(t), (this._handle.streamer = this)._config = t;
			}.call(this, e), this.parseChunk = function(t, e) {
				var i = parseInt(this._config.skipFirstNLines) || 0;
				if (this.isFirstChunk && 0 < i) {
					let e = this._config.newline;
					e || (r = this._config.quoteChar || "\"", e = this._handle.guessLineEndings(t, r)), t = [...t.split(e).slice(i)].join(e);
				}
				this.isFirstChunk && q(this._config.beforeFirstChunk) && void 0 !== (r = this._config.beforeFirstChunk(t)) && (t = r), this.isFirstChunk = !1, this._halted = !1;
				var i = this._partialLine + t, r = (this._partialLine = "", this._handle.parse(i, this._baseIndex, !this._finished));
				if (!this._handle.paused() && !this._handle.aborted()) {
					t = r.meta.cursor, i = (this._finished || (this._partialLine = i.substring(t - this._baseIndex), this._baseIndex = t), r && r.data && (this._rowCount += r.data.length), this._finished || this._config.preview && this._rowCount >= this._config.preview);
					if (a) n.postMessage({
						results: r,
						workerId: v.WORKER_ID,
						finished: i
					});
					else if (q(this._config.chunk) && !e) {
						if (this._config.chunk(r, this._handle), this._handle.paused() || this._handle.aborted()) return void (this._halted = !0);
						this._completeResults = r = void 0;
					}
					return this._config.step || this._config.chunk || (this._completeResults.data = this._completeResults.data.concat(r.data), this._completeResults.errors = this._completeResults.errors.concat(r.errors), this._completeResults.meta = r.meta), this._completed || !i || !q(this._config.complete) || r && r.meta.aborted || (this._config.complete(this._completeResults, this._input), this._completed = !0), i || r && r.meta.paused || this._nextChunk(), r;
				}
				this._halted = !0;
			}, this._sendError = function(e) {
				q(this._config.error) ? this._config.error(e) : a && this._config.error && n.postMessage({
					workerId: v.WORKER_ID,
					error: e,
					finished: !1
				});
			};
		}
		function f(e) {
			var r;
			(e = e || {}).chunkSize || (e.chunkSize = v.RemoteChunkSize), u.call(this, e), this._nextChunk = s ? function() {
				this._readChunk(), this._chunkLoaded();
			} : function() {
				this._readChunk();
			}, this.stream = function(e) {
				this._input = e, this._nextChunk();
			}, this._readChunk = function() {
				if (this._finished) this._chunkLoaded();
				else {
					if (r = new XMLHttpRequest(), this._config.withCredentials && (r.withCredentials = this._config.withCredentials), s || (r.onload = y(this._chunkLoaded, this), r.onerror = y(this._chunkError, this)), r.open(this._config.downloadRequestBody ? "POST" : "GET", this._input, !s), this._config.downloadRequestHeaders) {
						var e, t = this._config.downloadRequestHeaders;
						for (e in t) r.setRequestHeader(e, t[e]);
					}
					var i;
					this._config.chunkSize && (i = this._start + this._config.chunkSize - 1, r.setRequestHeader("Range", "bytes=" + this._start + "-" + i));
					try {
						r.send(this._config.downloadRequestBody);
					} catch (e) {
						this._chunkError(e.message);
					}
					s && 0 === r.status && this._chunkError();
				}
			}, this._chunkLoaded = function() {
				4 === r.readyState && (r.status < 200 || 400 <= r.status ? this._chunkError() : (this._start += this._config.chunkSize || r.responseText.length, this._finished = !this._config.chunkSize || this._start >= ((e) => null !== (e = e.getResponseHeader("Content-Range")) ? parseInt(e.substring(e.lastIndexOf("/") + 1)) : -1)(r), this.parseChunk(r.responseText)));
			}, this._chunkError = function(e) {
				e = r.statusText || e;
				this._sendError(new Error(e));
			};
		}
		function l(e) {
			(e = e || {}).chunkSize || (e.chunkSize = v.LocalChunkSize), u.call(this, e);
			var i, r, n = "undefined" != typeof FileReader;
			this.stream = function(e) {
				this._input = e, r = e.slice || e.webkitSlice || e.mozSlice, n ? ((i = new FileReader()).onload = y(this._chunkLoaded, this), i.onerror = y(this._chunkError, this)) : i = new FileReaderSync(), this._nextChunk();
			}, this._nextChunk = function() {
				this._finished || this._config.preview && !(this._rowCount < this._config.preview) || this._readChunk();
			}, this._readChunk = function() {
				var e = this._input, t = (this._config.chunkSize && (t = Math.min(this._start + this._config.chunkSize, this._input.size), e = r.call(e, this._start, t)), i.readAsText(e, this._config.encoding));
				n || this._chunkLoaded({ target: { result: t } });
			}, this._chunkLoaded = function(e) {
				this._start += this._config.chunkSize, this._finished = !this._config.chunkSize || this._start >= this._input.size, this.parseChunk(e.target.result);
			}, this._chunkError = function() {
				this._sendError(i.error);
			};
		}
		function c(e) {
			var i;
			u.call(this, e = e || {}), this.stream = function(e) {
				return i = e, this._nextChunk();
			}, this._nextChunk = function() {
				var e, t;
				if (!this._finished) return e = this._config.chunkSize, i = e ? (t = i.substring(0, e), i.substring(e)) : (t = i, ""), this._finished = !i, this.parseChunk(t);
			};
		}
		function p(e) {
			u.call(this, e = e || {});
			var t = [], i = !0, r = !1;
			this.pause = function() {
				u.prototype.pause.apply(this, arguments), this._input.pause();
			}, this.resume = function() {
				u.prototype.resume.apply(this, arguments), this._input.resume();
			}, this.stream = function(e) {
				this._input = e, this._input.on("data", this._streamData), this._input.on("end", this._streamEnd), this._input.on("error", this._streamError);
			}, this._checkIsFinished = function() {
				r && 1 === t.length && (this._finished = !0);
			}, this._nextChunk = function() {
				this._checkIsFinished(), t.length ? this.parseChunk(t.shift()) : i = !0;
			}, this._streamData = y(function(e) {
				try {
					t.push("string" == typeof e ? e : e.toString(this._config.encoding)), i && (i = !1, this._checkIsFinished(), this.parseChunk(t.shift()));
				} catch (e) {
					this._streamError(e);
				}
			}, this), this._streamError = y(function(e) {
				this._streamCleanUp(), this._sendError(e);
			}, this), this._streamEnd = y(function() {
				this._streamCleanUp(), r = !0, this._streamData("");
			}, this), this._streamCleanUp = y(function() {
				this._input.removeListener("data", this._streamData), this._input.removeListener("end", this._streamEnd), this._input.removeListener("error", this._streamError);
			}, this);
		}
		function i(m) {
			var n, s, a, t, o = Math.pow(2, 53), h = -o, u = /^\s*-?(\d+\.?|\.\d+|\d+\.\d+)([eE][-+]?\d+)?\s*$/, d = /^((\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d:[0-5]\d\.\d+([+-][0-2]\d:[0-5]\d|Z))|(\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d:[0-5]\d([+-][0-2]\d:[0-5]\d|Z))|(\d{4}-[01]\d-[0-3]\dT[0-2]\d:[0-5]\d([+-][0-2]\d:[0-5]\d|Z)))$/, i = this, r = 0, f = 0, l = !1, e = !1, c = [], p = {
				data: [],
				errors: [],
				meta: {}
			};
			function y(e) {
				return "greedy" === m.skipEmptyLines ? "" === e.join("").trim() : 1 === e.length && 0 === e[0].length;
			}
			function g() {
				if (p && a && (k("Delimiter", "UndetectableDelimiter", "Unable to auto-detect delimiting character; defaulted to '" + v.DefaultDelimiter + "'"), a = !1), m.skipEmptyLines && (p.data = p.data.filter(function(e) {
					return !y(e);
				})), _()) {
					if (p) if (Array.isArray(p.data[0])) {
						for (var e = 0; _() && e < p.data.length; e++) p.data[e].forEach(t);
						p.data.splice(0, 1);
					} else p.data.forEach(t);
					function t(e, t) {
						e = P(e), q(m.transformHeader) && (e = m.transformHeader(e, t)), c.push(e);
					}
				}
				function i(e, t) {
					for (var i = m.header ? {} : [], r = 0; r < e.length; r++) {
						var n = r, s = e[r], s = ((e, t) => ((e) => (m.dynamicTypingFunction && void 0 === m.dynamicTyping[e] && (m.dynamicTyping[e] = m.dynamicTypingFunction(e)), !0 === (m.dynamicTyping[e] || m.dynamicTyping)))(e) ? "true" === t || "TRUE" === t || "false" !== t && "FALSE" !== t && (((e) => {
							if (u.test(e)) {
								e = parseFloat(e);
								if (h < e && e < o) return 1;
							}
						})(t) ? parseFloat(t) : d.test(t) ? new Date(t) : "" === t ? null : t) : t)(n = m.header ? r >= c.length ? "__parsed_extra" : c[r] : n, s = m.transform ? m.transform(s, n) : s);
						"__parsed_extra" === n ? (i[n] = i[n] || [], i[n].push(s)) : i[n] = s;
					}
					return m.header && (r > c.length ? k("FieldMismatch", "TooManyFields", "Too many fields: expected " + c.length + " fields but parsed " + r, f + t) : r < c.length && k("FieldMismatch", "TooFewFields", "Too few fields: expected " + c.length + " fields but parsed " + r, f + t)), i;
				}
				var r;
				p && (m.header || m.dynamicTyping || m.transform) && (r = 1, !p.data.length || Array.isArray(p.data[0]) ? (p.data = p.data.map(i), r = p.data.length) : p.data = i(p.data, 0), m.header && p.meta && (p.meta.fields = c), f += r);
			}
			function _() {
				return m.header && 0 === c.length;
			}
			function k(e, t, i, r) {
				e = {
					type: e,
					code: t,
					message: i
				};
				void 0 !== r && (e.row = r), p.errors.push(e);
			}
			q(m.step) && (t = m.step, m.step = function(e) {
				p = e, _() ? g() : (g(), 0 !== p.data.length && (r += e.data.length, m.preview && r > m.preview ? s.abort() : (p.data = p.data[0], t(p, i))));
			}), this.parse = function(e, t, i) {
				var r = m.quoteChar || "\"", r = (m.newline || (m.newline = this.guessLineEndings(e, r)), a = !1, m.delimiter ? q(m.delimiter) && (m.delimiter = m.delimiter(e), p.meta.delimiter = m.delimiter) : ((r = ((e, t, i, r, n) => {
					var s, a, o, h;
					n = n || [
						",",
						"	",
						"|",
						";",
						v.RECORD_SEP,
						v.UNIT_SEP
					];
					for (var u = 0; u < n.length; u++) {
						for (var d, f = n[u], l = 0, c = 0, p = 0, g = (o = void 0, new E({
							comments: r,
							delimiter: f,
							newline: t,
							preview: 10
						}).parse(e)), _ = 0; _ < g.data.length; _++) i && y(g.data[_]) ? p++ : (d = g.data[_].length, c += d, void 0 === o ? o = d : 0 < d && (l += Math.abs(d - o), o = d));
						0 < g.data.length && (c /= g.data.length - p), (void 0 === a || l <= a) && (void 0 === h || h < c) && 1.99 < c && (a = l, s = f, h = c);
					}
					return {
						successful: !!(m.delimiter = s),
						bestDelimiter: s
					};
				})(e, m.newline, m.skipEmptyLines, m.comments, m.delimitersToGuess)).successful ? m.delimiter = r.bestDelimiter : (a = !0, m.delimiter = v.DefaultDelimiter), p.meta.delimiter = m.delimiter), b(m));
				return m.preview && m.header && r.preview++, n = e, s = new E(r), p = s.parse(n, t, i), g(), l ? { meta: { paused: !0 } } : p || { meta: { paused: !1 } };
			}, this.paused = function() {
				return l;
			}, this.pause = function() {
				l = !0, s.abort(), n = q(m.chunk) ? "" : n.substring(s.getCharIndex());
			}, this.resume = function() {
				i.streamer._halted ? (l = !1, i.streamer.parseChunk(n, !0)) : setTimeout(i.resume, 3);
			}, this.aborted = function() {
				return e;
			}, this.abort = function() {
				e = !0, s.abort(), p.meta.aborted = !0, q(m.complete) && m.complete(p), n = "";
			}, this.guessLineEndings = function(e, t) {
				e = e.substring(0, 1048576);
				var t = new RegExp(U(t) + "([^]*?)" + U(t), "gm"), i = (e = e.replace(t, "")).split("\r"), t = e.split("\n"), e = 1 < t.length && t[0].length < i[0].length;
				if (1 === i.length || e) return "\n";
				for (var r = 0, n = 0; n < i.length; n++) "\n" === i[n][0] && r++;
				return r >= i.length / 2 ? "\r\n" : "\r";
			};
		}
		function U(e) {
			return e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}
		function E(C) {
			var S = (C = C || {}).delimiter, O = C.newline, x = C.comments, I = C.step, A = C.preview, T = C.fastMode, D = null, L = !1, F = null == C.quoteChar ? "\"" : C.quoteChar, j = F;
			if (void 0 !== C.escapeChar && (j = C.escapeChar), ("string" != typeof S || -1 < v.BAD_DELIMITERS.indexOf(S)) && (S = ","), x === S) throw new Error("Comment character same as delimiter");
			!0 === x ? x = "#" : ("string" != typeof x || -1 < v.BAD_DELIMITERS.indexOf(x)) && (x = !1), "\n" !== O && "\r" !== O && "\r\n" !== O && (O = "\n");
			var z = 0, M = !1;
			this.parse = function(i, t, r) {
				if ("string" != typeof i) throw new Error("Input must be a string");
				var n = i.length, e = S.length, s = O.length, a = x.length, o = q(I), h = [], u = [], d = [], f = z = 0;
				if (!i) return w();
				if (T || !1 !== T && -1 === i.indexOf(F)) {
					for (var l = i.split(O), c = 0; c < l.length; c++) {
						if (d = l[c], z += d.length, c !== l.length - 1) z += O.length;
						else if (r) return w();
						if (!x || d.substring(0, a) !== x) {
							if (o) {
								if (h = [], k(d.split(S)), R(), M) return w();
							} else k(d.split(S));
							if (A && A <= c) return h = h.slice(0, A), w(!0);
						}
					}
					return w();
				}
				for (var p = i.indexOf(S, z), g = i.indexOf(O, z), _ = new RegExp(U(j) + U(F), "g"), m = i.indexOf(F, z);;) if (i[z] === F) for (m = z, z++;;) {
					if (-1 === (m = i.indexOf(F, m + 1))) return r || u.push({
						type: "Quotes",
						code: "MissingQuotes",
						message: "Quoted field unterminated",
						row: h.length,
						index: z
					}), E();
					if (m === n - 1) return E(i.substring(z, m).replace(_, F));
					if (F === j && i[m + 1] === j) m++;
					else if (F === j || 0 === m || i[m - 1] !== j) {
						-1 !== p && p < m + 1 && (p = i.indexOf(S, m + 1));
						var y = v(-1 === (g = -1 !== g && g < m + 1 ? i.indexOf(O, m + 1) : g) ? p : Math.min(p, g));
						if (i.substr(m + 1 + y, e) === S) {
							d.push(i.substring(z, m).replace(_, F)), i[z = m + 1 + y + e] !== F && (m = i.indexOf(F, z)), p = i.indexOf(S, z), g = i.indexOf(O, z);
							break;
						}
						y = v(g);
						if (i.substring(m + 1 + y, m + 1 + y + s) === O) {
							if (d.push(i.substring(z, m).replace(_, F)), b(m + 1 + y + s), p = i.indexOf(S, z), m = i.indexOf(F, z), o && (R(), M)) return w();
							if (A && h.length >= A) return w(!0);
							break;
						}
						u.push({
							type: "Quotes",
							code: "InvalidQuotes",
							message: "Trailing quote on quoted field is malformed",
							row: h.length,
							index: z
						}), m++;
					}
				}
				else if (x && 0 === d.length && i.substring(z, z + a) === x) {
					if (-1 === g) return w();
					z = g + s, g = i.indexOf(O, z), p = i.indexOf(S, z);
				} else if (-1 !== p && (p < g || -1 === g)) d.push(i.substring(z, p)), z = p + e, p = i.indexOf(S, z);
				else {
					if (-1 === g) break;
					if (d.push(i.substring(z, g)), b(g + s), o && (R(), M)) return w();
					if (A && h.length >= A) return w(!0);
				}
				return E();
				function k(e) {
					h.push(e), f = z;
				}
				function v(e) {
					var t = 0;
					return t = -1 !== e && (e = i.substring(m + 1, e)) && "" === e.trim() ? e.length : t;
				}
				function E(e) {
					return r || (void 0 === e && (e = i.substring(z)), d.push(e), z = n, k(d), o && R()), w();
				}
				function b(e) {
					z = e, k(d), d = [], g = i.indexOf(O, z);
				}
				function w(e) {
					if (C.header && !t && h.length && !L) {
						var s = h[0], a = Object.create(null), o = new Set(s);
						let n = !1;
						for (let r = 0; r < s.length; r++) {
							let i = P(s[r]);
							if (a[i = q(C.transformHeader) ? C.transformHeader(i, r) : i]) {
								let e, t = a[i];
								for (; e = i + "_" + t, t++, o.has(e););
								o.add(e), s[r] = e, a[i]++, n = !0, (D = null === D ? {} : D)[e] = i;
							} else a[i] = 1, s[r] = i;
							o.add(i);
						}
						n && console.warn("Duplicate headers found and renamed."), L = !0;
					}
					return {
						data: h,
						errors: u,
						meta: {
							delimiter: S,
							linebreak: O,
							aborted: M,
							truncated: !!e,
							cursor: f + (t || 0),
							renamedHeaders: D
						}
					};
				}
				function R() {
					I(w()), h = [], u = [];
				}
			}, this.abort = function() {
				M = !0;
			}, this.getCharIndex = function() {
				return z;
			};
		}
		function g(e) {
			var t = e.data, i = o[t.workerId], r = !1;
			if (t.error) i.userError(t.error, t.file);
			else if (t.results && t.results.data) {
				var n = {
					abort: function() {
						r = !0, _(t.workerId, {
							data: [],
							errors: [],
							meta: { aborted: !0 }
						});
					},
					pause: m,
					resume: m
				};
				if (q(i.userStep)) {
					for (var s = 0; s < t.results.data.length && (i.userStep({
						data: t.results.data[s],
						errors: t.results.errors,
						meta: t.results.meta
					}, n), !r); s++);
					delete t.results;
				} else q(i.userChunk) && (i.userChunk(t.results, n, t.file), delete t.results);
			}
			t.finished && !r && _(t.workerId, t.results);
		}
		function _(e, t) {
			var i = o[e];
			q(i.userComplete) && i.userComplete(t), i.terminate(), delete o[e];
		}
		function m() {
			throw new Error("Not implemented.");
		}
		function b(e) {
			if ("object" != typeof e || null === e) return e;
			var t, i = Array.isArray(e) ? [] : {};
			for (t in e) i[t] = b(e[t]);
			return i;
		}
		function y(e, t) {
			return function() {
				e.apply(t, arguments);
			};
		}
		function q(e) {
			return "function" == typeof e;
		}
		return v.parse = function(e, t) {
			var i = (t = t || {}).dynamicTyping || !1;
			q(i) && (t.dynamicTypingFunction = i, i = {});
			if (t.dynamicTyping = i, t.transform = !!q(t.transform) && t.transform, !t.worker || !v.WORKERS_SUPPORTED) return i = null, v.NODE_STREAM_INPUT, "string" == typeof e ? (e = P(e), i = new (t.download ? f : c)(t)) : !0 === e.readable && q(e.read) && q(e.on) ? i = new p(t) : (n.File && e instanceof File || e instanceof Object) && (i = new l(t)), i.stream(e);
			(i = (() => {
				var e;
				return !!v.WORKERS_SUPPORTED && (e = (() => {
					var e = n.URL || n.webkitURL || null, t = r.toString();
					return v.BLOB_URL || (v.BLOB_URL = e.createObjectURL(new Blob([
						"var global = (function() { if (typeof self !== 'undefined') { return self; } if (typeof window !== 'undefined') { return window; } if (typeof global !== 'undefined') { return global; } return {}; })(); global.IS_PAPA_WORKER=true; ",
						"(",
						t,
						")();"
					], { type: "text/javascript" })));
				})(), (e = new n.Worker(e)).onmessage = g, e.id = h++, o[e.id] = e);
			})()).userStep = t.step, i.userChunk = t.chunk, i.userComplete = t.complete, i.userError = t.error, t.step = q(t.step), t.chunk = q(t.chunk), t.complete = q(t.complete), t.error = q(t.error), delete t.worker, i.postMessage({
				input: e,
				config: t,
				workerId: i.id
			});
		}, v.unparse = function(e, t) {
			var s = !1, _ = !0, m = ",", y = "\r\n", a = "\"", o = a + a, i = !1, r = null, h = !1, u = ((() => {
				if ("object" == typeof t) {
					if ("string" != typeof t.delimiter || v.BAD_DELIMITERS.filter(function(e) {
						return -1 !== t.delimiter.indexOf(e);
					}).length || (m = t.delimiter), "boolean" != typeof t.quotes && "function" != typeof t.quotes && !Array.isArray(t.quotes) || (s = t.quotes), "boolean" != typeof t.skipEmptyLines && "string" != typeof t.skipEmptyLines || (i = t.skipEmptyLines), "string" == typeof t.newline && (y = t.newline), "string" == typeof t.quoteChar && (a = t.quoteChar, o = a + a), "boolean" == typeof t.header && (_ = t.header), Array.isArray(t.columns)) {
						if (0 === t.columns.length) throw new Error("Option columns is empty");
						r = t.columns;
					}
					void 0 !== t.escapeChar && (o = t.escapeChar + a), t.escapeFormulae instanceof RegExp ? h = t.escapeFormulae : "boolean" == typeof t.escapeFormulae && t.escapeFormulae && (h = /^[=+\-@\t\r].*$/);
				}
			})(), new RegExp(U(a), "g"));
			"string" == typeof e && (e = JSON.parse(e));
			if (Array.isArray(e)) {
				if (!e.length || Array.isArray(e[0])) return n(null, e, i);
				if ("object" == typeof e[0]) return n(r || Object.keys(e[0]), e, i);
			} else if ("object" == typeof e) return "string" == typeof e.data && (e.data = JSON.parse(e.data)), Array.isArray(e.data) && (e.fields || (e.fields = e.meta && e.meta.fields || r), e.fields || (e.fields = Array.isArray(e.data[0]) ? e.fields : "object" == typeof e.data[0] ? Object.keys(e.data[0]) : []), Array.isArray(e.data[0]) || "object" == typeof e.data[0] || (e.data = [e.data])), n(e.fields || [], e.data || [], i);
			throw new Error("Unable to serialize unrecognized input");
			function n(e, t, i) {
				var r = "", n = ("string" == typeof e && (e = JSON.parse(e)), "string" == typeof t && (t = JSON.parse(t)), Array.isArray(e) && 0 < e.length), s = !Array.isArray(t[0]);
				if (n && _) {
					for (var a = 0; a < e.length; a++) 0 < a && (r += m), r += k(e[a], a);
					0 < t.length && (r += y);
				}
				for (var o = 0; o < t.length; o++) {
					var h = (n ? e : t[o]).length, u = !1, d = n ? 0 === Object.keys(t[o]).length : 0 === t[o].length;
					if (i && !n && (u = "greedy" === i ? "" === t[o].join("").trim() : 1 === t[o].length && 0 === t[o][0].length), "greedy" === i && n) {
						for (var f = [], l = 0; l < h; l++) {
							var c = s ? e[l] : l;
							f.push(t[o][c]);
						}
						u = "" === f.join("").trim();
					}
					if (!u) {
						for (var p = 0; p < h; p++) {
							0 < p && !d && (r += m);
							var g = n && s ? e[p] : p;
							r += k(t[o][g], p);
						}
						o < t.length - 1 && (!i || 0 < h && !d) && (r += y);
					}
				}
				return r;
			}
			function k(e, t) {
				var i, r, n;
				return null == e ? "" : e.constructor === Date ? JSON.stringify(e).slice(1, 25) : (n = !1, h && "string" == typeof e && h.test(e) && (e = "'" + e, n = !0), r = (i = e.toString()).replace(u, o), (n = n || !0 === s || "function" == typeof s && s(e, t) || Array.isArray(s) && s[t] || ((e, t) => {
					for (var i = 0; i < t.length; i++) if (-1 < e.indexOf(t[i])) return !0;
					return !1;
				})(r, v.BAD_DELIMITERS) || -1 < r.indexOf(m) || -1 < i.indexOf(a) || " " === r.charAt(0) || " " === r.charAt(r.length - 1)) ? a + r + a : r);
			}
		}, v.RECORD_SEP = String.fromCharCode(30), v.UNIT_SEP = String.fromCharCode(31), v.BYTE_ORDER_MARK = "﻿", v.BAD_DELIMITERS = [
			"\r",
			"\n",
			"\"",
			v.BYTE_ORDER_MARK
		], v.WORKERS_SUPPORTED = !s && !!n.Worker, v.NODE_STREAM_INPUT = 1, v.LocalChunkSize = 10485760, v.RemoteChunkSize = 5242880, v.DefaultDelimiter = ",", v.Parser = E, v.ParserHandle = i, v.NetworkStreamer = f, v.FileStreamer = l, v.StringStreamer = c, v.ReadableStreamStreamer = p, n.jQuery && ((d = n.jQuery).fn.parse = function(o) {
			var i = o.config || {}, h = [];
			return this.each(function(e) {
				if (!("INPUT" === d(this).prop("tagName").toUpperCase() && "file" === d(this).attr("type").toLowerCase() && n.FileReader) || !this.files || 0 === this.files.length) return !0;
				for (var t = 0; t < this.files.length; t++) h.push({
					file: this.files[t],
					inputElem: this,
					instanceConfig: d.extend({}, i)
				});
			}), e(), this;
			function e() {
				if (0 === h.length) q(o.complete) && o.complete();
				else {
					var e, t, i, r, n = h[0];
					if (q(o.before)) {
						var s = o.before(n.file, n.inputElem);
						if ("object" == typeof s) {
							if ("abort" === s.action) return e = "AbortError", t = n.file, i = n.inputElem, r = s.reason, void (q(o.error) && o.error({ name: e }, t, i, r));
							if ("skip" === s.action) return void u();
							"object" == typeof s.config && (n.instanceConfig = d.extend(n.instanceConfig, s.config));
						} else if ("skip" === s) return void u();
					}
					var a = n.instanceConfig.complete;
					n.instanceConfig.complete = function(e) {
						q(a) && a(e, n.file, n.inputElem), u();
					}, v.parse(n.file, n.instanceConfig);
				}
			}
			function u() {
				h.splice(0, 1), e();
			}
		}), a && (n.onmessage = function(e) {
			e = e.data;
			void 0 === v.WORKER_ID && e && (v.WORKER_ID = e.workerId);
			"string" == typeof e.input ? n.postMessage({
				workerId: v.WORKER_ID,
				results: v.parse(e.input, e.config),
				finished: !0
			}) : (n.File && e.input instanceof File || e.input instanceof Object) && (e = v.parse(e.input, e.config)) && n.postMessage({
				workerId: v.WORKER_ID,
				results: e,
				finished: !0
			});
		}), (f.prototype = Object.create(u.prototype)).constructor = f, (l.prototype = Object.create(u.prototype)).constructor = l, (c.prototype = Object.create(c.prototype)).constructor = c, (p.prototype = Object.create(u.prototype)).constructor = p, v;
	});
})))(), 1);
/**
* The base implementation of `_.slice` without an iteratee call guard.
*
* @private
* @param {Array} array The array to slice.
* @param {number} [start=0] The start position.
* @param {number} [end=array.length] The end position.
* @returns {Array} Returns the slice of `array`.
*/
function baseSlice(array, start, end) {
	var index = -1, length = array.length;
	if (start < 0) start = -start > length ? 0 : length + start;
	end = end > length ? length : end;
	if (end < 0) end += length;
	length = start > end ? 0 : end - start >>> 0;
	start >>>= 0;
	var result = Array(length);
	while (++index < length) result[index] = array[index + start];
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_isIterateeCall.js
/**
* Checks if the given arguments are from an iteratee call.
*
* @private
* @param {*} value The potential iteratee value argument.
* @param {*} index The potential iteratee index or key argument.
* @param {*} object The potential iteratee object argument.
* @returns {boolean} Returns `true` if the arguments are from an iteratee call,
*  else `false`.
*/
function isIterateeCall(value, index, object) {
	if (!isObject(object)) return false;
	var type = typeof index;
	if (type == "number" ? isArrayLike(object) && isIndex(index, object.length) : type == "string" && index in object) return eq(object[index], value);
	return false;
}
//#endregion
//#region ../../node_modules/lodash-es/toFinite.js
/** Used as references for various `Number` constants. */
var INFINITY$2 = Infinity, MAX_INTEGER = 17976931348623157e292;
/**
* Converts `value` to a finite number.
*
* @static
* @memberOf _
* @since 4.12.0
* @category Lang
* @param {*} value The value to convert.
* @returns {number} Returns the converted number.
* @example
*
* _.toFinite(3.2);
* // => 3.2
*
* _.toFinite(Number.MIN_VALUE);
* // => 5e-324
*
* _.toFinite(Infinity);
* // => 1.7976931348623157e+308
*
* _.toFinite('3.2');
* // => 3.2
*/
function toFinite(value) {
	if (!value) return value === 0 ? value : 0;
	value = toNumber(value);
	if (value === INFINITY$2 || value === -INFINITY$2) return (value < 0 ? -1 : 1) * MAX_INTEGER;
	return value === value ? value : 0;
}
//#endregion
//#region ../../node_modules/lodash-es/toInteger.js
/**
* Converts `value` to an integer.
*
* **Note:** This method is loosely based on
* [`ToInteger`](http://www.ecma-international.org/ecma-262/7.0/#sec-tointeger).
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to convert.
* @returns {number} Returns the converted integer.
* @example
*
* _.toInteger(3.2);
* // => 3
*
* _.toInteger(Number.MIN_VALUE);
* // => 0
*
* _.toInteger(Infinity);
* // => 1.7976931348623157e+308
*
* _.toInteger('3.2');
* // => 3
*/
function toInteger(value) {
	var result = toFinite(value), remainder = result % 1;
	return result === result ? remainder ? result - remainder : result : 0;
}
//#endregion
//#region ../../node_modules/lodash-es/chunk.js
var nativeCeil = Math.ceil, nativeMax = Math.max;
/**
* Creates an array of elements split into groups the length of `size`.
* If `array` can't be split evenly, the final chunk will be the remaining
* elements.
*
* @static
* @memberOf _
* @since 3.0.0
* @category Array
* @param {Array} array The array to process.
* @param {number} [size=1] The length of each chunk
* @param- {Object} [guard] Enables use as an iteratee for methods like `_.map`.
* @returns {Array} Returns the new array of chunks.
* @example
*
* _.chunk(['a', 'b', 'c', 'd'], 2);
* // => [['a', 'b'], ['c', 'd']]
*
* _.chunk(['a', 'b', 'c', 'd'], 3);
* // => [['a', 'b', 'c'], ['d']]
*/
function chunk(array, size, guard) {
	if (guard ? isIterateeCall(array, size, guard) : size === void 0) size = 1;
	else size = nativeMax(toInteger(size), 0);
	var length = array == null ? 0 : array.length;
	if (!length || size < 1) return [];
	var index = 0, resIndex = 0, result = Array(nativeCeil(length / size));
	while (index < length) result[resIndex++] = baseSlice(array, index, index += size);
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_isKey.js
/** Used to match property names within property paths. */
var reIsDeepProp = /\.|\[(?:[^[\]]*|(["'])(?:(?!\1)[^\\]|\\.)*?\1)\]/, reIsPlainProp = /^\w*$/;
/**
* Checks if `value` is a property name and not a property path.
*
* @private
* @param {*} value The value to check.
* @param {Object} [object] The object to query keys on.
* @returns {boolean} Returns `true` if `value` is a property name, else `false`.
*/
function isKey(value, object) {
	if (isArray(value)) return false;
	var type = typeof value;
	if (type == "number" || type == "symbol" || type == "boolean" || value == null || isSymbol(value)) return true;
	return reIsPlainProp.test(value) || !reIsDeepProp.test(value) || object != null && value in Object(object);
}
//#endregion
//#region ../../node_modules/lodash-es/memoize.js
/** Error message constants. */
var FUNC_ERROR_TEXT = "Expected a function";
/**
* Creates a function that memoizes the result of `func`. If `resolver` is
* provided, it determines the cache key for storing the result based on the
* arguments provided to the memoized function. By default, the first argument
* provided to the memoized function is used as the map cache key. The `func`
* is invoked with the `this` binding of the memoized function.
*
* **Note:** The cache is exposed as the `cache` property on the memoized
* function. Its creation may be customized by replacing the `_.memoize.Cache`
* constructor with one whose instances implement the
* [`Map`](http://ecma-international.org/ecma-262/7.0/#sec-properties-of-the-map-prototype-object)
* method interface of `clear`, `delete`, `get`, `has`, and `set`.
*
* @static
* @memberOf _
* @since 0.1.0
* @category Function
* @param {Function} func The function to have its output memoized.
* @param {Function} [resolver] The function to resolve the cache key.
* @returns {Function} Returns the new memoized function.
* @example
*
* var object = { 'a': 1, 'b': 2 };
* var other = { 'c': 3, 'd': 4 };
*
* var values = _.memoize(_.values);
* values(object);
* // => [1, 2]
*
* values(other);
* // => [3, 4]
*
* object.a = 2;
* values(object);
* // => [1, 2]
*
* // Modify the result cache.
* values.cache.set(object, ['a', 'b']);
* values(object);
* // => ['a', 'b']
*
* // Replace `_.memoize.Cache`.
* _.memoize.Cache = WeakMap;
*/
function memoize(func, resolver) {
	if (typeof func != "function" || resolver != null && typeof resolver != "function") throw new TypeError(FUNC_ERROR_TEXT);
	var memoized = function() {
		var args = arguments, key = resolver ? resolver.apply(this, args) : args[0], cache = memoized.cache;
		if (cache.has(key)) return cache.get(key);
		var result = func.apply(this, args);
		memoized.cache = cache.set(key, result) || cache;
		return result;
	};
	memoized.cache = new (memoize.Cache || MapCache)();
	return memoized;
}
memoize.Cache = MapCache;
//#endregion
//#region ../../node_modules/lodash-es/_memoizeCapped.js
/** Used as the maximum memoize cache size. */
var MAX_MEMOIZE_SIZE = 500;
/**
* A specialized version of `_.memoize` which clears the memoized function's
* cache when it exceeds `MAX_MEMOIZE_SIZE`.
*
* @private
* @param {Function} func The function to have its output memoized.
* @returns {Function} Returns the new memoized function.
*/
function memoizeCapped(func) {
	var result = memoize(func, function(key) {
		if (cache.size === MAX_MEMOIZE_SIZE) cache.clear();
		return key;
	});
	var cache = result.cache;
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_stringToPath.js
/** Used to match property names within property paths. */
var rePropName = /[^.[\]]+|\[(?:(-?\d+(?:\.\d+)?)|(["'])((?:(?!\2)[^\\]|\\.)*?)\2)\]|(?=(?:\.|\[\])(?:\.|\[\]|$))/g;
/** Used to match backslashes in property paths. */
var reEscapeChar = /\\(\\)?/g;
/**
* Converts `string` to a property path array.
*
* @private
* @param {string} string The string to convert.
* @returns {Array} Returns the property path array.
*/
var stringToPath = memoizeCapped(function(string) {
	var result = [];
	if (string.charCodeAt(0) === 46) result.push("");
	string.replace(rePropName, function(match, number, quote, subString) {
		result.push(quote ? subString.replace(reEscapeChar, "$1") : number || match);
	});
	return result;
});
//#endregion
//#region ../../node_modules/lodash-es/_baseToString.js
/** Used as references for various `Number` constants. */
var INFINITY$1 = Infinity;
/** Used to convert symbols to primitives and strings. */
var symbolProto = Symbol$1 ? Symbol$1.prototype : void 0, symbolToString = symbolProto ? symbolProto.toString : void 0;
/**
* The base implementation of `_.toString` which doesn't convert nullish
* values to empty strings.
*
* @private
* @param {*} value The value to process.
* @returns {string} Returns the string.
*/
function baseToString(value) {
	if (typeof value == "string") return value;
	if (isArray(value)) return arrayMap(value, baseToString) + "";
	if (isSymbol(value)) return symbolToString ? symbolToString.call(value) : "";
	var result = value + "";
	return result == "0" && 1 / value == -INFINITY$1 ? "-0" : result;
}
//#endregion
//#region ../../node_modules/lodash-es/toString.js
/**
* Converts `value` to a string. An empty string is returned for `null`
* and `undefined` values. The sign of `-0` is preserved.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Lang
* @param {*} value The value to convert.
* @returns {string} Returns the converted string.
* @example
*
* _.toString(null);
* // => ''
*
* _.toString(-0);
* // => '-0'
*
* _.toString([1, 2, 3]);
* // => '1,2,3'
*/
function toString(value) {
	return value == null ? "" : baseToString(value);
}
//#endregion
//#region ../../node_modules/lodash-es/_castPath.js
/**
* Casts `value` to a path array if it's not one.
*
* @private
* @param {*} value The value to inspect.
* @param {Object} [object] The object to query keys on.
* @returns {Array} Returns the cast property path array.
*/
function castPath(value, object) {
	if (isArray(value)) return value;
	return isKey(value, object) ? [value] : stringToPath(toString(value));
}
//#endregion
//#region ../../node_modules/lodash-es/_toKey.js
/** Used as references for various `Number` constants. */
var INFINITY = Infinity;
/**
* Converts `value` to a string key if it's not a string or symbol.
*
* @private
* @param {*} value The value to inspect.
* @returns {string|symbol} Returns the key.
*/
function toKey(value) {
	if (typeof value == "string" || isSymbol(value)) return value;
	var result = value + "";
	return result == "0" && 1 / value == -INFINITY ? "-0" : result;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseGet.js
/**
* The base implementation of `_.get` without support for default values.
*
* @private
* @param {Object} object The object to query.
* @param {Array|string} path The path of the property to get.
* @returns {*} Returns the resolved value.
*/
function baseGet(object, path) {
	path = castPath(path, object);
	var index = 0, length = path.length;
	while (object != null && index < length) object = object[toKey(path[index++])];
	return index && index == length ? object : void 0;
}
//#endregion
//#region ../../node_modules/lodash-es/get.js
/**
* Gets the value at `path` of `object`. If the resolved value is
* `undefined`, the `defaultValue` is returned in its place.
*
* @static
* @memberOf _
* @since 3.7.0
* @category Object
* @param {Object} object The object to query.
* @param {Array|string} path The path of the property to get.
* @param {*} [defaultValue] The value returned for `undefined` resolved values.
* @returns {*} Returns the resolved value.
* @example
*
* var object = { 'a': [{ 'b': { 'c': 3 } }] };
*
* _.get(object, 'a[0].b.c');
* // => 3
*
* _.get(object, ['a', '0', 'b', 'c']);
* // => 3
*
* _.get(object, 'a.b.c', 'default');
* // => 'default'
*/
function get(object, path, defaultValue) {
	var result = object == null ? void 0 : baseGet(object, path);
	return result === void 0 ? defaultValue : result;
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIsMatch.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG$1 = 1, COMPARE_UNORDERED_FLAG$1 = 2;
/**
* The base implementation of `_.isMatch` without support for iteratee shorthands.
*
* @private
* @param {Object} object The object to inspect.
* @param {Object} source The object of property values to match.
* @param {Array} matchData The property names, values, and compare flags to match.
* @param {Function} [customizer] The function to customize comparisons.
* @returns {boolean} Returns `true` if `object` is a match, else `false`.
*/
function baseIsMatch(object, source, matchData, customizer) {
	var index = matchData.length, length = index, noCustomizer = !customizer;
	if (object == null) return !length;
	object = Object(object);
	while (index--) {
		var data = matchData[index];
		if (noCustomizer && data[2] ? data[1] !== object[data[0]] : !(data[0] in object)) return false;
	}
	while (++index < length) {
		data = matchData[index];
		var key = data[0], objValue = object[key], srcValue = data[1];
		if (noCustomizer && data[2]) {
			if (objValue === void 0 && !(key in object)) return false;
		} else {
			var stack = new Stack();
			if (customizer) var result = customizer(objValue, srcValue, key, object, source, stack);
			if (!(result === void 0 ? baseIsEqual(srcValue, objValue, COMPARE_PARTIAL_FLAG$1 | COMPARE_UNORDERED_FLAG$1, customizer, stack) : result)) return false;
		}
	}
	return true;
}
//#endregion
//#region ../../node_modules/lodash-es/_isStrictComparable.js
/**
* Checks if `value` is suitable for strict equality comparisons, i.e. `===`.
*
* @private
* @param {*} value The value to check.
* @returns {boolean} Returns `true` if `value` if suitable for strict
*  equality comparisons, else `false`.
*/
function isStrictComparable(value) {
	return value === value && !isObject(value);
}
//#endregion
//#region ../../node_modules/lodash-es/_getMatchData.js
/**
* Gets the property names, values, and compare flags of `object`.
*
* @private
* @param {Object} object The object to query.
* @returns {Array} Returns the match data of `object`.
*/
function getMatchData(object) {
	var result = keys(object), length = result.length;
	while (length--) {
		var key = result[length], value = object[key];
		result[length] = [
			key,
			value,
			isStrictComparable(value)
		];
	}
	return result;
}
//#endregion
//#region ../../node_modules/lodash-es/_matchesStrictComparable.js
/**
* A specialized version of `matchesProperty` for source values suitable
* for strict equality comparisons, i.e. `===`.
*
* @private
* @param {string} key The key of the property to get.
* @param {*} srcValue The value to match.
* @returns {Function} Returns the new spec function.
*/
function matchesStrictComparable(key, srcValue) {
	return function(object) {
		if (object == null) return false;
		return object[key] === srcValue && (srcValue !== void 0 || key in Object(object));
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_baseMatches.js
/**
* The base implementation of `_.matches` which doesn't clone `source`.
*
* @private
* @param {Object} source The object of property values to match.
* @returns {Function} Returns the new spec function.
*/
function baseMatches(source) {
	var matchData = getMatchData(source);
	if (matchData.length == 1 && matchData[0][2]) return matchesStrictComparable(matchData[0][0], matchData[0][1]);
	return function(object) {
		return object === source || baseIsMatch(object, source, matchData);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_baseHasIn.js
/**
* The base implementation of `_.hasIn` without support for deep paths.
*
* @private
* @param {Object} [object] The object to query.
* @param {Array|string} key The key to check.
* @returns {boolean} Returns `true` if `key` exists, else `false`.
*/
function baseHasIn(object, key) {
	return object != null && key in Object(object);
}
//#endregion
//#region ../../node_modules/lodash-es/_hasPath.js
/**
* Checks if `path` exists on `object`.
*
* @private
* @param {Object} object The object to query.
* @param {Array|string} path The path to check.
* @param {Function} hasFunc The function to check properties.
* @returns {boolean} Returns `true` if `path` exists, else `false`.
*/
function hasPath(object, path, hasFunc) {
	path = castPath(path, object);
	var index = -1, length = path.length, result = false;
	while (++index < length) {
		var key = toKey(path[index]);
		if (!(result = object != null && hasFunc(object, key))) break;
		object = object[key];
	}
	if (result || ++index != length) return result;
	length = object == null ? 0 : object.length;
	return !!length && isLength(length) && isIndex(key, length) && (isArray(object) || isArguments(object));
}
//#endregion
//#region ../../node_modules/lodash-es/hasIn.js
/**
* Checks if `path` is a direct or inherited property of `object`.
*
* @static
* @memberOf _
* @since 4.0.0
* @category Object
* @param {Object} object The object to query.
* @param {Array|string} path The path to check.
* @returns {boolean} Returns `true` if `path` exists, else `false`.
* @example
*
* var object = _.create({ 'a': _.create({ 'b': 2 }) });
*
* _.hasIn(object, 'a');
* // => true
*
* _.hasIn(object, 'a.b');
* // => true
*
* _.hasIn(object, ['a', 'b']);
* // => true
*
* _.hasIn(object, 'b');
* // => false
*/
function hasIn(object, path) {
	return object != null && hasPath(object, path, baseHasIn);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseMatchesProperty.js
/** Used to compose bitmasks for value comparisons. */
var COMPARE_PARTIAL_FLAG = 1, COMPARE_UNORDERED_FLAG = 2;
/**
* The base implementation of `_.matchesProperty` which doesn't clone `srcValue`.
*
* @private
* @param {string} path The path of the property to get.
* @param {*} srcValue The value to match.
* @returns {Function} Returns the new spec function.
*/
function baseMatchesProperty(path, srcValue) {
	if (isKey(path) && isStrictComparable(srcValue)) return matchesStrictComparable(toKey(path), srcValue);
	return function(object) {
		var objValue = get(object, path);
		return objValue === void 0 && objValue === srcValue ? hasIn(object, path) : baseIsEqual(srcValue, objValue, COMPARE_PARTIAL_FLAG | COMPARE_UNORDERED_FLAG);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/_basePropertyDeep.js
/**
* A specialized version of `baseProperty` which supports deep paths.
*
* @private
* @param {Array|string} path The path of the property to get.
* @returns {Function} Returns the new accessor function.
*/
function basePropertyDeep(path) {
	return function(object) {
		return baseGet(object, path);
	};
}
//#endregion
//#region ../../node_modules/lodash-es/property.js
/**
* Creates a function that returns the value at `path` of a given object.
*
* @static
* @memberOf _
* @since 2.4.0
* @category Util
* @param {Array|string} path The path of the property to get.
* @returns {Function} Returns the new accessor function.
* @example
*
* var objects = [
*   { 'a': { 'b': 2 } },
*   { 'a': { 'b': 1 } }
* ];
*
* _.map(objects, _.property('a.b'));
* // => [2, 1]
*
* _.map(_.sortBy(objects, _.property(['a', 'b'])), 'a.b');
* // => [1, 2]
*/
function property(path) {
	return isKey(path) ? baseProperty(toKey(path)) : basePropertyDeep(path);
}
//#endregion
//#region ../../node_modules/lodash-es/_baseIteratee.js
/**
* The base implementation of `_.iteratee`.
*
* @private
* @param {*} [value=_.identity] The value to convert to an iteratee.
* @returns {Function} Returns the iteratee.
*/
function baseIteratee(value) {
	if (typeof value == "function") return value;
	if (value == null) return identity;
	if (typeof value == "object") return isArray(value) ? baseMatchesProperty(value[0], value[1]) : baseMatches(value);
	return property(value);
}
//#endregion
//#region ../../node_modules/lodash-es/uniqBy.js
/**
* This method is like `_.uniq` except that it accepts `iteratee` which is
* invoked for each element in `array` to generate the criterion by which
* uniqueness is computed. The order of result values is determined by the
* order they occur in the array. The iteratee is invoked with one argument:
* (value).
*
* @static
* @memberOf _
* @since 4.0.0
* @category Array
* @param {Array} array The array to inspect.
* @param {Function} [iteratee=_.identity] The iteratee invoked per element.
* @returns {Array} Returns the new duplicate free array.
* @example
*
* _.uniqBy([2.1, 1.2, 2.3], Math.floor);
* // => [2.1, 1.2]
*
* // The `_.property` iteratee shorthand.
* _.uniqBy([{ 'x': 1 }, { 'x': 2 }, { 'x': 1 }], 'x');
* // => [{ 'x': 1 }, { 'x': 2 }]
*/
function uniqBy(array, iteratee) {
	return array && array.length ? baseUniq(array, baseIteratee(iteratee, 2)) : [];
}
//#endregion
//#region ../../node_modules/@refinedev/core/dist/index.mjs
var na = Object.defineProperty;
var o = (e, t) => na(e, "name", {
	value: t,
	configurable: !0
});
var Xo = import_react.createContext({}), Zo = o(({ children: e, isProvided: t, ...r }) => {
	let { replace: s } = he(), n = o(async (c) => {
		var p;
		try {
			return await ((p = r.login) == null ? void 0 : p.call(r, c));
		} catch (l) {
			return Promise.reject(l);
		}
	}, "loginFunc"), i = o(async (c) => {
		var p;
		try {
			return await ((p = r.register) == null ? void 0 : p.call(r, c));
		} catch (l) {
			return Promise.reject(l);
		}
	}, "registerFunc"), a = o(async (c) => {
		var p;
		try {
			return await ((p = r.logout) == null ? void 0 : p.call(r, c));
		} catch (l) {
			return Promise.reject(l);
		}
	}, "logoutFunc"), u = o(async (c) => {
		var p;
		try {
			return await ((p = r.checkAuth) == null ? void 0 : p.call(r, c)), Promise.resolve();
		} catch (l) {
			return l != null && l.redirectPath && s(l.redirectPath), Promise.reject(l);
		}
	}, "checkAuthFunc");
	return import_react.createElement(Xo.Provider, { value: {
		...r,
		login: n,
		logout: a,
		checkAuth: u,
		register: i,
		isProvided: t
	} }, e);
}, "LegacyAuthContextProvider"), Yo = import_react.createContext({}), Jo = o(({ children: e, isProvided: t, ...r }) => {
	let s = o(async (p) => {
		var l;
		try {
			return await ((l = r.login) == null ? void 0 : l.call(r, p));
		} catch (m) {
			return console.warn("Unhandled Error in login: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleLogin"), n = o(async (p) => {
		var l;
		try {
			return await ((l = r.register) == null ? void 0 : l.call(r, p));
		} catch (m) {
			return console.warn("Unhandled Error in register: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleRegister"), i = o(async (p) => {
		var l;
		try {
			return await ((l = r.logout) == null ? void 0 : l.call(r, p));
		} catch (m) {
			return console.warn("Unhandled Error in logout: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleLogout"), a = o(async (p) => {
		var l;
		try {
			let m = await ((l = r.check) == null ? void 0 : l.call(r, p));
			return Promise.resolve(m);
		} catch (m) {
			return console.warn("Unhandled Error in check: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleCheck"), u = o(async (p) => {
		var l;
		try {
			let m = await ((l = r.forgotPassword) == null ? void 0 : l.call(r, p));
			return Promise.resolve(m);
		} catch (m) {
			return console.warn("Unhandled Error in forgotPassword: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleForgotPassword"), c = o(async (p) => {
		var l;
		try {
			let m = await ((l = r.updatePassword) == null ? void 0 : l.call(r, p));
			return Promise.resolve(m);
		} catch (m) {
			return console.warn("Unhandled Error in updatePassword: refine always expects a resolved promise.", m), Promise.reject(m);
		}
	}, "handleUpdatePassword");
	return import_react.createElement(Yo.Provider, { value: {
		...r,
		login: s,
		logout: i,
		check: a,
		register: n,
		forgotPassword: u,
		updatePassword: c,
		isProvided: t
	} }, e);
}, "AuthBindingsContextProvider"), xe = o(() => import_react.useContext(Xo), "useLegacyAuthContext"), Ue = o(() => import_react.useContext(Yo), "useAuthBindingsContext");
var Bt = o((e) => e / 1e3, "userFriendlySecond");
var sr = o((e, t = (r) => r) => {
	let [r, ...s] = e;
	return s.map((n) => fromPairs(zip(r, n))).map((n, i, a) => t.call(void 0, n, i, a));
}, "importCSVMapper");
var nr = o((e = "", t) => {
	let r = Kt(e);
	return t === "singular" ? import_pluralize.default.singular(r) : import_pluralize.default.plural(r);
}, "userFriendlyResourceName");
var es = o((e = {}) => e != null && e.id ? {
	...e,
	id: decodeURIComponent(e.id)
} : e, "handleUseParams");
function pt(e, t) {
	return e.findIndex((r, s) => s <= e.length - t.length && t.every((n, i) => e[s + i] === n));
}
o(pt, "arrayFindIndex");
function ua(e) {
	if (e[0] === "data") {
		let t = e.slice(1);
		if (t[2] === "many") t[2] = "getMany";
		else if (t[2] === "infinite") t[2] = "list";
		else if (t[2] === "one") t[2] = "detail";
		else if (t[1] === "custom") {
			let r = { ...t[2] };
			return delete r.method, delete r.url, [
				t[0],
				t[1],
				t[2].method,
				t[2].url,
				r
			];
		}
		return t;
	}
	if (e[0] === "audit" && e[2] === "list") return [
		"logList",
		e[1],
		e[3]
	];
	if (e[0] === "access" && e.length === 4) return ["useCan", {
		resource: e[1],
		action: e[2],
		...e[3]
	}];
	if (e[0] === "auth") {
		if (pt(e, ["auth", "login"]) !== -1) return ["useLogin"];
		if (pt(e, ["auth", "logout"]) !== -1) return ["useLogout"];
		if (pt(e, ["auth", "identity"]) !== -1) return ["getUserIdentity"];
		if (pt(e, ["auth", "register"]) !== -1) return ["useRegister"];
		if (pt(e, ["auth", "forgotPassword"]) !== -1) return ["useForgotPassword"];
		if (pt(e, ["auth", "check"]) !== -1) return ["useAuthenticated", e[2]];
		if (pt(e, ["auth", "onError"]) !== -1) return ["useCheckError"];
		if (pt(e, ["auth", "permissions"]) !== -1) return ["usePermissions"];
		if (pt(e, ["auth", "updatePassword"]) !== -1) return ["useUpdatePassword"];
	}
	return e;
}
o(ua, "convertToLegacy");
var Oe = class {
	constructor(t = []) {
		this.segments = [];
		this.segments = t;
	}
	key() {
		return this.segments;
	}
	legacy() {
		return ua(this.segments);
	}
	get(t) {
		return t ? this.legacy() : this.segments;
	}
};
o(Oe, "BaseKeyBuilder");
var st = class extends Oe {
	params(t) {
		return new Oe([...this.segments, t]);
	}
};
o(st, "ParamsKeyBuilder");
var ar = class extends Oe {
	id(t) {
		return new st([...this.segments, t ? String(t) : void 0]);
	}
};
o(ar, "DataIdRequiringKeyBuilder");
var ir = class extends Oe {
	ids(...t) {
		return new st([...this.segments, ...t.length ? [t.map((r) => String(r))] : []]);
	}
};
o(ir, "DataIdsRequiringKeyBuilder");
var ur = class extends Oe {
	action(t) {
		if (t === "one") return new ar([...this.segments, t]);
		if (t === "many") return new ir([...this.segments, t]);
		if (["list", "infinite"].includes(t)) return new st([...this.segments, t]);
		throw new Error("Invalid action type");
	}
};
o(ur, "DataResourceKeyBuilder");
var cr = class extends Oe {
	resource(t) {
		return new ur([...this.segments, t]);
	}
	mutation(t) {
		return new st([...t === "custom" ? this.segments : [this.segments[0]], t]);
	}
};
o(cr, "DataKeyBuilder");
var pr = class extends Oe {
	action(t) {
		return new st([...this.segments, t]);
	}
};
o(pr, "AuthKeyBuilder");
var dr = class extends Oe {
	action(t) {
		return new st([...this.segments, t]);
	}
};
o(dr, "AccessResourceKeyBuilder");
var lr = class extends Oe {
	resource(t) {
		return new dr([...this.segments, t]);
	}
};
o(lr, "AccessKeyBuilder");
var mr = class extends Oe {
	action(t) {
		return new st([...this.segments, t]);
	}
};
o(mr, "AuditActionKeyBuilder");
var fr = class extends Oe {
	resource(t) {
		return new mr([...this.segments, t]);
	}
	action(t) {
		return new st([...this.segments, t]);
	}
};
o(fr, "AuditKeyBuilder");
var wt = class extends Oe {
	data(t) {
		return new cr(["data", t || "default"]);
	}
	auth() {
		return new pr(["auth"]);
	}
	access() {
		return new lr(["access"]);
	}
	audit() {
		return new fr(["audit"]);
	}
};
o(wt, "KeyBuilder");
var nt = o(() => new wt([]), "keys");
var I = o((...e) => e.find((t) => typeof t < "u"), "pickNotDeprecated");
var ts = o((e, t, r, s) => {
	let n = t || "default", i = {
		all: [n],
		resourceAll: [n, e || ""],
		list: (a) => [
			...i.resourceAll,
			"list",
			{
				...a,
				...I(r, s) || {}
			}
		],
		many: (a) => [
			...i.resourceAll,
			"getMany",
			a == null ? void 0 : a.map(String),
			{ ...I(r, s) || {} }
		].filter((u) => u !== void 0),
		detail: (a) => [
			...i.resourceAll,
			"detail",
			a == null ? void 0 : a.toString(),
			{ ...I(r, s) || {} }
		],
		logList: (a) => [
			"logList",
			e,
			a,
			s
		].filter((u) => u !== void 0)
	};
	return i;
}, "queryKeys"), dt = o((e) => (t, r, s, n) => {
	let i = r || "default";
	return {
		all: nt().data(i).get(e),
		resourceAll: nt().data(r).resource(t ?? "").get(e),
		list: (u) => nt().data(r).resource(t ?? "").action("list").params({
			...u,
			...I(s, n) || {}
		}).get(e),
		many: (u) => nt().data(r).resource(t ?? "").action("many").ids(...u ?? []).params({ ...I(s, n) || {} }).get(e),
		detail: (u) => nt().data(r).resource(t ?? "").action("one").id(u ?? "").params({ ...I(s, n) || {} }).get(e),
		logList: (u) => [...nt().audit().resource(t).action("list").params(u).get(e), n].filter((c) => c !== void 0)
	};
}, "queryKeysReplacement");
var Xr = o((e, t) => !e || !t ? !1 : !!e.find((r) => r === t), "hasPermission");
var It = o((e) => e.startsWith(":"), "isParameter");
var it = o((e) => e.split("/").filter((r) => r !== ""), "splitToSegments");
var rs = o((e, t) => {
	let r = it(e), s = it(t);
	return r.length === s.length;
}, "isSegmentCountsSame");
var Ae = o((e) => e.replace(/^\/|\/$/g, ""), "removeLeadingTrailingSlashes");
var os = o((e, t) => {
	let r = Ae(e), s = Ae(t);
	if (!rs(r, s)) return !1;
	let n = it(r);
	return it(s).every((a, u) => It(a) || a === n[u]);
}, "checkBySegments");
var ss = o((e, t, r) => {
	let s = Ae(r || ""), n = `${s}${s ? "/" : ""}${e}`;
	return t === "list" ? n = `${n}` : t === "create" ? n = `${n}/create` : t === "edit" ? n = `${n}/edit/:id` : t === "show" ? n = `${n}/show/:id` : t === "clone" && (n = `${n}/clone/:id`), `/${n.replace(/^\//, "")}`;
}, "getDefaultActionPath");
var ze = o((e, t) => {
	var n, i;
	let r = I((n = e.meta) == null ? void 0 : n.parent, (i = e.options) == null ? void 0 : i.parent, e.parentName);
	return r ? t.find((a) => (a.identifier ?? a.name) === r) ?? { name: r } : void 0;
}, "getParentResource");
var Gt = o((e, t, r) => {
	let s = [], n = ze(e, t);
	for (; n;) s.push(n), n = ze(n, t);
	if (s.length !== 0) return `/${s.reverse().map((i) => {
		var u;
		return Ae(r ? ((u = i.options) == null ? void 0 : u.route) ?? i.name : i.name);
	}).join("/")}`;
}, "getParentPrefixForResource");
var Se = o((e, t, r) => {
	let s = [], n = [
		"list",
		"show",
		"edit",
		"create",
		"clone"
	], i = Gt(e, t, r);
	return n.forEach((a) => {
		var p, l;
		let u = r && a === "clone" ? e.create : e[a], c;
		typeof u == "function" || r ? c = ss(r ? ((p = e.meta) == null ? void 0 : p.route) ?? ((l = e.options) == null ? void 0 : l.route) ?? e.name : e.name, a, r ? i : void 0) : typeof u == "string" ? c = u : typeof u == "object" && (c = u.path), c && s.push({
			action: a,
			resource: e,
			route: `/${c.replace(/^\//, "")}`
		});
	}), s;
}, "getActionRoutesFromResource");
var ns = o((e) => {
	var n;
	if (e.length === 0) return;
	if (e.length === 1) return e[0];
	let t = e.map((i) => ({
		...i,
		splitted: it(Ae(i.route))
	})), r = ((n = t[0]) == null ? void 0 : n.splitted.length) ?? 0, s = [...t];
	for (let i = 0; i < r; i++) {
		let a = s.filter((u) => !It(u.splitted[i]));
		if (a.length !== 0) {
			if (a.length === 1) {
				s = a;
				break;
			}
			s = a;
		}
	}
	return s[0];
}, "pickMatchedRoute");
var as = o((e, t) => {
	let n = ns(t.flatMap((i) => Se(i, t)).filter((i) => os(e, i.route)));
	return {
		found: !!n,
		resource: n == null ? void 0 : n.resource,
		action: n == null ? void 0 : n.action,
		matchedRoute: n == null ? void 0 : n.route
	};
}, "matchResourceFromRoute");
var yr = o((e, t) => {
	var n;
	let r, s = Gt(e, t, !0);
	if (s) {
		let i = I(e.meta, e.options);
		r = `${s}/${(i == null ? void 0 : i.route) ?? e.name}`;
	} else r = ((n = e.options) == null ? void 0 : n.route) ?? e.name;
	return `/${r.replace(/^\//, "")}`;
}, "routeGenerator");
var is = o((e) => {
	var a;
	let t = [], r = {}, s = {}, n, i;
	for (let u = 0; u < e.length; u++) {
		n = e[u];
		let c = n.route ?? ((a = I(n == null ? void 0 : n.meta, n.options)) == null ? void 0 : a.route) ?? "";
		r[c] = n, r[c].children = [], s[n.name] = n, s[n.name].children = [];
	}
	for (let u in r) Object.hasOwn(r, u) && (i = r[u], i.parentName && s[i.parentName] ? s[i.parentName].children.push(i) : t.push(i));
	return t;
}, "createTreeView");
var Kt = o((e) => (e = e.replace(/([a-z]{1})([A-Z]{1})/g, "$1-$2"), e = e.replace(/([A-Z]{1})([A-Z]{1})([a-z]{1})/g, "$1-$2$3"), e = e.toLowerCase().replace(/[_-]+/g, " ").replace(/\s{2,}/g, " ").trim(), e = e.charAt(0).toUpperCase() + e.slice(1), e), "humanizeString");
var Zr = o(({ children: e }) => import_react.createElement("div", null, e), "DefaultLayout");
var pa = {
	icon: import_react.createElement("svg", {
		width: 24,
		height: 24,
		viewBox: "0 0 24 24",
		fill: "none",
		xmlns: "http://www.w3.org/2000/svg",
		"data-testid": "refine-logo",
		id: "refine-default-logo"
	}, import_react.createElement("path", {
		fillRule: "evenodd",
		clipRule: "evenodd",
		d: "M13.7889 0.422291C12.6627 -0.140764 11.3373 -0.140764 10.2111 0.422291L2.21115 4.42229C0.85601 5.09986 0 6.48491 0 8V16C0 17.5151 0.85601 18.9001 2.21115 19.5777L10.2111 23.5777C11.3373 24.1408 12.6627 24.1408 13.7889 23.5777L21.7889 19.5777C23.144 18.9001 24 17.5151 24 16V8C24 6.48491 23.144 5.09986 21.7889 4.42229L13.7889 0.422291ZM8 8C8 5.79086 9.79086 4 12 4C14.2091 4 16 5.79086 16 8V16C16 18.2091 14.2091 20 12 20C9.79086 20 8 18.2091 8 16V8Z",
		fill: "currentColor"
	}), import_react.createElement("path", {
		d: "M14 8C14 9.10457 13.1046 10 12 10C10.8954 10 10 9.10457 10 8C10 6.89543 10.8954 6 12 6C13.1046 6 14 6.89543 14 8Z",
		fill: "currentColor"
	})),
	text: "Refine Project"
}, Fe = {
	mutationMode: "pessimistic",
	syncWithLocation: !1,
	undoableTimeout: 5e3,
	warnWhenUnsavedChanges: !1,
	liveMode: "off",
	redirect: {
		afterCreate: "list",
		afterClone: "list",
		afterEdit: "list"
	},
	overtime: {
		enabled: !0,
		interval: 1e3
	},
	textTransformers: {
		humanize: Kt,
		plural: import_pluralize.default.plural,
		singular: import_pluralize.default.singular
	},
	disableServerSideValidation: !1,
	title: pa
}, Qe = import_react.createContext({
	hasDashboard: !1,
	mutationMode: "pessimistic",
	warnWhenUnsavedChanges: !1,
	syncWithLocation: !1,
	undoableTimeout: 5e3,
	Title: void 0,
	Sider: void 0,
	Header: void 0,
	Footer: void 0,
	Layout: Zr,
	OffLayoutArea: void 0,
	liveMode: "off",
	onLiveEvent: void 0,
	options: Fe
}), cs = o(({ hasDashboard: e, mutationMode: t, warnWhenUnsavedChanges: r, syncWithLocation: s, undoableTimeout: n, children: i, DashboardPage: a, Title: u, Layout: c = Zr, Header: p, Sider: l, Footer: m, OffLayoutArea: y, LoginPage: d = Yr, catchAll: T, liveMode: x = "off", onLiveEvent: v, options: f }) => import_react.createElement(Qe.Provider, { value: {
	__initialized: !0,
	hasDashboard: e,
	mutationMode: t,
	warnWhenUnsavedChanges: r,
	syncWithLocation: s,
	Title: u,
	undoableTimeout: n,
	Layout: c,
	Header: p,
	Sider: l,
	Footer: m,
	OffLayoutArea: y,
	DashboardPage: a,
	LoginPage: d,
	catchAll: T,
	liveMode: x,
	onLiveEvent: v,
	options: f
} }, i), "RefineContextProvider");
var Jr = o(({ options: e, disableTelemetry: t, liveMode: r, mutationMode: s, reactQueryClientConfig: n, reactQueryDevtoolConfig: i, syncWithLocation: a, undoableTimeout: u, warnWhenUnsavedChanges: c } = {}) => {
	var y, d, T, x, v, f, P, M, Q, g, C, h;
	return {
		optionsWithDefaults: {
			breadcrumb: e == null ? void 0 : e.breadcrumb,
			mutationMode: (e == null ? void 0 : e.mutationMode) ?? s ?? Fe.mutationMode,
			undoableTimeout: (e == null ? void 0 : e.undoableTimeout) ?? u ?? Fe.undoableTimeout,
			syncWithLocation: (e == null ? void 0 : e.syncWithLocation) ?? a ?? Fe.syncWithLocation,
			warnWhenUnsavedChanges: (e == null ? void 0 : e.warnWhenUnsavedChanges) ?? c ?? Fe.warnWhenUnsavedChanges,
			liveMode: (e == null ? void 0 : e.liveMode) ?? r ?? Fe.liveMode,
			redirect: {
				afterCreate: ((y = e == null ? void 0 : e.redirect) == null ? void 0 : y.afterCreate) ?? Fe.redirect.afterCreate,
				afterClone: ((d = e == null ? void 0 : e.redirect) == null ? void 0 : d.afterClone) ?? Fe.redirect.afterClone,
				afterEdit: ((T = e == null ? void 0 : e.redirect) == null ? void 0 : T.afterEdit) ?? Fe.redirect.afterEdit
			},
			overtime: (e == null ? void 0 : e.overtime) ?? Fe.overtime,
			textTransformers: {
				humanize: ((x = e == null ? void 0 : e.textTransformers) == null ? void 0 : x.humanize) ?? Fe.textTransformers.humanize,
				plural: ((v = e == null ? void 0 : e.textTransformers) == null ? void 0 : v.plural) ?? Fe.textTransformers.plural,
				singular: ((f = e == null ? void 0 : e.textTransformers) == null ? void 0 : f.singular) ?? Fe.textTransformers.singular
			},
			disableServerSideValidation: (e == null ? void 0 : e.disableServerSideValidation) ?? Fe.disableServerSideValidation,
			projectId: e == null ? void 0 : e.projectId,
			useNewQueryKeys: e == null ? void 0 : e.useNewQueryKeys,
			title: {
				icon: typeof ((P = e == null ? void 0 : e.title) == null ? void 0 : P.icon) > "u" ? Fe.title.icon : (M = e == null ? void 0 : e.title) == null ? void 0 : M.icon,
				text: typeof ((Q = e == null ? void 0 : e.title) == null ? void 0 : Q.text) > "u" ? Fe.title.text : (g = e == null ? void 0 : e.title) == null ? void 0 : g.text
			}
		},
		disableTelemetryWithDefault: (e == null ? void 0 : e.disableTelemetry) ?? t ?? !1,
		reactQueryWithDefaults: {
			clientConfig: ((C = e == null ? void 0 : e.reactQuery) == null ? void 0 : C.clientConfig) ?? n ?? {},
			devtoolConfig: ((h = e == null ? void 0 : e.reactQuery) == null ? void 0 : h.devtoolConfig) ?? i ?? {}
		}
	};
}, "handleRefineOptions");
var qr = o(({ redirectFromProps: e, action: t, redirectOptions: r }) => {
	if (e || e === !1) return e;
	switch (t) {
		case "clone": return r.afterClone;
		case "create": return r.afterCreate;
		case "edit": return r.afterEdit;
		default: return !1;
	}
}, "redirectPage");
var gr = o(async (e, t, r) => {
	let s = [];
	for (let [n, i] of e.entries()) try {
		let a = await i();
		s.push(t(a, n));
	} catch (a) {
		s.push(r(a, n));
	}
	return s;
}, "sequentialPromises");
var Ee = o((e, t = [], r = !1) => {
	if (!e) return;
	if (r) return t.find((a) => Ae(a.route ?? "") === Ae(e)) || t.find((a) => a.name === e);
	let s = t.find((n) => n.identifier === e);
	return s || (s = t.find((n) => n.name === e)), s;
}, "pickResource");
var ee = o((e, t, r) => {
	if (t) return t;
	let s = Ee(e, r), n = I(s == null ? void 0 : s.meta, s == null ? void 0 : s.options);
	return n != null && n.dataProviderName ? n.dataProviderName : "default";
}, "pickDataProvider");
var lt = o(async (e) => ({ data: (await Promise.all(e)).map((t) => t.data) }), "handleMultiple");
var Tr = o((e) => {
	let { pagination: t, cursor: r } = e;
	if (r != null && r.next) return r.next;
	let s = (t == null ? void 0 : t.current) || 1, n = (t == null ? void 0 : t.pageSize) || 10;
	return s < Math.ceil((e.total || 0) / n) ? Number(s) + 1 : void 0;
}, "getNextPageParam"), xr = o((e) => {
	let { pagination: t, cursor: r } = e;
	if (r != null && r.prev) return r.prev;
	let s = (t == null ? void 0 : t.current) || 1;
	return s === 1 ? void 0 : s - 1;
}, "getPreviousPageParam");
var hr = o((e) => {
	let t = [];
	return e.forEach((r) => {
		var s, n;
		t.push({
			...r,
			label: ((s = r.meta) == null ? void 0 : s.label) ?? ((n = r.options) == null ? void 0 : n.label),
			route: yr(r, e),
			canCreate: !!r.create,
			canEdit: !!r.edit,
			canShow: !!r.show,
			canDelete: r.canDelete
		});
	}), t;
}, "legacyResourceTransform");
var ps = o((e) => it(Ae(e)).flatMap((r) => It(r) ? [r.slice(1)] : []), "pickRouteParams");
var ds = o((e, t = {}) => e.reduce((r, s) => {
	let n = t[s];
	return typeof n < "u" && (r[s] = n), r;
}, {}), "prepareRouteParams");
var We = o((e, t = {}, r = {}, s = {}) => {
	let i = ds(ps(e), {
		...t,
		...typeof (r == null ? void 0 : r.id) < "u" ? { id: r.id } : {},
		...typeof (r == null ? void 0 : r.action) < "u" ? { action: r.action } : {},
		...typeof (r == null ? void 0 : r.resource) < "u" ? { resource: r.resource } : {},
		...r == null ? void 0 : r.params,
		...s
	});
	return e.replace(/:([^\/]+)/g, (a, u) => {
		let c = i[u];
		return typeof c < "u" ? `${c}` : a;
	});
}, "composeRoute");
var ie = o(() => {
	let e = xe(), t = Ue();
	return t.isProvided ? {
		isLegacy: !1,
		...t
	} : e.isProvided ? {
		isLegacy: !0,
		...e,
		check: e.checkAuth,
		onError: e.checkError,
		getIdentity: e.getUserIdentity
	} : null;
}, "useActiveAuthProvider");
var Wt = o(({ hasPagination: e, pagination: t, configPagination: r } = {}) => {
	let s = e === !1 ? "off" : "server", n = (t == null ? void 0 : t.mode) ?? s;
	return {
		current: I(t == null ? void 0 : t.current, r == null ? void 0 : r.current) ?? 1,
		pageSize: I(t == null ? void 0 : t.pageSize, r == null ? void 0 : r.pageSize) ?? 10,
		mode: n
	};
}, "handlePaginationParams");
var Pr = o((e) => {
	let [t, r] = (0, import_react.useState)(!1);
	return (0, import_react.useEffect)(() => {
		let s = window.matchMedia(e);
		s.matches !== t && r(s.matches);
		let n = o(() => r(s.matches), "listener");
		return window.addEventListener("resize", n), () => window.removeEventListener("resize", n);
	}, [t, e]), t;
}, "useMediaQuery");
var Rr = o((e, t, r, s) => {
	let n = s ? e(t, s, r) : e(t, r);
	return n === t || typeof n > "u" ? r ?? t : n;
}, "safeTranslate");
function ls(e, t, r, s, n) {
	var y;
	let i = {
		create: "Create new ",
		clone: `#${s ?? ""} Clone `,
		edit: `#${s ?? ""} Edit `,
		show: `#${s ?? ""} Show `,
		list: ""
	}, a = (t == null ? void 0 : t.identifier) ?? (t == null ? void 0 : t.name), u = (t == null ? void 0 : t.label) ?? ((y = t == null ? void 0 : t.meta) == null ? void 0 : y.label) ?? nr(a, r === "list" ? "plural" : "singular"), c = n ?? u, p = Rr(e, "documentTitle.default", "Refine"), l = Rr(e, "documentTitle.suffix", " | Refine"), m = p;
	return r && a && (m = Rr(e, `documentTitle.${a}.${r}`, `${i[r] ?? ""}${c}${l}`, { id: s })), m;
}
o(ls, "generateDefaultDocumentTitle");
var _e = o((e, t) => {
	let { mutationMode: r, undoableTimeout: s } = (0, import_react.useContext)(Qe);
	return {
		mutationMode: e ?? r,
		undoableTimeout: t ?? s
	};
}, "useMutationMode");
var eo = import_react.createContext({}), fs = o(({ children: e }) => {
	let [t, r] = (0, import_react.useState)(!1);
	return import_react.createElement(eo.Provider, { value: {
		warnWhen: t,
		setWarnWhen: r
	} }, e);
}, "UnsavedWarnContextProvider");
var vt = o(() => {
	let { warnWhenUnsavedChanges: e } = (0, import_react.useContext)(Qe), { warnWhen: t, setWarnWhen: r } = (0, import_react.useContext)(eo);
	return {
		warnWhenUnsavedChanges: e,
		warnWhen: !!t,
		setWarnWhen: r ?? (() => {})
	};
}, "useWarnAboutChange");
var to = o(() => {
	let { syncWithLocation: e } = (0, import_react.useContext)(Qe);
	return { syncWithLocation: e };
}, "useSyncWithLocation");
var Ta = o(() => {
	let { Title: e } = (0, import_react.useContext)(Qe);
	return e;
}, "useTitle");
var ge = o(() => {
	let { Footer: e, Header: t, Layout: r, OffLayoutArea: s, Sider: n, Title: i, hasDashboard: a, mutationMode: u, syncWithLocation: c, undoableTimeout: p, warnWhenUnsavedChanges: l, DashboardPage: m, LoginPage: y, catchAll: d, options: T, __initialized: x } = (0, import_react.useContext)(Qe);
	return {
		__initialized: x,
		Footer: e,
		Header: t,
		Layout: r,
		OffLayoutArea: s,
		Sider: n,
		Title: i,
		hasDashboard: a,
		mutationMode: u,
		syncWithLocation: c,
		undoableTimeout: p,
		warnWhenUnsavedChanges: l,
		DashboardPage: m,
		LoginPage: y,
		catchAll: d,
		options: T
	};
}, "useRefineContext");
var ht = o(() => {
	let { options: { textTransformers: e } } = ge();
	return o((r = "", s) => {
		let n = e.humanize(r);
		return s === "singular" ? e.singular(n) : e.plural(n);
	}, "getFriendlyName");
}, "useUserFriendlyName");
var gs = o((e) => typeof e == "object" && e !== null, "isNested"), ha = o((e) => Array.isArray(e), "isArray"), Cr = o((e, t = "") => gs(e) ? Object.keys(e).reduce((r, s) => {
	let n = t.length ? `${t}.` : "";
	return gs(e[s]) && Object.keys(e[s]).length && (ha(e[s]) && e[s].length ? e[s].forEach((i, a) => {
		Object.assign(r, Cr(i, `${n + s}.${a}`));
	}) : Object.assign(r, Cr(e[s], n + s))), r[n + s] = e[s], r;
}, {}) : { [t]: e }, "flattenObjectKeys");
var Ts = o((e) => e.split(".").map((t) => Number.isNaN(Number(t)) ? t : Number(t)), "propertyPathToArray");
var ro = o((e, t, r) => {
	if (typeof window > "u") return;
	let s = new Blob([t], { type: r }), n = document.createElement("a");
	n.setAttribute("visibility", "hidden"), n.download = e;
	let i = URL.createObjectURL(s);
	n.href = i, document.body.appendChild(n), n.click(), document.body.removeChild(n), setTimeout(() => {
		URL.revokeObjectURL(i);
	});
}, "downloadInBrowser");
var br = o((e) => {
	setTimeout(e, 0);
}, "deferExecution");
var oo = o((e, t = 1e3, r) => {
	let s = [], n = o(() => {
		s.forEach((u) => {
			var c;
			return (c = u.reject) == null ? void 0 : c.call(u, r);
		}), s = [];
	}, "cancelPrevious"), i = debounce((...u) => {
		let { resolve: c, reject: p } = s.pop() || {};
		Promise.resolve(e(...u)).then(c).catch(p);
	}, t), a = o((...u) => new Promise((c, p) => {
		n(), s.push({
			resolve: c,
			reject: p
		}), i(...u);
	}), "runner");
	return a.flush = () => i.flush(), a.cancel = () => {
		i.cancel(), n();
	}, a;
}, "asyncDebounce");
var je = o((e) => {
	let t = {
		queryKey: e.queryKey,
		pageParam: e.pageParam
	};
	return Object.defineProperty(t, "signal", {
		enumerable: !0,
		get: () => e.signal
	}), t;
}, "prepareQueryContext");
var vr = o((e) => {
	let { current: t, pageSize: r, sorter: s, sorters: n, filters: i } = import_lib.default.parse(e.substring(1));
	return {
		parsedCurrent: t && Number(t),
		parsedPageSize: r && Number(r),
		parsedSorter: I(n, s) ?? [],
		parsedFilters: i ?? []
	};
}, "parseTableParams"), Ca = o((e) => {
	return vr(`/${import_lib.default.stringify(e)}`);
}, "parseTableParamsFromQuery"), Dr = o((e) => {
	let t = {
		skipNulls: !0,
		arrayFormat: "indices",
		encode: !1
	}, { pagination: r, sorter: s, sorters: n, filters: i, ...a } = e;
	return import_lib.default.stringify({
		...a,
		...r || {},
		sorters: I(n, s),
		filters: i
	}, t);
}, "stringifyTableParams"), Ps = o((e, t) => e.operator !== "and" && e.operator !== "or" && t.operator !== "and" && t.operator !== "or" ? ("field" in e ? e.field : void 0) === ("field" in t ? t.field : void 0) && e.operator === t.operator : ("key" in e ? e.key : void 0) === ("key" in t ? t.key : void 0) && e.operator === t.operator, "compareFilters"), Rs = o((e, t) => e.field === t.field, "compareSorters"), St = o((e, t, r = []) => (t.filter((n) => (n.operator === "or" || n.operator === "and") && !n.key).length > 1 && (0, import_warn_once.default)(!0, `[conditionalFilters]: You have created multiple Conditional Filters at the top level, this requires the key parameter. 
For more information, see https://refine.dev/docs/advanced-tutorials/data-provider/handling-filters/#top-level-multiple-conditional-filters-usage`), unionWith(e, t, r, Ps).filter((n) => n.value !== void 0 && n.value !== null && (n.operator !== "or" || n.operator === "or" && n.value.length !== 0) && (n.operator !== "and" || n.operator === "and" && n.value.length !== 0))), "unionFilters"), Ur = o((e, t) => unionWith(e, t, Rs).filter((r) => r.order !== void 0 && r.order !== null), "unionSorters"), Er = o((e, t) => [...differenceWith(t, e, Ps), ...e], "setInitialFilters"), Lr = o((e, t) => [...differenceWith(t, e, Rs), ...e], "setInitialSorters"), ba = o((e, t) => {
	if (!t) return;
	let r = t.find((s) => s.field === e);
	if (r) return r.order;
}, "getDefaultSortOrder"), va = o((e, t, r = "eq") => {
	let s = t == null ? void 0 : t.find((n) => {
		if (n.operator !== "or" && n.operator !== "and" && "field" in n) {
			let { operator: i, field: a } = n;
			return a === e && i === r;
		}
	});
	if (s) return s.value || [];
}, "getDefaultFilter");
var Da = o((e) => new Promise((t, r) => {
	let s = new FileReader(), n = o(() => {
		s.result && (s.removeEventListener("load", n, !1), t(s.result));
	}, "resultHandler");
	s.addEventListener("load", n, !1), s.readAsDataURL(e.originFileObj), s.onerror = (i) => (s.removeEventListener("load", n, !1), r(i));
}), "file2Base64");
var Z = o(() => {
	let { options: { useNewQueryKeys: e } } = ge();
	return {
		keys: nt,
		preferLegacyKeys: !e
	};
}, "useKeys");
function Ua({ v3LegacyAuthProviderCompatible: e = !1, options: t, params: r } = {}) {
	let { getPermissions: s } = xe(), { getPermissions: n } = Ue(), { keys: i, preferLegacyKeys: a } = Z(), u = useQuery({
		queryKey: i().auth().action("permissions").get(a),
		queryFn: n ? () => n(r) : () => Promise.resolve(void 0),
		enabled: !e && !!n,
		...e ? {} : t,
		meta: {
			...e ? {} : t == null ? void 0 : t.meta,
			...k$1("usePermissions", a)
		}
	}), c = useQuery({
		queryKey: [...i().auth().action("permissions").get(a), "v3LegacyAuthProviderCompatible"],
		queryFn: s ? () => s(r) : () => Promise.resolve(void 0),
		enabled: e && !!s,
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("usePermissions", a)
		}
	});
	return e ? c : u;
}
o(Ua, "usePermissions");
function no({ v3LegacyAuthProviderCompatible: e = !1, queryOptions: t } = {}) {
	let { getUserIdentity: r } = xe(), { getIdentity: s } = Ue(), { keys: n, preferLegacyKeys: i } = Z(), a = useQuery({
		queryKey: n().auth().action("identity").get(i),
		queryFn: s ?? (() => Promise.resolve({})),
		enabled: !e && !!s,
		retry: !1,
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useGetIdentity", i)
		}
	}), u = useQuery({
		queryKey: [...n().auth().action("identity").get(i), "v3LegacyAuthProviderCompatible"],
		queryFn: r ?? (() => Promise.resolve({})),
		enabled: e && !!r,
		retry: !1,
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useGetIdentity", i)
		}
	});
	return e ? u : a;
}
o(no, "useGetIdentity");
var Dt = o(() => {
	let e = useQueryClient(), { keys: t, preferLegacyKeys: r } = Z();
	return o(async () => {
		await Promise.all([
			"check",
			"identity",
			"permissions"
		].map((n) => e.invalidateQueries(t().auth().action(n).get(r))));
	}, "invalidate");
}, "useInvalidateAuthStore");
function Mr({ v3LegacyAuthProviderCompatible: e, mutationOptions: t } = {}) {
	let r = Dt(), s = oe(), n = Pe(), { push: i } = he(), { open: a, close: u } = He(), { logout: c } = xe(), { logout: p } = Ue(), { keys: l, preferLegacyKeys: m } = Z(), y = useMutation({
		mutationKey: l().auth().action("logout").get(m),
		mutationFn: p,
		onSuccess: async (T, x) => {
			let { success: v, error: f, redirectTo: P, successNotification: M } = T, { redirectPath: Q } = x ?? {}, g = Q ?? P;
			v && (u?.("useLogout-error"), M && a?.(La(M))), (f || !v) && a?.(ao(f)), g !== !1 && (s === "legacy" ? i(g ?? "/login") : g && n({ to: g })), await r();
		},
		onError: (T) => {
			a?.(ao(T));
		},
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useLogout", m)
		}
	}), d = useMutation({
		mutationKey: [...l().auth().action("logout").get(m), "v3LegacyAuthProviderCompatible"],
		mutationFn: c,
		onSuccess: async (T, x) => {
			let v = (x == null ? void 0 : x.redirectPath) ?? T;
			if (v !== !1) {
				if (v) {
					s === "legacy" ? i(v) : n({ to: v });
					return;
				}
				s === "legacy" ? i("/login") : n({ to: "/login" }), await r();
			}
		},
		onError: (T) => {
			a?.(ao(T));
		},
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useLogout", m)
		}
	});
	return e ? d : y;
}
o(Mr, "useLogout");
var ao = o((e) => ({
	key: "useLogout-error",
	type: "error",
	message: (e == null ? void 0 : e.name) || "Logout Error",
	description: (e == null ? void 0 : e.message) || "Something went wrong during logout"
}), "buildNotification"), La = o((e) => ({
	message: e.message,
	description: e.description,
	key: "logout-success",
	type: "success"
}), "buildSuccessNotification");
function Ht({ v3LegacyAuthProviderCompatible: e, mutationOptions: t } = {}) {
	let r = Dt(), s = oe(), n = Pe(), { replace: i } = he(), a = Te(), { useLocation: u } = pe(), { search: c } = u(), { close: p, open: l } = He(), { login: m } = xe(), { login: y } = Ue(), { keys: d, preferLegacyKeys: T } = Z(), x = import_react.useMemo(() => {
		var P;
		return s === "legacy" ? import_lib.default.parse(c, { ignoreQueryPrefix: !0 }).to : (P = a.params) == null ? void 0 : P.to;
	}, [
		s,
		a.params,
		c
	]), v = useMutation({
		mutationKey: d().auth().action("login").get(T),
		mutationFn: y,
		onSuccess: async ({ success: P, redirectTo: M, error: Q, successNotification: g }) => {
			P && (p?.("login-error"), g && l?.(Ia(g))), (Q || !P) && l?.(io(Q)), x && P ? s === "legacy" ? i(x) : n({
				to: x,
				type: "replace"
			}) : M ? s === "legacy" ? i(M) : n({
				to: M,
				type: "replace"
			}) : s === "legacy" && i("/"), setTimeout(() => {
				r();
			}, 32);
		},
		onError: (P) => {
			l?.(io(P));
		},
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useLogin", T)
		}
	}), f = useMutation({
		mutationKey: [...d().auth().action("login").get(T), "v3LegacyAuthProviderCompatible"],
		mutationFn: m,
		onSuccess: async (P) => {
			x && i(x), P !== !1 && !x && (typeof P == "string" ? s === "legacy" ? i(P) : n({
				to: P,
				type: "replace"
			}) : s === "legacy" ? i("/") : n({
				to: "/",
				type: "replace"
			})), setTimeout(() => {
				r();
			}, 32), p?.("login-error");
		},
		onError: (P) => {
			l?.(io(P));
		},
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useLogin", T)
		}
	});
	return e ? f : v;
}
o(Ht, "useLogin");
var io = o((e) => ({
	message: (e == null ? void 0 : e.name) || "Login Error",
	description: (e == null ? void 0 : e.message) || "Invalid credentials",
	key: "login-error",
	type: "error"
}), "buildNotification"), Ia = o((e) => ({
	message: e.message,
	description: e.description,
	key: "login-success",
	type: "success"
}), "buildSuccessNotification");
function co({ v3LegacyAuthProviderCompatible: e, mutationOptions: t } = {}) {
	let r = Dt(), s = oe(), n = Pe(), { replace: i } = he(), { register: a } = xe(), { register: u } = Ue(), { close: c, open: p } = He(), { keys: l, preferLegacyKeys: m } = Z(), y = useMutation({
		mutationKey: l().auth().action("register").get(m),
		mutationFn: u,
		onSuccess: async ({ success: T, redirectTo: x, error: v, successNotification: f }) => {
			T && (c?.("register-error"), f && p?.(Sa(f)), await r()), (v || !T) && p?.(uo(v)), x ? s === "legacy" ? i(x) : n({
				to: x,
				type: "replace"
			}) : s === "legacy" && i("/");
		},
		onError: (T) => {
			p?.(uo(T));
		},
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useRegister", m)
		}
	}), d = useMutation({
		mutationKey: [...l().auth().action("register").get(m), "v3LegacyAuthProviderCompatible"],
		mutationFn: a,
		onSuccess: async (T) => {
			T !== !1 && (T ? s === "legacy" ? i(T) : n({
				to: T,
				type: "replace"
			}) : s === "legacy" ? i("/") : n({
				to: "/",
				type: "replace"
			}), await r(), c?.("register-error"));
		},
		onError: (T) => {
			p?.(uo(T));
		},
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useRegister", m)
		}
	});
	return e ? d : y;
}
o(co, "useRegister");
var uo = o((e) => ({
	message: (e == null ? void 0 : e.name) || "Register Error",
	description: (e == null ? void 0 : e.message) || "Error while registering",
	key: "register-error",
	type: "error"
}), "buildNotification"), Sa = o((e) => ({
	message: e.message,
	description: e.description,
	key: "register-success",
	type: "success"
}), "buildSuccessNotification");
function lo({ v3LegacyAuthProviderCompatible: e, mutationOptions: t } = {}) {
	let r = oe(), s = Pe(), { replace: n } = he(), { forgotPassword: i } = xe(), { forgotPassword: a } = Ue(), { close: u, open: c } = He(), { keys: p, preferLegacyKeys: l } = Z(), m = useMutation({
		mutationKey: p().auth().action("forgotPassword").get(l),
		mutationFn: a,
		onSuccess: ({ success: d, redirectTo: T, error: x, successNotification: v }) => {
			d && (u?.("forgot-password-error"), v && c?.(ka(v))), (x || !d) && c?.(po(x)), T && (r === "legacy" ? n(T) : s({
				to: T,
				type: "replace"
			}));
		},
		onError: (d) => {
			c?.(po(d));
		},
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useForgotPassword", l)
		}
	}), y = useMutation({
		mutationKey: [...p().auth().action("forgotPassword").get(l), "v3LegacyAuthProviderCompatible"],
		mutationFn: i,
		onSuccess: (d) => {
			d !== !1 && d && (r === "legacy" ? n(d) : s({
				to: d,
				type: "replace"
			})), u?.("forgot-password-error");
		},
		onError: (d) => {
			c?.(po(d));
		},
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useForgotPassword", l)
		}
	});
	return e ? y : m;
}
o(lo, "useForgotPassword");
var po = o((e) => ({
	message: (e == null ? void 0 : e.name) || "Forgot Password Error",
	description: (e == null ? void 0 : e.message) || "Error while resetting password",
	key: "forgot-password-error",
	type: "error"
}), "buildNotification"), ka = o((e) => ({
	message: e.message,
	description: e.description,
	key: "forgot-password-success",
	type: "success"
}), "buildSuccessNotification");
function fo({ v3LegacyAuthProviderCompatible: e, mutationOptions: t } = {}) {
	let r = oe(), s = Pe(), { replace: n } = he(), { updatePassword: i } = xe(), { updatePassword: a } = Ue(), { close: u, open: c } = He(), { keys: p, preferLegacyKeys: l } = Z(), m = Te(), { useLocation: y } = pe(), { search: d } = y(), T = import_react.useMemo(() => r === "legacy" ? import_lib.default.parse(d, { ignoreQueryPrefix: !0 }) ?? {} : m.params ?? {}, [
		d,
		m,
		r
	]), x = useMutation({
		mutationKey: p().auth().action("updatePassword").get(l),
		mutationFn: async (f) => a == null ? void 0 : a({
			...T,
			...f
		}),
		onSuccess: ({ success: f, redirectTo: P, error: M, successNotification: Q }) => {
			f && (u?.("update-password-error"), Q && c?.(Qa(Q))), (M || !f) && c?.(mo(M)), P && (r === "legacy" ? n(P) : s({
				to: P,
				type: "replace"
			}));
		},
		onError: (f) => {
			c?.(mo(f));
		},
		...e === !0 ? {} : t,
		meta: {
			...e === !0 ? {} : t == null ? void 0 : t.meta,
			...k$1("useUpdatePassword", l)
		}
	}), v = useMutation({
		mutationKey: [...p().auth().action("updatePassword").get(l), "v3LegacyAuthProviderCompatible"],
		mutationFn: async (f) => i == null ? void 0 : i({
			...T,
			...f
		}),
		onSuccess: (f) => {
			f !== !1 && f && (r === "legacy" ? n(f) : s({
				to: f,
				type: "replace"
			})), u?.("update-password-error");
		},
		onError: (f) => {
			c?.(mo(f));
		},
		...e ? t : {},
		meta: {
			...e ? t == null ? void 0 : t.meta : {},
			...k$1("useUpdatePassword", l)
		}
	});
	return e ? v : x;
}
o(fo, "useUpdatePassword");
var mo = o((e) => ({
	message: (e == null ? void 0 : e.name) || "Update Password Error",
	description: (e == null ? void 0 : e.message) || "Error while updating password",
	key: "update-password-error",
	type: "error"
}), "buildNotification"), Qa = o((e) => ({
	message: e.message,
	description: e.description,
	key: "update-password-success",
	type: "success"
}), "buildSuccessNotification");
function wr({ v3LegacyAuthProviderCompatible: e = !1, params: t } = {}) {
	let { checkAuth: r } = xe(), { check: s } = Ue(), { keys: n, preferLegacyKeys: i } = Z(), a = useQuery({
		queryKey: n().auth().action("check").params(t).get(i),
		queryFn: async () => await (s == null ? void 0 : s(t)) ?? {},
		retry: !1,
		enabled: !e,
		meta: { ...k$1("useIsAuthenticated", i) }
	}), u = useQuery({
		queryKey: [...n().auth().action("check").params(t).get(i), "v3LegacyAuthProviderCompatible"],
		queryFn: async () => await (r == null ? void 0 : r(t)) ?? {},
		retry: !1,
		enabled: e,
		meta: { ...k$1("useIsAuthenticated", i) }
	});
	return e ? u : a;
}
o(wr, "useIsAuthenticated");
var Va = wr;
function Re({ v3LegacyAuthProviderCompatible: e = !1 } = {}) {
	let t = oe(), r = Pe(), { replace: s } = he(), { checkError: n } = xe(), { onError: i } = Ue(), { keys: a, preferLegacyKeys: u } = Z(), { mutate: c } = Mr({ v3LegacyAuthProviderCompatible: !!e }), { mutate: p } = Mr({ v3LegacyAuthProviderCompatible: !!e }), l = useMutation({
		mutationKey: a().auth().action("onError").get(u),
		...i ? {
			mutationFn: i,
			onSuccess: ({ logout: y, redirectTo: d }) => {
				if (y) {
					p({ redirectPath: d });
					return;
				}
				if (d) {
					t === "legacy" ? s(d) : r({
						to: d,
						type: "replace"
					});
					return;
				}
			}
		} : { mutationFn: () => ({}) },
		meta: { ...k$1("useOnError", u) }
	}), m = useMutation({
		mutationKey: [...a().auth().action("onError").get(u), "v3LegacyAuthProviderCompatible"],
		mutationFn: n,
		onError: (y) => {
			c({ redirectPath: y });
		},
		meta: { ...k$1("useOnError", u) }
	});
	return e ? m : l;
}
o(Re, "useOnError");
var Na = Re;
var yo = o(() => {
	let { isProvided: e } = xe(), { isProvided: t } = Ue();
	return !!(t || e);
}, "useIsExistAuthentication");
var fe = o(({ enabled: e, isLoading: t, interval: r, onInterval: s }) => {
	let [n, i] = (0, import_react.useState)(void 0), { options: a } = ge(), { overtime: u } = a, c = r ?? u.interval, p = s ?? (u == null ? void 0 : u.onInterval), l = typeof e < "u" ? e : typeof u.enabled < "u" ? u.enabled : !0;
	return (0, import_react.useEffect)(() => {
		let m;
		return l && t && (m = setInterval(() => {
			i((y) => y === void 0 ? c : y + c);
		}, c)), () => {
			typeof m < "u" && clearInterval(m), i(void 0);
		};
	}, [
		t,
		c,
		l
	]), (0, import_react.useEffect)(() => {
		p && n && p(n);
	}, [n]), { elapsedTime: n };
}, "useLoadingOvertime");
var $t = o(({ resource: e, config: t, filters: r, hasPagination: s, pagination: n, sorters: i, queryOptions: a, successNotification: u, errorNotification: c, meta: p, metaData: l, liveMode: m, onLiveEvent: y, liveParams: d, dataProviderName: T, overtimeOptions: x } = {}) => {
	let { resources: v, resource: f, identifier: P } = q(e), M = le(), Q = z(), g = ie(), { mutate: C } = Re({ v3LegacyAuthProviderCompatible: !!(g != null && g.isLegacy) }), h = Ce(), D = ue(), { keys: A, preferLegacyKeys: E } = Z(), L = ee(P, T, v), U = I(p, l), w = I(r, t == null ? void 0 : t.filters), N = I(i, t == null ? void 0 : t.sort), b = I(s, t == null ? void 0 : t.hasPagination), F = Wt({
		pagination: n,
		configPagination: t == null ? void 0 : t.pagination,
		hasPagination: b
	}), V = F.mode === "server", G = D({
		resource: f,
		meta: U
	}), W = {
		meta: G,
		metaData: G,
		filters: w,
		hasPagination: V,
		pagination: F,
		sorters: N,
		config: {
			...t,
			sort: N
		}
	}, K = (a == null ? void 0 : a.enabled) === void 0 || (a == null ? void 0 : a.enabled) === !0, { getList: j } = M(L);
	Pt({
		resource: P,
		types: ["*"],
		params: {
			meta: G,
			metaData: G,
			pagination: F,
			hasPagination: V,
			sort: N,
			sorters: N,
			filters: w,
			subscriptionType: "useList",
			...d
		},
		channel: `resources/${f == null ? void 0 : f.name}`,
		enabled: K,
		liveMode: m,
		onLiveEvent: y,
		dataProviderName: L,
		meta: {
			...p,
			dataProviderName: T
		}
	});
	let re = useQuery({
		queryKey: A().data(L).resource(P ?? "").action("list").params({
			...U || {},
			filters: w,
			hasPagination: V,
			...V && { pagination: F },
			...i && { sorters: i },
			...(t == null ? void 0 : t.sort) && { sort: t == null ? void 0 : t.sort }
		}).get(E),
		queryFn: (R) => {
			let S = {
				...G,
				queryContext: je(R)
			};
			return j({
				resource: (f == null ? void 0 : f.name) ?? "",
				pagination: F,
				hasPagination: V,
				filters: w,
				sort: N,
				sorters: N,
				meta: S,
				metaData: S
			});
		},
		...a,
		enabled: typeof (a == null ? void 0 : a.enabled) < "u" ? a == null ? void 0 : a.enabled : !!(f != null && f.name),
		select: (R) => {
			var X;
			let S = R, { current: B, mode: H, pageSize: $ } = F;
			return H === "client" && (S = {
				...S,
				data: S.data.slice((B - 1) * $, B * $),
				total: S.total
			}), a != null && a.select ? (X = a == null ? void 0 : a.select) == null ? void 0 : X.call(a, S) : S;
		},
		onSuccess: (R) => {
			var B;
			(B = a == null ? void 0 : a.onSuccess) == null || B.call(a, R);
			h(typeof u == "function" ? u(R, W, P) : u);
		},
		onError: (R) => {
			var B;
			C(R), (B = a == null ? void 0 : a.onError) == null || B.call(a, R);
			h(typeof c == "function" ? c(R, W, P) : c, {
				key: `${P}-useList-notification`,
				message: Q("notifications.error", { statusCode: R.statusCode }, `Error (status code: ${R.statusCode})`),
				description: R.message,
				type: "error"
			});
		},
		meta: {
			...a == null ? void 0 : a.meta,
			...k$1("useList", E, f == null ? void 0 : f.name)
		}
	}), { elapsedTime: te } = fe({
		...x,
		isLoading: re.isFetching
	});
	return {
		...re,
		overtime: { elapsedTime: te }
	};
}, "useList");
var zt = o(({ resource: e, id: t, queryOptions: r, successNotification: s, errorNotification: n, meta: i, metaData: a, liveMode: u, onLiveEvent: c, liveParams: p, dataProviderName: l, overtimeOptions: m }) => {
	let { resources: y, resource: d, identifier: T } = q(e), x = le(), v = z(), f = ie(), { mutate: P } = Re({ v3LegacyAuthProviderCompatible: !!(f != null && f.isLegacy) }), M = Ce(), Q = ue(), { keys: g, preferLegacyKeys: C } = Z(), h = I(i, a), D = ee(T, l, y), { getOne: A } = x(D), E = Q({
		resource: d,
		meta: h
	});
	Pt({
		resource: T,
		types: ["*"],
		channel: `resources/${d == null ? void 0 : d.name}`,
		params: {
			ids: t ? [t] : [],
			id: t,
			meta: E,
			metaData: E,
			subscriptionType: "useOne",
			...p
		},
		enabled: typeof (r == null ? void 0 : r.enabled) < "u" ? r == null ? void 0 : r.enabled : typeof (d == null ? void 0 : d.name) < "u" && typeof t < "u",
		liveMode: u,
		onLiveEvent: c,
		dataProviderName: D,
		meta: {
			...i,
			dataProviderName: l
		}
	});
	let L = useQuery({
		queryKey: g().data(D).resource(T ?? "").action("one").id(t ?? "").params({ ...h || {} }).get(C),
		queryFn: (w) => A({
			resource: (d == null ? void 0 : d.name) ?? "",
			id: t,
			meta: {
				...E,
				queryContext: je(w)
			},
			metaData: {
				...E,
				queryContext: je(w)
			}
		}),
		...r,
		enabled: typeof (r == null ? void 0 : r.enabled) < "u" ? r == null ? void 0 : r.enabled : typeof t < "u",
		onSuccess: (w) => {
			var b;
			(b = r == null ? void 0 : r.onSuccess) == null || b.call(r, w);
			M(typeof s == "function" ? s(w, {
				id: t,
				...E
			}, T) : s);
		},
		onError: (w) => {
			var b;
			P(w), (b = r == null ? void 0 : r.onError) == null || b.call(r, w);
			M(typeof n == "function" ? n(w, {
				id: t,
				...E
			}, T) : n, {
				key: `${t}-${T}-getOne-notification`,
				message: v("notifications.error", { statusCode: w.statusCode }, `Error (status code: ${w.statusCode})`),
				description: w.message,
				type: "error"
			});
		},
		meta: {
			...r == null ? void 0 : r.meta,
			...k$1("useOne", C, d == null ? void 0 : d.name)
		}
	}), { elapsedTime: U } = fe({
		...m,
		isLoading: L.isFetching
	});
	return {
		...L,
		overtime: { elapsedTime: U }
	};
}, "useOne");
var go = o(({ resource: e, ids: t, queryOptions: r, successNotification: s, errorNotification: n, meta: i, metaData: a, liveMode: u, onLiveEvent: c, liveParams: p, dataProviderName: l, overtimeOptions: m }) => {
	let { resources: y, resource: d, identifier: T } = q(e), x = le(), v = z(), f = ie(), { mutate: P } = Re({ v3LegacyAuthProviderCompatible: !!(f != null && f.isLegacy) }), M = Ce(), Q = ue(), { keys: g, preferLegacyKeys: C } = Z(), h = I(i, a), D = ee(T, l, y), A = (r == null ? void 0 : r.enabled) === void 0 || (r == null ? void 0 : r.enabled) === !0, { getMany: E, getOne: L } = x(D), U = Q({
		resource: d,
		meta: h
	}), w = Array.isArray(t), N = !!(d != null && d.name), b = (r == null ? void 0 : r.enabled) === !0;
	(0, import_warn_once.default)(!w && !b, za(t, d == null ? void 0 : d.name)), (0, import_warn_once.default)(!N && !b, _a()), Pt({
		resource: T,
		types: ["*"],
		params: {
			ids: t ?? [],
			meta: U,
			metaData: U,
			subscriptionType: "useMany",
			...p
		},
		channel: `resources/${(d == null ? void 0 : d.name) ?? ""}`,
		enabled: A,
		liveMode: u,
		onLiveEvent: c,
		dataProviderName: D,
		meta: {
			...i,
			dataProviderName: l
		}
	});
	let F = useQuery({
		queryKey: g().data(D).resource(T).action("many").ids(...t ?? []).params({ ...h || {} }).get(C),
		queryFn: (G) => {
			let W = {
				...U,
				queryContext: je(G)
			};
			return E ? E({
				resource: d == null ? void 0 : d.name,
				ids: t,
				meta: W,
				metaData: W
			}) : lt(t.map((K) => L({
				resource: d == null ? void 0 : d.name,
				id: K,
				meta: W,
				metaData: W
			})));
		},
		enabled: w && N,
		...r,
		onSuccess: (G) => {
			var K;
			(K = r == null ? void 0 : r.onSuccess) == null || K.call(r, G);
			M(typeof s == "function" ? s(G, t, T) : s);
		},
		onError: (G) => {
			var K;
			P(G), (K = r == null ? void 0 : r.onError) == null || K.call(r, G);
			M(typeof n == "function" ? n(G, t, T) : n, {
				key: `${t[0]}-${T}-getMany-notification`,
				message: v("notifications.error", { statusCode: G.statusCode }, `Error (status code: ${G.statusCode})`),
				description: G.message,
				type: "error"
			});
		},
		meta: {
			...r == null ? void 0 : r.meta,
			...k$1("useMany", C, d == null ? void 0 : d.name)
		}
	}), { elapsedTime: V } = fe({
		...m,
		isLoading: F.isFetching
	});
	return {
		...F,
		overtime: { elapsedTime: V }
	};
}, "useMany"), za = o((e, t) => `[useMany]: Missing "ids" prop. Expected an array of ids, but got "${typeof e}". Resource: "${t}"

See https://refine.dev/docs/data/hooks/use-many/#ids-`, "idsWarningMessage"), _a = o(() => `[useMany]: Missing "resource" prop. Expected a string, but got undefined.

See https://refine.dev/docs/data/hooks/use-many/#resource-`, "resourceWarningMessage");
var Os = ((s) => (s.ADD = "ADD", s.REMOVE = "REMOVE", s.DECREASE_NOTIFICATION_SECOND = "DECREASE_NOTIFICATION_SECOND", s))(Os || {});
var To = o(({ id: e, resource: t, values: r, dataProviderName: s, successNotification: n, errorNotification: i, meta: a, metaData: u, mutationMode: c, undoableTimeout: p, onCancel: l, optimisticUpdateMap: m, invalidates: y, mutationOptions: d, overtimeOptions: T } = {}) => {
	let { resources: x, select: v } = q(), f = useQueryClient(), P = le(), { mutationMode: M, undoableTimeout: Q } = _e(), g = z(), C = ie(), { mutate: h } = Re({ v3LegacyAuthProviderCompatible: !!(C != null && C.isLegacy) }), D = Ye(), { log: A } = Je(), { notificationDispatch: E } = ut(), L = Ce(), U = ke(), w = ue(), { options: { textTransformers: N } } = ge(), { keys: b, preferLegacyKeys: F } = Z(), { mutate: G, mutateAsync: W, ...K } = useMutation({
		mutationFn: ({ id: R = e, values: S = r, resource: B = t, mutationMode: H = c, undoableTimeout: $ = p, onCancel: X = l, meta: ne = a, metaData: Y = u, dataProviderName: O = s }) => {
			if (typeof R > "u") throw jt;
			if (!S) throw Ir;
			if (!B) throw _t;
			let { resource: _, identifier: ae } = v(B), J = w({
				resource: _,
				meta: I(ne, Y)
			}), we = H ?? M, ye = $ ?? Q;
			return we !== "undoable" ? P(ee(ae, O, x)).update({
				resource: _.name,
				id: R,
				variables: S,
				meta: J,
				metaData: J
			}) : new Promise((Ne, se) => {
				let me = o(() => {
					P(ee(ae, O, x)).update({
						resource: _.name,
						id: R,
						variables: S,
						meta: J,
						metaData: J
					}).then((ve) => Ne(ve)).catch((ve) => se(ve));
				}, "doMutation"), ce = o(() => {
					se({ message: "mutationCancelled" });
				}, "cancelMutation");
				X && X(ce), E({
					type: "ADD",
					payload: {
						id: R,
						resource: ae,
						cancelMutation: ce,
						doMutation: me,
						seconds: ye,
						isSilent: !!X
					}
				});
			});
		},
		onMutate: async ({ resource: R = t, id: S = e, mutationMode: B = c, values: H = r, dataProviderName: $ = s, meta: X = a, metaData: ne = u, optimisticUpdateMap: Y = m ?? {
			list: !0,
			many: !0,
			detail: !0
		} }) => {
			if (typeof S > "u") throw jt;
			if (!H) throw Ir;
			if (!R) throw _t;
			let { identifier: O } = v(R), { gqlMutation: _, gqlQuery: ae, ...J } = I(X, ne) ?? {}, we = dt(F)(O, ee(O, $, x), J), ye = b().data(ee(O, $, x)).resource(O), Ve = f.getQueriesData(ye.get(F)), Ne = B ?? M;
			return await f.cancelQueries(ye.get(F), void 0, { silent: !0 }), Ne !== "pessimistic" && (Y.list && f.setQueriesData(ye.action("list").params(J ?? {}).get(F), (se) => {
				if (typeof Y.list == "function") return Y.list(se, H, S);
				if (!se) return null;
				let me = se.data.map((ce) => {
					var ve;
					return ((ve = ce.id) == null ? void 0 : ve.toString()) === (S == null ? void 0 : S.toString()) ? {
						id: S,
						...ce,
						...H
					} : ce;
				});
				return {
					...se,
					data: me
				};
			}), Y.many && f.setQueriesData(ye.action("many").get(F), (se) => {
				if (typeof Y.many == "function") return Y.many(se, H, S);
				if (!se) return null;
				let me = se.data.map((ce) => {
					var ve;
					return ((ve = ce.id) == null ? void 0 : ve.toString()) === (S == null ? void 0 : S.toString()) && (ce = {
						id: S,
						...ce,
						...H
					}), ce;
				});
				return {
					...se,
					data: me
				};
			}), Y.detail && f.setQueriesData(ye.action("one").id(S).params(J ?? {}).get(F), (se) => typeof Y.detail == "function" ? Y.detail(se, H, S) : se ? {
				...se,
				data: {
					...se.data,
					...H
				}
			} : null)), {
				previousQueries: Ve,
				queryKey: we
			};
		},
		onSettled: (R, S, B, H) => {
			var _;
			let { id: $ = e, resource: X = t, dataProviderName: ne = s, invalidates: Y = y ?? [
				"list",
				"many",
				"detail"
			] } = B;
			if (typeof $ > "u") throw jt;
			if (!X) throw _t;
			let { identifier: O } = v(X);
			U({
				resource: O,
				dataProviderName: ee(O, ne, x),
				invalidates: Y,
				id: $
			}), E({
				type: "REMOVE",
				payload: {
					id: $,
					resource: O
				}
			}), (_ = d == null ? void 0 : d.onSettled) == null || _.call(d, R, S, B, H);
		},
		onSuccess: (R, S, B) => {
			var Ke, Ct;
			let { id: H = e, resource: $ = t, successNotification: X = n, dataProviderName: ne = s, values: Y = r, meta: O = a, metaData: _ = u } = S;
			if (typeof H > "u") throw jt;
			if (!Y) throw Ir;
			if (!$) throw _t;
			let { resource: ae, identifier: J } = v($), we = N.singular(J), ye = ee(J, ne, x), Ve = w({
				resource: ae,
				meta: I(O, _)
			});
			L(typeof X == "function" ? X(R, {
				id: H,
				values: Y
			}, J) : X, {
				key: `${H}-${J}-notification`,
				description: g("notifications.success", "Successful"),
				message: g("notifications.editSuccess", { resource: g(`${J}.${J}`, we) }, `Successfully updated ${we}`),
				type: "success"
			}), D?.({
				channel: `resources/${ae.name}`,
				type: "updated",
				payload: { ids: (Ke = R.data) != null && Ke.id ? [R.data.id] : void 0 },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...Ve,
					dataProviderName: ye
				}
			});
			let se;
			if (B) {
				let Ge = f.getQueryData(B.queryKey.detail(H));
				se = Object.keys(Y || {}).reduce((Tt, xt) => {
					var bt;
					return Tt[xt] = (bt = Ge == null ? void 0 : Ge.data) == null ? void 0 : bt[xt], Tt;
				}, {});
			}
			let { fields: me, operation: ce, variables: ve, ...rt } = Ve || {};
			A?.mutate({
				action: "update",
				resource: ae.name,
				data: Y,
				previousData: se,
				meta: {
					...rt,
					dataProviderName: ye,
					id: H
				}
			}), (Ct = d == null ? void 0 : d.onSuccess) == null || Ct.call(d, R, S, B);
		},
		onError: (R, S, B) => {
			var O;
			let { id: H = e, resource: $ = t, errorNotification: X = i, values: ne = r } = S;
			if (typeof H > "u") throw jt;
			if (!ne) throw Ir;
			if (!$) throw _t;
			let { identifier: Y } = v($);
			if (B) for (let _ of B.previousQueries) f.setQueryData(_[0], _[1]);
			if (R.message !== "mutationCancelled") {
				h?.(R);
				let _ = N.singular(Y);
				L(typeof X == "function" ? X(R, {
					id: H,
					values: ne
				}, Y) : X, {
					key: `${H}-${Y}-notification`,
					message: g("notifications.editError", {
						resource: g(`${Y}.${Y}`, _),
						statusCode: R.statusCode
					}, `Error when updating ${_} (status code: ${R.statusCode})`),
					description: R.message,
					type: "error"
				});
			}
			(O = d == null ? void 0 : d.onError) == null || O.call(d, R, S, B);
		},
		mutationKey: b().data().mutation("update").get(F),
		...d,
		meta: {
			...d == null ? void 0 : d.meta,
			...k$1("useUpdate", F)
		}
	}), { elapsedTime: j } = fe({
		...T,
		isLoading: K.isLoading
	});
	return {
		...K,
		mutate: o((R, S) => G(R || {}, S), "handleMutation"),
		mutateAsync: o((R, S) => W(R || {}, S), "handleMutateAsync"),
		overtime: { elapsedTime: j }
	};
}, "useUpdate"), _t = /* @__PURE__ */ new Error("[useUpdate]: `resource` is not defined or not matched but is required"), jt = /* @__PURE__ */ new Error("[useUpdate]: `id` is not defined but is required in edit and clone actions"), Ir = /* @__PURE__ */ new Error("[useUpdate]: `values` is not provided but is required");
var Xt = o(({ resource: e, values: t, dataProviderName: r, successNotification: s, errorNotification: n, invalidates: i, meta: a, metaData: u, mutationOptions: c, overtimeOptions: p } = {}) => {
	let l = ie(), { mutate: m } = Re({ v3LegacyAuthProviderCompatible: !!(l != null && l.isLegacy) }), y = le(), d = ke(), { resources: T, select: x } = q(), v = z(), f = Ye(), { log: P } = Je(), M = Ce(), Q = ue(), { options: { textTransformers: g } } = ge(), { keys: C, preferLegacyKeys: h } = Z(), { mutate: A, mutateAsync: E, ...L } = useMutation({
		mutationFn: ({ resource: b = e, values: F = t, meta: V = a, metaData: G = u, dataProviderName: W = r }) => {
			if (!F) throw ho;
			if (!b) throw xo;
			let { resource: K, identifier: j } = x(b), re = Q({
				resource: K,
				meta: I(V, G)
			});
			return y(ee(j, W, T)).create({
				resource: K.name,
				variables: F,
				meta: re,
				metaData: re
			});
		},
		onSuccess: (b, F, V) => {
			var J, we, ye;
			let { resource: G = e, successNotification: W = s, dataProviderName: K = r, invalidates: j = i ?? ["list", "many"], values: re = t, meta: te = a, metaData: R = u } = F;
			if (!re) throw ho;
			if (!G) throw xo;
			let { resource: S, identifier: B } = x(G), H = g.singular(B), $ = ee(B, K, T), X = Q({
				resource: S,
				meta: I(te, R)
			});
			M(typeof W == "function" ? W(b, re, B) : W, {
				key: `create-${B}-notification`,
				message: v("notifications.createSuccess", { resource: v(`${B}.${B}`, H) }, `Successfully created ${H}`),
				description: v("notifications.success", "Success"),
				type: "success"
			}), d({
				resource: B,
				dataProviderName: $,
				invalidates: j
			}), f?.({
				channel: `resources/${S.name}`,
				type: "created",
				payload: { ids: (J = b == null ? void 0 : b.data) != null && J.id ? [b.data.id] : void 0 },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...X,
					dataProviderName: $
				}
			});
			let { fields: Y, operation: O, variables: _, ...ae } = X || {};
			P?.mutate({
				action: "create",
				resource: S.name,
				data: re,
				meta: {
					...ae,
					dataProviderName: $,
					id: ((we = b == null ? void 0 : b.data) == null ? void 0 : we.id) ?? void 0
				}
			}), (ye = c == null ? void 0 : c.onSuccess) == null || ye.call(c, b, F, V);
		},
		onError: (b, F, V) => {
			var R;
			let { resource: G = e, errorNotification: W = n, values: K = t } = F;
			if (!K) throw ho;
			if (!G) throw xo;
			m(b);
			let { identifier: j } = x(G), re = g.singular(j);
			M(typeof W == "function" ? W(b, K, j) : W, {
				key: `create-${j}-notification`,
				description: b.message,
				message: v("notifications.createError", {
					resource: v(`${j}.${j}`, re),
					statusCode: b.statusCode
				}, `There was an error creating ${re} (status code: ${b.statusCode})`),
				type: "error"
			}), (R = c == null ? void 0 : c.onError) == null || R.call(c, b, F, V);
		},
		mutationKey: C().data().mutation("create").get(h),
		...c,
		meta: {
			...c == null ? void 0 : c.meta,
			...k$1("useCreate", h)
		}
	}), { elapsedTime: U } = fe({
		...p,
		isLoading: L.isLoading
	});
	return {
		...L,
		mutate: o((b, F) => A(b || {}, F), "handleMutation"),
		mutateAsync: o((b, F) => E(b || {}, F), "handleMutateAsync"),
		overtime: { elapsedTime: U }
	};
}, "useCreate"), xo = /* @__PURE__ */ new Error("[useCreate]: `resource` is not defined or not matched but is required"), ho = /* @__PURE__ */ new Error("[useCreate]: `values` is not provided but is required");
var Po = o(({ mutationOptions: e, overtimeOptions: t } = {}) => {
	let r = ie(), { mutate: s } = Re({ v3LegacyAuthProviderCompatible: !!(r != null && r.isLegacy) }), n = le(), { resources: i, select: a } = q(), u = useQueryClient(), { mutationMode: c, undoableTimeout: p } = _e(), { notificationDispatch: l } = ut(), m = z(), y = Ye(), { log: d } = Je(), T = Ce(), x = ke(), v = ue(), { options: { textTransformers: f } } = ge(), { keys: P, preferLegacyKeys: M } = Z(), Q = useMutation({
		mutationFn: ({ id: C, mutationMode: h, undoableTimeout: D, resource: A, onCancel: E, meta: L, metaData: U, dataProviderName: w, values: N }) => {
			let { resource: b, identifier: F } = a(A), V = v({
				resource: b,
				meta: I(L, U)
			}), G = h ?? c, W = D ?? p;
			return G !== "undoable" ? n(ee(F, w, i)).deleteOne({
				resource: b.name,
				id: C,
				meta: V,
				metaData: V,
				variables: N
			}) : new Promise((j, re) => {
				let te = o(() => {
					n(ee(F, w, i)).deleteOne({
						resource: b.name,
						id: C,
						meta: V,
						metaData: V,
						variables: N
					}).then((S) => j(S)).catch((S) => re(S));
				}, "doMutation"), R = o(() => {
					re({ message: "mutationCancelled" });
				}, "cancelMutation");
				E && E(R), l({
					type: "ADD",
					payload: {
						id: C,
						resource: F,
						cancelMutation: R,
						doMutation: te,
						seconds: W,
						isSilent: !!E
					}
				});
			});
		},
		onMutate: async ({ id: C, resource: h, mutationMode: D, dataProviderName: A, meta: E, metaData: L }) => {
			let { identifier: U } = a(h), { gqlMutation: w, gqlQuery: N, ...b } = I(E, L) ?? {}, F = dt(M)(U, ee(U, A, i), b), V = P().data(ee(U, A, i)).resource(U), G = D ?? c;
			await u.cancelQueries(V.get(M), void 0, { silent: !0 });
			let W = u.getQueriesData(V.get(M));
			return G !== "pessimistic" && (u.setQueriesData(V.action("list").params(b ?? {}).get(M), (K) => K ? {
				data: K.data.filter((re) => {
					var te;
					return ((te = re.id) == null ? void 0 : te.toString()) !== C.toString();
				}),
				total: K.total - 1
			} : null), u.setQueriesData(V.action("many").get(M), (K) => {
				if (!K) return null;
				let j = K.data.filter((re) => {
					var te;
					return ((te = re.id) == null ? void 0 : te.toString()) !== (C == null ? void 0 : C.toString());
				});
				return {
					...K,
					data: j
				};
			})), {
				previousQueries: W,
				queryKey: F
			};
		},
		onSettled: (C, h, { id: D, resource: A, dataProviderName: E, invalidates: L = ["list", "many"] }) => {
			let { identifier: U } = a(A);
			x({
				resource: U,
				dataProviderName: ee(U, E, i),
				invalidates: L
			}), l({
				type: "REMOVE",
				payload: {
					id: D,
					resource: U
				}
			});
		},
		onSuccess: (C, { id: h, resource: D, successNotification: A, dataProviderName: E, meta: L, metaData: U }, w) => {
			let { resource: N, identifier: b } = a(D), F = f.singular(b), V = ee(b, E, i), G = v({
				resource: N,
				meta: I(L, U)
			});
			u.removeQueries(w == null ? void 0 : w.queryKey.detail(h));
			T(typeof A == "function" ? A(C, h, b) : A, {
				key: `${h}-${b}-notification`,
				description: m("notifications.success", "Success"),
				message: m("notifications.deleteSuccess", { resource: m(`${b}.${b}`, F) }, `Successfully deleted a ${F}`),
				type: "success"
			}), y?.({
				channel: `resources/${N.name}`,
				type: "deleted",
				payload: { ids: [h] },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...G,
					dataProviderName: V
				}
			});
			let { fields: K, operation: j, variables: re, ...te } = G || {};
			d?.mutate({
				action: "delete",
				resource: N.name,
				meta: {
					...te,
					dataProviderName: V,
					id: h
				}
			}), u.removeQueries(w == null ? void 0 : w.queryKey.detail(h));
		},
		onError: (C, { id: h, resource: D, errorNotification: A }, E) => {
			let { identifier: L } = a(D);
			if (E) for (let U of E.previousQueries) u.setQueryData(U[0], U[1]);
			if (C.message !== "mutationCancelled") {
				s(C);
				let U = f.singular(L);
				T(typeof A == "function" ? A(C, h, L) : A, {
					key: `${h}-${L}-notification`,
					message: m("notifications.deleteError", {
						resource: U,
						statusCode: C.statusCode
					}, `Error (status code: ${C.statusCode})`),
					description: C.message,
					type: "error"
				});
			}
		},
		mutationKey: P().data().mutation("delete").get(M),
		...e,
		meta: {
			...e == null ? void 0 : e.meta,
			...k$1("useDelete", M)
		}
	}), { elapsedTime: g } = fe({
		...t,
		isLoading: Q.isLoading
	});
	return {
		...Q,
		overtime: { elapsedTime: g }
	};
}, "useDelete");
var bo = o(({ resource: e, values: t, dataProviderName: r, successNotification: s, errorNotification: n, meta: i, metaData: a, invalidates: u, mutationOptions: c, overtimeOptions: p } = {}) => {
	let l = le(), { resources: m, select: y } = q(), d = z(), T = Ye(), x = Ce(), v = ke(), { log: f } = Je(), P = ue(), { options: { textTransformers: M } } = ge(), { keys: Q, preferLegacyKeys: g } = Z(), { mutate: h, mutateAsync: D, ...A } = useMutation({
		mutationFn: ({ resource: w = e, values: N = t, meta: b = i, metaData: F = a, dataProviderName: V = r }) => {
			if (!N) throw Co;
			if (!w) throw Ro;
			let { resource: G, identifier: W } = y(w), K = P({
				resource: G,
				meta: I(b, F)
			}), j = l(ee(W, V, m));
			return j.createMany ? j.createMany({
				resource: G.name,
				variables: N,
				meta: K,
				metaData: K
			}) : lt(N.map((re) => j.create({
				resource: G.name,
				variables: re,
				meta: K,
				metaData: K
			})));
		},
		onSuccess: (w, N, b) => {
			var ae;
			let { resource: F = e, successNotification: V = s, dataProviderName: G = r, invalidates: W = u ?? ["list", "many"], values: K = t, meta: j = i, metaData: re = a } = N;
			if (!K) throw Co;
			if (!F) throw Ro;
			let { resource: te, identifier: R } = y(F), S = M.plural(R), B = ee(R, G, m), H = P({
				resource: te,
				meta: I(j, re)
			});
			x(typeof V == "function" ? V(w, K, R) : V, {
				key: `createMany-${R}-notification`,
				message: d("notifications.createSuccess", { resource: d(`${R}.${R}`, R) }, `Successfully created ${S}`),
				description: d("notifications.success", "Success"),
				type: "success"
			}), v({
				resource: R,
				dataProviderName: B,
				invalidates: W
			});
			let X = w == null ? void 0 : w.data.filter((J) => (J == null ? void 0 : J.id) !== void 0).map((J) => J.id);
			T?.({
				channel: `resources/${te.name}`,
				type: "created",
				payload: { ids: X },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...H,
					dataProviderName: B
				}
			});
			let { fields: ne, operation: Y, variables: O, ..._ } = H || {};
			f?.mutate({
				action: "createMany",
				resource: te.name,
				data: K,
				meta: {
					dataProviderName: B,
					ids: X,
					..._
				}
			}), (ae = c == null ? void 0 : c.onSuccess) == null || ae.call(c, w, N, b);
		},
		onError: (w, N, b) => {
			var j;
			let { resource: F = e, errorNotification: V = n, values: G = t } = N;
			if (!G) throw Co;
			if (!F) throw Ro;
			let { identifier: W } = y(F);
			x(typeof V == "function" ? V(w, G, W) : V, {
				key: `createMany-${W}-notification`,
				description: w.message,
				message: d("notifications.createError", {
					resource: d(`${W}.${W}`, W),
					statusCode: w.statusCode
				}, `There was an error creating ${W} (status code: ${w.statusCode}`),
				type: "error"
			}), (j = c == null ? void 0 : c.onError) == null || j.call(c, w, N, b);
		},
		mutationKey: Q().data().mutation("createMany").get(g),
		...c,
		meta: {
			...c == null ? void 0 : c.meta,
			...k$1("useCreateMany", g)
		}
	}), { elapsedTime: E } = fe({
		...p,
		isLoading: A.isLoading
	});
	return {
		...A,
		mutate: o((w, N) => h(w || {}, N), "handleMutation"),
		mutateAsync: o((w, N) => D(w || {}, N), "handleMutateAsync"),
		overtime: { elapsedTime: E }
	};
}, "useCreateMany"), Ro = /* @__PURE__ */ new Error("[useCreateMany]: `resource` is not defined or not matched but is required"), Co = /* @__PURE__ */ new Error("[useCreateMany]: `values` is not provided but is required");
var ii = o(({ ids: e, resource: t, values: r, dataProviderName: s, successNotification: n, errorNotification: i, meta: a, metaData: u, mutationMode: c, undoableTimeout: p, onCancel: l, optimisticUpdateMap: m, invalidates: y, mutationOptions: d, overtimeOptions: T } = {}) => {
	let { resources: x, select: v } = q(), f = useQueryClient(), P = le(), M = z(), { mutationMode: Q, undoableTimeout: g } = _e(), C = ie(), { mutate: h } = Re({ v3LegacyAuthProviderCompatible: !!(C != null && C.isLegacy) }), { notificationDispatch: D } = ut(), A = Ye(), E = Ce(), L = ke(), { log: U } = Je(), w = ue(), { options: { textTransformers: N } } = ge(), { keys: b, preferLegacyKeys: F } = Z(), { mutate: G, mutateAsync: W, ...K } = useMutation({
		mutationFn: ({ ids: R = e, values: S = r, resource: B = t, onCancel: H = l, mutationMode: $ = c, undoableTimeout: X = p, meta: ne = a, metaData: Y = u, dataProviderName: O = s }) => {
			if (!R) throw Yt;
			if (!S) throw Sr;
			if (!B) throw Zt;
			let { resource: _, identifier: ae } = v(B), J = w({
				resource: _,
				meta: I(ne, Y)
			}), we = $ ?? Q, ye = X ?? g, Ve = P(ee(ae, O, x)), Ne = o(() => Ve.updateMany ? Ve.updateMany({
				resource: _.name,
				ids: R,
				variables: S,
				meta: J,
				metaData: J
			}) : lt(R.map((me) => Ve.update({
				resource: _.name,
				id: me,
				variables: S,
				meta: J,
				metaData: J
			}))), "mutationFn");
			return we !== "undoable" ? Ne() : new Promise((me, ce) => {
				let ve = o(() => {
					Ne().then((Ke) => me(Ke)).catch((Ke) => ce(Ke));
				}, "doMutation"), rt = o(() => {
					ce({ message: "mutationCancelled" });
				}, "cancelMutation");
				H && H(rt), D({
					type: "ADD",
					payload: {
						id: R,
						resource: ae,
						cancelMutation: rt,
						doMutation: ve,
						seconds: ye,
						isSilent: !!H
					}
				});
			});
		},
		onMutate: async ({ resource: R = t, ids: S = e, values: B = r, mutationMode: H = c, dataProviderName: $ = s, meta: X = a, metaData: ne = u, optimisticUpdateMap: Y = m ?? {
			list: !0,
			many: !0,
			detail: !0
		} }) => {
			if (!S) throw Yt;
			if (!B) throw Sr;
			if (!R) throw Zt;
			let { identifier: O } = v(R), { gqlMutation: _, gqlQuery: ae, ...J } = I(X, ne) ?? {}, we = dt(F)(O, ee(O, $, x), J), ye = b().data(ee(O, $, x)).resource(O), Ve = H ?? Q;
			await f.cancelQueries(ye.get(F), void 0, { silent: !0 });
			let Ne = f.getQueriesData(ye.get(F));
			if (Ve !== "pessimistic" && (Y.list && f.setQueriesData(ye.action("list").params(J ?? {}).get(F), (se) => {
				if (typeof Y.list == "function") return Y.list(se, B, S);
				if (!se) return null;
				let me = se.data.map((ce) => ce.id !== void 0 && S.filter((ve) => ve !== void 0).map(String).includes(ce.id.toString()) ? {
					...ce,
					...B
				} : ce);
				return {
					...se,
					data: me
				};
			}), Y.many && f.setQueriesData(ye.action("many").get(F), (se) => {
				if (typeof Y.many == "function") return Y.many(se, B, S);
				if (!se) return null;
				let me = se.data.map((ce) => ce.id !== void 0 && S.filter((ve) => ve !== void 0).map(String).includes(ce.id.toString()) ? {
					...ce,
					...B
				} : ce);
				return {
					...se,
					data: me
				};
			}), Y.detail)) for (let se of S) f.setQueriesData(ye.action("one").id(se).params(J ?? {}).get(F), (me) => {
				if (typeof Y.detail == "function") return Y.detail(me, B, se);
				if (!me) return null;
				let ce = {
					...me.data,
					...B
				};
				return {
					...me,
					data: ce
				};
			});
			return {
				previousQueries: Ne,
				queryKey: we
			};
		},
		onSettled: (R, S, B, H) => {
			var _;
			let { ids: $ = e, resource: X = t, dataProviderName: ne = s, invalidates: Y = y } = B;
			if (!$) throw Yt;
			if (!X) throw Zt;
			let { identifier: O } = v(X);
			L({
				resource: O,
				invalidates: Y ?? ["list", "many"],
				dataProviderName: ee(O, ne, x)
			}), $.forEach((ae) => L({
				resource: O,
				invalidates: Y ?? ["detail"],
				dataProviderName: ee(O, ne, x),
				id: ae
			})), D({
				type: "REMOVE",
				payload: {
					id: $,
					resource: O
				}
			}), (_ = d == null ? void 0 : d.onSettled) == null || _.call(d, R, S, B, H);
		},
		onSuccess: (R, S, B) => {
			var Ke;
			let { ids: H = e, resource: $ = t, values: X = r, meta: ne = a, metaData: Y = u, dataProviderName: O = s, successNotification: _ = n } = S;
			if (!H) throw Yt;
			if (!X) throw Sr;
			if (!$) throw Zt;
			let { resource: ae, identifier: J } = v($), we = N.singular(J), ye = ee(J, O, x), Ve = w({
				resource: ae,
				meta: I(ne, Y)
			});
			E(typeof _ == "function" ? _(R, {
				ids: H,
				values: X
			}, J) : _, {
				key: `${H}-${J}-notification`,
				description: M("notifications.success", "Successful"),
				message: M("notifications.editSuccess", { resource: M(`${J}.${J}`, J) }, `Successfully updated ${we}`),
				type: "success"
			}), A?.({
				channel: `resources/${ae.name}`,
				type: "updated",
				payload: { ids: H.map(String) },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...Ve,
					dataProviderName: ye
				}
			});
			let se = [];
			B && H.forEach((Ct) => {
				let Ge = f.getQueryData(B.queryKey.detail(Ct));
				se.push(Object.keys(X || {}).reduce((Tt, xt) => {
					var bt;
					return Tt[xt] = (bt = Ge == null ? void 0 : Ge.data) == null ? void 0 : bt[xt], Tt;
				}, {}));
			});
			let { fields: me, operation: ce, variables: ve, ...rt } = Ve || {};
			U?.mutate({
				action: "updateMany",
				resource: ae.name,
				data: X,
				previousData: se,
				meta: {
					...rt,
					dataProviderName: ye,
					ids: H
				}
			}), (Ke = d == null ? void 0 : d.onSuccess) == null || Ke.call(d, R, S, B);
		},
		onError: (R, S, B) => {
			var O;
			let { ids: H = e, resource: $ = t, errorNotification: X = i, values: ne = r } = S;
			if (!H) throw Yt;
			if (!ne) throw Sr;
			if (!$) throw Zt;
			let { identifier: Y } = v($);
			if (B) for (let _ of B.previousQueries) f.setQueryData(_[0], _[1]);
			if (R.message !== "mutationCancelled") {
				h?.(R);
				let _ = N.singular(Y);
				E(typeof X == "function" ? X(R, {
					ids: H,
					values: ne
				}, Y) : X, {
					key: `${H}-${Y}-updateMany-error-notification`,
					message: M("notifications.editError", {
						resource: _,
						statusCode: R.statusCode
					}, `Error when updating ${_} (status code: ${R.statusCode})`),
					description: R.message,
					type: "error"
				});
			}
			(O = d == null ? void 0 : d.onError) == null || O.call(d, R, S, B);
		},
		mutationKey: b().data().mutation("updateMany").get(F),
		...d,
		meta: {
			...d == null ? void 0 : d.meta,
			...k$1("useUpdateMany", F)
		}
	}), { elapsedTime: j } = fe({
		...T,
		isLoading: K.isLoading
	});
	return {
		...K,
		mutate: o((R, S) => G(R || {}, S), "handleMutation"),
		mutateAsync: o((R, S) => W(R || {}, S), "handleMutateAsync"),
		overtime: { elapsedTime: j }
	};
}, "useUpdateMany"), Zt = /* @__PURE__ */ new Error("[useUpdateMany]: `resource` is not defined or not matched but is required"), Yt = /* @__PURE__ */ new Error("[useUpdateMany]: `id` is not defined but is required in edit and clone actions"), Sr = /* @__PURE__ */ new Error("[useUpdateMany]: `values` is not provided but is required");
var di = o(({ mutationOptions: e, overtimeOptions: t } = {}) => {
	let r = ie(), { mutate: s } = Re({ v3LegacyAuthProviderCompatible: !!(r != null && r.isLegacy) }), { mutationMode: n, undoableTimeout: i } = _e(), a = le(), { notificationDispatch: u } = ut(), c = z(), p = Ye(), l = Ce(), m = ke(), { log: y } = Je(), { resources: d, select: T } = q(), x = useQueryClient(), v = ue(), { options: { textTransformers: f } } = ge(), { keys: P, preferLegacyKeys: M } = Z(), Q = useMutation({
		mutationFn: ({ resource: C, ids: h, mutationMode: D, undoableTimeout: A, onCancel: E, meta: L, metaData: U, dataProviderName: w, values: N }) => {
			let { resource: b, identifier: F } = T(C), V = v({
				resource: b,
				meta: I(L, U)
			}), G = D ?? n, W = A ?? i, K = a(ee(F, w, d)), j = o(() => K.deleteMany ? K.deleteMany({
				resource: b.name,
				ids: h,
				meta: V,
				metaData: V,
				variables: N
			}) : lt(h.map((te) => K.deleteOne({
				resource: b.name,
				id: te,
				meta: V,
				metaData: V,
				variables: N
			}))), "mutationFn");
			return G !== "undoable" ? j() : new Promise((te, R) => {
				let S = o(() => {
					j().then((H) => te(H)).catch((H) => R(H));
				}, "doMutation"), B = o(() => {
					R({ message: "mutationCancelled" });
				}, "cancelMutation");
				E && E(B), u({
					type: "ADD",
					payload: {
						id: h,
						resource: F,
						cancelMutation: B,
						doMutation: S,
						seconds: W,
						isSilent: !!E
					}
				});
			});
		},
		onMutate: async ({ ids: C, resource: h, mutationMode: D, dataProviderName: A, meta: E, metaData: L }) => {
			let { identifier: U } = T(h), { gqlMutation: w, gqlQuery: N, ...b } = I(E, L) ?? {}, F = dt(M)(U, ee(U, A, d), b), V = P().data(ee(U, A, d)).resource(U), G = D ?? n;
			await x.cancelQueries(V.get(M), void 0, { silent: !0 });
			let W = x.getQueriesData(V.get(M));
			if (G !== "pessimistic") {
				x.setQueriesData(V.action("list").params(b ?? {}).get(M), (K) => K ? {
					data: K.data.filter((re) => re.id && !C.map(String).includes(re.id.toString())),
					total: K.total - 1
				} : null), x.setQueriesData(V.action("many").get(M), (K) => {
					if (!K) return null;
					let j = K.data.filter((re) => re.id ? !C.map(String).includes(re.id.toString()) : !1);
					return {
						...K,
						data: j
					};
				});
				for (let K of C) x.setQueriesData(V.action("one").id(K).params(b).get(M), (j) => !j || j.data.id === K ? null : { ...j });
			}
			return {
				previousQueries: W,
				queryKey: F
			};
		},
		onSettled: (C, h, { resource: D, ids: A, dataProviderName: E, invalidates: L = ["list", "many"] }) => {
			let { identifier: U } = T(D);
			m({
				resource: U,
				dataProviderName: ee(U, E, d),
				invalidates: L
			}), u({
				type: "REMOVE",
				payload: {
					id: A,
					resource: U
				}
			});
		},
		onSuccess: (C, { ids: h, resource: D, meta: A, metaData: E, dataProviderName: L, successNotification: U }, w) => {
			let { resource: N, identifier: b } = T(D), F = ee(b, L, d), V = v({
				resource: N,
				meta: I(A, E)
			});
			h.forEach((te) => x.removeQueries(w == null ? void 0 : w.queryKey.detail(te)));
			l(typeof U == "function" ? U(C, h, b) : U, {
				key: `${h}-${b}-notification`,
				description: c("notifications.success", "Success"),
				message: c("notifications.deleteSuccess", { resource: c(`${b}.${b}`, b) }, `Successfully deleted ${b}`),
				type: "success"
			}), p?.({
				channel: `resources/${N.name}`,
				type: "deleted",
				payload: { ids: h },
				date: /* @__PURE__ */ new Date(),
				meta: {
					...V,
					dataProviderName: F
				}
			});
			let { fields: W, operation: K, variables: j, ...re } = V || {};
			y?.mutate({
				action: "deleteMany",
				resource: N.name,
				meta: {
					ids: h,
					dataProviderName: F,
					...re
				}
			}), h.forEach((te) => x.removeQueries(w == null ? void 0 : w.queryKey.detail(te)));
		},
		onError: (C, { ids: h, resource: D, errorNotification: A }, E) => {
			let { identifier: L } = T(D);
			if (E) for (let U of E.previousQueries) x.setQueryData(U[0], U[1]);
			if (C.message !== "mutationCancelled") {
				s(C);
				let U = f.singular(L);
				l(typeof A == "function" ? A(C, h, L) : A, {
					key: `${h}-${L}-notification`,
					message: c("notifications.deleteError", {
						resource: U,
						statusCode: C.statusCode
					}, `Error (status code: ${C.statusCode})`),
					description: C.message,
					type: "error"
				});
			}
		},
		mutationKey: P().data().mutation("deleteMany").get(M),
		...e,
		meta: {
			...e == null ? void 0 : e.meta,
			...k$1("useDeleteMany", M)
		}
	}), { elapsedTime: g } = fe({
		...t,
		isLoading: Q.isLoading
	});
	return {
		...Q,
		overtime: { elapsedTime: g }
	};
}, "useDeleteMany");
var li = o((e) => {
	var n;
	let t = le(), { resource: r } = q(), { getApiUrl: s } = t(e ?? ((n = I(r == null ? void 0 : r.meta, r == null ? void 0 : r.options)) == null ? void 0 : n.dataProviderName));
	return s();
}, "useApiUrl");
var yi = o(({ url: e, method: t, config: r, queryOptions: s, successNotification: n, errorNotification: i, meta: a, metaData: u, dataProviderName: c, overtimeOptions: p }) => {
	let l = le(), m = ie(), { mutate: y } = Re({ v3LegacyAuthProviderCompatible: !!(m != null && m.isLegacy) }), d = z(), T = Ce(), x = ue(), { keys: v, preferLegacyKeys: f } = Z(), P = I(a, u), { custom: M } = l(c), Q = x({ meta: P });
	if (M) {
		let g = useQuery({
			queryKey: v().data(c).mutation("custom").params({
				method: t,
				url: e,
				...r,
				...P || {}
			}).get(f),
			queryFn: (h) => M({
				url: e,
				method: t,
				...r,
				meta: {
					...Q,
					queryContext: je(h)
				},
				metaData: {
					...Q,
					queryContext: je(h)
				}
			}),
			...s,
			onSuccess: (h) => {
				var A;
				(A = s == null ? void 0 : s.onSuccess) == null || A.call(s, h);
				T(typeof n == "function" ? n(h, {
					...r,
					...Q
				}) : n);
			},
			onError: (h) => {
				var A;
				y(h), (A = s == null ? void 0 : s.onError) == null || A.call(s, h);
				T(typeof i == "function" ? i(h, {
					...r,
					...Q
				}) : i, {
					key: `${t}-notification`,
					message: d("notifications.error", { statusCode: h.statusCode }, `Error (status code: ${h.statusCode})`),
					description: h.message,
					type: "error"
				});
			},
			meta: {
				...s == null ? void 0 : s.meta,
				...k$1("useCustom", f)
			}
		}), { elapsedTime: C } = fe({
			...p,
			isLoading: g.isFetching
		});
		return {
			...g,
			overtime: { elapsedTime: C }
		};
	}
	throw Error("Not implemented custom on data provider.");
}, "useCustom");
var xi = o(({ mutationOptions: e, overtimeOptions: t } = {}) => {
	let r = ie(), { mutate: s } = Re({ v3LegacyAuthProviderCompatible: !!(r != null && r.isLegacy) }), n = Ce(), i = le(), a = z(), u = ue(), { keys: c, preferLegacyKeys: p } = Z(), l = useMutation(({ url: y, method: d, values: T, meta: x, metaData: v, dataProviderName: f, config: P }) => {
		let M = u({ meta: I(x, v) }), { custom: Q } = i(f);
		if (Q) return Q({
			url: y,
			method: d,
			payload: T,
			meta: M,
			metaData: M,
			headers: { ...P == null ? void 0 : P.headers }
		});
		throw Error("Not implemented custom on data provider.");
	}, {
		onSuccess: (y, { successNotification: d, config: T, meta: x, metaData: v }) => {
			n(typeof d == "function" ? d(y, {
				...T,
				...I(x, v) || {}
			}) : d);
		},
		onError: (y, { errorNotification: d, method: T, config: x, meta: v, metaData: f }) => {
			s(y);
			n(typeof d == "function" ? d(y, {
				...x,
				...I(v, f) || {}
			}) : d, {
				key: `${T}-notification`,
				message: a("notifications.error", { statusCode: y.statusCode }, `Error (status code: ${y.statusCode})`),
				description: y.message,
				type: "error"
			});
		},
		mutationKey: c().data().mutation("customMutation").get(p),
		...e,
		meta: {
			...e == null ? void 0 : e.meta,
			...k$1("useCustomMutation", p)
		}
	}), { elapsedTime: m } = fe({
		...t,
		isLoading: l.isLoading
	});
	return {
		...l,
		overtime: { elapsedTime: m }
	};
}, "useCustomMutation");
var Hs = { default: {} }, Jt = import_react.createContext(Hs), $s = o(({ children: e, dataProvider: t }) => {
	let r = Hs;
	return t && (!("default" in t) && ("getList" in t || "getOne" in t) ? r = { default: t } : r = t), import_react.createElement(Jt.Provider, { value: r }, e);
}, "DataContextProvider");
var le = o(() => {
	let e = (0, import_react.useContext)(Jt);
	return (0, import_react.useCallback)((r) => {
		if (r) {
			let s = e == null ? void 0 : e[r];
			if (!s) throw new Error(`"${r}" Data provider not found`);
			if (s && !(e != null && e.default)) throw new Error("If you have multiple data providers, you must provide default data provider property");
			return e[r];
		}
		if (e.default) return e.default;
		throw new Error("There is no \"default\" data provider. Please pass dataProviderName.");
	}, [e]);
}, "useDataProvider");
var bi = o(({ resource: e, config: t, filters: r, hasPagination: s, pagination: n, sorters: i, queryOptions: a, successNotification: u, errorNotification: c, meta: p, metaData: l, liveMode: m, onLiveEvent: y, liveParams: d, dataProviderName: T, overtimeOptions: x }) => {
	let { resources: v, resource: f, identifier: P } = q(e), M = le(), Q = z(), g = ie(), { mutate: C } = Re({ v3LegacyAuthProviderCompatible: !!(g != null && g.isLegacy) }), h = Ce(), D = ue(), { keys: A, preferLegacyKeys: E } = Z(), L = ee(P, T, v), U = I(p, l), w = I(r, t == null ? void 0 : t.filters), N = I(i, t == null ? void 0 : t.sort), b = I(s, t == null ? void 0 : t.hasPagination), F = Wt({
		pagination: n,
		configPagination: t == null ? void 0 : t.pagination,
		hasPagination: b
	}), V = F.mode === "server", G = {
		meta: U,
		metaData: U,
		filters: w,
		hasPagination: V,
		pagination: F,
		sorters: N,
		config: {
			...t,
			sort: N
		}
	}, W = (a == null ? void 0 : a.enabled) === void 0 || (a == null ? void 0 : a.enabled) === !0, K = D({
		resource: f,
		meta: U
	}), { getList: j } = M(L);
	Pt({
		resource: P,
		types: ["*"],
		params: {
			meta: K,
			metaData: K,
			pagination: F,
			hasPagination: V,
			sort: N,
			sorters: N,
			filters: w,
			subscriptionType: "useList",
			...d
		},
		channel: `resources/${f.name}`,
		enabled: W,
		liveMode: m,
		onLiveEvent: y,
		dataProviderName: L,
		meta: {
			...K,
			dataProviderName: T
		}
	});
	let re = useInfiniteQuery({
		queryKey: A().data(L).resource(P).action("infinite").params({
			...U || {},
			filters: w,
			hasPagination: V,
			...V && { pagination: F },
			...i && { sorters: i },
			...(t == null ? void 0 : t.sort) && { sort: t == null ? void 0 : t.sort }
		}).get(E),
		queryFn: (R) => {
			let S = {
				...F,
				current: R.pageParam
			}, B = {
				...K,
				queryContext: je(R)
			};
			return j({
				resource: f.name,
				pagination: S,
				hasPagination: V,
				filters: w,
				sort: N,
				sorters: N,
				meta: B,
				metaData: B
			}).then(({ data: H, total: $, ...X }) => ({
				data: H,
				total: $,
				pagination: S,
				...X
			}));
		},
		getNextPageParam: (R) => Tr(R),
		getPreviousPageParam: (R) => xr(R),
		...a,
		onSuccess: (R) => {
			var B;
			(B = a == null ? void 0 : a.onSuccess) == null || B.call(a, R);
			h(typeof u == "function" ? u(R, G, P) : u);
		},
		onError: (R) => {
			var B;
			C(R), (B = a == null ? void 0 : a.onError) == null || B.call(a, R);
			h(typeof c == "function" ? c(R, G, P) : c, {
				key: `${P}-useInfiniteList-notification`,
				message: Q("notifications.error", { statusCode: R.statusCode }, `Error (status code: ${R.statusCode})`),
				description: R.message,
				type: "error"
			});
		},
		meta: {
			...a == null ? void 0 : a.meta,
			...k$1("useInfiniteList", E, f == null ? void 0 : f.name)
		}
	}), { elapsedTime: te } = fe({
		...x,
		isLoading: re.isFetching
	});
	return {
		...re,
		overtime: { elapsedTime: te }
	};
}, "useInfiniteList");
var mt = import_react.createContext({}), _s = o(({ liveProvider: e, children: t }) => import_react.createElement(mt.Provider, { value: { liveProvider: e } }, t), "LiveContextProvider");
var ke = o(() => {
	let { resources: e } = q(), t = useQueryClient(), { keys: r, preferLegacyKeys: s } = Z();
	return (0, import_react.useCallback)(async ({ resource: i, dataProviderName: a, invalidates: u, id: c, invalidationFilters: p = {
		type: "all",
		refetchType: "active"
	}, invalidationOptions: l = { cancelRefetch: !1 } }) => {
		if (u === !1) return;
		let m = ee(i, a, e), y = r().data(m).resource(i ?? "");
		await Promise.all(u.map((d) => {
			switch (d) {
				case "all": return t.invalidateQueries(r().data(m).get(s), p, l);
				case "list": return t.invalidateQueries(y.action("list").get(s), p, l);
				case "many": return t.invalidateQueries(y.action("many").get(s), p, l);
				case "resourceAll": return t.invalidateQueries(y.get(s), p, l);
				case "detail": return t.invalidateQueries(y.action("one").id(c || "").get(s), p, l);
				default: return;
			}
		}));
	}, []);
}, "useInvalidate");
var js = o((e) => {
	let t = (0, import_react.useRef)(e);
	return isEqual(t.current, e) || (t.current = e), t.current;
}, "useMemoized");
var kr = o((e, t) => {
	return (0, import_react.useMemo)(e, js(t));
}, "useDeepMemo");
var Rt = import_react.createContext({ resources: [] }), Zs = o(({ resources: e, children: t }) => {
	let r = kr(() => hr(e ?? []), [e]);
	return import_react.createElement(Rt.Provider, { value: { resources: r } }, t);
}, "ResourceContextProvider");
var Js = import_react.createContext("new"), qs = Js.Provider, oe = o(() => import_react.useContext(Js), "useRouterType");
var en = {}, ft = (0, import_react.createContext)(en), tn = o(({ children: e, router: t }) => import_react.createElement(ft.Provider, { value: t ?? en }, e), "RouterContextProvider");
var vo = o(() => {
	let e = (0, import_react.useContext)(ft);
	return import_react.useMemo(() => (e == null ? void 0 : e.parse) ?? (() => () => ({})), [e == null ? void 0 : e.parse])();
}, "useParse");
var Te = o(() => {
	let e = vo();
	return import_react.useMemo(() => e(), [e]);
}, "useParsed");
function q(e) {
	let { resources: t } = (0, import_react.useContext)(Rt), r = oe(), s = Te(), n = {
		resourceName: e && typeof e != "string" ? e.resourceName : e,
		resourceNameOrRouteName: e && typeof e != "string" ? e.resourceNameOrRouteName : e,
		recordItemId: e && typeof e != "string" ? e.recordItemId : void 0
	}, i = o((m, y = !0) => {
		let T = Ee(m, t, r === "legacy");
		if (T) return {
			resource: T,
			identifier: T.identifier ?? T.name
		};
		if (y) {
			let x = {
				name: m,
				identifier: m
			};
			return {
				resource: x,
				identifier: x.identifier ?? x.name
			};
		}
	}, "select"), a = rn(), { useParams: u } = pe(), c = u();
	if (r === "legacy") {
		let m = n.resourceNameOrRouteName ? n.resourceNameOrRouteName : c.resource, y = m ? a(m) : void 0, d = (n == null ? void 0 : n.recordItemId) ?? c.id, T = c.action;
		return {
			resources: t,
			resource: y,
			resourceName: (n == null ? void 0 : n.resourceName) ?? (y == null ? void 0 : y.name),
			id: d,
			action: T,
			select: i,
			identifier: (y == null ? void 0 : y.identifier) ?? (y == null ? void 0 : y.name)
		};
	}
	let p, l = typeof e == "string" ? e : n == null ? void 0 : n.resourceNameOrRouteName;
	if (l) {
		let m = Ee(l, t);
		m ? p = m : p = { name: l };
	} else s != null && s.resource && (p = s.resource);
	return {
		resources: t,
		resource: p,
		resourceName: p == null ? void 0 : p.name,
		id: s.id,
		action: s.action,
		select: i,
		identifier: (p == null ? void 0 : p.identifier) ?? (p == null ? void 0 : p.name)
	};
}
o(q, "useResource");
var rn = o(() => {
	let { resources: e } = (0, import_react.useContext)(Rt);
	return (0, import_react.useCallback)((r) => {
		return Ee(r, e, !0) || {
			name: r,
			route: r
		};
	}, [e]);
}, "useResourceWithRoute");
var Pt = o(({ resource: e, params: t, channel: r, types: s, enabled: n = !0, liveMode: i, onLiveEvent: a, dataProviderName: u, meta: c }) => {
	var f;
	let { resource: p, identifier: l } = q(e), { liveProvider: m } = (0, import_react.useContext)(mt), { liveMode: y, onLiveEvent: d } = (0, import_react.useContext)(Qe), T = i ?? y, x = ke(), v = u ?? (c == null ? void 0 : c.dataProviderName) ?? ((f = p == null ? void 0 : p.meta) == null ? void 0 : f.dataProviderName);
	(0, import_react.useEffect)(() => {
		let P, M = o((Q) => {
			T === "auto" && x({
				resource: l,
				dataProviderName: v,
				invalidates: ["resourceAll"],
				invalidationFilters: {
					type: "active",
					refetchType: "active"
				},
				invalidationOptions: { cancelRefetch: !1 }
			}), a?.(Q), d?.(Q);
		}, "callback");
		return T && T !== "off" && n && (P = m == null ? void 0 : m.subscribe({
			channel: r,
			params: {
				resource: p == null ? void 0 : p.name,
				...t
			},
			types: s,
			callback: M,
			dataProviderName: v,
			meta: {
				...c,
				dataProviderName: v
			}
		})), () => {
			P && m?.unsubscribe(P);
		};
	}, [n]);
}, "useResourceSubscription");
var sn = o((e) => {
	let { liveMode: t } = (0, import_react.useContext)(Qe);
	return e ?? t;
}, "useLiveMode");
var ph = o(({ params: e, channel: t, types: r = ["*"], enabled: s = !0, onLiveEvent: n, dataProviderName: i = "default", meta: a }) => {
	let { liveProvider: u } = (0, import_react.useContext)(mt);
	(0, import_react.useEffect)(() => {
		let c;
		return s && (c = u == null ? void 0 : u.subscribe({
			channel: t,
			params: e,
			types: r,
			callback: n,
			dataProviderName: i,
			meta: {
				...a,
				dataProviderName: i
			}
		})), () => {
			c && u?.unsubscribe(c);
		};
	}, [s]);
}, "useSubscription");
var Ye = o(() => {
	let { liveProvider: e } = (0, import_react.useContext)(mt);
	return e == null ? void 0 : e.publish;
}, "usePublish");
var Uo = (0, import_react.createContext)({
	notifications: [],
	notificationDispatch: () => !1
}), Hi = [], $i = o((e, t) => {
	switch (t.type) {
		case "ADD": return [...e.filter((s) => !(isEqual(s.id, t.payload.id) && s.resource === t.payload.resource)), {
			...t.payload,
			isRunning: !0
		}];
		case "REMOVE": return e.filter((r) => !(isEqual(r.id, t.payload.id) && r.resource === t.payload.resource));
		case "DECREASE_NOTIFICATION_SECOND": return e.map((r) => isEqual(r.id, t.payload.id) && r.resource === t.payload.resource ? {
			...r,
			seconds: t.payload.seconds - 1e3
		} : r);
		default: return e;
	}
}, "undoableQueueReducer"), an = o(({ children: e }) => {
	let [t, r] = (0, import_react.useReducer)($i, Hi), s = {
		notifications: t,
		notificationDispatch: r
	};
	return import_react.createElement(Uo.Provider, { value: s }, e, typeof window < "u" ? t.map((n) => import_react.createElement(un, {
		key: `${n.id}-${n.resource}-queue`,
		notification: n
	})) : null);
}, "UndoableQueueContextProvider");
var ut = o(() => {
	let { notifications: e, notificationDispatch: t } = (0, import_react.useContext)(Uo);
	return {
		notifications: e,
		notificationDispatch: t
	};
}, "useCancelNotification");
var qt = (0, import_react.createContext)({}), cn = o(({ open: e, close: t, children: r }) => import_react.createElement(qt.Provider, { value: {
	open: e,
	close: t
} }, r), "NotificationContextProvider");
var He = o(() => {
	let { open: e, close: t } = (0, import_react.useContext)(qt);
	return {
		open: e,
		close: t
	};
}, "useNotification");
var Ce = o(() => {
	let { open: e } = He();
	return (0, import_react.useCallback)((r, s) => {
		r !== !1 && (r ? e?.(r) : s && e?.(s));
	}, []);
}, "useHandleNotification");
var Xe = import_react.createContext({}), dn = o(({ children: e, i18nProvider: t }) => import_react.createElement(Xe.Provider, { value: { i18nProvider: t } }, e), "I18nContextProvider");
var Eo = o(() => {
	let { i18nProvider: e } = (0, import_react.useContext)(Xe);
	return (0, import_react.useCallback)((t) => e == null ? void 0 : e.changeLocale(t), []);
}, "useSetLocale");
var z = o(() => {
	let { i18nProvider: e } = (0, import_react.useContext)(Xe);
	return (0, import_react.useMemo)(() => {
		function r(s, n, i) {
			return (e == null ? void 0 : e.translate(s, n, i)) ?? i ?? (typeof n == "string" && typeof i > "u" ? n : s);
		}
		return o(r, "translate"), r;
	}, [e]);
}, "useTranslate");
var Lo = o(() => {
	let { i18nProvider: e } = (0, import_react.useContext)(Xe);
	return (0, import_react.useCallback)(() => e == null ? void 0 : e.getLocale(), []);
}, "useGetLocale");
var tP = o(() => {
	return {
		translate: z(),
		changeLocale: Eo(),
		getLocale: Lo()
	};
}, "useTranslation");
var fP = o(({ resourceName: e, resource: t, sorter: r, sorters: s, filters: n, maxItemCount: i, pageSize: a = 20, mapData: u = o((x) => x, "mapData"), exportOptions: c, unparseConfig: p, meta: l, metaData: m, dataProviderName: y, onError: d, download: T } = {}) => {
	let [x, v] = (0, import_react.useState)(!1), f = le(), P = ue(), { resource: M, resources: Q, identifier: g } = q(I(t, e)), h = `${ht()(g, "plural")}-${(/* @__PURE__ */ new Date()).toLocaleString()}`, { getList: D } = f(ee(g, y, Q)), A = P({
		resource: M,
		meta: I(l, m)
	});
	return {
		isLoading: x,
		triggerExport: o(async () => {
			v(!0);
			let L = [], U = 1, w = !0;
			for (; w;) try {
				let { data: V, total: G } = await D({
					resource: (M == null ? void 0 : M.name) ?? "",
					filters: n,
					sort: I(s, r),
					sorters: I(s, r),
					pagination: {
						current: U,
						pageSize: a,
						mode: "server"
					},
					meta: A,
					metaData: A
				});
				U++, L.push(...V), i && L.length >= i && (L = L.slice(0, i), w = !1), G === L.length && (w = !1);
			} catch (V) {
				v(!1), w = !1, d?.(V);
				return;
			}
			let N = typeof p < "u" && p !== null;
			(0, import_warn_once.default)(N && typeof c < "u" && c !== null, `[useExport]: resource: "${g}" 

Both \`unparseConfig\` and \`exportOptions\` are set, \`unparseConfig\` will take precedence`);
			let b = {
				filename: h,
				useKeysAsHeaders: !0,
				useBom: !0,
				title: "My Generated Report",
				quoteStrings: "\"",
				...c
			};
			(0, import_warn_once.default)((c == null ? void 0 : c.decimalSeparator) !== void 0, `[useExport]: resource: "${g}" 

Use of \`decimalSeparator\` no longer supported, please use \`mapData\` instead.

See https://refine.dev/docs/api-reference/core/hooks/import-export/useExport/`), N ? p = {
				quotes: !0,
				...p
			} : p = {
				columns: b.useKeysAsHeaders ? void 0 : b.headers,
				delimiter: b.fieldSeparator,
				header: b.showLabels || b.useKeysAsHeaders,
				quoteChar: b.quoteStrings,
				quotes: !0
			};
			let F = import_papaparse_min.default.unparse(L.map(u), p);
			if (b.showTitle && (F = `${b.title}\r

${F}`), typeof window < "u" && F.length > 0 && (T ?? !0)) {
				let V = b.useTextFile ? ".txt" : ".csv", G = `text/${b.useTextFile ? "plain" : "csv"};charset=utf8;`;
				ro(`${(b.filename ?? "download").replace(/ /g, "_")}${V}`, `${b != null && b.useBom ? "﻿" : ""}${F}`, G);
			}
			return v(!1), F;
		}, "triggerExport")
	};
}, "useExport");
var RP = o((e = {}) => {
	var K, j, re;
	let t = ue(), r = ke(), { redirect: s } = kt(), { mutationMode: n } = _e(), { setWarnWhen: i } = vt(), a = fn(), u = I(e.meta, e.metaData), c = e.mutationMode ?? n, { id: p, setId: l, resource: m, identifier: y, formAction: d } = qe({
		resource: e.resource,
		id: e.id,
		action: e.action
	}), [T, x] = import_react.useState(!1), v = d === "edit", f = d === "clone", P = d === "create", M = t({
		resource: m,
		meta: u
	}), Q = (v || f) && !!e.resource, g = typeof e.id < "u", C = ((K = e.queryOptions) == null ? void 0 : K.enabled) === !1;
	(0, import_warn_once.default)(Q && !g && !C, pu(d, y, p));
	let h = qr({
		redirectFromProps: e.redirect,
		action: d,
		redirectOptions: s
	}), D = o((te = v ? "list" : "edit", R = p, S = {}) => {
		a({
			redirect: te,
			resource: m,
			id: R,
			meta: {
				...u,
				...S
			}
		});
	}, "redirect"), A = zt({
		resource: y,
		id: p,
		queryOptions: {
			enabled: !P && p !== void 0,
			...e.queryOptions
		},
		liveMode: e.liveMode,
		onLiveEvent: e.onLiveEvent,
		liveParams: e.liveParams,
		meta: {
			...M,
			...e.queryMeta
		},
		dataProviderName: e.dataProviderName,
		overtimeOptions: { enabled: !1 }
	}), E = Xt({
		mutationOptions: e.createMutationOptions,
		overtimeOptions: { enabled: !1 }
	}), L = To({
		mutationOptions: e.updateMutationOptions,
		overtimeOptions: { enabled: !1 }
	}), U = v ? L : E, N = U.isLoading || A.isFetching, { elapsedTime: b } = fe({
		...e.overtimeOptions,
		isLoading: N
	});
	import_react.useEffect(() => () => {
		var te;
		(te = e.autoSave) != null && te.invalidateOnUnmount && T && y && typeof p < "u" && r({
			id: p,
			invalidates: e.invalidates || [
				"list",
				"many",
				"detail"
			],
			dataProviderName: e.dataProviderName,
			resource: y
		});
	}, [(j = e.autoSave) == null ? void 0 : j.invalidateOnUnmount, T]);
	let F = o(async (te, { isAutosave: R = !1 } = {}) => {
		let S = c === "pessimistic";
		i(!1);
		let B = o(($) => D(h, $), "onSuccessRedirect");
		return new Promise(($, X) => {
			if (!m) return X(au);
			if (f && !p) return X(iu);
			if (!te) return X(uu);
			if (R && !v) return X(cu);
			!S && !R && (br(() => B()), $());
			let ne = {
				values: te,
				resource: y ?? m.name,
				meta: {
					...M,
					...e.mutationMeta
				},
				metaData: {
					...M,
					...e.mutationMeta
				},
				dataProviderName: e.dataProviderName,
				invalidates: R ? [] : e.invalidates,
				successNotification: R ? !1 : e.successNotification,
				errorNotification: R ? !1 : e.errorNotification,
				...v ? {
					id: p ?? "",
					mutationMode: c,
					undoableTimeout: e.undoableTimeout,
					optimisticUpdateMap: e.optimisticUpdateMap
				} : {}
			}, { mutateAsync: Y } = v ? L : E;
			Y(ne, {
				onSuccess: e.onMutationSuccess ? (O, _, ae) => {
					var J;
					(J = e.onMutationSuccess) == null || J.call(e, O, te, ae, R);
				} : void 0,
				onError: e.onMutationError ? (O, _, ae) => {
					var J;
					(J = e.onMutationError) == null || J.call(e, O, te, ae, R);
				} : void 0
			}).then((O) => {
				S && !R && br(() => {
					var _;
					return B((_ = O == null ? void 0 : O.data) == null ? void 0 : _.id);
				}), R && x(!0), $(O);
			}).catch(X);
		});
	}, "onFinish"), V = oo((te) => F(te, { isAutosave: !0 }), ((re = e.autoSave) == null ? void 0 : re.debounce) || 1e3, "Cancelled by debounce"), G = { elapsedTime: b };
	return {
		onFinish: F,
		onFinishAutoSave: V,
		formLoading: N,
		mutationResult: U,
		mutation: U,
		queryResult: A,
		query: A,
		autoSaveProps: {
			status: L.status,
			data: L.data,
			error: L.error
		},
		id: p,
		setId: l,
		redirect: D,
		overtime: G
	};
}, "useForm"), au = /* @__PURE__ */ new Error("[useForm]: `resource` is not defined or not matched but is required"), iu = /* @__PURE__ */ new Error("[useForm]: `id` is not defined but is required in edit and clone actions"), uu = /* @__PURE__ */ new Error("[useForm]: `values` is not provided but is required"), cu = /* @__PURE__ */ new Error("[useForm]: `autoSave` is only allowed in edit action"), pu = o((e, t, r) => `[useForm]: action: "${e}", resource: "${t}", id: ${r}

If you don't use the \`setId\` method to set the \`id\`, you should pass the \`id\` prop to \`useForm\`. Otherwise, \`useForm\` will not be able to infer the \`id\` from the current URL with custom resource provided.

See https://refine.dev/docs/data/hooks/use-form/#id-`, "idWarningMessage");
var fn = o(() => {
	let { show: e, edit: t, list: r, create: s } = he();
	return (0, import_react.useCallback)(({ redirect: i, resource: a, id: u, meta: c = {} }) => {
		if (i && a) return a.show && i === "show" && u ? e(a, u, void 0, c) : a.edit && i === "edit" && u ? t(a, u, void 0, c) : a.create && i === "create" ? s(a, void 0, c) : r(a, "push", c);
	}, []);
}, "useRedirectionAfterSubmission");
var Mo = o(() => {
	let e = (0, import_react.useContext)(ft);
	return import_react.useMemo(() => (e == null ? void 0 : e.back) ?? (() => () => {}), [e == null ? void 0 : e.back])();
}, "useBack");
var Ut = o(() => {
	let e = oe(), { resource: t, resources: r } = q(), s = Te();
	return import_react.useCallback(({ resource: i, action: a, meta: u }) => {
		var y;
		let c = i || t;
		if (!c) return;
		let l = (y = Se(c, r, e === "legacy").find((d) => d.action === a)) == null ? void 0 : y.route;
		return l ? We(l, c == null ? void 0 : c.meta, s, u) : void 0;
	}, [
		r,
		t,
		s
	]);
}, "useGetToPath");
var Pe = o(() => {
	let e = (0, import_react.useContext)(ft), { select: t } = q(), r = Ut(), n = import_react.useMemo(() => (e == null ? void 0 : e.go) ?? (() => () => {}), [e == null ? void 0 : e.go])();
	return (0, import_react.useCallback)((a) => {
		if (typeof a.to != "object") return n({
			...a,
			to: a.to
		});
		let { resource: u } = t(a.to.resource);
		xu(a.to, u);
		let c = r({
			resource: u,
			action: a.to.action,
			meta: {
				id: a.to.id,
				...a.to.meta
			}
		});
		return n({
			...a,
			to: c
		});
	}, [t, n]);
}, "useGo"), xu = o((e, t) => {
	if (!(e != null && e.action) || !(e != null && e.resource)) throw new Error("[useGo]: \"action\" or \"resource\" is required.");
	if ([
		"edit",
		"show",
		"clone"
	].includes(e == null ? void 0 : e.action) && !e.id) throw new Error(`[useGo]: [action: ${e.action}] requires an "id" for resource [resource: ${e.resource}]`);
	if (!t[e.action]) throw new Error(`[useGo]: [action: ${e.action}] is not defined for [resource: ${e.resource}]`);
}, "handleResourceErrors");
var he = o(() => {
	let { resources: e } = q(), t = oe(), { useHistory: r } = pe(), s = r(), n = Te(), i = Pe(), a = Mo(), u = o((g, C = "push") => {
		t === "legacy" ? s[C](g) : i({
			to: g,
			type: C
		});
	}, "handleUrl"), c = o((g, C = {}) => {
		var A;
		if (t === "legacy") {
			let E = typeof g == "string" ? Ee(g, e, !0) ?? {
				name: g,
				route: g
			} : g, L = Se(E, e, !0).find((U) => U.action === "create");
			return L ? We(L.route, E == null ? void 0 : E.meta, n, C) : "";
		}
		let h = typeof g == "string" ? Ee(g, e) ?? { name: g } : g, D = (A = Se(h, e).find((E) => E.action === "create")) == null ? void 0 : A.route;
		return D ? i({
			to: We(D, h == null ? void 0 : h.meta, n, C),
			type: "path",
			query: C.query
		}) : "";
	}, "createUrl"), p = o((g, C, h = {}) => {
		var L;
		let D = encodeURIComponent(C);
		if (t === "legacy") {
			let U = typeof g == "string" ? Ee(g, e, !0) ?? {
				name: g,
				route: g
			} : g, w = Se(U, e, !0).find((N) => N.action === "edit");
			return w ? We(w.route, U == null ? void 0 : U.meta, n, {
				...h,
				id: D
			}) : "";
		}
		let A = typeof g == "string" ? Ee(g, e) ?? { name: g } : g, E = (L = Se(A, e).find((U) => U.action === "edit")) == null ? void 0 : L.route;
		return E ? i({
			to: We(E, A == null ? void 0 : A.meta, n, {
				...h,
				id: D
			}),
			type: "path",
			query: h.query
		}) : "";
	}, "editUrl"), l = o((g, C, h = {}) => {
		var L;
		let D = encodeURIComponent(C);
		if (t === "legacy") {
			let U = typeof g == "string" ? Ee(g, e, !0) ?? {
				name: g,
				route: g
			} : g, w = Se(U, e, !0).find((N) => N.action === "clone");
			return w ? We(w.route, U == null ? void 0 : U.meta, n, {
				...h,
				id: D
			}) : "";
		}
		let A = typeof g == "string" ? Ee(g, e) ?? { name: g } : g, E = (L = Se(A, e).find((U) => U.action === "clone")) == null ? void 0 : L.route;
		return E ? i({
			to: We(E, A == null ? void 0 : A.meta, n, {
				...h,
				id: D
			}),
			type: "path",
			query: h.query
		}) : "";
	}, "cloneUrl"), m = o((g, C, h = {}) => {
		var L;
		let D = encodeURIComponent(C);
		if (t === "legacy") {
			let U = typeof g == "string" ? Ee(g, e, !0) ?? {
				name: g,
				route: g
			} : g, w = Se(U, e, !0).find((N) => N.action === "show");
			return w ? We(w.route, U == null ? void 0 : U.meta, n, {
				...h,
				id: D
			}) : "";
		}
		let A = typeof g == "string" ? Ee(g, e) ?? { name: g } : g, E = (L = Se(A, e).find((U) => U.action === "show")) == null ? void 0 : L.route;
		return E ? i({
			to: We(E, A == null ? void 0 : A.meta, n, {
				...h,
				id: D
			}),
			type: "path",
			query: h.query
		}) : "";
	}, "showUrl"), y = o((g, C = {}) => {
		var A;
		if (t === "legacy") {
			let E = typeof g == "string" ? Ee(g, e, !0) ?? {
				name: g,
				route: g
			} : g, L = Se(E, e, !0).find((U) => U.action === "list");
			return L ? We(L.route, E == null ? void 0 : E.meta, n, C) : "";
		}
		let h = typeof g == "string" ? Ee(g, e) ?? { name: g } : g, D = (A = Se(h, e).find((E) => E.action === "list")) == null ? void 0 : A.route;
		return D ? i({
			to: We(D, h == null ? void 0 : h.meta, n, C),
			type: "path",
			query: C.query
		}) : "";
	}, "listUrl");
	return {
		create: o((g, C = "push", h = {}) => {
			u(c(g, h), C);
		}, "create"),
		createUrl: c,
		edit: o((g, C, h = "push", D = {}) => {
			u(p(g, C, D), h);
		}, "edit"),
		editUrl: p,
		clone: o((g, C, h = "push", D = {}) => {
			u(l(g, C, D), h);
		}, "clone"),
		cloneUrl: l,
		show: o((g, C, h = "push", D = {}) => {
			u(m(g, C, D), h);
		}, "show"),
		showUrl: m,
		list: o((g, C = "push", h = {}) => {
			u(y(g, h), C);
		}, "list"),
		listUrl: y,
		push: o((g, ...C) => {
			t === "legacy" ? s.push(g, ...C) : i({
				to: g,
				type: "push"
			});
		}, "push"),
		replace: o((g, ...C) => {
			t === "legacy" ? s.replace(g, ...C) : i({
				to: g,
				type: "replace"
			});
		}, "replace"),
		goBack: o(() => {
			t === "legacy" ? s.goBack() : a();
		}, "goBack")
	};
}, "useNavigation");
var nR = o(({ resource: e, id: t, meta: r, metaData: s, queryOptions: n, overtimeOptions: i, ...a } = {}) => {
	let { resource: u, identifier: c, id: p, setId: l } = qe({
		id: t,
		resource: e
	}), y = ue()({
		resource: u,
		meta: I(r, s)
	});
	(0, import_warn_once.default)(!!e && !p, Pu(c, p));
	let d = zt({
		resource: c,
		id: p ?? "",
		queryOptions: {
			enabled: p !== void 0,
			...n
		},
		meta: y,
		metaData: y,
		overtimeOptions: i,
		...a
	});
	return {
		queryResult: d,
		query: d,
		showId: p,
		setShowId: l,
		overtime: d.overtime
	};
}, "useShow"), Pu = o((e, t) => `[useShow]: resource: "${e}", id: ${t} 

If you don't use the \`setShowId\` method to set the \`showId\`, you should pass the \`id\` prop to \`useShow\`. Otherwise, \`useShow\` will not be able to infer the \`id\` from the current URL. 

See https://refine.dev/docs/data/hooks/use-show/#resource`, "idWarningMessage");
var mR = o(({ resourceName: e, resource: t, mapData: r = o((l) => l, "mapData"), paparseOptions: s, batchSize: n = Number.MAX_SAFE_INTEGER, onFinish: i, meta: a, metaData: u, onProgress: c, dataProviderName: p } = {}) => {
	let [l, m] = (0, import_react.useState)(0), [y, d] = (0, import_react.useState)(0), [T, x] = (0, import_react.useState)(!1), { resource: v, identifier: f } = q(t ?? e), P = ue(), M = bo(), Q = Xt(), g = P({
		resource: v,
		meta: I(a, u)
	}), C;
	n === 1 ? C = Q : C = M;
	let h = o(() => {
		d(0), m(0), x(!1);
	}, "handleCleanup"), D = o((E) => {
		let L = {
			succeeded: E.filter((U) => U.type === "success"),
			errored: E.filter((U) => U.type === "error")
		};
		i?.(L), x(!1);
	}, "handleFinish");
	(0, import_react.useEffect)(() => {
		c?.({
			totalAmount: y,
			processedAmount: l
		});
	}, [y, l]);
	let A = o(({ file: E }) => (h(), new Promise((L) => {
		x(!0), import_papaparse_min.default.parse(E, {
			complete: async ({ data: U }) => {
				let w = sr(U, r);
				if (d(w.length), n === 1) L(await gr(w.map((F) => o(async () => ({
					response: await Q.mutateAsync({
						resource: f ?? "",
						values: F,
						successNotification: !1,
						errorNotification: !1,
						dataProviderName: p,
						meta: g,
						metaData: g
					}),
					value: F
				}), "fn")), ({ response: F, value: V }) => (m((G) => G + 1), {
					response: [F.data],
					type: "success",
					request: [V]
				}), (F, V) => ({
					response: [F],
					type: "error",
					request: [w[V]]
				})));
				else {
					let N = chunk(w, n);
					L(await gr(N.map((V) => o(async () => ({
						response: await M.mutateAsync({
							resource: f ?? "",
							values: V,
							successNotification: !1,
							errorNotification: !1,
							dataProviderName: p,
							meta: g,
							metaData: g
						}),
						value: V,
						currentBatchLength: V.length
					}), "fn")), ({ response: V, currentBatchLength: G, value: W }) => (m((K) => K + G), {
						response: V.data,
						type: "success",
						request: W
					}), (V, G) => ({
						response: [V],
						type: "error",
						request: N[G]
					})));
				}
			},
			...s
		});
	}).then((L) => (D(L), L))), "handleChange");
	return {
		inputProps: {
			type: "file",
			accept: ".csv",
			onChange: (E) => {
				E.target.files && E.target.files.length > 0 && A({ file: E.target.files[0] });
			}
		},
		mutationResult: C,
		isLoading: T,
		handleChange: A
	};
}, "useImport");
var TR = o(({ defaultVisible: e = !1 } = {}) => {
	let [t, r] = (0, import_react.useState)(e);
	return {
		visible: t,
		show: (0, import_react.useCallback)(() => r(!0), [t]),
		close: (0, import_react.useCallback)(() => r(!1), [t])
	};
}, "useModal");
var Du = o(({ resource: e, action: t, meta: r, legacy: s }) => Ut()({
	resource: e,
	action: t,
	meta: r,
	legacy: s
}), "useToPath");
var Io = (0, import_react.forwardRef)(o((e, t) => {
	let r = (0, import_react.useContext)(ft), s = r == null ? void 0 : r.Link, n = Pe(), i = "";
	return "go" in e && (r != null && r.go || (0, import_warn_once.default)(!0, "[Link]: `routerProvider` is not found. To use `go`, Please make sure that you have provided the `routerProvider` for `<Refine />` https://refine.dev/docs/routing/router-provider/ \n"), i = n({
		...e.go,
		type: "path"
	})), "to" in e && (i = e.to), s ? import_react.createElement(s, {
		ref: t,
		...e,
		to: i,
		go: void 0
	}) : import_react.createElement("a", {
		ref: t,
		href: i,
		...e,
		to: void 0,
		go: void 0
	});
}, "LinkComponent"));
var yt = o(() => Io, "useLink");
var gt = {
	useHistory: () => !1,
	useLocation: () => !1,
	useParams: () => ({}),
	Prompt: () => null,
	Link: () => null
}, er = import_react.createContext(gt), xn = o(({ children: e, useHistory: t, useLocation: r, useParams: s, Prompt: n, Link: i, routes: a }) => import_react.createElement(er.Provider, { value: {
	useHistory: t ?? gt.useHistory,
	useLocation: r ?? gt.useLocation,
	useParams: s ?? gt.useParams,
	Prompt: n ?? gt.Prompt,
	Link: i ?? gt.Link,
	routes: a ?? gt.routes
} }, e), "LegacyRouterContextProvider");
var pe = o(() => {
	let { useHistory: t, useLocation: r, useParams: s, Prompt: n, Link: i, routes: a } = (0, import_react.useContext)(er) ?? gt;
	return {
		useHistory: t,
		useLocation: r,
		useParams: s,
		Prompt: n,
		Link: i,
		routes: a
	};
}, "useRouterContext");
var ct = import_react.createContext({ options: { buttons: {
	enableAccessControl: !0,
	hideIfUnauthorized: !1
} } }), Pn = o(({ can: e, children: t, options: r }) => import_react.createElement(ct.Provider, { value: {
	can: e,
	options: r ? {
		...r,
		buttons: {
			enableAccessControl: !0,
			hideIfUnauthorized: !1,
			...r.buttons
		}
	} : {
		buttons: {
			enableAccessControl: !0,
			hideIfUnauthorized: !1
		},
		queryOptions: void 0
	}
} }, t), "AccessControlContextProvider");
var At = o((e) => {
	if (!e) return;
	let { icon: t, list: r, edit: s, create: n, show: i, clone: a, children: u, meta: c, options: p, ...l } = e, { icon: m, ...y } = c ?? {}, { icon: d, ...T } = p ?? {};
	return {
		...l,
		...c ? { meta: y } : {},
		...p ? { options: T } : {}
	};
}, "sanitizeResource");
var Ar = o(({ action: e, resource: t, params: r, queryOptions: s }) => {
	let { can: n, options: i } = (0, import_react.useContext)(ct), { keys: a, preferLegacyKeys: u } = Z(), { queryOptions: c } = i || {}, p = {
		...c,
		...s
	}, { resource: l, ...m } = r ?? {}, y = At(l), d = useQuery({
		queryKey: a().access().resource(t).action(e).params({
			params: {
				...m,
				resource: y
			},
			enabled: p == null ? void 0 : p.enabled
		}).get(u),
		queryFn: () => (n == null ? void 0 : n({
			action: e,
			resource: t,
			params: {
				...m,
				resource: y
			}
		})) ?? Promise.resolve({ can: !0 }),
		enabled: typeof n < "u",
		...p,
		meta: {
			...p == null ? void 0 : p.meta,
			...k$1("useCan", u, t, ["useButtonCanAccess", "useNavigationButton"])
		},
		retry: !1
	});
	return typeof n > "u" ? { data: { can: !0 } } : d;
}, "useCan");
var cC = o(() => {
	let { can: e } = import_react.useContext(ct);
	return { can: import_react.useMemo(() => e ? o(async ({ params: s, ...n }) => {
		let i = s != null && s.resource ? At(s.resource) : void 0;
		return e({
			...n,
			...s ? { params: {
				...s,
				resource: i
			} } : {}
		});
	}, "canWithSanitizedResource") : void 0, [e]) };
}, "useCanWithoutCache");
var PC = o((e) => {
	let [t, r] = (0, import_react.useState)([]), [s, n] = (0, import_react.useState)([]), [i, a] = (0, import_react.useState)([]), { resource: u, sort: c, sorters: p, filters: l = [], optionLabel: m = "title", optionValue: y = "id", searchField: d = typeof m == "string" ? m : "title", debounce: T = 300, successNotification: x, errorNotification: v, defaultValueQueryOptions: f, queryOptions: P, fetchSize: M, pagination: Q, hasPagination: g = !1, liveMode: C, defaultValue: h = [], selectedOptionsOrder: D = "in-place", onLiveEvent: A, onSearch: E, liveParams: L, meta: U, metaData: w, dataProviderName: N, overtimeOptions: b } = e, F = (0, import_react.useCallback)((O) => typeof m == "string" ? get(O, m) : m(O), [m]), V = (0, import_react.useCallback)((O) => typeof y == "string" ? get(O, y) : y(O), [y]), { resource: G, identifier: W } = q(u), j = ue()({
		resource: G,
		meta: I(U, w)
	}), re = Array.isArray(h) ? h : [h], te = (0, import_react.useCallback)((O) => {
		a(O.data.map((_) => ({
			label: F(_),
			value: V(_)
		})));
	}, [m, y]), R = f ?? P, S = go({
		resource: W,
		ids: re,
		queryOptions: {
			...R,
			enabled: re.length > 0 && ((R == null ? void 0 : R.enabled) ?? !0),
			onSuccess: (O) => {
				var _;
				te(O), (_ = R == null ? void 0 : R.onSuccess) == null || _.call(R, O);
			}
		},
		overtimeOptions: { enabled: !1 },
		meta: j,
		metaData: j,
		liveMode: "off",
		dataProviderName: N
	}), B = (0, import_react.useCallback)((O) => {
		n(O.data.map((_) => ({
			label: F(_),
			value: V(_)
		})));
	}, [m, y]), H = $t({
		resource: W,
		sorters: I(p, c),
		filters: l.concat(t),
		pagination: {
			current: Q == null ? void 0 : Q.current,
			pageSize: (Q == null ? void 0 : Q.pageSize) ?? M,
			mode: Q == null ? void 0 : Q.mode
		},
		hasPagination: g,
		queryOptions: {
			...P,
			onSuccess: (O) => {
				var _;
				B(O), (_ = P == null ? void 0 : P.onSuccess) == null || _.call(P, O);
			}
		},
		overtimeOptions: { enabled: !1 },
		successNotification: x,
		errorNotification: v,
		meta: j,
		metaData: j,
		liveMode: C,
		liveParams: L,
		onLiveEvent: A,
		dataProviderName: N
	}), { elapsedTime: $ } = fe({
		...b,
		isLoading: H.isFetching || S.isFetching
	}), X = (0, import_react.useMemo)(() => uniqBy(D === "in-place" ? [...s, ...i] : [...i, ...s], "value"), [s, i]), ne = (0, import_react.useRef)(E), Y = (0, import_react.useMemo)(() => debounce((O) => {
		if (ne.current) {
			r(ne.current(O));
			return;
		}
		if (!O) {
			r([]);
			return;
		}
		r([{
			field: d,
			operator: "contains",
			value: O
		}]);
	}, T), [d, T]);
	return (0, import_react.useEffect)(() => {
		ne.current = E;
	}, [E]), {
		queryResult: H,
		defaultValueQueryResult: S,
		query: H,
		defaultValueQuery: S,
		options: X,
		onSearch: Y,
		overtime: { elapsedTime: $ }
	};
}, "useSelect");
var Un = [], En = [];
function IC({ initialCurrent: e, initialPageSize: t, hasPagination: r = !0, pagination: s, initialSorter: n, permanentSorter: i = En, defaultSetFilterBehavior: a, initialFilter: u, permanentFilter: c = Un, filters: p, sorters: l, syncWithLocation: m, resource: y, successNotification: d, errorNotification: T, queryOptions: x, liveMode: v, onLiveEvent: f, liveParams: P, meta: M, metaData: Q, dataProviderName: g, overtimeOptions: C } = {}) {
	var Wo, Ho, $o, zo, _o;
	let { syncWithLocation: h } = to(), D = m ?? h, A = sn(v), E = oe(), { useLocation: L } = pe(), { search: U, pathname: w } = L(), N = ue(), b = Te(), F = ((p == null ? void 0 : p.mode) || "server") === "server", V = ((l == null ? void 0 : l.mode) || "server") === "server", G = r === !1 ? "off" : "server", W = ((s == null ? void 0 : s.mode) ?? G) !== "off", K = I(s == null ? void 0 : s.current, e), j = I(s == null ? void 0 : s.pageSize, t), re = I(M, Q), { parsedCurrent: te, parsedPageSize: R, parsedSorter: S, parsedFilters: B } = vr(U ?? "?"), H = I(p == null ? void 0 : p.initial, u), $ = I(p == null ? void 0 : p.permanent, c) ?? Un, X = I(l == null ? void 0 : l.initial, n), ne = I(l == null ? void 0 : l.permanent, i) ?? En, Y = I(p == null ? void 0 : p.defaultBehavior, a) ?? "merge", O, _, ae, J;
	D ? (O = ((Wo = b == null ? void 0 : b.params) == null ? void 0 : Wo.current) || te || K || 1, _ = ((Ho = b == null ? void 0 : b.params) == null ? void 0 : Ho.pageSize) || R || j || 10, ae = (($o = b == null ? void 0 : b.params) == null ? void 0 : $o.sorters) || (S.length ? S : X), J = ((zo = b == null ? void 0 : b.params) == null ? void 0 : zo.filters) || (B.length ? B : H)) : (O = K || 1, _ = j || 10, ae = X, J = H);
	let { replace: we } = he(), ye = Pe(), { resource: Ve, identifier: Ne } = q(y), se = N({
		resource: Ve,
		meta: re
	});
	import_react.useEffect(() => {
		(0, import_warn_once.default)(typeof Ne > "u", "useTable: `resource` is not defined.");
	}, [Ne]);
	let [me, ce] = (0, import_react.useState)(Lr(ne, ae ?? [])), [ve, rt] = (0, import_react.useState)(Er($, J ?? [])), [Ke, Ct] = (0, import_react.useState)(O), [Ge, Tt] = (0, import_react.useState)(_), xt = o(() => {
		if (E === "new") {
			let { sorters: jo, filters: Nc, pageSize: Bc, current: Kc, ...sa } = (b == null ? void 0 : b.params) ?? {};
			return sa;
		}
		let { sorter: Ie, filters: ot, pageSize: zr, current: _r, ...jr } = import_lib.default.parse(U, { ignoreQueryPrefix: !0 });
		return jr;
	}, "getCurrentQueryParams"), bt = o(({ pagination: { current: Ie, pageSize: ot }, sorter: zr, filters: _r }) => {
		if (E === "new") return ye({
			type: "path",
			options: {
				keepHash: !0,
				keepQuery: !0
			},
			query: {
				...W ? {
					current: Ie,
					pageSize: ot
				} : {},
				sorters: zr,
				filters: _r,
				...xt()
			}
		}) ?? "";
		let jr = import_lib.default.parse(U == null ? void 0 : U.substring(1)), jo = Dr({
			pagination: {
				pageSize: ot,
				current: Ie
			},
			sorters: me ?? zr,
			filters: _r,
			...jr
		});
		return `${w ?? ""}?${jo ?? ""}`;
	}, "createLinkForSyncWithLocation");
	(0, import_react.useEffect)(() => {
		U === "" && (Ct(O), Tt(_), ce(Lr(ne, ae ?? [])), rt(Er($, J ?? [])));
	}, [U]), (0, import_react.useEffect)(() => {
		if (D) {
			let Ie = xt();
			if (E === "new") ye({
				type: "replace",
				options: { keepQuery: !0 },
				query: {
					...W ? {
						pageSize: Ge,
						current: Ke
					} : {},
					sorters: differenceWith(me, ne, isEqual),
					filters: differenceWith(ve, $, isEqual)
				}
			});
			else {
				let ot = Dr({
					...W ? { pagination: {
						pageSize: Ge,
						current: Ke
					} } : {},
					sorters: differenceWith(me, ne, isEqual),
					filters: differenceWith(ve, $, isEqual),
					...Ie
				});
				return we == null ? void 0 : we(`${w}?${ot}`, void 0, { shallow: !0 });
			}
		}
	}, [
		D,
		Ke,
		Ge,
		me,
		ve
	]);
	let or = $t({
		resource: Ne,
		hasPagination: r,
		pagination: {
			current: Ke,
			pageSize: Ge,
			mode: s == null ? void 0 : s.mode
		},
		filters: F ? St($, ve) : void 0,
		sorters: V ? Ur(ne, me) : void 0,
		queryOptions: x,
		overtimeOptions: C,
		successNotification: d,
		errorNotification: T,
		meta: se,
		metaData: se,
		liveMode: A,
		liveParams: P,
		onLiveEvent: f,
		dataProviderName: g
	}), Bo = (0, import_react.useCallback)((Ie) => {
		rt((ot) => St($, Ie, ot));
	}, [$]), Ko = (0, import_react.useCallback)((Ie) => {
		rt(St($, Ie));
	}, [$]), Go = (0, import_react.useCallback)((Ie) => {
		rt((ot) => St($, Ie(ot)));
	}, [$]), oa = (0, import_react.useCallback)((Ie, ot = Y) => {
		typeof Ie == "function" ? Go(Ie) : ot === "replace" ? Ko(Ie) : Bo(Ie);
	}, [
		Go,
		Ko,
		Bo
	]), Oo = (0, import_react.useCallback)((Ie) => {
		ce(() => Ur(ne, Ie));
	}, [ne]);
	return {
		tableQueryResult: or,
		tableQuery: or,
		sorters: me,
		setSorters: Oo,
		sorter: me,
		setSorter: Oo,
		filters: ve,
		setFilters: oa,
		current: Ke,
		setCurrent: Ct,
		pageSize: Ge,
		setPageSize: Tt,
		pageCount: Ge ? Math.ceil((((_o = or.data) == null ? void 0 : _o.total) ?? 0) / Ge) : 1,
		createLinkForSyncWithLocation: bt,
		overtime: or.overtime
	};
}
o(IC, "useTable");
var Et = import_react.createContext({}), Mn = o(({ create: e, get: t, update: r, children: s }) => import_react.createElement(Et.Provider, { value: {
	create: e,
	get: t,
	update: r
} }, s), "AuditLogContextProvider");
var Je = o(({ logMutationOptions: e, renameMutationOptions: t } = {}) => {
	let r = useQueryClient(), s = (0, import_react.useContext)(Et), { keys: n, preferLegacyKeys: i } = Z(), a = ie(), { resources: u } = (0, import_react.useContext)(Rt), { data: c, refetch: p, isLoading: l } = no({
		v3LegacyAuthProviderCompatible: !!(a != null && a.isLegacy),
		queryOptions: { enabled: !!(s != null && s.create) }
	});
	return {
		log: useMutation(async (d) => {
			var f, P, M, Q, g;
			let T = Ee(d.resource, u), x = I((f = T == null ? void 0 : T.meta) == null ? void 0 : f.audit, (P = T == null ? void 0 : T.options) == null ? void 0 : P.audit, (Q = (M = T == null ? void 0 : T.options) == null ? void 0 : M.auditLog) == null ? void 0 : Q.permissions);
			if (x && !Xr(x, d.action)) return;
			let v;
			return l && s != null && s.create && (v = await p()), await ((g = s.create) == null ? void 0 : g.call(s, {
				...d,
				author: c ?? (v == null ? void 0 : v.data)
			}));
		}, {
			mutationKey: n().audit().action("log").get(),
			...e,
			meta: {
				...e == null ? void 0 : e.meta,
				...k$1("useLog", i)
			}
		}),
		rename: useMutation(async (d) => {
			var T;
			return await ((T = s.update) == null ? void 0 : T.call(s, d));
		}, {
			onSuccess: (d) => {
				d != null && d.resource && r.invalidateQueries(n().audit().resource((d == null ? void 0 : d.resource) ?? "").action("list").get(i));
			},
			mutationKey: n().audit().action("rename").get(),
			...t,
			meta: {
				...t == null ? void 0 : t.meta,
				...k$1("useLog", i)
			}
		})
	};
}, "useLog");
var eb = o(({ resource: e, action: t, meta: r, author: s, metaData: n, queryOptions: i }) => {
	let { get: a } = (0, import_react.useContext)(Et), { keys: u, preferLegacyKeys: c } = Z();
	return useQuery({
		queryKey: u().audit().resource(e).action("list").params(r).get(c),
		queryFn: () => (a == null ? void 0 : a({
			resource: e,
			action: t,
			author: s,
			meta: r,
			metaData: n
		})) ?? Promise.resolve([]),
		enabled: typeof a < "u",
		...i,
		retry: !1,
		meta: {
			...i == null ? void 0 : i.meta,
			...k$1("useLogList", c, e)
		}
	});
}, "useLogList");
var fb = o(({ meta: e = {} } = {}) => {
	let t = oe(), { i18nProvider: r } = (0, import_react.useContext)(Xe), s = Te(), n = z(), { resources: i, resource: a, action: u } = q(), { options: { textTransformers: c } } = ge(), p = [];
	if (!(a != null && a.name)) return { breadcrumbs: p };
	let l = o((m) => {
		var d, T, x, v, f, P;
		let y = typeof m == "string" ? Ee(m, i, t === "legacy") ?? { name: m } : m;
		if (y) {
			let M = I((d = y == null ? void 0 : y.meta) == null ? void 0 : d.parent, y == null ? void 0 : y.parentName);
			M && l(M);
			let Q = Se(y, i, t === "legacy").find((h) => h.action === "list"), g = (T = Q == null ? void 0 : Q.resource) != null && T.list ? Q == null ? void 0 : Q.route : void 0, C = g ? t === "legacy" ? g : We(g, y == null ? void 0 : y.meta, s, e) : void 0;
			p.push({
				label: I((x = y.meta) == null ? void 0 : x.label, (v = y.options) == null ? void 0 : v.label) ?? n(`${y.name}.${y.name}`, c.humanize(y.name)),
				href: C,
				icon: I((f = y.meta) == null ? void 0 : f.icon, (P = y.options) == null ? void 0 : P.icon, y.icon)
			});
		}
	}, "addBreadcrumb");
	if (l(a), u && u !== "list") {
		let m = `actions.${u}`, y = n(m);
		typeof r < "u" && y === m ? ((0, import_warn_once.default)(!0, `[useBreadcrumb]: Breadcrumb missing translate key for the "${u}" action. Please add "actions.${u}" key to your translation file.
For more information, see https://refine.dev/docs/api-reference/core/hooks/useBreadcrumb/#i18n-support`), p.push({ label: n(`buttons.${u}`, c.humanize(u)) })) : p.push({ label: n(m, c.humanize(u)) });
	}
	return { breadcrumbs: p };
}, "useBreadcrumb");
var Ft = o((e, t, r = !1) => {
	let s = [], n = ze(e, t);
	for (; n;) s.push(n), n = ze(n, t);
	return s.reverse(), `/${[...s, e].map((a) => Ae((r ? a.route : void 0) ?? a.identifier ?? a.name)).join("/").replace(/^\//, "")}`;
}, "createResourceKey");
var kn = o((e, t = !1) => {
	let r = {
		item: { name: "__root__" },
		children: {}
	};
	e.forEach((n) => {
		let i = [], a = ze(n, e);
		for (; a;) i.push(a), a = ze(a, e);
		i.reverse();
		let u = r;
		i.forEach((p) => {
			let l = (t ? p.route : void 0) ?? p.identifier ?? p.name;
			u.children[l] || (u.children[l] = {
				item: p,
				children: {}
			}), u = u.children[l];
		});
		let c = (t ? n.route : void 0) ?? n.identifier ?? n.name;
		u.children[c] || (u.children[c] = {
			item: n,
			children: {}
		});
	});
	let s = o((n) => {
		let i = [];
		return Object.keys(n.children).forEach((a) => {
			let u = Ft(n.children[a].item, e, t), c = {
				...n.children[a].item,
				key: u,
				children: s(n.children[a])
			};
			i.push(c);
		}), i;
	}, "flatten");
	return s(r);
}, "createTree");
var An = o((e) => e.split("?")[0].split("#")[0].replace(/(.+)(\/$)/, "$1"), "getCleanPath"), zu = o(({ meta: e, hideOnMissingParameter: t = !0 } = { hideOnMissingParameter: !0 }) => {
	let r = z(), s = Ut(), n = oe(), { resource: i, resources: a } = q(), { pathname: u } = Te(), { useLocation: c } = pe(), { pathname: p } = c(), l = ht(), y = `/${((n === "legacy" ? An(p) : u ? An(u) : void 0) ?? "").replace(/^\//, "")}`, d = i ? Ft(i, a, n === "legacy") : y ?? "", T = import_react.useMemo(() => {
		if (!i) return [];
		let f = ze(i, a), P = [Ft(i, a)];
		for (; f;) P.push(Ft(f, a)), f = ze(f, a);
		return P;
	}, []), x = import_react.useCallback((f) => {
		var M, Q, g, C, h, D;
		if (I((M = f == null ? void 0 : f.meta) == null ? void 0 : M.hide, (Q = f == null ? void 0 : f.options) == null ? void 0 : Q.hide) || !(f != null && f.list) && f.children.length === 0) return;
		let P = f.list ? s({
			resource: f,
			action: "list",
			legacy: n === "legacy",
			meta: e
		}) : void 0;
		if (!(t && P && P.match(/(\/|^):(.+?)(\/|$){1}/))) return {
			...f,
			route: P,
			icon: I((g = f.meta) == null ? void 0 : g.icon, (C = f.options) == null ? void 0 : C.icon, f.icon),
			label: I((h = f == null ? void 0 : f.meta) == null ? void 0 : h.label, (D = f == null ? void 0 : f.options) == null ? void 0 : D.label) ?? r(`${f.name}.${f.name}`, l(f.name, "plural"))
		};
	}, [
		n,
		e,
		s,
		r,
		t
	]);
	return {
		defaultOpenKeys: T,
		selectedKey: d,
		menuItems: import_react.useMemo(() => {
			let f = kn(a, n === "legacy"), P = o((M) => M.flatMap((Q) => {
				let g = P(Q.children), C = x({
					...Q,
					children: g
				});
				return C ? [C] : [];
			}), "prepare");
			return P(f);
		}, [
			a,
			n,
			x
		])
	};
}, "useMenu");
var Ao = (0, import_react.createContext)({}), Zu = o(({ children: e, value: t }) => {
	let r = Br(), s = (0, import_react.useMemo)(() => ({
		...r,
		...t
	}), [r, t]);
	return import_react.createElement(Ao.Provider, { value: s }, e);
}, "MetaContextProvider"), Br = o(() => {
	if (!(0, import_react.useContext)(Ao)) throw new Error("useMetaContext must be used within a MetaContextProvider");
	return (0, import_react.useContext)(Ao);
}, "useMetaContext");
var ue = o(() => {
	let { params: e } = Te(), t = Br();
	return o(({ resource: s, meta: n } = {}) => {
		let { meta: i } = At(s) ?? { meta: {} }, { filters: a, sorters: u, current: c, pageSize: p, ...l } = e ?? {}, m = {
			...i,
			...l,
			...n
		};
		return t != null && t.tenantId && (m.tenantId = t.tenantId), m;
	}, "getMetaFn");
}, "useMeta");
var kt = o(() => {
	let { options: e } = import_react.useContext(Qe);
	return e;
}, "useRefineOptions");
var Qn = o((e) => {
	let t = oe(), { useParams: r } = pe(), s = Te(), n = r(), i = t === "legacy" ? n.id : s.id;
	return e ?? i;
}, "useId");
var Vn = o((e) => {
	let t = oe(), { useParams: r } = pe(), s = Te(), n = r(), i = t === "legacy" ? n.action : s.action;
	return e ?? i;
}, "useAction");
function qe(e) {
	let { select: t, identifier: r } = q(), s = (e == null ? void 0 : e.resource) ?? r, { identifier: n = void 0, resource: i = void 0 } = s ? t(s, !0) : {}, a = r === n, u = Qn(), c = Vn(e == null ? void 0 : e.action), p = import_react.useMemo(() => a ? (e == null ? void 0 : e.id) ?? u : e == null ? void 0 : e.id, [
		a,
		e == null ? void 0 : e.id,
		u
	]), [l, m] = import_react.useState(p);
	import_react.useMemo(() => m(p), [p]);
	return {
		id: l,
		setId: m,
		resource: i,
		action: c,
		identifier: n,
		formAction: import_react.useMemo(() => !a && !(e != null && e.action) ? "create" : c === "edit" || c === "clone" ? c : "create", [
			c,
			a,
			e == null ? void 0 : e.action
		])
	};
}
o(qe, "useResourceParams");
function Gr({ type: e }) {
	let t = z(), { textTransformers: { humanize: r } } = kt();
	return { label: t(`buttons.${e}`, r(e)) };
}
o(Gr, "useActionableButton");
var Or = o((e) => {
	var p, l, m;
	let t = z(), r = import_react.useContext(ct), s = ((p = e.accessControl) == null ? void 0 : p.enabled) ?? r.options.buttons.enableAccessControl, n = ((l = e.accessControl) == null ? void 0 : l.hideIfUnauthorized) ?? r.options.buttons.hideIfUnauthorized, { data: i } = Ar({
		resource: (m = e.resource) == null ? void 0 : m.name,
		action: e.action === "clone" ? "create" : e.action,
		params: {
			meta: e.meta,
			id: e.id,
			resource: e.resource
		},
		queryOptions: { enabled: s }
	});
	return {
		title: import_react.useMemo(() => i != null && i.can ? "" : i != null && i.reason ? i.reason : t("buttons.notAccessTitle", "You don't have permission to access"), [
			i == null ? void 0 : i.can,
			i == null ? void 0 : i.reason,
			t
		]),
		hidden: s && n && !(i != null && i.can),
		disabled: (i == null ? void 0 : i.can) === !1,
		canAccess: i
	};
}, "useButtonCanAccess");
function Qt(e) {
	var P;
	let t = he(), r = oe(), s = yt(), { Link: n } = pe(), i = z(), a = ht(), { textTransformers: { humanize: u } } = kt(), { id: c, resource: p, identifier: l } = qe({
		resource: e.resource,
		id: e.action === "create" ? void 0 : e.id
	}), { canAccess: m, title: y, hidden: d, disabled: T } = Or({
		action: e.action,
		accessControl: e.accessControl,
		meta: e.meta,
		id: c,
		resource: p
	}), x = r === "legacy" ? n : s;
	return {
		to: import_react.useMemo(() => {
			if (!p) return "";
			switch (e.action) {
				case "create":
				case "list": return t[`${e.action}Url`](p, e.meta);
				default: return c ? t[`${e.action}Url`](p, c, e.meta) : "";
			}
		}, [
			p,
			c,
			e.meta,
			t[`${e.action}Url`]
		]),
		label: e.action === "list" ? i(`${l ?? e.resource}.titles.list`, a(((P = p == null ? void 0 : p.meta) == null ? void 0 : P.label) ?? (p == null ? void 0 : p.label) ?? l ?? e.resource, "plural")) : i(`buttons.${e.action}`, u(e.action)),
		title: y,
		disabled: T,
		hidden: d,
		canAccess: m,
		LinkComponent: x
	};
}
o(Qt, "useNavigationButton");
function qu(e) {
	let t = z(), { mutate: r, isLoading: s, variables: n } = Po(), { setWarnWhen: i } = vt(), { mutationMode: a } = _e(e.mutationMode), { id: u, resource: c, identifier: p } = qe({
		resource: e.resource,
		id: e.id
	}), { title: l, disabled: m, hidden: y, canAccess: d } = Or({
		action: "delete",
		accessControl: e.accessControl,
		id: u,
		resource: c
	}), T = t("buttons.delete", "Delete"), x = t("buttons.delete", "Delete"), v = t("buttons.confirm", "Are you sure?"), f = t("buttons.cancel", "Cancel");
	return {
		label: T,
		title: l,
		hidden: y,
		disabled: m,
		canAccess: d,
		loading: u === (n == null ? void 0 : n.id) && s,
		confirmOkLabel: x,
		cancelLabel: f,
		confirmTitle: v,
		onConfirm: o(() => {
			u && p && (i(!1), r({
				id: u,
				resource: p,
				mutationMode: a,
				successNotification: e.successNotification,
				errorNotification: e.errorNotification,
				meta: e.meta,
				metaData: e.meta,
				dataProviderName: e.dataProviderName,
				invalidates: e.invalidates
			}, { onSuccess: e.onSuccess }));
		}, "onConfirm")
	};
}
o(qu, "useDeleteButton");
function tc(e) {
	let t = z(), { keys: r, preferLegacyKeys: s } = Z(), n = useQueryClient(), i = ke(), { identifier: a, id: u } = qe({
		resource: e.resource,
		id: e.id
	}), { resources: c } = q(), p = !!n.isFetching({ queryKey: r().data(ee(a, e.dataProviderName, c)).resource(a).action("one").get(s) });
	return {
		onClick: o(() => {
			i({
				id: u,
				invalidates: ["detail"],
				dataProviderName: e.dataProviderName,
				resource: a
			});
		}, "onClick"),
		label: t("buttons.refresh", "Refresh"),
		loading: p
	};
}
o(tc, "useRefreshButton");
var Zv = o((e) => Qt({
	...e,
	action: "show"
}), "useShowButton"), Yv = o((e) => Qt({
	...e,
	action: "edit"
}), "useEditButton"), Jv = o((e) => Qt({
	...e,
	action: "clone"
}), "useCloneButton"), qv = o((e) => Qt({
	...e,
	action: "create"
}), "useCreateButton"), eD = o((e) => Qt({
	...e,
	action: "list"
}), "useListButton"), tD = o(() => Gr({ type: "save" }), "useSaveButton"), rD = o(() => Gr({ type: "export" }), "useExportButton"), oD = o(() => Gr({ type: "import" }), "useImportButton");
var sc = o(() => {
	let [e, t] = (0, import_react.useState)(), r = z(), { push: s } = he(), n = Pe(), i = oe(), { resource: a, action: u } = q();
	return (0, import_react.useEffect)(() => {
		a && u && t(r("pages.error.info", {
			action: u,
			resource: a.name
		}, `You may have forgotten to add the "${u}" component to "${a.name}" resource.`));
	}, [a, u]), import_react.createElement(import_react.Fragment, null, import_react.createElement("h1", null, r("pages.error.404", void 0, "Sorry, the page you visited does not exist.")), e && import_react.createElement("p", null, e), import_react.createElement("button", { onClick: () => {
		i === "legacy" ? s("/") : n({ to: "/" });
	} }, r("pages.error.backHome", void 0, "Back Home")));
}, "ErrorComponent");
var Yr = o(() => {
	let [e, t] = (0, import_react.useState)(""), [r, s] = (0, import_react.useState)(""), n = z(), i = ie(), { mutate: a } = Ht({ v3LegacyAuthProviderCompatible: !!(i != null && i.isLegacy) });
	return import_react.createElement(import_react.Fragment, null, import_react.createElement("h1", null, n("pages.login.title", "Sign in your account")), import_react.createElement("form", { onSubmit: (u) => {
		u.preventDefault(), a({
			username: e,
			password: r
		});
	} }, import_react.createElement("table", null, import_react.createElement("tbody", null, import_react.createElement("tr", null, import_react.createElement("td", null, n("pages.login.username", void 0, "username"), ":"), import_react.createElement("td", null, import_react.createElement("input", {
		type: "text",
		size: 20,
		autoCorrect: "off",
		spellCheck: !1,
		autoCapitalize: "off",
		autoFocus: !0,
		required: !0,
		value: e,
		onChange: (u) => t(u.target.value)
	}))), import_react.createElement("tr", null, import_react.createElement("td", null, n("pages.login.password", void 0, "password"), ":"), import_react.createElement("td", null, import_react.createElement("input", {
		type: "password",
		required: !0,
		size: 20,
		value: r,
		onChange: (u) => s(u.target.value)
	}))))), import_react.createElement("br", null), import_react.createElement("input", {
		type: "submit",
		value: "login"
	})));
}, "LoginPage");
var Kn = o(({ providers: e, registerLink: t, forgotPasswordLink: r, rememberMe: s, contentProps: n, wrapperProps: i, renderContent: a, formProps: u, title: c = void 0, hideForm: p, mutationVariables: l }) => {
	let m = oe(), y = yt(), { Link: d } = pe(), T = m === "legacy" ? d : y, [x, v] = (0, import_react.useState)(""), [f, P] = (0, import_react.useState)(""), [M, Q] = (0, import_react.useState)(!1), g = z(), C = ie(), { mutate: h } = Ht({ v3LegacyAuthProviderCompatible: !!(C != null && C.isLegacy) }), D = o((L, U) => import_react.createElement(T, { to: L }, U), "renderLink"), A = o(() => e ? e.map((L) => import_react.createElement("div", {
		key: L.name,
		style: {
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			marginBottom: "1rem"
		}
	}, import_react.createElement("button", {
		onClick: () => h({
			...l,
			providerName: L.name
		}),
		style: {
			display: "flex",
			alignItems: "center"
		}
	}, L == null ? void 0 : L.icon, L.label ?? import_react.createElement("label", null, L.label)))) : null, "renderProviders"), E = import_react.createElement("div", { ...n }, import_react.createElement("h1", { style: { textAlign: "center" } }, g("pages.login.title", "Sign in to your account")), A(), !p && import_react.createElement(import_react.Fragment, null, import_react.createElement("hr", null), import_react.createElement("form", {
		onSubmit: (L) => {
			L.preventDefault(), h({
				...l,
				email: x,
				password: f,
				remember: M
			});
		},
		...u
	}, import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		padding: 25
	} }, import_react.createElement("label", { htmlFor: "email-input" }, g("pages.login.fields.email", "Email")), import_react.createElement("input", {
		id: "email-input",
		name: "email",
		type: "text",
		size: 20,
		autoCorrect: "off",
		spellCheck: !1,
		autoCapitalize: "off",
		required: !0,
		value: x,
		onChange: (L) => v(L.target.value)
	}), import_react.createElement("label", { htmlFor: "password-input" }, g("pages.login.fields.password", "Password")), import_react.createElement("input", {
		id: "password-input",
		type: "password",
		name: "password",
		required: !0,
		size: 20,
		value: f,
		onChange: (L) => P(L.target.value)
	}), s ?? import_react.createElement(import_react.Fragment, null, import_react.createElement("label", { htmlFor: "remember-me-input" }, g("pages.login.buttons.rememberMe", "Remember me"), import_react.createElement("input", {
		id: "remember-me-input",
		name: "remember",
		type: "checkbox",
		size: 20,
		checked: M,
		value: M.toString(),
		onChange: () => {
			Q(!M);
		}
	}))), import_react.createElement("br", null), r ?? D("/forgot-password", g("pages.login.buttons.forgotPassword", "Forgot password?")), import_react.createElement("input", {
		type: "submit",
		value: g("pages.login.signin", "Sign in")
	}), t ?? import_react.createElement("span", null, g("pages.login.buttons.noAccount", "Don’t have an account?"), " ", D("/register", g("pages.login.register", "Sign up")))))), t !== !1 && p && import_react.createElement("div", { style: { textAlign: "center" } }, g("pages.login.buttons.noAccount", "Don’t have an account?"), " ", D("/register", g("pages.login.register", "Sign up"))));
	return import_react.createElement("div", { ...i }, a ? a(E, c) : E);
}, "LoginPage");
var On = o(({ providers: e, loginLink: t, wrapperProps: r, contentProps: s, renderContent: n, formProps: i, title: a = void 0, hideForm: u, mutationVariables: c }) => {
	let p = oe(), l = yt(), { Link: m } = pe(), y = p === "legacy" ? m : l, [d, T] = (0, import_react.useState)(""), [x, v] = (0, import_react.useState)(""), f = z(), P = ie(), { mutate: M, isLoading: Q } = co({ v3LegacyAuthProviderCompatible: !!(P != null && P.isLegacy) }), g = o((D, A) => import_react.createElement(y, { to: D }, A), "renderLink"), C = o(() => e ? e.map((D) => import_react.createElement("div", {
		key: D.name,
		style: {
			display: "flex",
			alignItems: "center",
			justifyContent: "center",
			marginBottom: "1rem"
		}
	}, import_react.createElement("button", {
		onClick: () => M({
			...c,
			providerName: D.name
		}),
		style: {
			display: "flex",
			alignItems: "center"
		}
	}, D == null ? void 0 : D.icon, D.label ?? import_react.createElement("label", null, D.label)))) : null, "renderProviders"), h = import_react.createElement("div", { ...s }, import_react.createElement("h1", { style: { textAlign: "center" } }, f("pages.register.title", "Sign up for your account")), C(), !u && import_react.createElement(import_react.Fragment, null, import_react.createElement("hr", null), import_react.createElement("form", {
		onSubmit: (D) => {
			D.preventDefault(), M({
				...c,
				email: d,
				password: x
			});
		},
		...i
	}, import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		padding: 25
	} }, import_react.createElement("label", { htmlFor: "email-input" }, f("pages.register.fields.email", "Email")), import_react.createElement("input", {
		id: "email-input",
		name: "email",
		type: "email",
		size: 20,
		autoCorrect: "off",
		spellCheck: !1,
		autoCapitalize: "off",
		required: !0,
		value: d,
		onChange: (D) => T(D.target.value)
	}), import_react.createElement("label", { htmlFor: "password-input" }, f("pages.register.fields.password", "Password")), import_react.createElement("input", {
		id: "password-input",
		name: "password",
		type: "password",
		required: !0,
		size: 20,
		value: x,
		onChange: (D) => v(D.target.value)
	}), import_react.createElement("input", {
		type: "submit",
		value: f("pages.register.buttons.submit", "Sign up"),
		disabled: Q
	}), t ?? import_react.createElement(import_react.Fragment, null, import_react.createElement("span", null, f("pages.login.buttons.haveAccount", "Have an account?"), " ", g("/login", f("pages.login.signin", "Sign in"))))))), t !== !1 && u && import_react.createElement("div", { style: { textAlign: "center" } }, f("pages.login.buttons.haveAccount", "Have an account?"), " ", g("/login", f("pages.login.signin", "Sign in"))));
	return import_react.createElement("div", { ...r }, n ? n(h, a) : h);
}, "RegisterPage");
var Wn = o(({ loginLink: e, wrapperProps: t, contentProps: r, renderContent: s, formProps: n, title: i = void 0, mutationVariables: a }) => {
	let u = z(), c = oe(), p = yt(), { Link: l } = pe(), m = c === "legacy" ? l : p, [y, d] = (0, import_react.useState)(""), { mutate: T, isLoading: x } = lo(), v = o((P, M) => import_react.createElement(m, { to: P }, M), "renderLink"), f = import_react.createElement("div", { ...r }, import_react.createElement("h1", { style: { textAlign: "center" } }, u("pages.forgotPassword.title", "Forgot your password?")), import_react.createElement("hr", null), import_react.createElement("form", {
		onSubmit: (P) => {
			P.preventDefault(), T({
				...a,
				email: y
			});
		},
		...n
	}, import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		padding: 25
	} }, import_react.createElement("label", { htmlFor: "email-input" }, u("pages.forgotPassword.fields.email", "Email")), import_react.createElement("input", {
		id: "email-input",
		name: "email",
		type: "mail",
		autoCorrect: "off",
		spellCheck: !1,
		autoCapitalize: "off",
		required: !0,
		value: y,
		onChange: (P) => d(P.target.value)
	}), import_react.createElement("input", {
		type: "submit",
		disabled: x,
		value: u("pages.forgotPassword.buttons.submit", "Send reset instructions")
	}), import_react.createElement("br", null), e ?? import_react.createElement("span", null, u("pages.register.buttons.haveAccount", "Have an account? "), " ", v("/login", u("pages.login.signin", "Sign in"))))));
	return import_react.createElement("div", { ...t }, s ? s(f, i) : f);
}, "ForgotPasswordPage");
var $n = o(({ wrapperProps: e, contentProps: t, renderContent: r, formProps: s, title: n = void 0, mutationVariables: i }) => {
	let a = z(), u = ie(), { mutate: c, isLoading: p } = fo({ v3LegacyAuthProviderCompatible: !!(u != null && u.isLegacy) }), [l, m] = (0, import_react.useState)(""), [y, d] = (0, import_react.useState)(""), T = import_react.createElement("div", { ...t }, import_react.createElement("h1", { style: { textAlign: "center" } }, a("pages.updatePassword.title", "Update Password")), import_react.createElement("hr", null), import_react.createElement("form", {
		onSubmit: (x) => {
			x.preventDefault(), c({
				...i,
				password: l,
				confirmPassword: y
			});
		},
		...s
	}, import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		padding: 25
	} }, import_react.createElement("label", { htmlFor: "password-input" }, a("pages.updatePassword.fields.password", "New Password")), import_react.createElement("input", {
		id: "password-input",
		name: "password",
		type: "password",
		required: !0,
		size: 20,
		value: l,
		onChange: (x) => m(x.target.value)
	}), import_react.createElement("label", { htmlFor: "confirm-password-input" }, a("pages.updatePassword.fields.confirmPassword", "Confirm New Password")), import_react.createElement("input", {
		id: "confirm-password-input",
		name: "confirmPassword",
		type: "password",
		required: !0,
		size: 20,
		value: y,
		onChange: (x) => d(x.target.value)
	}), import_react.createElement("input", {
		type: "submit",
		disabled: p,
		value: a("pages.updatePassword.buttons.submit", "Update")
	}))));
	return import_react.createElement("div", { ...e }, r ? r(T, n) : T);
}, "UpdatePasswordPage");
var ac = o((e) => {
	let { type: t } = e;
	return import_react.createElement(import_react.Fragment, null, o(() => {
		switch (t) {
			case "register": return import_react.createElement(On, { ...e });
			case "forgotPassword": return import_react.createElement(Wn, { ...e });
			case "updatePassword": return import_react.createElement($n, { ...e });
			default: return import_react.createElement(Kn, { ...e });
		}
	}, "renderView")());
}, "AuthPage");
var Qo = o(() => import_react.createElement(import_react.Fragment, null, import_react.createElement("h1", null, "Welcome on board"), import_react.createElement("p", null, "Your configuration is completed."), import_react.createElement("p", null, "Now you can get started by adding your resources to the", " ", import_react.createElement("code", null, "`resources`"), " property of ", import_react.createElement("code", null, "`<Refine>`")), import_react.createElement("div", { style: {
	display: "flex",
	gap: 8
} }, import_react.createElement("a", {
	href: "https://refine.dev",
	target: "_blank",
	rel: "noreferrer"
}, import_react.createElement("button", null, "Documentation")), import_react.createElement("a", {
	href: "https://refine.dev/examples",
	target: "_blank",
	rel: "noreferrer"
}, import_react.createElement("button", null, "Examples")), import_react.createElement("a", {
	href: "https://discord.gg/refine",
	target: "_blank",
	rel: "noreferrer"
}, import_react.createElement("button", null, "Community")))), "ReadyPage");
var uc = [
	{
		title: "Documentation",
		description: "Learn about the technical details of using Refine in your projects.",
		link: "https://refine.dev/docs",
		iconUrl: "https://refine.ams3.cdn.digitaloceanspaces.com/welcome-page/book.svg"
	},
	{
		title: "Tutorial",
		description: "Learn how to use Refine by building a fully-functioning CRUD app, from scratch to full launch.",
		link: "https://refine.dev/tutorial",
		iconUrl: "https://refine.ams3.cdn.digitaloceanspaces.com/welcome-page/hat.svg"
	},
	{
		title: "Templates",
		description: "Explore a range of pre-built templates, perfect everything from admin panels to dashboards and CRMs.",
		link: "https://refine.dev/templates",
		iconUrl: "https://refine.ams3.cdn.digitaloceanspaces.com/welcome-page/application.svg"
	},
	{
		title: "Community",
		description: "Join our Discord community and keep up with the latest news.",
		link: "https://discord.gg/refine",
		iconUrl: "https://refine.ams3.cdn.digitaloceanspaces.com/welcome-page/discord.svg"
	}
], zn = o(() => {
	let e = Pr("(max-width: 1010px)"), t = Pr("(max-width: 650px)"), r = o(() => t ? "1, 280px" : e ? "2, 280px" : "4, 1fr", "getGridTemplateColumns"), s = o(() => t ? "32px" : e ? "40px" : "48px", "getHeaderFontSize"), n = o(() => t ? "16px" : e ? "20px" : "24px", "getSubHeaderFontSize");
	return import_react.createElement("div", { style: {
		position: "fixed",
		zIndex: 10,
		inset: 0,
		overflow: "auto",
		width: "100dvw",
		height: "100dvh"
	} }, import_react.createElement("div", { style: {
		overflow: "hidden",
		position: "relative",
		backgroundSize: "cover",
		backgroundRepeat: "no-repeat",
		background: t ? "url(https://refine.ams3.cdn.digitaloceanspaces.com/website/static/assets/landing-noise.webp), radial-gradient(88.89% 50% at 50% 100%, rgba(38, 217, 127, 0.10) 0%, rgba(38, 217, 127, 0.00) 100%), radial-gradient(88.89% 50% at 50% 0%, rgba(71, 235, 235, 0.15) 0%, rgba(71, 235, 235, 0.00) 100%), #1D1E30" : e ? "url(https://refine.ams3.cdn.digitaloceanspaces.com/website/static/assets/landing-noise.webp), radial-gradient(66.67% 50% at 50% 100%, rgba(38, 217, 127, 0.10) 0%, rgba(38, 217, 127, 0.00) 100%), radial-gradient(66.67% 50% at 50% 0%, rgba(71, 235, 235, 0.15) 0%, rgba(71, 235, 235, 0.00) 100%), #1D1E30" : "url(https://refine.ams3.cdn.digitaloceanspaces.com/website/static/assets/landing-noise.webp), radial-gradient(35.56% 50% at 50% 100%, rgba(38, 217, 127, 0.12) 0%, rgba(38, 217, 127, 0) 100%), radial-gradient(35.56% 50% at 50% 0%, rgba(71, 235, 235, 0.18) 0%, rgba(71, 235, 235, 0) 100%), #1D1E30",
		minHeight: "100%",
		minWidth: "100%",
		fontFamily: "Arial",
		color: "#FFFFFF"
	} }, import_react.createElement("div", { style: {
		zIndex: 2,
		position: "absolute",
		width: t ? "400px" : "800px",
		height: "552px",
		opacity: "0.5",
		background: "url(https://refine.ams3.cdn.digitaloceanspaces.com/assets/welcome-page-hexagon.png)",
		backgroundRepeat: "no-repeat",
		backgroundSize: "contain",
		top: "0",
		left: "50%",
		transform: "translateX(-50%)"
	} }), import_react.createElement("div", { style: { height: t ? "40px" : "80px" } }), import_react.createElement("div", { style: {
		display: "flex",
		justifyContent: "center"
	} }, import_react.createElement("div", { style: {
		backgroundRepeat: "no-repeat",
		backgroundSize: t ? "112px 58px" : "224px 116px",
		backgroundImage: "url(https://refine.ams3.cdn.digitaloceanspaces.com/assets/refine-logo.svg)",
		width: t ? 112 : 224,
		height: t ? 58 : 116
	} })), import_react.createElement("div", { style: {
		height: t ? "120px" : e ? "200px" : "30vh",
		minHeight: t ? "120px" : "200px"
	} }), import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		gap: "16px",
		textAlign: "center"
	} }, import_react.createElement("h1", { style: {
		fontSize: s(),
		fontWeight: 700,
		margin: "0px"
	} }, "Welcome Aboard!"), import_react.createElement("h4", { style: {
		fontSize: n(),
		fontWeight: 400,
		margin: "0px"
	} }, "Your configuration is completed.")), import_react.createElement("div", { style: { height: "64px" } }), import_react.createElement("div", { style: {
		display: "grid",
		gridTemplateColumns: `repeat(${r()})`,
		justifyContent: "center",
		gap: "48px",
		paddingRight: "16px",
		paddingLeft: "16px",
		paddingBottom: "32px",
		maxWidth: "976px",
		margin: "auto"
	} }, uc.map((i) => import_react.createElement(cc, {
		key: `welcome-page-${i.title}`,
		card: i
	})))));
}, "ConfigSuccessPage"), cc = o(({ card: e }) => {
	let { title: t, description: r, iconUrl: s, link: n } = e, [i, a] = (0, import_react.useState)(!1);
	return import_react.createElement("div", { style: {
		display: "flex",
		flexDirection: "column",
		gap: "16px"
	} }, import_react.createElement("div", { style: {
		display: "flex",
		alignItems: "center"
	} }, import_react.createElement("a", {
		onPointerEnter: () => a(!0),
		onPointerLeave: () => a(!1),
		style: {
			display: "flex",
			alignItems: "center",
			color: "#fff",
			textDecoration: "none"
		},
		href: n
	}, import_react.createElement("div", { style: {
		width: "16px",
		height: "16px",
		backgroundPosition: "center",
		backgroundSize: "contain",
		backgroundRepeat: "no-repeat",
		backgroundImage: `url(${s})`
	} }), import_react.createElement("span", { style: {
		fontSize: "16px",
		fontWeight: 700,
		marginLeft: "13px",
		marginRight: "14px"
	} }, t), import_react.createElement("svg", {
		style: {
			transition: "transform 0.5s ease-in-out, opacity 0.2s ease-in-out",
			...i && {
				transform: "translateX(4px)",
				opacity: 1
			}
		},
		width: "12",
		height: "8",
		fill: "none",
		opacity: "0.5",
		xmlns: "http://www.w3.org/2000/svg"
	}, import_react.createElement("path", {
		d: "M7.293.293a1 1 0 0 1 1.414 0l3 3a1 1 0 0 1 0 1.414l-3 3a1 1 0 0 1-1.414-1.414L8.586 5H1a1 1 0 0 1 0-2h7.586L7.293 1.707a1 1 0 0 1 0-1.414Z",
		fill: "#fff"
	})))), import_react.createElement("span", { style: {
		fontSize: "12px",
		opacity: .5,
		lineHeight: "16px"
	} }, r));
}, "Card");
var _n = o(() => import_react.createElement("div", { style: {
	position: "fixed",
	zIndex: 11,
	inset: 0,
	overflow: "auto",
	width: "100dvw",
	height: "100dvh"
} }, import_react.createElement("div", { style: {
	width: "100%",
	height: "100%",
	display: "flex",
	justifyContent: "center",
	alignItems: "center",
	padding: "24px",
	background: "#14141FBF",
	backdropFilter: "blur(3px)"
} }, import_react.createElement("div", { style: {
	maxWidth: "640px",
	width: "100%",
	background: "#1D1E30",
	borderRadius: "16px",
	border: "1px solid #303450",
	boxShadow: "0px 0px 120px -24px #000000"
} }, import_react.createElement("div", { style: {
	padding: "16px 20px",
	borderBottom: "1px solid #303450",
	display: "flex",
	alignItems: "center",
	gap: "8px",
	position: "relative"
} }, import_react.createElement(dc, { style: {
	position: "absolute",
	left: 0,
	top: 0
} }), import_react.createElement("div", { style: {
	lineHeight: "24px",
	fontSize: "16px",
	color: "#FFFFFF",
	display: "flex",
	alignItems: "center",
	gap: "16px"
} }, import_react.createElement(lc, null), import_react.createElement("span", { style: { fontWeight: 400 } }, "Configuration Error"))), import_react.createElement("div", { style: {
	padding: "20px",
	color: "#A3ADC2",
	lineHeight: "20px",
	fontSize: "14px",
	display: "flex",
	flexDirection: "column",
	gap: "20px"
} }, import_react.createElement("p", { style: {
	margin: 0,
	padding: 0,
	lineHeight: "28px",
	fontSize: "16px"
} }, import_react.createElement("code", { style: {
	display: "inline-block",
	background: "#30345080",
	padding: "0 4px",
	lineHeight: "24px",
	fontSize: "16px",
	borderRadius: "4px",
	color: "#FFFFFF"
} }, "<Refine />"), " ", "is not initialized. Please make sure you have it mounted in your app and placed your components inside it."), import_react.createElement("div", null, import_react.createElement(pc, null)))))), "ConfigErrorPage"), pc = o(() => import_react.createElement("pre", { style: {
	display: "block",
	overflowX: "auto",
	borderRadius: "8px",
	fontSize: "14px",
	lineHeight: "24px",
	backgroundColor: "#14141F",
	color: "#E5ECF2",
	padding: "16px",
	margin: "0",
	maxHeight: "400px",
	overflow: "auto"
} }, import_react.createElement("span", { style: { color: "#FF7B72" } }, "import"), " ", "{", " Refine, WelcomePage", " ", "}", " ", import_react.createElement("span", { style: { color: "#FF7B72" } }, "from"), " ", import_react.createElement("span", { style: { color: "#A5D6FF" } }, "\"@refinedev/core\""), ";", `
`, `
`, import_react.createElement("span", { style: { color: "#FF7B72" } }, "export"), " ", import_react.createElement("span", { style: { color: "#FF7B72" } }, "default"), " ", import_react.createElement("span", null, import_react.createElement("span", { style: { color: "#FF7B72" } }, "function"), " ", import_react.createElement("span", { style: { color: "#FFA657" } }, "App"), "(", import_react.createElement("span", { style: { color: "rgb(222, 147, 95)" } }), ")", " "), "{", `
`, "  ", import_react.createElement("span", { style: { color: "#FF7B72" } }, "return"), " (", `
`, "    ", import_react.createElement("span", null, import_react.createElement("span", { style: { color: "#79C0FF" } }, "<", import_react.createElement("span", { style: { color: "#79C0FF" } }, "Refine"), `
`, "      ", import_react.createElement("span", { style: {
	color: "#E5ECF2",
	opacity: .6
} }, "// ", import_react.createElement("span", null, "...")), `
`, "    ", ">"), `
`, "      ", import_react.createElement("span", { style: { opacity: .6 } }, "{", "/* ... */", "}"), `
`, "      ", import_react.createElement("span", { style: { color: "#79C0FF" } }, "<", import_react.createElement("span", { style: { color: "#79C0FF" } }, "WelcomePage"), " />"), `
`, "      ", import_react.createElement("span", { style: { opacity: .6 } }, "{", "/* ... */", "}"), `
`, "    ", import_react.createElement("span", { style: { color: "#79C0FF" } }, "</", import_react.createElement("span", { style: { color: "#79C0FF" } }, "Refine"), ">")), `
`, "  ", ");", `
`, "}"), "ExampleImplementation"), dc = o((e) => import_react.createElement("svg", {
	xmlns: "http://www.w3.org/2000/svg",
	width: 204,
	height: 56,
	viewBox: "0 0 204 56",
	fill: "none",
	...e
}, import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-a)",
	d: "M12 0H0v12L12 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-b)",
	d: "M28 0h-8L0 20v8L28 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-c)",
	d: "M36 0h8L0 44v-8L36 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-d)",
	d: "M60 0h-8L0 52v4h4L60 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-e)",
	d: "M68 0h8L20 56h-8L68 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-f)",
	d: "M92 0h-8L28 56h8L92 0Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-g)",
	d: "M100 0h8L52 56h-8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-h)",
	d: "M124 0h-8L60 56h8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-i)",
	d: "M140 0h-8L76 56h8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-j)",
	d: "M132 0h8L84 56h-8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-k)",
	d: "M156 0h-8L92 56h8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-l)",
	d: "M164 0h8l-56 56h-8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-m)",
	d: "M188 0h-8l-56 56h8l56-56Z"
}), import_react.createElement("path", {
	fill: "url(#welcome-page-error-gradient-n)",
	d: "M204 0h-8l-56 56h8l56-56Z"
}), import_react.createElement("defs", null, import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-a",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-b",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-c",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-d",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-e",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-f",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-g",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-h",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-i",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-j",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-k",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-l",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-m",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})), import_react.createElement("radialGradient", {
	id: "welcome-page-error-gradient-n",
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "scale(124)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", {
	stopColor: "#FF4C4D",
	stopOpacity: .1
}), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#FF4C4D",
	stopOpacity: 0
})))), "ErrorGradient"), lc = o((e) => import_react.createElement("svg", {
	xmlns: "http://www.w3.org/2000/svg",
	width: 16,
	height: 16,
	viewBox: "0 0 16 16",
	fill: "none",
	...e
}, import_react.createElement("path", {
	fill: "#FF4C4D",
	fillRule: "evenodd",
	d: "M8 16A8 8 0 1 0 8 0a8 8 0 0 0 0 16Z",
	clipRule: "evenodd"
}), import_react.createElement("path", {
	fill: "#fff",
	fillRule: "evenodd",
	d: "M7 8a1 1 0 1 0 2 0V5a1 1 0 1 0-2 0v3Zm0 3a1 1 0 1 1 2 0 1 1 0 0 1-2 0Z",
	clipRule: "evenodd"
})), "ErrorIcon");
var mc = o(() => {
	let { __initialized: e } = ge();
	return import_react.createElement(import_react.Fragment, null, import_react.createElement(zn, null), !e && import_react.createElement(_n, null));
}, "WelcomePage");
var fc = "4.58.0", jn = o(() => {
	var P;
	let e = yo(), t = (0, import_react.useContext)(Et), { liveProvider: r } = (0, import_react.useContext)(mt), s = (0, import_react.useContext)(er), n = (0, import_react.useContext)(Jt), { i18nProvider: i } = (0, import_react.useContext)(Xe), a = (0, import_react.useContext)(qt), u = (0, import_react.useContext)(ct), { resources: c } = q(), p = ge(), l = !!t.create || !!t.get || !!t.update, m = !!(r != null && r.publish) || !!(r != null && r.subscribe) || !!(r != null && r.unsubscribe), y = !!s.useHistory || !!s.Link || !!s.Prompt || !!s.useLocation || !!s.useParams, d = !!n, T = !!(i != null && i.changeLocale) || !!(i != null && i.getLocale) || !!(i != null && i.translate), x = !!a.close || !!a.open, v = !!u.can, f = (P = p == null ? void 0 : p.options) == null ? void 0 : P.projectId;
	return {
		providers: {
			auth: e,
			auditLog: l,
			live: m,
			router: y,
			data: d,
			i18n: T,
			notification: x,
			accessControl: v
		},
		version: fc,
		resourceCount: c.length,
		projectId: f
	};
}, "useTelemetryData");
var yc = o((e) => {
	try {
		let t = JSON.stringify(e || {});
		return typeof btoa < "u" ? btoa(t) : Buffer.from(t).toString("base64");
	} catch {
		return;
	}
}, "encode"), gc = o((e) => {
	let t = new Image();
	t.src = e;
}, "throughImage"), Tc = o((e) => {
	fetch(e);
}, "throughFetch"), xc = o((e) => {
	typeof Image < "u" ? gc(e) : typeof fetch < "u" && Tc(e);
}, "transport"), Zn = o(() => {
	let e = jn(), t = import_react.useRef(!1);
	return import_react.useEffect(() => {
		if (t.current) return;
		let r = yc(e);
		r && (xc(`https://telemetry.refine.dev/telemetry?payload=${r}`), t.current = !0);
	}, []), null;
}, "Telemetry");
var Yn = o((e) => {
	let t = [
		"go",
		"parse",
		"back",
		"Link"
	], r = Object.keys(e).filter((n) => !t.includes(n));
	return r.length > 0 ? (console.warn(`Unsupported properties are found in \`routerProvider\` prop. You provided \`${r.join(", ")}\`. Supported properties are \`${t.join(", ")}\`. You may wanted to use \`legacyRouterProvider\` prop instead.`), !0) : !1;
}, "checkRouterPropMisuse");
var qn = o((e) => {
	let t = import_react.useRef(!1);
	import_react.useEffect(() => {
		t.current === !1 && e && Yn(e) && (t.current = !0);
	}, [e]);
}, "useRouterMisuseWarning");
var Rc = o(({ legacyAuthProvider: e, authProvider: t, dataProvider: r, legacyRouterProvider: s, routerProvider: n, notificationProvider: i, accessControlProvider: a, auditLogProvider: u, resources: c, DashboardPage: p, ReadyPage: l, LoginPage: m, catchAll: y, children: d, liveProvider: T, i18nProvider: x, Title: v, Layout: f, Sider: P, Header: M, Footer: Q, OffLayoutArea: g, onLiveEvent: C$1, options: h }) => {
	let { optionsWithDefaults: D, disableTelemetryWithDefault: A, reactQueryWithDefaults: E } = Jr({ options: h }), L = kr(() => {
		var b;
		return E.clientConfig instanceof QueryClient ? E.clientConfig : new QueryClient({
			...E.clientConfig,
			defaultOptions: {
				...E.clientConfig.defaultOptions,
				queries: {
					refetchOnWindowFocus: !1,
					keepPreviousData: !0,
					...(b = E.clientConfig.defaultOptions) == null ? void 0 : b.queries
				}
			}
		});
	}, [E.clientConfig]);
	C(L);
	let w = import_react.useMemo(() => typeof i == "function" ? i : () => i, [i])();
	if (qn(n), s && !n && (c ?? []).length === 0) return l ? import_react.createElement(l, null) : import_react.createElement(Qo, null);
	let { RouterComponent: N = import_react.Fragment } = n ? {} : s ?? {};
	return import_react.createElement(QueryClientProvider, { client: L }, import_react.createElement(cn, { ...w }, import_react.createElement(Zo, {
		...e ?? {},
		isProvided: !!e
	}, import_react.createElement(Jo, {
		...t ?? {},
		isProvided: !!t
	}, import_react.createElement($s, { dataProvider: r }, import_react.createElement(_s, { liveProvider: T }, import_react.createElement(qs, { value: s && !n ? "legacy" : "new" }, import_react.createElement(tn, { router: n }, import_react.createElement(xn, { ...s }, import_react.createElement(Zs, { resources: c ?? [] }, import_react.createElement(dn, { i18nProvider: x }, import_react.createElement(Pn, { ...a ?? {} }, import_react.createElement(Mn, { ...u ?? {} }, import_react.createElement(an, null, import_react.createElement(cs, {
		mutationMode: D.mutationMode,
		warnWhenUnsavedChanges: D.warnWhenUnsavedChanges,
		syncWithLocation: D.syncWithLocation,
		Title: v,
		undoableTimeout: D.undoableTimeout,
		catchAll: y,
		DashboardPage: p,
		LoginPage: m,
		Layout: f,
		Sider: P,
		Footer: Q,
		Header: M,
		OffLayoutArea: g,
		hasDashboard: !!p,
		liveMode: D.liveMode,
		onLiveEvent: C$1,
		options: D
	}, import_react.createElement(fs, null, import_react.createElement(N, null, d, !A && import_react.createElement(Zn, null), import_react.createElement(Vo, null))))))))))))))))));
}, "Refine");
var un = o(({ notification: e }) => {
	let t = z(), { notificationDispatch: r } = ut(), { open: s } = He(), [n, i] = (0, import_react.useState)(), a = o(() => {
		if (e.isRunning === !0 && (e.seconds === 0 && e.doMutation(), e.isSilent || s == null || s({
			key: `${e.id}-${e.resource}-notification`,
			type: "progress",
			message: t("notifications.undoable", { seconds: Bt(e.seconds) }, `You have ${Bt(e.seconds)} seconds to undo`),
			cancelMutation: e.cancelMutation,
			undoableTimeout: Bt(e.seconds)
		}), e.seconds > 0)) {
			n && clearTimeout(n);
			i(setTimeout(() => {
				r({
					type: "DECREASE_NOTIFICATION_SECOND",
					payload: {
						id: e.id,
						seconds: e.seconds,
						resource: e.resource
					}
				});
			}, 1e3));
		}
	}, "cancelNotification");
	return (0, import_react.useEffect)(() => {
		a();
	}, [e]), null;
}, "UndoableQueue");
var Dc = o(({ children: e, Layout: t, Sider: r, Header: s, Title: n, Footer: i, OffLayoutArea: a }) => {
	let { Layout: u, Footer: c, Header: p, Sider: l, Title: m, OffLayoutArea: y } = ge();
	return import_react.createElement(t ?? u, {
		Sider: r ?? l,
		Header: s ?? p,
		Footer: i ?? c,
		Title: n ?? m,
		OffLayoutArea: a ?? y
	}, e, import_react.createElement(Uc, null));
}, "LayoutWrapper"), Uc = o(() => {
	let { Prompt: e } = pe(), t = z(), { warnWhen: r, setWarnWhen: s } = vt(), n = o((i) => (i.preventDefault(), i.returnValue = t("warnWhenUnsavedChanges", "Are you sure you want to leave? You have unsaved changes."), i.returnValue), "warnWhenListener");
	return (0, import_react.useEffect)(() => (r && window.addEventListener("beforeunload", n), window.removeEventListener("beforeunload", n)), [r]), import_react.createElement(e, {
		when: r,
		message: t("warnWhenUnsavedChanges", "Are you sure you want to leave? You have unsaved changes."),
		setWarnWhen: s
	});
}, "UnsavedPrompt");
function Ec({ redirectOnFail: e = !0, appendCurrentPathToQuery: t = !0, children: r, fallback: s, loading: n, params: i }) {
	var C;
	let a = ie(), u = oe(), c = !!(a != null && a.isProvided), p = !!(a != null && a.isLegacy), l = u === "legacy", m = Te(), y = Pe(), { useLocation: d } = pe(), T = d(), { isFetching: x, isSuccess: v, data: { authenticated: f, redirectTo: P } = {} } = wr({
		v3LegacyAuthProviderCompatible: p,
		params: i
	}), M = c ? p ? v : f : !0;
	if (!c) return import_react.createElement(import_react.Fragment, null, r ?? null);
	if (x) return import_react.createElement(import_react.Fragment, null, n ?? null);
	if (M) return import_react.createElement(import_react.Fragment, null, r ?? null);
	if (typeof s < "u") return import_react.createElement(import_react.Fragment, null, s ?? null);
	let Q = p ? typeof e == "string" ? e : "/login" : typeof e == "string" ? e : P, g = `${l ? T == null ? void 0 : T.pathname : m.pathname}`.replace(/(\?.*|#.*)$/, "");
	if (Q) {
		if (l) {
			let D = t ? `?to=${encodeURIComponent(g)}` : "";
			return import_react.createElement(Mc, { to: `${Q}${D}` });
		}
		let h = (C = m.params) != null && C.to ? m.params.to : y({
			to: g,
			options: { keepQuery: !0 },
			type: "path"
		});
		return import_react.createElement(Lc, { config: {
			to: Q,
			query: t && (h ?? "").length > 1 ? { to: h } : void 0,
			type: "replace"
		} });
	}
	return null;
}
o(Ec, "Authenticated");
var Lc = o(({ config: e }) => {
	let t = Pe();
	return import_react.useEffect(() => {
		t(e);
	}, [t, e]), null;
}, "Redirect"), Mc = o(({ to: e }) => {
	let { replace: t } = he();
	return import_react.useEffect(() => {
		t(e);
	}, [t, e]), null;
}, "RedirectLegacy");
var Vo = o(() => {
	let { useLocation: e } = pe(), { checkAuth: t } = xe(), r = e();
	return (0, import_react.useEffect)(() => {
		t?.().catch(() => !1);
	}, [r == null ? void 0 : r.pathname]), null;
}, "RouteChangeHandler");
var Sc = o(({ resource: e, action: t, params: r, fallback: s, onUnauthorized: n, children: i, queryOptions: a, ...u }) => {
	let { id: c, resource: p, action: l = "" } = qe({
		resource: e,
		id: r == null ? void 0 : r.id
	}), m = t ?? l, y = r ?? {
		id: c,
		resource: p
	}, { data: d } = Ar({
		resource: p == null ? void 0 : p.name,
		action: m,
		params: y,
		queryOptions: a
	});
	return (0, import_react.useEffect)(() => {
		n && (d == null ? void 0 : d.can) === !1 && n({
			resource: p == null ? void 0 : p.name,
			action: m,
			reason: d == null ? void 0 : d.reason,
			params: y
		});
	}, [d == null ? void 0 : d.can]), d != null && d.can ? import_react.isValidElement(i) ? import_react.cloneElement(i, u) : import_react.createElement(import_react.Fragment, null, i) : (d == null ? void 0 : d.can) === !1 ? import_react.createElement(import_react.Fragment, null, s ?? null) : null;
}, "CanAccess");
var ta = [
	`
    .bg-top-announcement {
        border-bottom: 1px solid rgba(71, 235, 235, 0.15);
        background: radial-gradient(
                218.19% 111.8% at 0% 0%,
                rgba(71, 235, 235, 0.1) 0%,
                rgba(71, 235, 235, 0.2) 100%
            ),
            #14141f;
    }
    `,
	`
    .top-announcement-mask {
        mask-image: url(https://refine.ams3.cdn.digitaloceanspaces.com/website/static/assets/hexagon.svg);
        -webkit-mask-image: url(https://refine.ams3.cdn.digitaloceanspaces.com/website/static/assets/hexagon.svg);
        mask-repeat: repeat;
        -webkit-mask-repeat: repeat;
        background: rgba(71, 235, 235, 0.25);
    }
    `,
	`
    .banner {
        display: flex;
        @media (max-width: 1000px) {
            display: none;
        }
    }`,
	`
    .gh-link, .gh-link:hover, .gh-link:active, .gh-link:visited, .gh-link:focus {
        text-decoration: none;
        z-index: 9;
    }
    `,
	`
    @keyframes top-announcement-glow {
        0% {
            opacity: 1;
        }

        100% {
            opacity: 0;
        }
    }
    `
];
var Ac = "If you find Refine useful, you can contribute to its growth by giving it a star on GitHub", Fc = o(({ containerStyle: e }) => ((0, import_react.useEffect)(() => {
	let t = document.createElement("style");
	document.head.appendChild(t), ta.forEach((r) => {
		var s;
		return (s = t.sheet) == null ? void 0 : s.insertRule(r, t.sheet.cssRules.length);
	});
}, []), import_react.createElement("div", {
	className: "banner bg-top-announcement",
	style: {
		width: "100%",
		height: "48px"
	}
}, import_react.createElement("div", { style: {
	position: "relative",
	display: "flex",
	justifyContent: "center",
	alignItems: "center",
	paddingLeft: "200px",
	width: "100%",
	maxWidth: "100vw",
	height: "100%",
	borderBottom: "1px solid #47ebeb26",
	...e
} }, import_react.createElement("div", {
	className: "top-announcement-mask",
	style: {
		position: "absolute",
		left: 0,
		top: 0,
		width: "100%",
		height: "100%",
		borderBottom: "1px solid #47ebeb26"
	}
}, import_react.createElement("div", { style: {
	position: "relative",
	width: "960px",
	height: "100%",
	display: "flex",
	justifyContent: "space-between",
	margin: "0 auto"
} }, import_react.createElement("div", { style: {
	width: "calc(50% - 300px)",
	height: "100%",
	position: "relative"
} }, import_react.createElement(Hr, {
	style: {
		animationDelay: "1.5s",
		position: "absolute",
		top: "2px",
		right: "220px"
	},
	id: "1"
}), import_react.createElement(Hr, {
	style: {
		animationDelay: "1s",
		position: "absolute",
		top: "8px",
		right: "100px",
		transform: "rotate(180deg)"
	},
	id: "2"
}), import_react.createElement(ra, {
	style: {
		position: "absolute",
		right: "10px"
	},
	id: "3"
})), import_react.createElement("div", { style: {
	width: "calc(50% - 300px)",
	height: "100%",
	position: "relative"
} }, import_react.createElement(Hr, {
	style: {
		animationDelay: "2s",
		position: "absolute",
		top: "6px",
		right: "180px",
		transform: "rotate(180deg)"
	},
	id: "4"
}), import_react.createElement(Hr, {
	style: {
		animationDelay: "0.5s",
		transitionDelay: "1.3s",
		position: "absolute",
		top: "2px",
		right: "40px"
	},
	id: "5"
}), import_react.createElement(ra, {
	style: {
		position: "absolute",
		right: "-70px"
	},
	id: "6"
})))), import_react.createElement(Qc, { text: Ac })))), "GitHubBanner"), Qc = o(({ text: e }) => import_react.createElement("a", {
	className: "gh-link",
	href: "https://s.refine.dev/github-support",
	target: "_blank",
	rel: "noreferrer",
	style: {
		position: "absolute",
		height: "100%",
		padding: "0 60px",
		display: "flex",
		flexWrap: "nowrap",
		whiteSpace: "nowrap",
		justifyContent: "center",
		alignItems: "center",
		backgroundImage: "linear-gradient(90deg, rgba(31, 63, 72, 0.00) 0%, #1F3F48 10%, #1F3F48 90%, rgba(31, 63, 72, 0.00) 100%)"
	}
}, import_react.createElement("div", { style: {
	color: "#fff",
	display: "flex",
	flexDirection: "row",
	gap: "8px"
} }, import_react.createElement("span", { style: {
	display: "flex",
	flexDirection: "row",
	justifyContent: "center",
	alignItems: "center"
} }, "⭐️"), import_react.createElement("span", {
	className: "text",
	style: {
		fontSize: "16px",
		lineHeight: "24px"
	}
}, e), import_react.createElement("span", { style: {
	display: "flex",
	flexDirection: "row",
	justifyContent: "center",
	alignItems: "center"
} }, "⭐️"))), "Text"), Hr = o(({ style: e, ...t }) => import_react.createElement("svg", {
	xmlns: "http://www.w3.org/2000/svg",
	width: 80,
	height: 40,
	fill: "none",
	style: {
		opacity: 1,
		animation: "top-announcement-glow 1s ease-in-out infinite alternate",
		...e
	}
}, import_react.createElement("circle", {
	cx: 40,
	r: 40,
	fill: `url(#${t.id}-a)`,
	fillOpacity: .5
}), import_react.createElement("defs", null, import_react.createElement("radialGradient", {
	id: `${t.id}-a`,
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "matrix(0 40 -40 0 40 0)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", { stopColor: "#47EBEB" }), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#47EBEB",
	stopOpacity: 0
})))), "GlowSmall"), ra = o(({ style: e, ...t }) => import_react.createElement("svg", {
	xmlns: "http://www.w3.org/2000/svg",
	width: 120,
	height: 48,
	fill: "none",
	...t,
	style: {
		opacity: 1,
		animation: "top-announcement-glow 1s ease-in-out infinite alternate",
		...e
	}
}, import_react.createElement("circle", {
	cx: 60,
	cy: 24,
	r: 60,
	fill: `url(#${t.id}-a)`,
	fillOpacity: .5
}), import_react.createElement("defs", null, import_react.createElement("radialGradient", {
	id: `${t.id}-a`,
	cx: 0,
	cy: 0,
	r: 1,
	gradientTransform: "matrix(0 60 -60 0 60 24)",
	gradientUnits: "userSpaceOnUse"
}, import_react.createElement("stop", { stopColor: "#47EBEB" }), import_react.createElement("stop", {
	offset: 1,
	stopColor: "#47EBEB",
	stopOpacity: 0
})))), "GlowBig");
var Vc = o(({ status: e, elements: { success: t = import_react.createElement($r, {
	translationKey: "autoSave.success",
	defaultMessage: "saved"
}), error: r = import_react.createElement($r, {
	translationKey: "autoSave.error",
	defaultMessage: "auto save failure"
}), loading: s = import_react.createElement($r, {
	translationKey: "autoSave.loading",
	defaultMessage: "saving..."
}), idle: n = import_react.createElement($r, {
	translationKey: "autoSave.idle",
	defaultMessage: "waiting for changes"
}) } = {} }) => {
	switch (e) {
		case "success": return import_react.createElement(import_react.Fragment, null, t);
		case "error": return import_react.createElement(import_react.Fragment, null, r);
		case "loading": return import_react.createElement(import_react.Fragment, null, s);
		default: return import_react.createElement(import_react.Fragment, null, n);
	}
}, "AutoSaveIndicator"), $r = o(({ translationKey: e, defaultMessage: t }) => {
	let r = z();
	return import_react.createElement("span", null, r(e, t));
}, "Message");
//#endregion
export { ct as AccessControlContext, Os as ActionTypes, ac as AuthPage, Ec as Authenticated, Vc as AutoSaveIndicator, Sc as CanAccess, sc as ErrorComponent, Fc as GitHubBanner, Xe as I18nContext, Xe as TranslationContext, wt as KeyBuilder, Dc as LayoutWrapper, Io as Link, Yr as LoginPage, Zu as MetaContextProvider, Qo as ReadyPage, Rc as Refine, Rt as ResourceContext, Vo as RouteChangeHandler, un as UndoableQueue, mc as WelcomePage, is as createTreeView, Da as file2Base64, Cr as flattenObjectKeys, ls as generateDefaultDocumentTitle, va as getDefaultFilter, ba as getDefaultSortOrder, Tr as getNextPageParam, xr as getPreviousPageParam, es as handleUseParams, sr as importCSVMapper, nt as keys, hr as legacyResourceTransform, as as matchResourceFromRoute, vr as parseTableParams, Ca as parseTableParamsFromQuery, ee as pickDataProvider, I as pickNotDeprecated, Ts as propertyPathToArray, ts as queryKeys, yr as routeGenerator, Er as setInitialFilters, Lr as setInitialSorters, Dr as stringifyTableParams, St as unionFilters, Ur as unionSorters, ie as useActiveAuthProvider, li as useApiUrl, Va as useAuthenticated, Mo as useBack, fb as useBreadcrumb, Ar as useCan, cC as useCanWithoutCache, ut as useCancelNotification, Na as useCheckError, Jv as useCloneButton, Xt as useCreate, qv as useCreateButton, bo as useCreateMany, yi as useCustom, xi as useCustomMutation, le as useDataProvider, Po as useDelete, qu as useDeleteButton, di as useDeleteMany, Yv as useEditButton, fP as useExport, rD as useExportButton, lo as useForgotPassword, RP as useForm, no as useGetIdentity, Lo as useGetLocale, Ut as useGetToPath, Pe as useGo, Ce as useHandleNotification, mR as useImport, oD as useImportButton, bi as useInfiniteList, ke as useInvalidate, Dt as useInvalidateAuthStore, wr as useIsAuthenticated, yo as useIsExistAuthentication, Z as useKeys, yt as useLink, $t as useList, eD as useListButton, sn as useLiveMode, fe as useLoadingOvertime, Je as useLog, eb as useLogList, Ht as useLogin, Mr as useLogout, go as useMany, zu as useMenu, ue as useMeta, Br as useMetaContext, TR as useModal, _e as useMutationMode, he as useNavigation, He as useNotification, Re as useOnError, zt as useOne, vo as useParse, Te as useParsed, Ua as usePermissions, Ye as usePublish, fn as useRedirectionAfterSubmission, ge as useRefineContext, kt as useRefineOptions, tc as useRefreshButton, co as useRegister, q as useResource, qe as useResourceParams, Pt as useResourceSubscription, rn as useResourceWithRoute, pe as useRouterContext, oe as useRouterType, tD as useSaveButton, PC as useSelect, Eo as useSetLocale, nR as useShow, Zv as useShowButton, ph as useSubscription, to as useSyncWithLocation, IC as useTable, Ta as useTitle, Du as useToPath, z as useTranslate, tP as useTranslation, To as useUpdate, ii as useUpdateMany, fo as useUpdatePassword, ht as useUserFriendlyName, vt as useWarnAboutChange, nr as userFriendlyResourceName };

//# sourceMappingURL=@refinedev_core.js.map