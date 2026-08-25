import { t as __commonJSMin } from "./chunk-YKewjYmz.js";
//#region ../../node_modules/micromark/dist/constant/assign.js
var require_assign = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = Object.assign;
}));
//#endregion
//#region ../../node_modules/micromark/dist/constant/has-own-property.js
var require_has_own_property = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = {}.hasOwnProperty;
}));
//#endregion
//#region ../../node_modules/micromark/dist/constant/from-char-code.js
var require_from_char_code = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = String.fromCharCode;
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/markdown-line-ending.js
var require_markdown_line_ending = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function markdownLineEnding(code) {
		return code < -2;
	}
	module.exports = markdownLineEnding;
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/markdown-space.js
var require_markdown_space = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function markdownSpace(code) {
		return code === -2 || code === -1 || code === 32;
	}
	module.exports = markdownSpace;
}));
//#endregion
//#region ../../node_modules/micromark/dist/tokenize/factory-space.js
var require_factory_space = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var markdownSpace = require_markdown_space();
	function spaceFactory(effects, ok, type, max) {
		var limit = max ? max - 1 : Infinity;
		var size = 0;
		return start;
		function start(code) {
			if (markdownSpace(code)) {
				effects.enter(type);
				return prefix(code);
			}
			return ok(code);
		}
		function prefix(code) {
			if (markdownSpace(code) && size++ < limit) {
				effects.consume(code);
				return prefix;
			}
			effects.exit(type);
			return ok(code);
		}
	}
	module.exports = spaceFactory;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/size-chunks.js
var require_size_chunks = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function sizeChunks(chunks) {
		var index = -1;
		var size = 0;
		while (++index < chunks.length) size += typeof chunks[index] === "string" ? chunks[index].length : 1;
		return size;
	}
	module.exports = sizeChunks;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/prefix-size.js
var require_prefix_size = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var sizeChunks = require_size_chunks();
	function prefixSize(events, type) {
		var tail = events[events.length - 1];
		if (!tail || tail[1].type !== type) return 0;
		return sizeChunks(tail[2].sliceStream(tail[1]));
	}
	module.exports = prefixSize;
}));
//#endregion
//#region ../../node_modules/micromark/dist/constant/splice.js
var require_splice = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = [].splice;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/chunked-splice.js
var require_chunked_splice = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var splice = require_splice();
	function chunkedSplice(list, start, remove, items) {
		var end = list.length;
		var chunkStart = 0;
		var parameters;
		if (start < 0) start = -start > end ? 0 : end + start;
		else start = start > end ? end : start;
		remove = remove > 0 ? remove : 0;
		if (items.length < 1e4) {
			parameters = Array.from(items);
			parameters.unshift(start, remove);
			splice.apply(list, parameters);
		} else {
			if (remove) splice.apply(list, [start, remove]);
			while (chunkStart < items.length) {
				parameters = items.slice(chunkStart, chunkStart + 1e4);
				parameters.unshift(start, 0);
				splice.apply(list, parameters);
				chunkStart += 1e4;
				start += 1e4;
			}
		}
	}
	module.exports = chunkedSplice;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/shallow.js
var require_shallow = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var assign = require_assign();
	function shallow(object) {
		return assign({}, object);
	}
	module.exports = shallow;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/miniflat.js
var require_miniflat = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function miniflat(value) {
		return value === null || value === void 0 ? [] : "length" in value ? value : [value];
	}
	module.exports = miniflat;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/combine-extensions.js
var require_combine_extensions = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var hasOwnProperty = require_has_own_property();
	var chunkedSplice = require_chunked_splice();
	var miniflat = require_miniflat();
	function combineExtensions(extensions) {
		var all = {};
		var index = -1;
		while (++index < extensions.length) extension(all, extensions[index]);
		return all;
	}
	function extension(all, extension) {
		var hook;
		var left;
		var right;
		var code;
		for (hook in extension) {
			left = hasOwnProperty.call(all, hook) ? all[hook] : all[hook] = {};
			right = extension[hook];
			for (code in right) left[code] = constructs(miniflat(right[code]), hasOwnProperty.call(left, code) ? left[code] : []);
		}
	}
	function constructs(list, existing) {
		var index = -1;
		var before = [];
		while (++index < list.length) (list[index].add === "after" ? existing : before).push(list[index]);
		chunkedSplice(existing, 0, 0, before);
		return existing;
	}
	module.exports = combineExtensions;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/resolve-all.js
