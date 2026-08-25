import { t as __commonJSMin } from "./chunk-YKewjYmz.js";
import { a as require_ascii_alpha, b as require_markdown_line_ending, c as require_unicode_punctuation, d as require_resolve_all, f as require_combine_extensions, g as require_prefix_size, h as require_chunked_splice, i as require_ascii_alphanumeric, m as require_shallow, n as require_convert, o as require_classify_character, r as require_ascii_control, s as require_unicode_whitespace, t as require_unist_util_visit_parents, u as require_markdown_line_ending_or_space, v as require_factory_space } from "./unist-util-visit-parents-BPHHVsVs.js";
//#region ../../node_modules/micromark-extension-gfm-autolink-literal/syntax.js
var require_syntax$3 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var asciiAlpha = require_ascii_alpha();
	var asciiAlphanumeric = require_ascii_alphanumeric();
	var asciiControl = require_ascii_control();
	var markdownLineEnding = require_markdown_line_ending();
	var unicodePunctuation = require_unicode_punctuation();
	var unicodeWhitespace = require_unicode_whitespace();
	var www = {
		tokenize: tokenizeWww,
		partial: true
	};
	var domain = {
		tokenize: tokenizeDomain,
		partial: true
	};
	var path = {
		tokenize: tokenizePath,
		partial: true
	};
	var punctuation = {
		tokenize: tokenizePunctuation,
		partial: true
	};
	var namedCharacterReference = {
		tokenize: tokenizeNamedCharacterReference,
		partial: true
	};
	var wwwAutolink = {
		tokenize: tokenizeWwwAutolink,
		previous: previousWww
	};
	var httpAutolink = {
		tokenize: tokenizeHttpAutolink,
		previous: previousHttp
	};
	var emailAutolink = {
		tokenize: tokenizeEmailAutolink,
		previous: previousEmail
	};
	var text = {};
	exports.text = text;
	var code = 48;
	while (code < 123) {
		text[code] = emailAutolink;
		code++;
		if (code === 58) code = 65;
		else if (code === 91) code = 97;
	}
	text[43] = emailAutolink;
	text[45] = emailAutolink;
	text[46] = emailAutolink;
	text[95] = emailAutolink;
	text[72] = [emailAutolink, httpAutolink];
	text[104] = [emailAutolink, httpAutolink];
	text[87] = [emailAutolink, wwwAutolink];
	text[119] = [emailAutolink, wwwAutolink];
	function tokenizeEmailAutolink(effects, ok, nok) {
		var self = this;
		var hasDot;
		return start;
		function start(code) {
			/* istanbul ignore next - hooks. */
			if (!gfmAtext(code) || !previousEmail(self.previous) || previous(self.events)) return nok(code);
			effects.enter("literalAutolink");
			effects.enter("literalAutolinkEmail");
			return atext(code);
		}
		function atext(code) {
			if (gfmAtext(code)) {
				effects.consume(code);
				return atext;
			}
			if (code === 64) {
				effects.consume(code);
				return label;
			}
			return nok(code);
		}
		function label(code) {
			if (code === 46) return effects.check(punctuation, done, dotContinuation)(code);
			if (code === 45 || code === 95) return effects.check(punctuation, nok, dashOrUnderscoreContinuation)(code);
			if (asciiAlphanumeric(code)) {
				effects.consume(code);
				return label;
			}
			return done(code);
		}
		function dotContinuation(code) {
			effects.consume(code);
			hasDot = true;
			return label;
		}
		function dashOrUnderscoreContinuation(code) {
			effects.consume(code);
			return afterDashOrUnderscore;
		}
		function afterDashOrUnderscore(code) {
			if (code === 46) return effects.check(punctuation, nok, dotContinuation)(code);
			return label(code);
		}
		function done(code) {
			if (hasDot) {
				effects.exit("literalAutolinkEmail");
				effects.exit("literalAutolink");
				return ok(code);
			}
			return nok(code);
		}
	}
	function tokenizeWwwAutolink(effects, ok, nok) {
		var self = this;
		return start;
		function start(code) {
			/* istanbul ignore next - hooks. */
			if (code !== 87 && code - 32 !== 87 || !previousWww(self.previous) || previous(self.events)) return nok(code);
			effects.enter("literalAutolink");
			effects.enter("literalAutolinkWww");
			return effects.check(www, effects.attempt(domain, effects.attempt(path, done), nok), nok)(code);
		}
		function done(code) {
			effects.exit("literalAutolinkWww");
			effects.exit("literalAutolink");
			return ok(code);
		}
	}
	function tokenizeHttpAutolink(effects, ok, nok) {
		var self = this;
		return start;
		function start(code) {
			/* istanbul ignore next - hooks. */
			if (code !== 72 && code - 32 !== 72 || !previousHttp(self.previous) || previous(self.events)) return nok(code);
			effects.enter("literalAutolink");
			effects.enter("literalAutolinkHttp");
			effects.consume(code);
			return t1;
		}
		function t1(code) {
			if (code === 84 || code - 32 === 84) {
				effects.consume(code);
				return t2;
			}
			return nok(code);
		}
		function t2(code) {
			if (code === 84 || code - 32 === 84) {
				effects.consume(code);
				return p;
			}
			return nok(code);
		}
		function p(code) {
			if (code === 80 || code - 32 === 80) {
				effects.consume(code);
				return s;
			}
			return nok(code);
		}
		function s(code) {
			if (code === 83 || code - 32 === 83) {
				effects.consume(code);
				return colon;
			}
			return colon(code);
		}
		function colon(code) {
			if (code === 58) {
				effects.consume(code);
				return slash1;
			}
			return nok(code);
		}
		function slash1(code) {
			if (code === 47) {
				effects.consume(code);
				return slash2;
			}
			return nok(code);
		}
		function slash2(code) {
			if (code === 47) {
				effects.consume(code);
				return after;
			}
			return nok(code);
		}
		function after(code) {
			return asciiControl(code) || unicodeWhitespace(code) || unicodePunctuation(code) ? nok(code) : effects.attempt(domain, effects.attempt(path, done), nok)(code);
		}
		function done(code) {
			effects.exit("literalAutolinkHttp");
			effects.exit("literalAutolink");
			return ok(code);
		}
	}
	function tokenizeWww(effects, ok, nok) {
		return start;
		function start(code) {
			effects.consume(code);
			return w2;
		}
		function w2(code) {
			if (code === 87 || code - 32 === 87) {
				effects.consume(code);
				return w3;
			}
			return nok(code);
		}
		function w3(code) {
			if (code === 87 || code - 32 === 87) {
				effects.consume(code);
				return dot;
			}
			return nok(code);
		}
		function dot(code) {
			if (code === 46) {
				effects.consume(code);
				return after;
			}
			return nok(code);
		}
		function after(code) {
			return code === null || markdownLineEnding(code) ? nok(code) : ok(code);
		}
	}
	function tokenizeDomain(effects, ok, nok) {
		var hasUnderscoreInLastSegment;
		var hasUnderscoreInLastLastSegment;
		return domain;
		function domain(code) {
			if (code === 38) return effects.check(namedCharacterReference, done, punctuationContinuation)(code);
			if (code === 46 || code === 95) return effects.check(punctuation, done, punctuationContinuation)(code);
			if (asciiControl(code) || unicodeWhitespace(code) || code !== 45 && unicodePunctuation(code)) return done(code);
			effects.consume(code);
			return domain;
		}
		function punctuationContinuation(code) {
			if (code === 46) {
				hasUnderscoreInLastLastSegment = hasUnderscoreInLastSegment;
				hasUnderscoreInLastSegment = void 0;
				effects.consume(code);
				return domain;
			}
			if (code === 95) hasUnderscoreInLastSegment = true;
			effects.consume(code);
			return domain;
		}
		function done(code) {
			if (!hasUnderscoreInLastLastSegment && !hasUnderscoreInLastSegment) return ok(code);
			return nok(code);
		}
	}
	function tokenizePath(effects, ok) {
		var balance = 0;
		return inPath;
		function inPath(code) {
			if (code === 38) return effects.check(namedCharacterReference, ok, continuedPunctuation)(code);
			if (code === 40) balance++;
			if (code === 41) return effects.check(punctuation, parenAtPathEnd, continuedPunctuation)(code);
			if (pathEnd(code)) return ok(code);
			if (trailingPunctuation(code)) return effects.check(punctuation, ok, continuedPunctuation)(code);
			effects.consume(code);
			return inPath;
		}
		function continuedPunctuation(code) {
			effects.consume(code);
			return inPath;
		}
		function parenAtPathEnd(code) {
			balance--;
			return balance < 0 ? ok(code) : continuedPunctuation(code);
		}
	}
	function tokenizeNamedCharacterReference(effects, ok, nok) {
		return start;
		function start(code) {
			effects.consume(code);
			return inside;
		}
		function inside(code) {
			if (asciiAlpha(code)) {
				effects.consume(code);
				return inside;
			}
			if (code === 59) {
				effects.consume(code);
				return after;
			}
			return nok(code);
		}
		function after(code) {
			return pathEnd(code) ? ok(code) : nok(code);
		}
	}
	function tokenizePunctuation(effects, ok, nok) {
		return start;
		function start(code) {
			effects.consume(code);
			return after;
		}
		function after(code) {
			if (trailingPunctuation(code)) {
				effects.consume(code);
				return after;
			}
			return pathEnd(code) ? ok(code) : nok(code);
		}
	}
	function trailingPunctuation(code) {
		return code === 33 || code === 34 || code === 39 || code === 41 || code === 42 || code === 44 || code === 46 || code === 58 || code === 59 || code === 60 || code === 63 || code === 95 || code === 126;
	}
	function pathEnd(code) {
		return code === null || code < 0 || code === 32 || code === 60;
	}
	function gfmAtext(code) {
		return code === 43 || code === 45 || code === 46 || code === 95 || asciiAlphanumeric(code);
	}
	function previousWww(code) {
		return code === null || code < 0 || code === 32 || code === 40 || code === 42 || code === 95 || code === 126;
	}
	function previousHttp(code) {
		return code === null || !asciiAlpha(code);
	}
	function previousEmail(code) {
		return code !== 47 && previousHttp(code);
	}
	function previous(events) {
		var index = events.length;
		while (index--) if ((events[index][1].type === "labelLink" || events[index][1].type === "labelImage") && !events[index][1]._balanced) return true;
	}
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-autolink-literal/index.js
var require_micromark_extension_gfm_autolink_literal = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_syntax$3();
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-strikethrough/index.js
var require_micromark_extension_gfm_strikethrough = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = create;
	var classifyCharacter = require_classify_character();
	var chunkedSplice = require_chunked_splice();
	var resolveAll = require_resolve_all();
	var shallow = require_shallow();
	function create(options) {
		var single = (options || {}).singleTilde;
		var tokenizer = {
			tokenize: tokenizeStrikethrough,
			resolveAll: resolveAllStrikethrough
		};
		if (single === null || single === void 0) single = true;
		return {
			text: { 126: tokenizer },
			insideSpan: { null: tokenizer }
		};
		function resolveAllStrikethrough(events, context) {
			var index = -1;
			var strikethrough;
			var text;
			var open;
			var nextEvents;
			while (++index < events.length) if (events[index][0] === "enter" && events[index][1].type === "strikethroughSequenceTemporary" && events[index][1]._close) {
				open = index;
				while (open--) if (events[open][0] === "exit" && events[open][1].type === "strikethroughSequenceTemporary" && events[open][1]._open && events[index][1].end.offset - events[index][1].start.offset === events[open][1].end.offset - events[open][1].start.offset) {
					events[index][1].type = "strikethroughSequence";
					events[open][1].type = "strikethroughSequence";
					strikethrough = {
						type: "strikethrough",
						start: shallow(events[open][1].start),
						end: shallow(events[index][1].end)
					};
					text = {
						type: "strikethroughText",
						start: shallow(events[open][1].end),
						end: shallow(events[index][1].start)
					};
					nextEvents = [
						[
							"enter",
							strikethrough,
							context
						],
						[
							"enter",
							events[open][1],
							context
						],
						[
							"exit",
							events[open][1],
							context
						],
						[
							"enter",
							text,
							context
						]
					];
					chunkedSplice(nextEvents, nextEvents.length, 0, resolveAll(context.parser.constructs.insideSpan.null, events.slice(open + 1, index), context));
					chunkedSplice(nextEvents, nextEvents.length, 0, [
						[
							"exit",
							text,
							context
						],
						[
							"enter",
							events[index][1],
							context
						],
						[
							"exit",
							events[index][1],
							context
						],
						[
							"exit",
							strikethrough,
							context
						]
					]);
					chunkedSplice(events, open - 1, index - open + 3, nextEvents);
					index = open + nextEvents.length - 2;
					break;
				}
			}
			return removeRemainingSequences(events);
		}
		function removeRemainingSequences(events) {
			var index = -1;
			var length = events.length;
			while (++index < length) if (events[index][1].type === "strikethroughSequenceTemporary") events[index][1].type = "data";
			return events;
		}
		function tokenizeStrikethrough(effects, ok, nok) {
			var previous = this.previous;
			var events = this.events;
			var size = 0;
			return start;
			function start(code) {
				if (code !== 126 || previous === 126 && events[events.length - 1][1].type !== "characterEscape") return nok(code);
				effects.enter("strikethroughSequenceTemporary");
				return more(code);
			}
			function more(code) {
				var before = classifyCharacter(previous);
				var token;
				var after;
				if (code === 126) {
					if (size > 1) return nok(code);
					effects.consume(code);
					size++;
					return more;
				}
				if (size < 2 && !single) return nok(code);
				token = effects.exit("strikethroughSequenceTemporary");
				after = classifyCharacter(code);
				token._open = !after || after === 2 && before;
				token._close = !before || before === 2 && after;
				return ok(code);
			}
		}
	}
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-table/syntax.js
var require_syntax$2 = /* @__PURE__ */ __commonJSMin(((exports) => {
	exports.flow = { null: {
		tokenize: tokenizeTable,
		resolve: resolveTable,
		interruptible: true
	} };
	var createSpace = require_factory_space();
	var setextUnderlineMini = {
		tokenize: tokenizeSetextUnderlineMini,
		partial: true
	};
	var nextPrefixedOrBlank = {
		tokenize: tokenizeNextPrefixedOrBlank,
		partial: true
	};
	function resolveTable(events, context) {
		var length = events.length;
		var index = -1;
		var token;
		var inHead;
		var inDelimiterRow;
		var inRow;
		var cell;
		var content;
		var text;
		var contentStart;
		var contentEnd;
		var cellStart;
		while (++index < length) {
			token = events[index][1];
			if (inRow) {
				if (token.type === "temporaryTableCellContent") {
					contentStart = contentStart || index;
					contentEnd = index;
				}
				if ((token.type === "tableCellDivider" || token.type === "tableRow") && contentEnd) {
					content = {
						type: "tableContent",
						start: events[contentStart][1].start,
						end: events[contentEnd][1].end
					};
					text = {
						type: "chunkText",
						start: content.start,
						end: content.end,
						contentType: "text"
					};
					events.splice(contentStart, contentEnd - contentStart + 1, [
						"enter",
						content,
						context
					], [
						"enter",
						text,
						context
					], [
						"exit",
						text,
						context
					], [
						"exit",
						content,
						context
					]);
					index -= contentEnd - contentStart - 3;
					length = events.length;
					contentStart = void 0;
					contentEnd = void 0;
				}
			}
			if (events[index][0] === "exit" && cellStart && cellStart + 1 < index && (token.type === "tableCellDivider" || token.type === "tableRow" && (cellStart + 3 < index || events[cellStart][1].type !== "whitespace"))) {
				cell = {
					type: inDelimiterRow ? "tableDelimiter" : inHead ? "tableHeader" : "tableData",
					start: events[cellStart][1].start,
					end: events[index][1].end
				};
				events.splice(index + (token.type === "tableCellDivider" ? 1 : 0), 0, [
					"exit",
					cell,
					context
				]);
				events.splice(cellStart, 0, [
					"enter",
					cell,
					context
				]);
				index += 2;
				length = events.length;
				cellStart = index + 1;
			}
			if (token.type === "tableRow") {
				inRow = events[index][0] === "enter";
				if (inRow) cellStart = index + 1;
			}
			if (token.type === "tableDelimiterRow") {
				inDelimiterRow = events[index][0] === "enter";
				if (inDelimiterRow) cellStart = index + 1;
			}
			if (token.type === "tableHead") inHead = events[index][0] === "enter";
		}
		return events;
	}
	function tokenizeTable(effects, ok, nok) {
		var align = [];
		var tableHeaderCount = 0;
		var seenDelimiter;
		var hasDash;
		return start;
		function start(code) {
			/* istanbul ignore if - used to be passed in beta micromark versions. */
			if (code === null || code === -5 || code === -4 || code === -3) return nok(code);
			effects.enter("table")._align = align;
			effects.enter("tableHead");
			effects.enter("tableRow");
			if (code === 124) return cellDividerHead(code);
			tableHeaderCount++;
			effects.enter("temporaryTableCellContent");
			return inCellContentHead(code);
		}
		function cellDividerHead(code) {
			effects.enter("tableCellDivider");
			effects.consume(code);
			effects.exit("tableCellDivider");
			seenDelimiter = true;
			return cellBreakHead;
		}
		function cellBreakHead(code) {
			if (code === null || code === -5 || code === -4 || code === -3) return atRowEndHead(code);
			if (code === -2 || code === -1 || code === 32) {
				effects.enter("whitespace");
				effects.consume(code);
				return inWhitespaceHead;
			}
			if (seenDelimiter) {
				seenDelimiter = void 0;
				tableHeaderCount++;
			}
			if (code === 124) return cellDividerHead(code);
			effects.enter("temporaryTableCellContent");
			return inCellContentHead(code);
		}
		function inWhitespaceHead(code) {
			if (code === -2 || code === -1 || code === 32) {
				effects.consume(code);
				return inWhitespaceHead;
			}
			effects.exit("whitespace");
			return cellBreakHead(code);
		}
		function inCellContentHead(code) {
			if (code === null || code < 0 || code === 32 || code === 124) {
				effects.exit("temporaryTableCellContent");
				return cellBreakHead(code);
			}
			effects.consume(code);
			return code === 92 ? inCellContentEscapeHead : inCellContentHead;
		}
		function inCellContentEscapeHead(code) {
			if (code === 92 || code === 124) {
				effects.consume(code);
				return inCellContentHead;
			}
			return inCellContentHead(code);
		}
		function atRowEndHead(code) {
			if (code === null) return nok(code);
			effects.exit("tableRow");
			effects.exit("tableHead");
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			return effects.check(setextUnderlineMini, nok, createSpace(effects, rowStartDelimiter, "linePrefix", 4));
		}
		function rowStartDelimiter(code) {
			if (code === null || code < 0 || code === 32) return nok(code);
			effects.enter("tableDelimiterRow");
			return atDelimiterRowBreak(code);
		}
		function atDelimiterRowBreak(code) {
			if (code === null || code === -5 || code === -4 || code === -3) return rowEndDelimiter(code);
			if (code === -2 || code === -1 || code === 32) {
				effects.enter("whitespace");
				effects.consume(code);
				return inWhitespaceDelimiter;
			}
			if (code === 45) {
				effects.enter("tableDelimiterFiller");
				effects.consume(code);
				hasDash = true;
				align.push(null);
				return inFillerDelimiter;
			}
			if (code === 58) {
				effects.enter("tableDelimiterAlignment");
				effects.consume(code);
				effects.exit("tableDelimiterAlignment");
				align.push("left");
				return afterLeftAlignment;
			}
			if (code === 124) {
				effects.enter("tableCellDivider");
				effects.consume(code);
				effects.exit("tableCellDivider");
				return atDelimiterRowBreak;
			}
			return nok(code);
		}
		function inWhitespaceDelimiter(code) {
			if (code === -2 || code === -1 || code === 32) {
				effects.consume(code);
				return inWhitespaceDelimiter;
			}
			effects.exit("whitespace");
			return atDelimiterRowBreak(code);
		}
		function inFillerDelimiter(code) {
			if (code === 45) {
				effects.consume(code);
				return inFillerDelimiter;
			}
			effects.exit("tableDelimiterFiller");
			if (code === 58) {
				effects.enter("tableDelimiterAlignment");
				effects.consume(code);
				effects.exit("tableDelimiterAlignment");
				align[align.length - 1] = align[align.length - 1] === "left" ? "center" : "right";
				return afterRightAlignment;
			}
			return atDelimiterRowBreak(code);
		}
		function afterLeftAlignment(code) {
			if (code === 45) {
				effects.enter("tableDelimiterFiller");
				effects.consume(code);
				hasDash = true;
				return inFillerDelimiter;
			}
			return nok(code);
		}
		function afterRightAlignment(code) {
			if (code === null || code === -5 || code === -4 || code === -3) return rowEndDelimiter(code);
			if (code === -2 || code === -1 || code === 32) {
				effects.enter("whitespace");
				effects.consume(code);
				return inWhitespaceDelimiter;
			}
			if (code === 124) {
				effects.enter("tableCellDivider");
				effects.consume(code);
				effects.exit("tableCellDivider");
				return atDelimiterRowBreak;
			}
			return nok(code);
		}
		function rowEndDelimiter(code) {
			effects.exit("tableDelimiterRow");
			if (!hasDash || tableHeaderCount !== align.length) return nok(code);
			if (code === null) return tableClose(code);
			return effects.check(nextPrefixedOrBlank, tableClose, tableContinue)(code);
		}
		function tableClose(code) {
			effects.exit("table");
			return ok(code);
		}
		function tableContinue(code) {
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			return createSpace(effects, bodyStart, "linePrefix", 4);
		}
		function bodyStart(code) {
			effects.enter("tableBody");
			return rowStartBody(code);
		}
		function rowStartBody(code) {
			effects.enter("tableRow");
			if (code === 124) return cellDividerBody(code);
			effects.enter("temporaryTableCellContent");
			return inCellContentBody(code);
		}
		function cellDividerBody(code) {
			effects.enter("tableCellDivider");
			effects.consume(code);
			effects.exit("tableCellDivider");
			return cellBreakBody;
		}
		function cellBreakBody(code) {
			if (code === null || code === -5 || code === -4 || code === -3) return atRowEndBody(code);
			if (code === -2 || code === -1 || code === 32) {
				effects.enter("whitespace");
				effects.consume(code);
				return inWhitespaceBody;
			}
			if (code === 124) return cellDividerBody(code);
			effects.enter("temporaryTableCellContent");
			return inCellContentBody(code);
		}
		function inWhitespaceBody(code) {
			if (code === -2 || code === -1 || code === 32) {
				effects.consume(code);
				return inWhitespaceBody;
			}
			effects.exit("whitespace");
			return cellBreakBody(code);
		}
		function inCellContentBody(code) {
			if (code === null || code < 0 || code === 32 || code === 124) {
				effects.exit("temporaryTableCellContent");
				return cellBreakBody(code);
			}
			effects.consume(code);
			return code === 92 ? inCellContentEscapeBody : inCellContentBody;
		}
		function inCellContentEscapeBody(code) {
			if (code === 92 || code === 124) {
				effects.consume(code);
				return inCellContentBody;
			}
			return inCellContentBody(code);
		}
		function atRowEndBody(code) {
			effects.exit("tableRow");
			if (code === null) return tableBodyClose(code);
			return effects.check(nextPrefixedOrBlank, tableBodyClose, tableBodyContinue)(code);
		}
		function tableBodyClose(code) {
			effects.exit("tableBody");
			return tableClose(code);
		}
		function tableBodyContinue(code) {
			effects.enter("lineEnding");
			effects.consume(code);
			effects.exit("lineEnding");
			return createSpace(effects, rowStartBody, "linePrefix", 4);
		}
	}
	function tokenizeSetextUnderlineMini(effects, ok, nok) {
		return start;
		function start(code) {
			if (code !== 45) return nok(code);
			effects.enter("setextUnderline");
			return sequence(code);
		}
		function sequence(code) {
			if (code === 45) {
				effects.consume(code);
				return sequence;
			}
			return whitespace(code);
		}
		function whitespace(code) {
			if (code === -2 || code === -1 || code === 32) {
				effects.consume(code);
				return whitespace;
			}
			if (code === null || code === -5 || code === -4 || code === -3) return ok(code);
			return nok(code);
		}
	}
	function tokenizeNextPrefixedOrBlank(effects, ok, nok) {
		var size = 0;
		return start;
		function start(code) {
			effects.enter("check");
			effects.consume(code);
			return whitespace;
		}
		function whitespace(code) {
			if (code === -1 || code === 32) {
				effects.consume(code);
				size++;
				return size === 4 ? ok : whitespace;
			}
			if (code === null || code < 0) return ok(code);
			return nok(code);
		}
	}
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-table/index.js
var require_micromark_extension_gfm_table = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_syntax$2();
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-task-list-item/syntax.js
var require_syntax$1 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var markdownLineEndingOrSpace = require_markdown_line_ending_or_space();
	var spaceFactory = require_factory_space();
	var prefixSize = require_prefix_size();
	exports.text = { 91: { tokenize: tokenizeTasklistCheck } };
	function tokenizeTasklistCheck(effects, ok, nok) {
		var self = this;
		return open;
		function open(code) {
			if (code !== 91 || self.previous !== null || !self._gfmTasklistFirstContentOfListItem) return nok(code);
			effects.enter("taskListCheck");
			effects.enter("taskListCheckMarker");
			effects.consume(code);
			effects.exit("taskListCheckMarker");
			return inside;
		}
		function inside(code) {
			if (code === -2 || code === 32) {
				effects.enter("taskListCheckValueUnchecked");
				effects.consume(code);
				effects.exit("taskListCheckValueUnchecked");
				return close;
			}
			if (code === 88 || code === 120) {
				effects.enter("taskListCheckValueChecked");
				effects.consume(code);
				effects.exit("taskListCheckValueChecked");
				return close;
			}
			return nok(code);
		}
		function close(code) {
			if (code === 93) {
				effects.enter("taskListCheckMarker");
				effects.consume(code);
				effects.exit("taskListCheckMarker");
				effects.exit("taskListCheck");
				return effects.check({ tokenize: spaceThenNonSpace }, ok, nok);
			}
			return nok(code);
		}
	}
	function spaceThenNonSpace(effects, ok, nok) {
		var self = this;
		return spaceFactory(effects, after, "whitespace");
		function after(code) {
			return prefixSize(self.events, "whitespace") && code !== null && !markdownLineEndingOrSpace(code) ? ok(code) : nok(code);
		}
	}
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm-task-list-item/index.js
var require_micromark_extension_gfm_task_list_item = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_syntax$1();
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm/syntax.js
var require_syntax = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var combine = require_combine_extensions();
	var autolink = require_micromark_extension_gfm_autolink_literal();
	var strikethrough = require_micromark_extension_gfm_strikethrough();
	var table = require_micromark_extension_gfm_table();
	var tasklist = require_micromark_extension_gfm_task_list_item();
	module.exports = create;
	function create(options) {
		return combine([
			autolink,
			strikethrough(options),
			table,
			tasklist
		]);
	}
}));
//#endregion
//#region ../../node_modules/micromark-extension-gfm/index.js
var require_micromark_extension_gfm = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = require_syntax();
}));
//#endregion
//#region ../../node_modules/ccount/index.js
var require_ccount = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = ccount;
	function ccount(source, character) {
		var value = String(source);
		var count = 0;
		var index;
		if (typeof character !== "string") throw new Error("Expected character");
		index = value.indexOf(character);
		while (index !== -1) {
			count++;
			index = value.indexOf(character, index + character.length);
		}
		return count;
	}
}));
//#endregion
//#region ../../node_modules/escape-string-regexp/index.js
var require_escape_string_regexp = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = (string) => {
		if (typeof string !== "string") throw new TypeError("Expected a string");
		return string.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&").replace(/-/g, "\\x2d");
	};
}));
//#endregion
//#region ../../node_modules/mdast-util-find-and-replace/index.js
var require_mdast_util_find_and_replace = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = findAndReplace;
	var visit = require_unist_util_visit_parents();
	var convert = require_convert();
	var escape = require_escape_string_regexp();
	var splice = [].splice;
	function findAndReplace(tree, find, replace, options) {
		var settings;
		var schema;
		if (typeof find === "string" || find && typeof find.exec === "function") schema = [[find, replace]];
		else {
			schema = find;
			options = replace;
		}
		settings = options || {};
		search(tree, settings, handlerFactory(toPairs(schema)));
		return tree;
		function handlerFactory(pairs) {
			var pair = pairs[0];
			return handler;
			function handler(node, parent) {
				var find = pair[0];
				var replace = pair[1];
				var nodes = [];
				var start = 0;
				var index = parent.children.indexOf(node);
				var position;
				var match;
				var subhandler;
				var value;
				find.lastIndex = 0;
				match = find.exec(node.value);
				while (match) {
					position = match.index;
					value = replace.apply(null, [].concat(match, {
						index: match.index,
						input: match.input
					}));
					if (value !== false) {
						if (start !== position) nodes.push({
							type: "text",
							value: node.value.slice(start, position)
						});
						if (typeof value === "string" && value.length > 0) value = {
							type: "text",
							value
						};
						if (value) nodes = [].concat(nodes, value);
						start = position + match[0].length;
					}
					if (!find.global) break;
					match = find.exec(node.value);
				}
				if (position === void 0) {
					nodes = [node];
					index--;
				} else {
					if (start < node.value.length) nodes.push({
						type: "text",
						value: node.value.slice(start)
					});
					nodes.unshift(index, 1);
					splice.apply(parent.children, nodes);
				}
				if (pairs.length > 1) {
					subhandler = handlerFactory(pairs.slice(1));
					position = -1;
					while (++position < nodes.length) {
						node = nodes[position];
						if (node.type === "text") subhandler(node, parent);
						else search(node, settings, subhandler);
					}
				}
				return index + nodes.length + 1;
			}
		}
	}
	function search(tree, settings, handler) {
		var ignored = convert(settings.ignore || []);
		var result = [];
		visit(tree, "text", visitor);
		return result;
		function visitor(node, parents) {
			var index = -1;
			var parent;
			var grandparent;
			while (++index < parents.length) {
				parent = parents[index];
				if (ignored(parent, grandparent ? grandparent.children.indexOf(parent) : void 0, grandparent)) return;
				grandparent = parent;
			}
			return handler(node, grandparent);
		}
	}
	function toPairs(schema) {
		var result = [];
		var key;
		var index;
		if (typeof schema !== "object") throw new Error("Expected array or object as schema");
		if ("length" in schema) {
			index = -1;
			while (++index < schema.length) result.push([toExpression(schema[index][0]), toFunction(schema[index][1])]);
		} else for (key in schema) result.push([toExpression(key), toFunction(schema[key])]);
		return result;
	}
	function toExpression(find) {
		return typeof find === "string" ? new RegExp(escape(find), "g") : find;
	}
	function toFunction(replace) {
		return typeof replace === "function" ? replace : returner;
		function returner() {
			return replace;
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-autolink-literal/from-markdown.js
var require_from_markdown$4 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var ccount = require_ccount();
	var findAndReplace = require_mdast_util_find_and_replace();
	var unicodePunctuation = require_unicode_punctuation();
	var unicodeWhitespace = require_unicode_whitespace();
	exports.transforms = [transformGfmAutolinkLiterals];
	exports.enter = {
		literalAutolink: enterLiteralAutolink,
		literalAutolinkEmail: enterLiteralAutolinkValue,
		literalAutolinkHttp: enterLiteralAutolinkValue,
		literalAutolinkWww: enterLiteralAutolinkValue
	};
	exports.exit = {
		literalAutolink: exitLiteralAutolink,
		literalAutolinkEmail: exitLiteralAutolinkEmail,
		literalAutolinkHttp: exitLiteralAutolinkHttp,
		literalAutolinkWww: exitLiteralAutolinkWww
	};
	function enterLiteralAutolink(token) {
		this.enter({
			type: "link",
			title: null,
			url: "",
			children: []
		}, token);
	}
	function enterLiteralAutolinkValue(token) {
		this.config.enter.autolinkProtocol.call(this, token);
	}
	function exitLiteralAutolinkHttp(token) {
		this.config.exit.autolinkProtocol.call(this, token);
	}
	function exitLiteralAutolinkWww(token) {
		this.config.exit.data.call(this, token);
		this.stack[this.stack.length - 1].url = "http://" + this.sliceSerialize(token);
	}
	function exitLiteralAutolinkEmail(token) {
		this.config.exit.autolinkEmail.call(this, token);
	}
	function exitLiteralAutolink(token) {
		this.exit(token);
	}
	function transformGfmAutolinkLiterals(tree) {
		findAndReplace(tree, [[/(https?:\/\/|www(?=\.))([-.\w]+)([^ \t\r\n]*)/i, findUrl], [/([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/, findEmail]], { ignore: ["link", "linkReference"] });
	}
	function findUrl($0, protocol, domain, path, match) {
		var prefix = "";
		var parts;
		var result;
		if (!previous(match)) return false;
		if (/^w/i.test(protocol)) {
			domain = protocol + domain;
			protocol = "";
			prefix = "http://";
		}
		if (!isCorrectDomain(domain)) return false;
		parts = splitUrl(domain + path);
		if (!parts[0]) return false;
		result = {
			type: "link",
			title: null,
			url: prefix + protocol + parts[0],
			children: [{
				type: "text",
				value: protocol + parts[0]
			}]
		};
		if (parts[1]) result = [result, {
			type: "text",
			value: parts[1]
		}];
		return result;
	}
	function findEmail($0, atext, label, match) {
		if (!previous(match, true) || /[_-]$/.test(label)) return false;
		return {
			type: "link",
			title: null,
			url: "mailto:" + atext + "@" + label,
			children: [{
				type: "text",
				value: atext + "@" + label
			}]
		};
	}
	function isCorrectDomain(domain) {
		var parts = domain.split(".");
		if (parts.length < 2 || parts[parts.length - 1] && (/_/.test(parts[parts.length - 1]) || !/[a-zA-Z\d]/.test(parts[parts.length - 1])) || parts[parts.length - 2] && (/_/.test(parts[parts.length - 2]) || !/[a-zA-Z\d]/.test(parts[parts.length - 2]))) return false;
		return true;
	}
	function splitUrl(url) {
		var trail = /[!"&'),.:;<>?\]}]+$/.exec(url);
		var closingParenIndex;
		var openingParens;
		var closingParens;
		if (trail) {
			url = url.slice(0, trail.index);
			trail = trail[0];
			closingParenIndex = trail.indexOf(")");
			openingParens = ccount(url, "(");
			closingParens = ccount(url, ")");
			while (closingParenIndex !== -1 && openingParens > closingParens) {
				url += trail.slice(0, closingParenIndex + 1);
				trail = trail.slice(closingParenIndex + 1);
				closingParenIndex = trail.indexOf(")");
				closingParens++;
			}
		}
		return [url, trail];
	}
	function previous(match, email) {
		var code = match.input.charCodeAt(match.index - 1);
		return (code !== code || unicodeWhitespace(code) || unicodePunctuation(code)) && (!email || code !== 47);
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-strikethrough/from-markdown.js
var require_from_markdown$3 = /* @__PURE__ */ __commonJSMin(((exports) => {
	exports.canContainEols = ["delete"];
	exports.enter = { strikethrough: enterStrikethrough };
	exports.exit = { strikethrough: exitStrikethrough };
	function enterStrikethrough(token) {
		this.enter({
			type: "delete",
			children: []
		}, token);
	}
	function exitStrikethrough(token) {
		this.exit(token);
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-table/from-markdown.js
var require_from_markdown$2 = /* @__PURE__ */ __commonJSMin(((exports) => {
	exports.enter = {
		table: enterTable,
		tableData: enterCell,
		tableHeader: enterCell,
		tableRow: enterRow
	};
	exports.exit = {
		codeText: exitCodeText,
		table: exitTable,
		tableData: exit,
		tableHeader: exit,
		tableRow: exit
	};
	function enterTable(token) {
		this.enter({
			type: "table",
			align: token._align,
			children: []
		}, token);
		this.setData("inTable", true);
	}
	function exitTable(token) {
		this.exit(token);
		this.setData("inTable");
	}
	function enterRow(token) {
		this.enter({
			type: "tableRow",
			children: []
		}, token);
	}
	function exit(token) {
		this.exit(token);
	}
	function enterCell(token) {
		this.enter({
			type: "tableCell",
			children: []
		}, token);
	}
	function exitCodeText(token) {
		var value = this.resume();
		if (this.getData("inTable")) value = value.replace(/\\([\\|])/g, replace);
		this.stack[this.stack.length - 1].value = value;
		this.exit(token);
	}
	function replace($0, $1) {
		return $1 === "|" ? $1 : $0;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-task-list-item/from-markdown.js
var require_from_markdown$1 = /* @__PURE__ */ __commonJSMin(((exports) => {
	exports.exit = {
		taskListCheckValueChecked: exitCheck,
		taskListCheckValueUnchecked: exitCheck,
		paragraph: exitParagraphWithTaskListItem
	};
	function exitCheck(token) {
		this.stack[this.stack.length - 2].checked = token.type === "taskListCheckValueChecked";
	}
	function exitParagraphWithTaskListItem(token) {
		var parent = this.stack[this.stack.length - 2];
		var node = this.stack[this.stack.length - 1];
		var siblings = parent.children;
		var head = node.children[0];
		var index = -1;
		var firstParaghraph;
		if (parent && parent.type === "listItem" && typeof parent.checked === "boolean" && head && head.type === "text") {
			while (++index < siblings.length) if (siblings[index].type === "paragraph") {
				firstParaghraph = siblings[index];
				break;
			}
			if (firstParaghraph === node) {
				head.value = head.value.slice(1);
				if (head.value.length === 0) node.children.shift();
				else {
					head.position.start.column++;
					head.position.start.offset++;
					node.position.start = Object.assign({}, head.position.start);
				}
			}
		}
		this.exit(token);
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm/from-markdown.js
var require_from_markdown = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var autolinkLiteral = require_from_markdown$4();
	var strikethrough = require_from_markdown$3();
	var table = require_from_markdown$2();
	var taskListItem = require_from_markdown$1();
	var own = {}.hasOwnProperty;
	module.exports = configure([
		autolinkLiteral,
		strikethrough,
		table,
		taskListItem
	]);
	function configure(extensions) {
		var config = {
			transforms: [],
			canContainEols: []
		};
		var length = extensions.length;
		var index = -1;
		while (++index < length) extension(config, extensions[index]);
		return config;
	}
	function extension(config, extension) {
		var key;
		var left;
		var right;
		for (key in extension) {
			left = own.call(config, key) ? config[key] : config[key] = {};
			right = extension[key];
			if (key === "canContainEols" || key === "transforms") config[key] = [].concat(left, right);
			else Object.assign(left, right);
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-autolink-literal/to-markdown.js
var require_to_markdown$4 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var inConstruct = "phrasing";
	var notInConstruct = [
		"autolink",
		"link",
		"image",
		"label"
	];
	exports.unsafe = [
		{
			character: "@",
			before: "[+\\-.\\w]",
			after: "[\\-.\\w]",
			inConstruct,
			notInConstruct
		},
		{
			character: ".",
			before: "[Ww]",
			after: "[\\-.\\w]",
			inConstruct,
			notInConstruct
		},
		{
			character: ":",
			before: "[ps]",
			after: "\\/",
			inConstruct,
			notInConstruct
		}
	];
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/container-phrasing.js
var require_container_phrasing = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = phrasing;
	function phrasing(parent, context, safeOptions) {
		var children = parent.children || [];
		var results = [];
		var index = -1;
		var before = safeOptions.before;
		var after;
		var handle;
		var child;
		while (++index < children.length) {
			child = children[index];
			if (index + 1 < children.length) {
				handle = context.handle.handlers[children[index + 1].type];
				if (handle && handle.peek) handle = handle.peek;
				after = handle ? handle(children[index + 1], parent, context, {
					before: "",
					after: ""
				}).charAt(0) : "";
			} else after = safeOptions.after;
			if (results.length > 0 && (before === "\r" || before === "\n") && child.type === "html") {
				results[results.length - 1] = results[results.length - 1].replace(/(\r?\n|\r)$/, " ");
				before = " ";
			}
			results.push(context.handle(child, parent, context, {
				before,
				after
			}));
			before = results[results.length - 1].slice(-1);
		}
		return results.join("");
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-strikethrough/to-markdown.js
var require_to_markdown$3 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var phrasing = require_container_phrasing();
	exports.unsafe = [{
		character: "~",
		inConstruct: "phrasing"
	}];
	exports.handlers = { delete: handleDelete };
	handleDelete.peek = peekDelete;
	function handleDelete(node, _, context) {
		var exit = context.enter("emphasis");
		var value = phrasing(node, context, {
			before: "~",
			after: "~"
		});
		exit();
		return "~~" + value + "~~";
	}
	function peekDelete() {
		return "~";
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/pattern-compile.js
var require_pattern_compile = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = patternCompile;
	function patternCompile(pattern) {
		var before;
		var after;
		if (!pattern._compiled) {
			before = pattern.before ? "(?:" + pattern.before + ")" : "";
			after = pattern.after ? "(?:" + pattern.after + ")" : "";
			if (pattern.atBreak) before = "[\\r\\n][\\t ]*" + before;
			pattern._compiled = new RegExp((before ? "(" + before + ")" : "") + (/[|\\{}()[\]^$+*?.-]/.test(pattern.character) ? "\\" : "") + pattern.character + (after || ""), "g");
		}
		return pattern._compiled;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/handle/inline-code.js
var require_inline_code = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = inlineCode;
	inlineCode.peek = inlineCodePeek;
	var patternCompile = require_pattern_compile();
	function inlineCode(node, parent, context) {
		var value = node.value || "";
		var sequence = "`";
		var index = -1;
		var pattern;
		var expression;
		var match;
		var position;
		while (new RegExp("(^|[^`])" + sequence + "([^`]|$)").test(value)) sequence += "`";
		if (/[^ \r\n]/.test(value) && (/[ \r\n`]/.test(value.charAt(0)) || /[ \r\n`]/.test(value.charAt(value.length - 1)))) value = " " + value + " ";
		while (++index < context.unsafe.length) {
			pattern = context.unsafe[index];
			if (!pattern.atBreak) continue;
			expression = patternCompile(pattern);
			while (match = expression.exec(value)) {
				position = match.index;
				if (value.charCodeAt(position) === 10 && value.charCodeAt(position - 1) === 13) position--;
				value = value.slice(0, position) + " " + value.slice(match.index + 1);
			}
		}
		return sequence + value + sequence;
	}
	function inlineCodePeek() {
		return "`";
	}
}));
//#endregion
//#region ../../node_modules/repeat-string/index.js
/*!
* repeat-string <https://github.com/jonschlinkert/repeat-string>
*
* Copyright (c) 2014-2015, Jon Schlinkert.
* Licensed under the MIT License.
*/
var require_repeat_string = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	/**
	* Results cache
	*/
	var res = "";
	var cache;
	/**
	* Expose `repeat`
	*/
	module.exports = repeat;
	/**
	* Repeat the given `string` the specified `number`
	* of times.
	*
	* **Example:**
	*
	* ```js
	* var repeat = require('repeat-string');
	* repeat('A', 5);
	* //=> AAAAA
	* ```
	*
	* @param {String} `string` The string to repeat
	* @param {Number} `number` The number of times to repeat the string
	* @return {String} Repeated string
	* @api public
	*/
	function repeat(str, num) {
		if (typeof str !== "string") throw new TypeError("expected a string");
		if (num === 1) return str;
		if (num === 2) return str + str;
		var max = str.length * num;
		if (cache !== str || typeof cache === "undefined") {
			cache = str;
			res = "";
		} else if (res.length >= max) return res.substr(0, max);
		while (max > res.length && num > 1) {
			if (num & 1) res += str;
			num >>= 1;
			str += str;
		}
		res += str;
		res = res.substr(0, max);
		return res;
	}
}));
//#endregion
//#region ../../node_modules/markdown-table/index.js
var require_markdown_table = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var repeat = require_repeat_string();
	module.exports = markdownTable;
	var trailingWhitespace = / +$/;
	var space = " ";
	var lineFeed = "\n";
	var dash = "-";
	var colon = ":";
	var verticalBar = "|";
	var x = 0;
	var C = 67;
	var L = 76;
	var R = 82;
	var c = 99;
	var l = 108;
	var r = 114;
	function markdownTable(table, options) {
		var settings = options || {};
		var padding = settings.padding !== false;
		var start = settings.delimiterStart !== false;
		var end = settings.delimiterEnd !== false;
		var align = (settings.align || []).concat();
		var alignDelimiters = settings.alignDelimiters !== false;
		var alignments = [];
		var stringLength = settings.stringLength || defaultStringLength;
		var rowIndex = -1;
		var rowLength = table.length;
		var cellMatrix = [];
		var sizeMatrix = [];
		var row = [];
		var sizes = [];
		var longestCellByColumn = [];
		var mostCellsPerRow = 0;
		var cells;
		var columnIndex;
		var columnLength;
		var largest;
		var size;
		var cell;
		var lines;
		var line;
		var before;
		var after;
		var code;
		while (++rowIndex < rowLength) {
			cells = table[rowIndex];
			columnIndex = -1;
			columnLength = cells.length;
			row = [];
			sizes = [];
			if (columnLength > mostCellsPerRow) mostCellsPerRow = columnLength;
			while (++columnIndex < columnLength) {
				cell = serialize(cells[columnIndex]);
				if (alignDelimiters === true) {
					size = stringLength(cell);
					sizes[columnIndex] = size;
					largest = longestCellByColumn[columnIndex];
					if (largest === void 0 || size > largest) longestCellByColumn[columnIndex] = size;
				}
				row.push(cell);
			}
			cellMatrix[rowIndex] = row;
			sizeMatrix[rowIndex] = sizes;
		}
		columnIndex = -1;
		columnLength = mostCellsPerRow;
		if (typeof align === "object" && "length" in align) while (++columnIndex < columnLength) alignments[columnIndex] = toAlignment(align[columnIndex]);
		else {
			code = toAlignment(align);
			while (++columnIndex < columnLength) alignments[columnIndex] = code;
		}
		columnIndex = -1;
		columnLength = mostCellsPerRow;
		row = [];
		sizes = [];
		while (++columnIndex < columnLength) {
			code = alignments[columnIndex];
			before = "";
			after = "";
			if (code === l) before = colon;
			else if (code === r) after = colon;
			else if (code === c) {
				before = colon;
				after = colon;
			}
			size = alignDelimiters ? Math.max(1, longestCellByColumn[columnIndex] - before.length - after.length) : 1;
			cell = before + repeat(dash, size) + after;
			if (alignDelimiters === true) {
				size = before.length + size + after.length;
				if (size > longestCellByColumn[columnIndex]) longestCellByColumn[columnIndex] = size;
				sizes[columnIndex] = size;
			}
			row[columnIndex] = cell;
		}
		cellMatrix.splice(1, 0, row);
		sizeMatrix.splice(1, 0, sizes);
		rowIndex = -1;
		rowLength = cellMatrix.length;
		lines = [];
		while (++rowIndex < rowLength) {
			row = cellMatrix[rowIndex];
			sizes = sizeMatrix[rowIndex];
			columnIndex = -1;
			columnLength = mostCellsPerRow;
			line = [];
			while (++columnIndex < columnLength) {
				cell = row[columnIndex] || "";
				before = "";
				after = "";
				if (alignDelimiters === true) {
					size = longestCellByColumn[columnIndex] - (sizes[columnIndex] || 0);
					code = alignments[columnIndex];
					if (code === r) before = repeat(space, size);
					else if (code === c) if (size % 2 === 0) {
						before = repeat(space, size / 2);
						after = before;
					} else {
						before = repeat(space, size / 2 + .5);
						after = repeat(space, size / 2 - .5);
					}
					else after = repeat(space, size);
				}
				if (start === true && columnIndex === 0) line.push(verticalBar);
				if (padding === true && !(alignDelimiters === false && cell === "") && (start === true || columnIndex !== 0)) line.push(space);
				if (alignDelimiters === true) line.push(before);
				line.push(cell);
				if (alignDelimiters === true) line.push(after);
				if (padding === true) line.push(space);
				if (end === true || columnIndex !== columnLength - 1) line.push(verticalBar);
			}
			line = line.join("");
			if (end === false) line = line.replace(trailingWhitespace, "");
			lines.push(line);
		}
		return lines.join(lineFeed);
	}
	function serialize(value) {
		return value === null || value === void 0 ? "" : String(value);
	}
	function defaultStringLength(value) {
		return value.length;
	}
	function toAlignment(value) {
		var code = typeof value === "string" ? value.charCodeAt(0) : x;
		return code === L || code === l ? l : code === R || code === r ? r : code === C || code === c ? c : x;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-table/to-markdown.js
var require_to_markdown$2 = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var phrasing = require_container_phrasing();
	var defaultInlineCode = require_inline_code();
	var markdownTable = require_markdown_table();
	module.exports = toMarkdown;
	function toMarkdown(options) {
		var settings = options || {};
		var padding = settings.tableCellPadding;
		var alignDelimiters = settings.tablePipeAlign;
		var stringLength = settings.stringLength;
		var around = padding ? " " : "|";
		return {
			unsafe: [
				{
					character: "\r",
					inConstruct: "tableCell"
				},
				{
					character: "\n",
					inConstruct: "tableCell"
				},
				{
					atBreak: true,
					character: "|",
					after: "[	 :-]"
				},
				{
					character: "|",
					inConstruct: "tableCell"
				},
				{
					atBreak: true,
					character: ":",
					after: "-"
				},
				{
					atBreak: true,
					character: "-",
					after: "[:|-]"
				}
			],
			handlers: {
				table: handleTable,
				tableRow: handleTableRow,
				tableCell: handleTableCell,
				inlineCode: inlineCodeWithTable
			}
		};
		function handleTable(node, _, context) {
			return serializeData(handleTableAsData(node, context), node.align);
		}
		function handleTableRow(node, _, context) {
			var value = serializeData([handleTableRowAsData(node, context)]);
			return value.slice(0, value.indexOf("\n"));
		}
		function handleTableCell(node, _, context) {
			var exit = context.enter("tableCell");
			var value = phrasing(node, context, {
				before: around,
				after: around
			});
			exit();
			return value;
		}
		function serializeData(matrix, align) {
			return markdownTable(matrix, {
				align,
				alignDelimiters,
				padding,
				stringLength
			});
		}
		function handleTableAsData(node, context) {
			var children = node.children;
			var index = -1;
			var length = children.length;
			var result = [];
			var subexit = context.enter("table");
			while (++index < length) result[index] = handleTableRowAsData(children[index], context);
			subexit();
			return result;
		}
		function handleTableRowAsData(node, context) {
			var children = node.children;
			var index = -1;
			var length = children.length;
			var result = [];
			var subexit = context.enter("tableRow");
			while (++index < length) result[index] = handleTableCell(children[index], node, context);
			subexit();
			return result;
		}
		function inlineCodeWithTable(node, parent, context) {
			var value = defaultInlineCode(node, parent, context);
			if (context.stack.indexOf("tableCell") !== -1) value = value.replace(/\|/g, "\\$&");
			return value;
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/check-bullet.js
var require_check_bullet = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = checkBullet;
	function checkBullet(context) {
		var marker = context.options.bullet || "*";
		if (marker !== "*" && marker !== "+" && marker !== "-") throw new Error("Cannot serialize items with `" + marker + "` for `options.bullet`, expected `*`, `+`, or `-`");
		return marker;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/check-list-item-indent.js
var require_check_list_item_indent = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = checkListItemIndent;
	function checkListItemIndent(context) {
		var style = context.options.listItemIndent || "tab";
		if (style === 1 || style === "1") return "one";
		if (style !== "tab" && style !== "one" && style !== "mixed") throw new Error("Cannot serialize items with `" + style + "` for `options.listItemIndent`, expected `tab`, `one`, or `mixed`");
		return style;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/container-flow.js
var require_container_flow = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = flow;
	var repeat = require_repeat_string();
	function flow(parent, context) {
		var children = parent.children || [];
		var results = [];
		var index = -1;
		var child;
		while (++index < children.length) {
			child = children[index];
			results.push(context.handle(child, parent, context, {
				before: "\n",
				after: "\n"
			}));
			if (index + 1 < children.length) results.push(between(child, children[index + 1]));
		}
		return results.join("");
		function between(left, right) {
			var index = -1;
			var result;
			while (++index < context.join.length) {
				result = context.join[index](left, right, parent, context);
				if (result === true || result === 1) break;
				if (typeof result === "number") return repeat("\n", 1 + Number(result));
				if (result === false) return "\n\n<!---->\n\n";
			}
			return "\n\n";
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/util/indent-lines.js
var require_indent_lines = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = indentLines;
	var eol = /\r?\n|\r/g;
	function indentLines(value, map) {
		var result = [];
		var start = 0;
		var line = 0;
		var match;
		while (match = eol.exec(value)) {
			one(value.slice(start, match.index));
			result.push(match[0]);
			start = match.index + match[0].length;
			line++;
		}
		one(value.slice(start));
		return result.join("");
		function one(value) {
			result.push(map(value, line, !value));
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/handle/list-item.js
var require_list_item = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = listItem;
	var repeat = require_repeat_string();
	var checkBullet = require_check_bullet();
	var checkListItemIndent = require_check_list_item_indent();
	var flow = require_container_flow();
	var indentLines = require_indent_lines();
	function listItem(node, parent, context) {
		var bullet = checkBullet(context);
		var listItemIndent = checkListItemIndent(context);
		var size;
		var value;
		var exit;
		if (parent && parent.ordered) bullet = (parent.start > -1 ? parent.start : 1) + (context.options.incrementListMarker === false ? 0 : parent.children.indexOf(node)) + ".";
		size = bullet.length + 1;
		if (listItemIndent === "tab" || listItemIndent === "mixed" && (parent && parent.spread || node.spread)) size = Math.ceil(size / 4) * 4;
		exit = context.enter("listItem");
		value = indentLines(flow(node, context), map);
		exit();
		return value;
		function map(line, index, blank) {
			if (index) return (blank ? "" : repeat(" ", size)) + line;
			return (blank ? bullet : bullet + repeat(" ", size - bullet.length)) + line;
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm-task-list-item/to-markdown.js
var require_to_markdown$1 = /* @__PURE__ */ __commonJSMin(((exports) => {
	var defaultListItem = require_list_item();
	exports.unsafe = [{
		atBreak: true,
		character: "-",
		after: "[:|-]"
	}];
	exports.handlers = { listItem: listItemWithTaskListItem };
	function listItemWithTaskListItem(node, parent, context) {
		var value = defaultListItem(node, parent, context);
		var head = node.children[0];
		if (typeof node.checked === "boolean" && head && head.type === "paragraph") value = value.replace(/^(?:[*+-]|\d+\.)([\r\n]| {1,3})/, check);
		return value;
		function check($0) {
			return $0 + "[" + (node.checked ? "x" : " ") + "] ";
		}
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-to-markdown/lib/configure.js
var require_configure = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	module.exports = configure;
	function configure(base, extension) {
		var index = -1;
		var key;
		if (extension.extensions) while (++index < extension.extensions.length) configure(base, extension.extensions[index]);
		for (key in extension) if (key === "extensions") {} else if (key === "unsafe" || key === "join") base[key] = base[key].concat(extension[key] || []);
		else if (key === "handlers") base[key] = Object.assign(base[key], extension[key] || {});
		else base.options[key] = extension[key];
		return base;
	}
}));
//#endregion
//#region ../../node_modules/mdast-util-gfm/to-markdown.js
var require_to_markdown = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var autolinkLiteral = require_to_markdown$4();
	var strikethrough = require_to_markdown$3();
	var table = require_to_markdown$2();
	var taskListItem = require_to_markdown$1();
	var configure = require_configure();
	module.exports = toMarkdown;
	function toMarkdown(options) {
		var config = configure({
			handlers: {},
			join: [],
			unsafe: [],
			options: {}
		}, { extensions: [
			autolinkLiteral,
			strikethrough,
			table(options),
			taskListItem
		] });
		return Object.assign(config.options, {
			handlers: config.handlers,
			join: config.join,
			unsafe: config.unsafe
		});
	}
}));
//#endregion
//#region ../../node_modules/remark-gfm/index.js
var require_remark_gfm = /* @__PURE__ */ __commonJSMin(((exports, module) => {
	var syntax = require_micromark_extension_gfm();
	var fromMarkdown = require_from_markdown();
	var toMarkdown = require_to_markdown();
	var warningIssued;
	module.exports = gfm;
	function gfm(options) {
		var data = this.data();
		/* istanbul ignore next - old remark. */
		if (!warningIssued && (this.Parser && this.Parser.prototype && this.Parser.prototype.blockTokenizers || this.Compiler && this.Compiler.prototype && this.Compiler.prototype.visitors)) {
			warningIssued = true;
			console.warn("[remark-gfm] Warning: please upgrade to remark 13 to use this plugin");
		}
		add("micromarkExtensions", syntax(options));
		add("fromMarkdownExtensions", fromMarkdown);
		add("toMarkdownExtensions", toMarkdown(options));
		function add(field, value) {
			/* istanbul ignore if - other extensions. */
			if (data[field]) data[field].push(value);
			else data[field] = [value];
		}
	}
}));
//#endregion
export default require_remark_gfm();

//# sourceMappingURL=remark-gfm.js.map