var require_resolve_all = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function resolveAll(constructs, events, context) {
		var called = [];
		var index = -1;
		var resolve;
		while (++index < constructs.length) {
			resolve = constructs[index].resolveAll;
			if (resolve && called.indexOf(resolve) < 0) {
				events = resolve(events, context);
				called.push(resolve);
			}
		}
		return events;
	}
	module.exports = resolveAll;
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/markdown-line-ending-or-space.js
var require_markdown_line_ending_or_space = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function markdownLineEndingOrSpace(code) {
		return code < 0 || code === 32;
	}
	module.exports = markdownLineEndingOrSpace;
}));
//#endregion
//#region ../../node_modules/micromark/dist/constant/unicode-punctuation-regex.js
var require_unicode_punctuation_regex = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = /[!-\/:-@\[-`\{-~\xA1\xA7\xAB\xB6\xB7\xBB\xBF\u037E\u0387\u055A-\u055F\u0589\u058A\u05BE\u05C0\u05C3\u05C6\u05F3\u05F4\u0609\u060A\u060C\u060D\u061B\u061E\u061F\u066A-\u066D\u06D4\u0700-\u070D\u07F7-\u07F9\u0830-\u083E\u085E\u0964\u0965\u0970\u09FD\u0A76\u0AF0\u0C77\u0C84\u0DF4\u0E4F\u0E5A\u0E5B\u0F04-\u0F12\u0F14\u0F3A-\u0F3D\u0F85\u0FD0-\u0FD4\u0FD9\u0FDA\u104A-\u104F\u10FB\u1360-\u1368\u1400\u166E\u169B\u169C\u16EB-\u16ED\u1735\u1736\u17D4-\u17D6\u17D8-\u17DA\u1800-\u180A\u1944\u1945\u1A1E\u1A1F\u1AA0-\u1AA6\u1AA8-\u1AAD\u1B5A-\u1B60\u1BFC-\u1BFF\u1C3B-\u1C3F\u1C7E\u1C7F\u1CC0-\u1CC7\u1CD3\u2010-\u2027\u2030-\u2043\u2045-\u2051\u2053-\u205E\u207D\u207E\u208D\u208E\u2308-\u230B\u2329\u232A\u2768-\u2775\u27C5\u27C6\u27E6-\u27EF\u2983-\u2998\u29D8-\u29DB\u29FC\u29FD\u2CF9-\u2CFC\u2CFE\u2CFF\u2D70\u2E00-\u2E2E\u2E30-\u2E4F\u2E52\u3001-\u3003\u3008-\u3011\u3014-\u301F\u3030\u303D\u30A0\u30FB\uA4FE\uA4FF\uA60D-\uA60F\uA673\uA67E\uA6F2-\uA6F7\uA874-\uA877\uA8CE\uA8CF\uA8F8-\uA8FA\uA8FC\uA92E\uA92F\uA95F\uA9C1-\uA9CD\uA9DE\uA9DF\uAA5C-\uAA5F\uAADE\uAADF\uAAF0\uAAF1\uABEB\uFD3E\uFD3F\uFE10-\uFE19\uFE30-\uFE52\uFE54-\uFE61\uFE63\uFE68\uFE6A\uFE6B\uFF01-\uFF03\uFF05-\uFF0A\uFF0C-\uFF0F\uFF1A\uFF1B\uFF1F\uFF20\uFF3B-\uFF3D\uFF3F\uFF5B\uFF5D\uFF5F-\uFF65]/;
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/regex-check.js
var require_regex_check = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var fromCharCode = require_from_char_code();
	function regexCheck(regex) {
		return check;
		function check(code) {
			return regex.test(fromCharCode(code));
		}
	}
	module.exports = regexCheck;
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/unicode-punctuation.js
var require_unicode_punctuation = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var unicodePunctuationRegex = require_unicode_punctuation_regex();
	module.exports = require_regex_check()(unicodePunctuationRegex);
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/unicode-whitespace.js
var require_unicode_whitespace = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_regex_check()(/\s/);
}));
//#endregion
//#region ../../node_modules/micromark/dist/util/classify-character.js
var require_classify_character = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var markdownLineEndingOrSpace = require_markdown_line_ending_or_space();
	var unicodePunctuation = require_unicode_punctuation();
	var unicodeWhitespace = require_unicode_whitespace();
	function classifyCharacter(code) {
		if (code === null || markdownLineEndingOrSpace(code) || unicodeWhitespace(code)) return 1;
		if (unicodePunctuation(code)) return 2;
	}
	module.exports = classifyCharacter;
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/ascii-alpha.js
var require_ascii_alpha = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_regex_check()(/[A-Za-z]/);
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/ascii-alphanumeric.js
var require_ascii_alphanumeric = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_regex_check()(/[\dA-Za-z]/);
}));
//#endregion
//#region ../../node_modules/micromark/dist/character/ascii-control.js
var require_ascii_control = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	function asciiControl(code) {
		return code < 32 || code === 127;
	}
	module.exports = asciiControl;
}));
//#endregion
//#region ../../node_modules/unist-util-is/convert.js
var require_convert = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = convert;
	function convert(test) {
		if (test == null) return ok;
		if (typeof test === "string") return typeFactory(test);
		if (typeof test === "object") return "length" in test ? anyFactory(test) : allFactory(test);
		if (typeof test === "function") return test;
		throw new Error("Expected function, string, or object as test");
	}
	function allFactory(test) {
		return all;
		function all(node) {
			var key;
			for (key in test) if (node[key] !== test[key]) return false;
			return true;
		}
	}
	function anyFactory(tests) {
		var checks = [];
		var index = -1;
		while (++index < tests.length) checks[index] = convert(tests[index]);
		return any;
		function any() {
			var index = -1;
			while (++index < checks.length) if (checks[index].apply(this, arguments)) return true;
			return false;
		}
	}
	function typeFactory(test) {
		return type;
		function type(node) {
			return Boolean(node && node.type === test);
		}
	}
	function ok() {
		return true;
	}
}));
//#endregion
//#region ../../node_modules/unist-util-visit-parents/color.browser.js
var require_color_browser = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = identity;
	function identity(d) {
		return d;
	}
}));
//#endregion
//#region ../../node_modules/unist-util-visit-parents/index.js
var require_unist_util_visit_parents = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = visitParents;
	var convert = require_convert();
	var color = require_color_browser();
	var CONTINUE = true;
	var SKIP = "skip";
	var EXIT = false;
	visitParents.CONTINUE = CONTINUE;
	visitParents.SKIP = SKIP;
	visitParents.EXIT = EXIT;
	function visitParents(tree, test, visitor, reverse) {
		var step;
		var is;
		if (typeof test === "function" && typeof visitor !== "function") {
			reverse = visitor;
			visitor = test;
			test = null;
		}
		is = convert(test);
		step = reverse ? -1 : 1;
		factory(tree, null, [])();
		function factory(node, index, parents) {
			var value = typeof node === "object" && node !== null ? node : {};
			var name;
			if (typeof value.type === "string") {
				name = typeof value.tagName === "string" ? value.tagName : typeof value.name === "string" ? value.name : void 0;
				visit.displayName = "node (" + color(value.type + (name ? "<" + name + ">" : "")) + ")";
			}
			return visit;
			function visit() {
				var grandparents = parents.concat(node);
				var result = [];
				var subresult;
				var offset;
				if (!test || is(node, index, parents[parents.length - 1] || null)) {
					result = toResult(visitor(node, parents));
					if (result[0] === EXIT) return result;
				}
				if (node.children && result[0] !== SKIP) {
					offset = (reverse ? node.children.length : -1) + step;
					while (offset > -1 && offset < node.children.length) {
						subresult = factory(node.children[offset], offset, grandparents)();
						if (subresult[0] === EXIT) return subresult;
						offset = typeof subresult[1] === "number" ? subresult[1] : offset + step;
					}
				}
				return result;
			}
		}
	}
	function toResult(value) {
		if (value !== null && typeof value === "object" && "length" in value) return value;
		if (typeof value === "number") return [CONTINUE, value];
		return [value];
	}
}));
//#endregion
export { require_assign as C, require_has_own_property as S, require_size_chunks as _, require_ascii_alpha as a, require_markdown_line_ending as b, require_unicode_punctuation as c, require_resolve_all as d, require_combine_extensions as f, require_prefix_size as g, require_chunked_splice as h, require_ascii_alphanumeric as i, require_regex_check as l, require_shallow as m, require_convert as n, require_classify_character as o, require_miniflat as p, require_ascii_control as r, require_unicode_whitespace as s, require_unist_util_visit_parents as t, require_markdown_line_ending_or_space as u, require_factory_space as v, require_from_char_code as x, require_markdown_space as y };

//# sourceMappingURL=unist-util-visit-parents-BPHHVsVs.js.map