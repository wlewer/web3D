import { AViewerPluginSync as pt, CameraViewPlugin as v1, FullScreenPlugin as Sh, PickingPlugin as Hs, PivotControlsPlugin as kl, PivotEditPlugin as Xn, createDiv as Da, createStyles as mh, downloadBlob as Km, getUrlQueryParam as eg, safeSetProperty as An } from "./threepipe.js";
import { TweakpaneUiPlugin } from "./@threepipe_plugin-tweakpane.js";
//#region ../../node_modules/@threepipe/plugin-tweakpane-editor/dist/index.mjs
/**
* @license
* @threepipe/plugin-tweakpane-editor v0.6.0
* Copyright 2022-2026 repalash <palash@shaders.app>
* Apache-2.0 License
* See ./dependencies.txt for any bundled third-party dependencies and licenses.
*/
var expand = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M4 8V4m0 0h4M4 4l5 5m11-1V4m0 0h-4m4 0l-5 5M4 16v4m0 0h4m-4 0l5-5m11 5l-5-5m5 5v-4m0 4h-4\" />\n</svg>";
var focus = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"1\">\n    <path fill=\"currentColor\" d=\"M17 12C17 7.55 11.62 5.31 8.46 8.46C5.31 11.61 7.55 17 12 17C14.76 17 17 14.76 17 12M12 15C9.33 15 8 11.77 9.88 9.88C11.77 8 15 9.33 15 12C15 13.66 13.66 15 12 15M5 15H3V19C3 20.1 3.9 21 5 21H9V19H5M5 5H9V3H5C3.9 3 3 3.9 3 5V9H5M19 3H15V5H19V9H21V5C21 3.9 20.1 3 19 3M19 19H15V21H19C20.1 21 21 20.1 21 19V15H19\" />\n</svg>";
var trash = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16\" />\n</svg>";
var collapse = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n  <path d=\"M9 19L9 15M9 15L5 15M9 15L4 20M15 15L20 20M15 15V19M15 15H19M15 5V9M15 9L19 9M15 9L20 4M9 5L9 9M9 9L5 9M9 9L4 4\" stroke-linecap=\"round\" stroke-linejoin=\"round\"/>\n</svg>";
var playIcon = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z\" />\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M21 12a9 9 0 11-18 0 9 9 0 0118 0z\" />\n</svg>";
var autoRotateCC = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"currentColor\" viewBox=\"0 0 24 24\">\n <path fill=\"currentColor\" d=\"M10,12L14,16L10,20V16.9C5.44,16.44 2,14.42 2,12C2,9.58 5.44,7.56 10,7.1V9.09C6.55,9.43 4,10.6 4,12C4,13.4 6.55,14.57 10,14.91V12M20,12C20,10.6 17.45,9.43 14,9.09V7.1C18.56,7.56 22,9.58 22,12C22,14.16 19.26,16 15.42,16.7L16.12,16L14.92,14.79C17.89,14.36 20,13.27 20,12M11,2H13V13L11,11V2M11,22V21L13,19V22H11Z\" />\n</svg>";
var loopCamViews = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"currentColor\" viewBox=\"0 0 24 24\">\n <path fill=\"currentColor\" d=\"M19 8L15 12H18C18 15.31 15.31 18 12 18C11 18 10.03 17.75 9.2 17.3L7.74 18.76C8.97 19.54 10.43 20 12 20C16.42 20 20 16.42 20 12H23M6 12C6 8.69 8.69 6 12 6C13 6 13.97 6.25 14.8 6.7L16.26 5.24C15.03 4.46 13.57 4 12 4C7.58 4 4 7.58 4 12H1L5 16L9 12M14 12C14 13.11 13.11 14 12 14S10 13.11 10 12 10.9 10 12 10 14 10.9 14 12Z\" />\n</svg>";
var resetSettings = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"currentColor\" viewBox=\"0 0 24 24\">\n <path fill=\"currentColor\" d=\"M19 8L15 12H18C18 15.31 15.31 18 12 18C11 18 10.03 17.75 9.2 17.3L7.74 18.76C8.97 19.54 10.43 20 12 20C16.42 20 20 16.42 20 12H23M6 12C6 8.69 8.69 6 12 6C13 6 13.97 6.25 14.8 6.7L16.26 5.24C15.03 4.46 13.57 4 12 4C7.58 4 4 7.58 4 12H1L5 16L9 12M14 12C14 13.11 13.11 14 12 14S10 13.11 10 12 10.9 10 12 10 14 10.9 14 12Z\" />\n</svg>";
var snapshot = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M3 9a2 2 0 012-2h.93a2 2 0 001.664-.89l.812-1.22A2 2 0 0110.07 4h3.86a2 2 0 011.664.89l.812 1.22A2 2 0 0018.07 7H19a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2V9z\" />\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M15 13a3 3 0 11-6 0 3 3 0 016 0z\" />\n</svg>";
var download = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"none\" viewBox=\"0 0 24 24\" stroke=\"currentColor\" stroke-width=\"2\">\n  <path stroke-linecap=\"round\" stroke-linejoin=\"round\" d=\"M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4\" />\n</svg>";
var pivotEdit = "<svg xmlns=\"http://www.w3.org/2000/svg\" style=\"width:100%; height:100%;\" fill=\"currentColor\" viewBox=\"0 0 24 24\">\n  <circle cx=\"12\" cy=\"12\" r=\"3\" />\n  <path fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" d=\"M12 2v6m0 8v6M2 12h6m8 0h6\" />\n</svg>";
var top = "top";
var bottom = "bottom";
var right = "right";
var left = "left";
var auto = "auto";
var basePlacements = [
	top,
	bottom,
	right,
	left
];
var start = "start";
var end = "end";
var clippingParents = "clippingParents";
var viewport = "viewport";
var popper = "popper";
var reference = "reference";
var variationPlacements = /* @__PURE__ */ basePlacements.reduce(function(acc, placement) {
	return acc.concat([placement + "-" + start, placement + "-" + end]);
}, []);
var placements = /* @__PURE__ */ [].concat(basePlacements, [auto]).reduce(function(acc, placement) {
	return acc.concat([
		placement,
		placement + "-" + start,
		placement + "-" + end
	]);
}, []);
var modifierPhases = [
	"beforeRead",
	"read",
	"afterRead",
	"beforeMain",
	"main",
	"afterMain",
	"beforeWrite",
	"write",
	"afterWrite"
];
function getNodeName(element) {
	return element ? (element.nodeName || "").toLowerCase() : null;
}
function getWindow(node) {
	if (node == null) return window;
	if (node.toString() !== "[object Window]") {
		var ownerDocument = node.ownerDocument;
		return ownerDocument ? ownerDocument.defaultView || window : window;
	}
	return node;
}
function isElement$1(node) {
	return node instanceof getWindow(node).Element || node instanceof Element;
}
function isHTMLElement(node) {
	return node instanceof getWindow(node).HTMLElement || node instanceof HTMLElement;
}
function isShadowRoot(node) {
	if (typeof ShadowRoot === "undefined") return false;
	return node instanceof getWindow(node).ShadowRoot || node instanceof ShadowRoot;
}
function applyStyles(_ref) {
	var state = _ref.state;
	Object.keys(state.elements).forEach(function(name) {
		var style = state.styles[name] || {};
		var attributes = state.attributes[name] || {};
		var element = state.elements[name];
		if (!isHTMLElement(element) || !getNodeName(element)) return;
		Object.assign(element.style, style);
		Object.keys(attributes).forEach(function(name2) {
			var value = attributes[name2];
			if (value === false) element.removeAttribute(name2);
			else element.setAttribute(name2, value === true ? "" : value);
		});
	});
}
function effect$2(_ref2) {
	var state = _ref2.state;
	var initialStyles = {
		popper: {
			position: state.options.strategy,
			left: "0",
			top: "0",
			margin: "0"
		},
		arrow: { position: "absolute" },
		reference: {}
	};
	Object.assign(state.elements.popper.style, initialStyles.popper);
	state.styles = initialStyles;
	if (state.elements.arrow) Object.assign(state.elements.arrow.style, initialStyles.arrow);
	return function() {
		Object.keys(state.elements).forEach(function(name) {
			var element = state.elements[name];
			var attributes = state.attributes[name] || {};
			var style = Object.keys(state.styles.hasOwnProperty(name) ? state.styles[name] : initialStyles[name]).reduce(function(style2, property) {
				style2[property] = "";
				return style2;
			}, {});
			if (!isHTMLElement(element) || !getNodeName(element)) return;
			Object.assign(element.style, style);
			Object.keys(attributes).forEach(function(attribute) {
				element.removeAttribute(attribute);
			});
		});
	};
}
var applyStyles$1 = {
	name: "applyStyles",
	enabled: true,
	phase: "write",
	fn: applyStyles,
	effect: effect$2,
	requires: ["computeStyles"]
};
function getBasePlacement$1(placement) {
	return placement.split("-")[0];
}
var max = Math.max;
var min = Math.min;
var round = Math.round;
function getUAString() {
	var uaData = navigator.userAgentData;
	if (uaData != null && uaData.brands && Array.isArray(uaData.brands)) return uaData.brands.map(function(item) {
		return item.brand + "/" + item.version;
	}).join(" ");
	return navigator.userAgent;
}
function isLayoutViewport() {
	return !/^((?!chrome|android).)*safari/i.test(getUAString());
}
function getBoundingClientRect(element, includeScale, isFixedStrategy) {
	if (includeScale === void 0) includeScale = false;
	if (isFixedStrategy === void 0) isFixedStrategy = false;
	var clientRect = element.getBoundingClientRect();
	var scaleX = 1;
	var scaleY = 1;
	if (includeScale && isHTMLElement(element)) {
		scaleX = element.offsetWidth > 0 ? round(clientRect.width) / element.offsetWidth || 1 : 1;
		scaleY = element.offsetHeight > 0 ? round(clientRect.height) / element.offsetHeight || 1 : 1;
	}
	var visualViewport = (isElement$1(element) ? getWindow(element) : window).visualViewport;
	var addVisualOffsets = !isLayoutViewport() && isFixedStrategy;
	var x = (clientRect.left + (addVisualOffsets && visualViewport ? visualViewport.offsetLeft : 0)) / scaleX;
	var y = (clientRect.top + (addVisualOffsets && visualViewport ? visualViewport.offsetTop : 0)) / scaleY;
	var width = clientRect.width / scaleX;
	var height = clientRect.height / scaleY;
	return {
		width,
		height,
		top: y,
		right: x + width,
		bottom: y + height,
		left: x,
		x,
		y
	};
}
function getLayoutRect(element) {
	var clientRect = getBoundingClientRect(element);
	var width = element.offsetWidth;
	var height = element.offsetHeight;
	if (Math.abs(clientRect.width - width) <= 1) width = clientRect.width;
	if (Math.abs(clientRect.height - height) <= 1) height = clientRect.height;
	return {
		x: element.offsetLeft,
		y: element.offsetTop,
		width,
		height
	};
}
function contains(parent, child) {
	var rootNode = child.getRootNode && child.getRootNode();
	if (parent.contains(child)) return true;
	else if (rootNode && isShadowRoot(rootNode)) {
		var next = child;
		do {
			if (next && parent.isSameNode(next)) return true;
			next = next.parentNode || next.host;
		} while (next);
	}
	return false;
}
function getComputedStyle(element) {
	return getWindow(element).getComputedStyle(element);
}
function isTableElement(element) {
	return [
		"table",
		"td",
		"th"
	].indexOf(getNodeName(element)) >= 0;
}
function getDocumentElement(element) {
	return ((isElement$1(element) ? element.ownerDocument : element.document) || window.document).documentElement;
}
function getParentNode(element) {
	if (getNodeName(element) === "html") return element;
	return element.assignedSlot || element.parentNode || (isShadowRoot(element) ? element.host : null) || getDocumentElement(element);
}
function getTrueOffsetParent(element) {
	if (!isHTMLElement(element) || getComputedStyle(element).position === "fixed") return null;
	return element.offsetParent;
}
function getContainingBlock(element) {
	var isFirefox = /firefox/i.test(getUAString());
	if (/Trident/i.test(getUAString()) && isHTMLElement(element)) {
		if (getComputedStyle(element).position === "fixed") return null;
	}
	var currentNode = getParentNode(element);
	if (isShadowRoot(currentNode)) currentNode = currentNode.host;
	while (isHTMLElement(currentNode) && ["html", "body"].indexOf(getNodeName(currentNode)) < 0) {
		var css = getComputedStyle(currentNode);
		if (css.transform !== "none" || css.perspective !== "none" || css.contain === "paint" || ["transform", "perspective"].indexOf(css.willChange) !== -1 || isFirefox && css.willChange === "filter" || isFirefox && css.filter && css.filter !== "none") return currentNode;
		else currentNode = currentNode.parentNode;
	}
	return null;
}
function getOffsetParent(element) {
	var window2 = getWindow(element);
	var offsetParent = getTrueOffsetParent(element);
	while (offsetParent && isTableElement(offsetParent) && getComputedStyle(offsetParent).position === "static") offsetParent = getTrueOffsetParent(offsetParent);
	if (offsetParent && (getNodeName(offsetParent) === "html" || getNodeName(offsetParent) === "body" && getComputedStyle(offsetParent).position === "static")) return window2;
	return offsetParent || getContainingBlock(element) || window2;
}
function getMainAxisFromPlacement(placement) {
	return ["top", "bottom"].indexOf(placement) >= 0 ? "x" : "y";
}
function within(min$1, value, max$1) {
	return max(min$1, min(value, max$1));
}
function withinMaxClamp(min2, value, max2) {
	var v = within(min2, value, max2);
	return v > max2 ? max2 : v;
}
function getFreshSideObject() {
	return {
		top: 0,
		right: 0,
		bottom: 0,
		left: 0
	};
}
function mergePaddingObject(paddingObject) {
	return Object.assign({}, getFreshSideObject(), paddingObject);
}
function expandToHashMap(value, keys) {
	return keys.reduce(function(hashMap, key) {
		hashMap[key] = value;
		return hashMap;
	}, {});
}
var toPaddingObject = function toPaddingObject2(padding, state) {
	padding = typeof padding === "function" ? padding(Object.assign({}, state.rects, { placement: state.placement })) : padding;
	return mergePaddingObject(typeof padding !== "number" ? padding : expandToHashMap(padding, basePlacements));
};
function arrow(_ref) {
	var _state$modifiersData$;
	var state = _ref.state, name = _ref.name, options = _ref.options;
	var arrowElement = state.elements.arrow;
	var popperOffsets2 = state.modifiersData.popperOffsets;
	var basePlacement = getBasePlacement$1(state.placement);
	var axis = getMainAxisFromPlacement(basePlacement);
	var len = [left, right].indexOf(basePlacement) >= 0 ? "height" : "width";
	if (!arrowElement || !popperOffsets2) return;
	var paddingObject = toPaddingObject(options.padding, state);
	var arrowRect = getLayoutRect(arrowElement);
	var minProp = axis === "y" ? top : left;
	var maxProp = axis === "y" ? bottom : right;
	var endDiff = state.rects.reference[len] + state.rects.reference[axis] - popperOffsets2[axis] - state.rects.popper[len];
	var startDiff = popperOffsets2[axis] - state.rects.reference[axis];
	var arrowOffsetParent = getOffsetParent(arrowElement);
	var clientSize = arrowOffsetParent ? axis === "y" ? arrowOffsetParent.clientHeight || 0 : arrowOffsetParent.clientWidth || 0 : 0;
	var centerToReference = endDiff / 2 - startDiff / 2;
	var min2 = paddingObject[minProp];
	var max2 = clientSize - arrowRect[len] - paddingObject[maxProp];
	var center = clientSize / 2 - arrowRect[len] / 2 + centerToReference;
	var offset2 = within(min2, center, max2);
	var axisProp = axis;
	state.modifiersData[name] = (_state$modifiersData$ = {}, _state$modifiersData$[axisProp] = offset2, _state$modifiersData$.centerOffset = offset2 - center, _state$modifiersData$);
}
function effect$1(_ref2) {
	var state = _ref2.state;
	var _options$element = _ref2.options.element, arrowElement = _options$element === void 0 ? "[data-popper-arrow]" : _options$element;
	if (arrowElement == null) return;
	if (typeof arrowElement === "string") {
		arrowElement = state.elements.popper.querySelector(arrowElement);
		if (!arrowElement) return;
	}
	if (!contains(state.elements.popper, arrowElement)) return;
	state.elements.arrow = arrowElement;
}
var arrow$1 = {
	name: "arrow",
	enabled: true,
	phase: "main",
	fn: arrow,
	effect: effect$1,
	requires: ["popperOffsets"],
	requiresIfExists: ["preventOverflow"]
};
function getVariation(placement) {
	return placement.split("-")[1];
}
var unsetSides = {
	top: "auto",
	right: "auto",
	bottom: "auto",
	left: "auto"
};
function roundOffsetsByDPR(_ref, win) {
	var x = _ref.x, y = _ref.y;
	var dpr = win.devicePixelRatio || 1;
	return {
		x: round(x * dpr) / dpr || 0,
		y: round(y * dpr) / dpr || 0
	};
}
function mapToStyles(_ref2) {
	var _Object$assign2;
	var popper2 = _ref2.popper, popperRect = _ref2.popperRect, placement = _ref2.placement, variation = _ref2.variation, offsets = _ref2.offsets, position = _ref2.position, gpuAcceleration = _ref2.gpuAcceleration, adaptive = _ref2.adaptive, roundOffsets = _ref2.roundOffsets, isFixed = _ref2.isFixed;
	var _offsets$x = offsets.x, x = _offsets$x === void 0 ? 0 : _offsets$x, _offsets$y = offsets.y, y = _offsets$y === void 0 ? 0 : _offsets$y;
	var _ref3 = typeof roundOffsets === "function" ? roundOffsets({
		x,
		y
	}) : {
		x,
		y
	};
	x = _ref3.x;
	y = _ref3.y;
	var hasX = offsets.hasOwnProperty("x");
	var hasY = offsets.hasOwnProperty("y");
	var sideX = left;
	var sideY = top;
	var win = window;
	if (adaptive) {
		var offsetParent = getOffsetParent(popper2);
		var heightProp = "clientHeight";
		var widthProp = "clientWidth";
		if (offsetParent === getWindow(popper2)) {
			offsetParent = getDocumentElement(popper2);
			if (getComputedStyle(offsetParent).position !== "static" && position === "absolute") {
				heightProp = "scrollHeight";
				widthProp = "scrollWidth";
			}
		}
		offsetParent = offsetParent;
		if (placement === top || (placement === left || placement === right) && variation === end) {
			sideY = bottom;
			var offsetY = isFixed && offsetParent === win && win.visualViewport ? win.visualViewport.height : offsetParent[heightProp];
			y -= offsetY - popperRect.height;
			y *= gpuAcceleration ? 1 : -1;
		}
		if (placement === left || (placement === top || placement === bottom) && variation === end) {
			sideX = right;
			var offsetX = isFixed && offsetParent === win && win.visualViewport ? win.visualViewport.width : offsetParent[widthProp];
			x -= offsetX - popperRect.width;
			x *= gpuAcceleration ? 1 : -1;
		}
	}
	var commonStyles = Object.assign({ position }, adaptive && unsetSides);
	var _ref4 = roundOffsets === true ? roundOffsetsByDPR({
		x,
		y
	}, getWindow(popper2)) : {
		x,
		y
	};
	x = _ref4.x;
	y = _ref4.y;
	if (gpuAcceleration) {
		var _Object$assign;
		return Object.assign({}, commonStyles, (_Object$assign = {}, _Object$assign[sideY] = hasY ? "0" : "", _Object$assign[sideX] = hasX ? "0" : "", _Object$assign.transform = (win.devicePixelRatio || 1) <= 1 ? "translate(" + x + "px, " + y + "px)" : "translate3d(" + x + "px, " + y + "px, 0)", _Object$assign));
	}
	return Object.assign({}, commonStyles, (_Object$assign2 = {}, _Object$assign2[sideY] = hasY ? y + "px" : "", _Object$assign2[sideX] = hasX ? x + "px" : "", _Object$assign2.transform = "", _Object$assign2));
}
function computeStyles(_ref5) {
	var state = _ref5.state, options = _ref5.options;
	var _options$gpuAccelerat = options.gpuAcceleration, gpuAcceleration = _options$gpuAccelerat === void 0 ? true : _options$gpuAccelerat, _options$adaptive = options.adaptive, adaptive = _options$adaptive === void 0 ? true : _options$adaptive, _options$roundOffsets = options.roundOffsets, roundOffsets = _options$roundOffsets === void 0 ? true : _options$roundOffsets;
	var commonStyles = {
		placement: getBasePlacement$1(state.placement),
		variation: getVariation(state.placement),
		popper: state.elements.popper,
		popperRect: state.rects.popper,
		gpuAcceleration,
		isFixed: state.options.strategy === "fixed"
	};
	if (state.modifiersData.popperOffsets != null) state.styles.popper = Object.assign({}, state.styles.popper, mapToStyles(Object.assign({}, commonStyles, {
		offsets: state.modifiersData.popperOffsets,
		position: state.options.strategy,
		adaptive,
		roundOffsets
	})));
	if (state.modifiersData.arrow != null) state.styles.arrow = Object.assign({}, state.styles.arrow, mapToStyles(Object.assign({}, commonStyles, {
		offsets: state.modifiersData.arrow,
		position: "absolute",
		adaptive: false,
		roundOffsets
	})));
	state.attributes.popper = Object.assign({}, state.attributes.popper, { "data-popper-placement": state.placement });
}
var computeStyles$1 = {
	name: "computeStyles",
	enabled: true,
	phase: "beforeWrite",
	fn: computeStyles,
	data: {}
};
var passive = { passive: true };
function effect(_ref) {
	var state = _ref.state, instance = _ref.instance, options = _ref.options;
	var _options$scroll = options.scroll, scroll = _options$scroll === void 0 ? true : _options$scroll, _options$resize = options.resize, resize = _options$resize === void 0 ? true : _options$resize;
	var window2 = getWindow(state.elements.popper);
	var scrollParents = [].concat(state.scrollParents.reference, state.scrollParents.popper);
	if (scroll) scrollParents.forEach(function(scrollParent) {
		scrollParent.addEventListener("scroll", instance.update, passive);
	});
	if (resize) window2.addEventListener("resize", instance.update, passive);
	return function() {
		if (scroll) scrollParents.forEach(function(scrollParent) {
			scrollParent.removeEventListener("scroll", instance.update, passive);
		});
		if (resize) window2.removeEventListener("resize", instance.update, passive);
	};
}
var eventListeners = {
	name: "eventListeners",
	enabled: true,
	phase: "write",
	fn: function fn() {},
	effect,
	data: {}
};
var hash$1 = {
	left: "right",
	right: "left",
	bottom: "top",
	top: "bottom"
};
function getOppositePlacement(placement) {
	return placement.replace(/left|right|bottom|top/g, function(matched) {
		return hash$1[matched];
	});
}
var hash = {
	start: "end",
	end: "start"
};
function getOppositeVariationPlacement(placement) {
	return placement.replace(/start|end/g, function(matched) {
		return hash[matched];
	});
}
function getWindowScroll(node) {
	var win = getWindow(node);
	return {
		scrollLeft: win.pageXOffset,
		scrollTop: win.pageYOffset
	};
}
function getWindowScrollBarX(element) {
	return getBoundingClientRect(getDocumentElement(element)).left + getWindowScroll(element).scrollLeft;
}
function getViewportRect(element, strategy) {
	var win = getWindow(element);
	var html = getDocumentElement(element);
	var visualViewport = win.visualViewport;
	var width = html.clientWidth;
	var height = html.clientHeight;
	var x = 0;
	var y = 0;
	if (visualViewport) {
		width = visualViewport.width;
		height = visualViewport.height;
		var layoutViewport = isLayoutViewport();
		if (layoutViewport || !layoutViewport && strategy === "fixed") {
			x = visualViewport.offsetLeft;
			y = visualViewport.offsetTop;
		}
	}
	return {
		width,
		height,
		x: x + getWindowScrollBarX(element),
		y
	};
}
function getDocumentRect(element) {
	var _element$ownerDocumen;
	var html = getDocumentElement(element);
	var winScroll = getWindowScroll(element);
	var body = (_element$ownerDocumen = element.ownerDocument) == null ? void 0 : _element$ownerDocumen.body;
	var width = max(html.scrollWidth, html.clientWidth, body ? body.scrollWidth : 0, body ? body.clientWidth : 0);
	var height = max(html.scrollHeight, html.clientHeight, body ? body.scrollHeight : 0, body ? body.clientHeight : 0);
	var x = -winScroll.scrollLeft + getWindowScrollBarX(element);
	var y = -winScroll.scrollTop;
	if (getComputedStyle(body || html).direction === "rtl") x += max(html.clientWidth, body ? body.clientWidth : 0) - width;
	return {
		width,
		height,
		x,
		y
	};
}
function isScrollParent(element) {
	var _getComputedStyle = getComputedStyle(element), overflow = _getComputedStyle.overflow, overflowX = _getComputedStyle.overflowX, overflowY = _getComputedStyle.overflowY;
	return /auto|scroll|overlay|hidden/.test(overflow + overflowY + overflowX);
}
function getScrollParent(node) {
	if ([
		"html",
		"body",
		"#document"
	].indexOf(getNodeName(node)) >= 0) return node.ownerDocument.body;
	if (isHTMLElement(node) && isScrollParent(node)) return node;
	return getScrollParent(getParentNode(node));
}
function listScrollParents(element, list) {
	var _element$ownerDocumen;
	if (list === void 0) list = [];
	var scrollParent = getScrollParent(element);
	var isBody = scrollParent === ((_element$ownerDocumen = element.ownerDocument) == null ? void 0 : _element$ownerDocumen.body);
	var win = getWindow(scrollParent);
	var target = isBody ? [win].concat(win.visualViewport || [], isScrollParent(scrollParent) ? scrollParent : []) : scrollParent;
	var updatedList = list.concat(target);
	return isBody ? updatedList : updatedList.concat(listScrollParents(getParentNode(target)));
}
function rectToClientRect(rect) {
	return Object.assign({}, rect, {
		left: rect.x,
		top: rect.y,
		right: rect.x + rect.width,
		bottom: rect.y + rect.height
	});
}
function getInnerBoundingClientRect(element, strategy) {
	var rect = getBoundingClientRect(element, false, strategy === "fixed");
	rect.top = rect.top + element.clientTop;
	rect.left = rect.left + element.clientLeft;
	rect.bottom = rect.top + element.clientHeight;
	rect.right = rect.left + element.clientWidth;
	rect.width = element.clientWidth;
	rect.height = element.clientHeight;
	rect.x = rect.left;
	rect.y = rect.top;
	return rect;
}
function getClientRectFromMixedType(element, clippingParent, strategy) {
	return clippingParent === viewport ? rectToClientRect(getViewportRect(element, strategy)) : isElement$1(clippingParent) ? getInnerBoundingClientRect(clippingParent, strategy) : rectToClientRect(getDocumentRect(getDocumentElement(element)));
}
function getClippingParents(element) {
	var clippingParents2 = listScrollParents(getParentNode(element));
	var clipperElement = ["absolute", "fixed"].indexOf(getComputedStyle(element).position) >= 0 && isHTMLElement(element) ? getOffsetParent(element) : element;
	if (!isElement$1(clipperElement)) return [];
	return clippingParents2.filter(function(clippingParent) {
		return isElement$1(clippingParent) && contains(clippingParent, clipperElement) && getNodeName(clippingParent) !== "body";
	});
}
function getClippingRect(element, boundary, rootBoundary, strategy) {
	var mainClippingParents = boundary === "clippingParents" ? getClippingParents(element) : [].concat(boundary);
	var clippingParents2 = [].concat(mainClippingParents, [rootBoundary]);
	var firstClippingParent = clippingParents2[0];
	var clippingRect = clippingParents2.reduce(function(accRect, clippingParent) {
		var rect = getClientRectFromMixedType(element, clippingParent, strategy);
		accRect.top = max(rect.top, accRect.top);
		accRect.right = min(rect.right, accRect.right);
		accRect.bottom = min(rect.bottom, accRect.bottom);
		accRect.left = max(rect.left, accRect.left);
		return accRect;
	}, getClientRectFromMixedType(element, firstClippingParent, strategy));
	clippingRect.width = clippingRect.right - clippingRect.left;
	clippingRect.height = clippingRect.bottom - clippingRect.top;
	clippingRect.x = clippingRect.left;
	clippingRect.y = clippingRect.top;
	return clippingRect;
}
function computeOffsets(_ref) {
	var reference2 = _ref.reference, element = _ref.element, placement = _ref.placement;
	var basePlacement = placement ? getBasePlacement$1(placement) : null;
	var variation = placement ? getVariation(placement) : null;
	var commonX = reference2.x + reference2.width / 2 - element.width / 2;
	var commonY = reference2.y + reference2.height / 2 - element.height / 2;
	var offsets;
	switch (basePlacement) {
		case top:
			offsets = {
				x: commonX,
				y: reference2.y - element.height
			};
			break;
		case bottom:
			offsets = {
				x: commonX,
				y: reference2.y + reference2.height
			};
			break;
		case right:
			offsets = {
				x: reference2.x + reference2.width,
				y: commonY
			};
			break;
		case left:
			offsets = {
				x: reference2.x - element.width,
				y: commonY
			};
			break;
		default: offsets = {
			x: reference2.x,
			y: reference2.y
		};
	}
	var mainAxis = basePlacement ? getMainAxisFromPlacement(basePlacement) : null;
	if (mainAxis != null) {
		var len = mainAxis === "y" ? "height" : "width";
		switch (variation) {
			case start:
				offsets[mainAxis] = offsets[mainAxis] - (reference2[len] / 2 - element[len] / 2);
				break;
			case end:
				offsets[mainAxis] = offsets[mainAxis] + (reference2[len] / 2 - element[len] / 2);
				break;
		}
	}
	return offsets;
}
function detectOverflow(state, options) {
	if (options === void 0) options = {};
	var _options = options, _options$placement = _options.placement, placement = _options$placement === void 0 ? state.placement : _options$placement, _options$strategy = _options.strategy, strategy = _options$strategy === void 0 ? state.strategy : _options$strategy, _options$boundary = _options.boundary, boundary = _options$boundary === void 0 ? clippingParents : _options$boundary, _options$rootBoundary = _options.rootBoundary, rootBoundary = _options$rootBoundary === void 0 ? viewport : _options$rootBoundary, _options$elementConte = _options.elementContext, elementContext = _options$elementConte === void 0 ? popper : _options$elementConte, _options$altBoundary = _options.altBoundary, altBoundary = _options$altBoundary === void 0 ? false : _options$altBoundary, _options$padding = _options.padding, padding = _options$padding === void 0 ? 0 : _options$padding;
	var paddingObject = mergePaddingObject(typeof padding !== "number" ? padding : expandToHashMap(padding, basePlacements));
	var altContext = elementContext === popper ? reference : popper;
	var popperRect = state.rects.popper;
	var element = state.elements[altBoundary ? altContext : elementContext];
	var clippingClientRect = getClippingRect(isElement$1(element) ? element : element.contextElement || getDocumentElement(state.elements.popper), boundary, rootBoundary, strategy);
	var referenceClientRect = getBoundingClientRect(state.elements.reference);
	var popperOffsets2 = computeOffsets({
		reference: referenceClientRect,
		element: popperRect,
		placement
	});
	var popperClientRect = rectToClientRect(Object.assign({}, popperRect, popperOffsets2));
	var elementClientRect = elementContext === popper ? popperClientRect : referenceClientRect;
	var overflowOffsets = {
		top: clippingClientRect.top - elementClientRect.top + paddingObject.top,
		bottom: elementClientRect.bottom - clippingClientRect.bottom + paddingObject.bottom,
		left: clippingClientRect.left - elementClientRect.left + paddingObject.left,
		right: elementClientRect.right - clippingClientRect.right + paddingObject.right
	};
	var offsetData = state.modifiersData.offset;
	if (elementContext === popper && offsetData) {
		var offset2 = offsetData[placement];
		Object.keys(overflowOffsets).forEach(function(key) {
			var multiply = [right, bottom].indexOf(key) >= 0 ? 1 : -1;
			var axis = [top, bottom].indexOf(key) >= 0 ? "y" : "x";
			overflowOffsets[key] += offset2[axis] * multiply;
		});
	}
	return overflowOffsets;
}
function computeAutoPlacement(state, options) {
	if (options === void 0) options = {};
	var _options = options, placement = _options.placement, boundary = _options.boundary, rootBoundary = _options.rootBoundary, padding = _options.padding, flipVariations = _options.flipVariations, _options$allowedAutoP = _options.allowedAutoPlacements, allowedAutoPlacements = _options$allowedAutoP === void 0 ? placements : _options$allowedAutoP;
	var variation = getVariation(placement);
	var placements$1 = variation ? flipVariations ? variationPlacements : variationPlacements.filter(function(placement2) {
		return getVariation(placement2) === variation;
	}) : basePlacements;
	var allowedPlacements = placements$1.filter(function(placement2) {
		return allowedAutoPlacements.indexOf(placement2) >= 0;
	});
	if (allowedPlacements.length === 0) allowedPlacements = placements$1;
	var overflows = allowedPlacements.reduce(function(acc, placement2) {
		acc[placement2] = detectOverflow(state, {
			placement: placement2,
			boundary,
			rootBoundary,
			padding
		})[getBasePlacement$1(placement2)];
		return acc;
	}, {});
	return Object.keys(overflows).sort(function(a, b) {
		return overflows[a] - overflows[b];
	});
}
function getExpandedFallbackPlacements(placement) {
	if (getBasePlacement$1(placement) === auto) return [];
	var oppositePlacement = getOppositePlacement(placement);
	return [
		getOppositeVariationPlacement(placement),
		oppositePlacement,
		getOppositeVariationPlacement(oppositePlacement)
	];
}
function flip(_ref) {
	var state = _ref.state, options = _ref.options, name = _ref.name;
	if (state.modifiersData[name]._skip) return;
	var _options$mainAxis = options.mainAxis, checkMainAxis = _options$mainAxis === void 0 ? true : _options$mainAxis, _options$altAxis = options.altAxis, checkAltAxis = _options$altAxis === void 0 ? true : _options$altAxis, specifiedFallbackPlacements = options.fallbackPlacements, padding = options.padding, boundary = options.boundary, rootBoundary = options.rootBoundary, altBoundary = options.altBoundary, _options$flipVariatio = options.flipVariations, flipVariations = _options$flipVariatio === void 0 ? true : _options$flipVariatio, allowedAutoPlacements = options.allowedAutoPlacements;
	var preferredPlacement = state.options.placement;
	var isBasePlacement = getBasePlacement$1(preferredPlacement) === preferredPlacement;
	var fallbackPlacements = specifiedFallbackPlacements || (isBasePlacement || !flipVariations ? [getOppositePlacement(preferredPlacement)] : getExpandedFallbackPlacements(preferredPlacement));
	var placements2 = [preferredPlacement].concat(fallbackPlacements).reduce(function(acc, placement2) {
		return acc.concat(getBasePlacement$1(placement2) === auto ? computeAutoPlacement(state, {
			placement: placement2,
			boundary,
			rootBoundary,
			padding,
			flipVariations,
			allowedAutoPlacements
		}) : placement2);
	}, []);
	var referenceRect = state.rects.reference;
	var popperRect = state.rects.popper;
	var checksMap = /* @__PURE__ */ new Map();
	var makeFallbackChecks = true;
	var firstFittingPlacement = placements2[0];
	for (var i = 0; i < placements2.length; i++) {
		var placement = placements2[i];
		var _basePlacement = getBasePlacement$1(placement);
		var isStartVariation = getVariation(placement) === start;
		var isVertical = [top, bottom].indexOf(_basePlacement) >= 0;
		var len = isVertical ? "width" : "height";
		var overflow = detectOverflow(state, {
			placement,
			boundary,
			rootBoundary,
			altBoundary,
			padding
		});
		var mainVariationSide = isVertical ? isStartVariation ? right : left : isStartVariation ? bottom : top;
		if (referenceRect[len] > popperRect[len]) mainVariationSide = getOppositePlacement(mainVariationSide);
		var altVariationSide = getOppositePlacement(mainVariationSide);
		var checks = [];
		if (checkMainAxis) checks.push(overflow[_basePlacement] <= 0);
		if (checkAltAxis) checks.push(overflow[mainVariationSide] <= 0, overflow[altVariationSide] <= 0);
		if (checks.every(function(check) {
			return check;
		})) {
			firstFittingPlacement = placement;
			makeFallbackChecks = false;
			break;
		}
		checksMap.set(placement, checks);
	}
	if (makeFallbackChecks) {
		var numberOfChecks = flipVariations ? 3 : 1;
		var _loop = function _loop2(_i2) {
			var fittingPlacement = placements2.find(function(placement2) {
				var checks2 = checksMap.get(placement2);
				if (checks2) return checks2.slice(0, _i2).every(function(check) {
					return check;
				});
			});
			if (fittingPlacement) {
				firstFittingPlacement = fittingPlacement;
				return "break";
			}
		};
		for (var _i = numberOfChecks; _i > 0; _i--) if (_loop(_i) === "break") break;
	}
	if (state.placement !== firstFittingPlacement) {
		state.modifiersData[name]._skip = true;
		state.placement = firstFittingPlacement;
		state.reset = true;
	}
}
var flip$1 = {
	name: "flip",
	enabled: true,
	phase: "main",
	fn: flip,
	requiresIfExists: ["offset"],
	data: { _skip: false }
};
function getSideOffsets(overflow, rect, preventedOffsets) {
	if (preventedOffsets === void 0) preventedOffsets = {
		x: 0,
		y: 0
	};
	return {
		top: overflow.top - rect.height - preventedOffsets.y,
		right: overflow.right - rect.width + preventedOffsets.x,
		bottom: overflow.bottom - rect.height + preventedOffsets.y,
		left: overflow.left - rect.width - preventedOffsets.x
	};
}
function isAnySideFullyClipped(overflow) {
	return [
		top,
		right,
		bottom,
		left
	].some(function(side) {
		return overflow[side] >= 0;
	});
}
function hide(_ref) {
	var state = _ref.state, name = _ref.name;
	var referenceRect = state.rects.reference;
	var popperRect = state.rects.popper;
	var preventedOffsets = state.modifiersData.preventOverflow;
	var referenceOverflow = detectOverflow(state, { elementContext: "reference" });
	var popperAltOverflow = detectOverflow(state, { altBoundary: true });
	var referenceClippingOffsets = getSideOffsets(referenceOverflow, referenceRect);
	var popperEscapeOffsets = getSideOffsets(popperAltOverflow, popperRect, preventedOffsets);
	var isReferenceHidden = isAnySideFullyClipped(referenceClippingOffsets);
	var hasPopperEscaped = isAnySideFullyClipped(popperEscapeOffsets);
	state.modifiersData[name] = {
		referenceClippingOffsets,
		popperEscapeOffsets,
		isReferenceHidden,
		hasPopperEscaped
	};
	state.attributes.popper = Object.assign({}, state.attributes.popper, {
		"data-popper-reference-hidden": isReferenceHidden,
		"data-popper-escaped": hasPopperEscaped
	});
}
var hide$1 = {
	name: "hide",
	enabled: true,
	phase: "main",
	requiresIfExists: ["preventOverflow"],
	fn: hide
};
function distanceAndSkiddingToXY(placement, rects, offset2) {
	var basePlacement = getBasePlacement$1(placement);
	var invertDistance = [left, top].indexOf(basePlacement) >= 0 ? -1 : 1;
	var _ref = typeof offset2 === "function" ? offset2(Object.assign({}, rects, { placement })) : offset2, skidding = _ref[0], distance = _ref[1];
	skidding = skidding || 0;
	distance = (distance || 0) * invertDistance;
	return [left, right].indexOf(basePlacement) >= 0 ? {
		x: distance,
		y: skidding
	} : {
		x: skidding,
		y: distance
	};
}
function offset(_ref2) {
	var state = _ref2.state, options = _ref2.options, name = _ref2.name;
	var _options$offset = options.offset, offset2 = _options$offset === void 0 ? [0, 0] : _options$offset;
	var data = placements.reduce(function(acc, placement) {
		acc[placement] = distanceAndSkiddingToXY(placement, state.rects, offset2);
		return acc;
	}, {});
	var _data$state$placement = data[state.placement], x = _data$state$placement.x, y = _data$state$placement.y;
	if (state.modifiersData.popperOffsets != null) {
		state.modifiersData.popperOffsets.x += x;
		state.modifiersData.popperOffsets.y += y;
	}
	state.modifiersData[name] = data;
}
var offset$1 = {
	name: "offset",
	enabled: true,
	phase: "main",
	requires: ["popperOffsets"],
	fn: offset
};
function popperOffsets(_ref) {
	var state = _ref.state, name = _ref.name;
	state.modifiersData[name] = computeOffsets({
		reference: state.rects.reference,
		element: state.rects.popper,
		placement: state.placement
	});
}
var popperOffsets$1 = {
	name: "popperOffsets",
	enabled: true,
	phase: "read",
	fn: popperOffsets,
	data: {}
};
function getAltAxis(axis) {
	return axis === "x" ? "y" : "x";
}
function preventOverflow(_ref) {
	var state = _ref.state, options = _ref.options, name = _ref.name;
	var _options$mainAxis = options.mainAxis, checkMainAxis = _options$mainAxis === void 0 ? true : _options$mainAxis, _options$altAxis = options.altAxis, checkAltAxis = _options$altAxis === void 0 ? false : _options$altAxis, boundary = options.boundary, rootBoundary = options.rootBoundary, altBoundary = options.altBoundary, padding = options.padding, _options$tether = options.tether, tether = _options$tether === void 0 ? true : _options$tether, _options$tetherOffset = options.tetherOffset, tetherOffset = _options$tetherOffset === void 0 ? 0 : _options$tetherOffset;
	var overflow = detectOverflow(state, {
		boundary,
		rootBoundary,
		padding,
		altBoundary
	});
	var basePlacement = getBasePlacement$1(state.placement);
	var variation = getVariation(state.placement);
	var isBasePlacement = !variation;
	var mainAxis = getMainAxisFromPlacement(basePlacement);
	var altAxis = getAltAxis(mainAxis);
	var popperOffsets2 = state.modifiersData.popperOffsets;
	var referenceRect = state.rects.reference;
	var popperRect = state.rects.popper;
	var tetherOffsetValue = typeof tetherOffset === "function" ? tetherOffset(Object.assign({}, state.rects, { placement: state.placement })) : tetherOffset;
	var normalizedTetherOffsetValue = typeof tetherOffsetValue === "number" ? {
		mainAxis: tetherOffsetValue,
		altAxis: tetherOffsetValue
	} : Object.assign({
		mainAxis: 0,
		altAxis: 0
	}, tetherOffsetValue);
	var offsetModifierState = state.modifiersData.offset ? state.modifiersData.offset[state.placement] : null;
	var data = {
		x: 0,
		y: 0
	};
	if (!popperOffsets2) return;
	if (checkMainAxis) {
		var _offsetModifierState$;
		var mainSide = mainAxis === "y" ? top : left;
		var altSide = mainAxis === "y" ? bottom : right;
		var len = mainAxis === "y" ? "height" : "width";
		var offset2 = popperOffsets2[mainAxis];
		var min$1 = offset2 + overflow[mainSide];
		var max$1 = offset2 - overflow[altSide];
		var additive = tether ? -popperRect[len] / 2 : 0;
		var minLen = variation === start ? referenceRect[len] : popperRect[len];
		var maxLen = variation === start ? -popperRect[len] : -referenceRect[len];
		var arrowElement = state.elements.arrow;
		var arrowRect = tether && arrowElement ? getLayoutRect(arrowElement) : {
			width: 0,
			height: 0
		};
		var arrowPaddingObject = state.modifiersData["arrow#persistent"] ? state.modifiersData["arrow#persistent"].padding : getFreshSideObject();
		var arrowPaddingMin = arrowPaddingObject[mainSide];
		var arrowPaddingMax = arrowPaddingObject[altSide];
		var arrowLen = within(0, referenceRect[len], arrowRect[len]);
		var minOffset = isBasePlacement ? referenceRect[len] / 2 - additive - arrowLen - arrowPaddingMin - normalizedTetherOffsetValue.mainAxis : minLen - arrowLen - arrowPaddingMin - normalizedTetherOffsetValue.mainAxis;
		var maxOffset = isBasePlacement ? -referenceRect[len] / 2 + additive + arrowLen + arrowPaddingMax + normalizedTetherOffsetValue.mainAxis : maxLen + arrowLen + arrowPaddingMax + normalizedTetherOffsetValue.mainAxis;
		var arrowOffsetParent = state.elements.arrow && getOffsetParent(state.elements.arrow);
		var clientOffset = arrowOffsetParent ? mainAxis === "y" ? arrowOffsetParent.clientTop || 0 : arrowOffsetParent.clientLeft || 0 : 0;
		var offsetModifierValue = (_offsetModifierState$ = offsetModifierState == null ? void 0 : offsetModifierState[mainAxis]) != null ? _offsetModifierState$ : 0;
		var tetherMin = offset2 + minOffset - offsetModifierValue - clientOffset;
		var tetherMax = offset2 + maxOffset - offsetModifierValue;
		var preventedOffset = within(tether ? min(min$1, tetherMin) : min$1, offset2, tether ? max(max$1, tetherMax) : max$1);
		popperOffsets2[mainAxis] = preventedOffset;
		data[mainAxis] = preventedOffset - offset2;
	}
	if (checkAltAxis) {
		var _offsetModifierState$2;
		var _mainSide = mainAxis === "x" ? top : left;
		var _altSide = mainAxis === "x" ? bottom : right;
		var _offset = popperOffsets2[altAxis];
		var _len = altAxis === "y" ? "height" : "width";
		var _min = _offset + overflow[_mainSide];
		var _max = _offset - overflow[_altSide];
		var isOriginSide = [top, left].indexOf(basePlacement) !== -1;
		var _offsetModifierValue = (_offsetModifierState$2 = offsetModifierState == null ? void 0 : offsetModifierState[altAxis]) != null ? _offsetModifierState$2 : 0;
		var _tetherMin = isOriginSide ? _min : _offset - referenceRect[_len] - popperRect[_len] - _offsetModifierValue + normalizedTetherOffsetValue.altAxis;
		var _tetherMax = isOriginSide ? _offset + referenceRect[_len] + popperRect[_len] - _offsetModifierValue - normalizedTetherOffsetValue.altAxis : _max;
		var _preventedOffset = tether && isOriginSide ? withinMaxClamp(_tetherMin, _offset, _tetherMax) : within(tether ? _tetherMin : _min, _offset, tether ? _tetherMax : _max);
		popperOffsets2[altAxis] = _preventedOffset;
		data[altAxis] = _preventedOffset - _offset;
	}
	state.modifiersData[name] = data;
}
var preventOverflow$1 = {
	name: "preventOverflow",
	enabled: true,
	phase: "main",
	fn: preventOverflow,
	requiresIfExists: ["offset"]
};
function getHTMLElementScroll(element) {
	return {
		scrollLeft: element.scrollLeft,
		scrollTop: element.scrollTop
	};
}
function getNodeScroll(node) {
	if (node === getWindow(node) || !isHTMLElement(node)) return getWindowScroll(node);
	else return getHTMLElementScroll(node);
}
function isElementScaled(element) {
	var rect = element.getBoundingClientRect();
	var scaleX = round(rect.width) / element.offsetWidth || 1;
	var scaleY = round(rect.height) / element.offsetHeight || 1;
	return scaleX !== 1 || scaleY !== 1;
}
function getCompositeRect(elementOrVirtualElement, offsetParent, isFixed) {
	if (isFixed === void 0) isFixed = false;
	var isOffsetParentAnElement = isHTMLElement(offsetParent);
	var offsetParentIsScaled = isHTMLElement(offsetParent) && isElementScaled(offsetParent);
	var documentElement = getDocumentElement(offsetParent);
	var rect = getBoundingClientRect(elementOrVirtualElement, offsetParentIsScaled, isFixed);
	var scroll = {
		scrollLeft: 0,
		scrollTop: 0
	};
	var offsets = {
		x: 0,
		y: 0
	};
	if (isOffsetParentAnElement || !isOffsetParentAnElement && !isFixed) {
		if (getNodeName(offsetParent) !== "body" || isScrollParent(documentElement)) scroll = getNodeScroll(offsetParent);
		if (isHTMLElement(offsetParent)) {
			offsets = getBoundingClientRect(offsetParent, true);
			offsets.x += offsetParent.clientLeft;
			offsets.y += offsetParent.clientTop;
		} else if (documentElement) offsets.x = getWindowScrollBarX(documentElement);
	}
	return {
		x: rect.left + scroll.scrollLeft - offsets.x,
		y: rect.top + scroll.scrollTop - offsets.y,
		width: rect.width,
		height: rect.height
	};
}
function order(modifiers) {
	var map = /* @__PURE__ */ new Map();
	var visited = /* @__PURE__ */ new Set();
	var result = [];
	modifiers.forEach(function(modifier) {
		map.set(modifier.name, modifier);
	});
	function sort(modifier) {
		visited.add(modifier.name);
		[].concat(modifier.requires || [], modifier.requiresIfExists || []).forEach(function(dep) {
			if (!visited.has(dep)) {
				var depModifier = map.get(dep);
				if (depModifier) sort(depModifier);
			}
		});
		result.push(modifier);
	}
	modifiers.forEach(function(modifier) {
		if (!visited.has(modifier.name)) sort(modifier);
	});
	return result;
}
function orderModifiers(modifiers) {
	var orderedModifiers = order(modifiers);
	return modifierPhases.reduce(function(acc, phase) {
		return acc.concat(orderedModifiers.filter(function(modifier) {
			return modifier.phase === phase;
		}));
	}, []);
}
function debounce$1(fn2) {
	var pending;
	return function() {
		if (!pending) pending = new Promise(function(resolve) {
			Promise.resolve().then(function() {
				pending = void 0;
				resolve(fn2());
			});
		});
		return pending;
	};
}
function mergeByName(modifiers) {
	var merged = modifiers.reduce(function(merged2, current) {
		var existing = merged2[current.name];
		merged2[current.name] = existing ? Object.assign({}, existing, current, {
			options: Object.assign({}, existing.options, current.options),
			data: Object.assign({}, existing.data, current.data)
		}) : current;
		return merged2;
	}, {});
	return Object.keys(merged).map(function(key) {
		return merged[key];
	});
}
var DEFAULT_OPTIONS = {
	placement: "bottom",
	modifiers: [],
	strategy: "absolute"
};
function areValidElements() {
	for (var _len = arguments.length, args = new Array(_len), _key = 0; _key < _len; _key++) args[_key] = arguments[_key];
	return !args.some(function(element) {
		return !(element && typeof element.getBoundingClientRect === "function");
	});
}
function popperGenerator(generatorOptions) {
	if (generatorOptions === void 0) generatorOptions = {};
	var _generatorOptions = generatorOptions, _generatorOptions$def = _generatorOptions.defaultModifiers, defaultModifiers2 = _generatorOptions$def === void 0 ? [] : _generatorOptions$def, _generatorOptions$def2 = _generatorOptions.defaultOptions, defaultOptions = _generatorOptions$def2 === void 0 ? DEFAULT_OPTIONS : _generatorOptions$def2;
	return function createPopper2(reference2, popper2, options) {
		if (options === void 0) options = defaultOptions;
		var state = {
			placement: "bottom",
			orderedModifiers: [],
			options: Object.assign({}, DEFAULT_OPTIONS, defaultOptions),
			modifiersData: {},
			elements: {
				reference: reference2,
				popper: popper2
			},
			attributes: {},
			styles: {}
		};
		var effectCleanupFns = [];
		var isDestroyed = false;
		var instance = {
			state,
			setOptions: function setOptions(setOptionsAction) {
				var options2 = typeof setOptionsAction === "function" ? setOptionsAction(state.options) : setOptionsAction;
				cleanupModifierEffects();
				state.options = Object.assign({}, defaultOptions, state.options, options2);
				state.scrollParents = {
					reference: isElement$1(reference2) ? listScrollParents(reference2) : reference2.contextElement ? listScrollParents(reference2.contextElement) : [],
					popper: listScrollParents(popper2)
				};
				var orderedModifiers = orderModifiers(mergeByName([].concat(defaultModifiers2, state.options.modifiers)));
				state.orderedModifiers = orderedModifiers.filter(function(m) {
					return m.enabled;
				});
				runModifierEffects();
				return instance.update();
			},
			forceUpdate: function forceUpdate() {
				if (isDestroyed) return;
				var _state$elements = state.elements, reference3 = _state$elements.reference, popper3 = _state$elements.popper;
				if (!areValidElements(reference3, popper3)) return;
				state.rects = {
					reference: getCompositeRect(reference3, getOffsetParent(popper3), state.options.strategy === "fixed"),
					popper: getLayoutRect(popper3)
				};
				state.reset = false;
				state.placement = state.options.placement;
				state.orderedModifiers.forEach(function(modifier) {
					return state.modifiersData[modifier.name] = Object.assign({}, modifier.data);
				});
				for (var index = 0; index < state.orderedModifiers.length; index++) {
					if (state.reset === true) {
						state.reset = false;
						index = -1;
						continue;
					}
					var _state$orderedModifie = state.orderedModifiers[index], fn2 = _state$orderedModifie.fn, _state$orderedModifie2 = _state$orderedModifie.options, _options = _state$orderedModifie2 === void 0 ? {} : _state$orderedModifie2, name = _state$orderedModifie.name;
					if (typeof fn2 === "function") state = fn2({
						state,
						options: _options,
						name,
						instance
					}) || state;
				}
			},
			update: debounce$1(function() {
				return new Promise(function(resolve) {
					instance.forceUpdate();
					resolve(state);
				});
			}),
			destroy: function destroy() {
				cleanupModifierEffects();
				isDestroyed = true;
			}
		};
		if (!areValidElements(reference2, popper2)) return instance;
		instance.setOptions(options).then(function(state2) {
			if (!isDestroyed && options.onFirstUpdate) options.onFirstUpdate(state2);
		});
		function runModifierEffects() {
			state.orderedModifiers.forEach(function(_ref) {
				var name = _ref.name, _ref$options = _ref.options, options2 = _ref$options === void 0 ? {} : _ref$options, effect3 = _ref.effect;
				if (typeof effect3 === "function") {
					var cleanupFn = effect3({
						state,
						name,
						instance,
						options: options2
					});
					effectCleanupFns.push(cleanupFn || function noopFn2() {});
				}
			});
		}
		function cleanupModifierEffects() {
			effectCleanupFns.forEach(function(fn2) {
				return fn2();
			});
			effectCleanupFns = [];
		}
		return instance;
	};
}
var createPopper = /* @__PURE__ */ popperGenerator({ defaultModifiers: [
	eventListeners,
	popperOffsets$1,
	computeStyles$1,
	applyStyles$1,
	offset$1,
	flip$1,
	preventOverflow$1,
	arrow$1,
	hide$1
] });
var BOX_CLASS = "tippy-box";
var CONTENT_CLASS = "tippy-content";
var BACKDROP_CLASS = "tippy-backdrop";
var ARROW_CLASS = "tippy-arrow";
var SVG_ARROW_CLASS = "tippy-svg-arrow";
var TOUCH_OPTIONS = {
	passive: true,
	capture: true
};
var TIPPY_DEFAULT_APPEND_TO = function TIPPY_DEFAULT_APPEND_TO2() {
	return document.body;
};
function getValueAtIndexOrReturn(value, index, defaultValue) {
	if (Array.isArray(value)) {
		var v = value[index];
		return v == null ? Array.isArray(defaultValue) ? defaultValue[index] : defaultValue : v;
	}
	return value;
}
function isType(value, type) {
	var str = {}.toString.call(value);
	return str.indexOf("[object") === 0 && str.indexOf(type + "]") > -1;
}
function invokeWithArgsOrReturn(value, args) {
	return typeof value === "function" ? value.apply(void 0, args) : value;
}
function debounce(fn2, ms) {
	if (ms === 0) return fn2;
	var timeout;
	return function(arg) {
		clearTimeout(timeout);
		timeout = setTimeout(function() {
			fn2(arg);
		}, ms);
	};
}
function removeProperties(obj, keys) {
	var clone = Object.assign({}, obj);
	keys.forEach(function(key) {
		delete clone[key];
	});
	return clone;
}
function splitBySpaces(value) {
	return value.split(/\s+/).filter(Boolean);
}
function normalizeToArray(value) {
	return [].concat(value);
}
function pushIfUnique(arr, value) {
	if (arr.indexOf(value) === -1) arr.push(value);
}
function unique(arr) {
	return arr.filter(function(item, index) {
		return arr.indexOf(item) === index;
	});
}
function getBasePlacement(placement) {
	return placement.split("-")[0];
}
function arrayFrom(value) {
	return [].slice.call(value);
}
function removeUndefinedProps(obj) {
	return Object.keys(obj).reduce(function(acc, key) {
		if (obj[key] !== void 0) acc[key] = obj[key];
		return acc;
	}, {});
}
function div() {
	return document.createElement("div");
}
function isElement(value) {
	return ["Element", "Fragment"].some(function(type) {
		return isType(value, type);
	});
}
function isNodeList(value) {
	return isType(value, "NodeList");
}
function isMouseEvent(value) {
	return isType(value, "MouseEvent");
}
function isReferenceElement(value) {
	return !!(value && value._tippy && value._tippy.reference === value);
}
function getArrayOfElements(value) {
	if (isElement(value)) return [value];
	if (isNodeList(value)) return arrayFrom(value);
	if (Array.isArray(value)) return value;
	return arrayFrom(document.querySelectorAll(value));
}
function setTransitionDuration(els, value) {
	els.forEach(function(el) {
		if (el) el.style.transitionDuration = value + "ms";
	});
}
function setVisibilityState(els, state) {
	els.forEach(function(el) {
		if (el) el.setAttribute("data-state", state);
	});
}
function getOwnerDocument(elementOrElements) {
	var _element$ownerDocumen;
	var element = normalizeToArray(elementOrElements)[0];
	return element != null && (_element$ownerDocumen = element.ownerDocument) != null && _element$ownerDocumen.body ? element.ownerDocument : document;
}
function isCursorOutsideInteractiveBorder(popperTreeData, event) {
	var clientX = event.clientX, clientY = event.clientY;
	return popperTreeData.every(function(_ref) {
		var popperRect = _ref.popperRect, popperState = _ref.popperState;
		var interactiveBorder = _ref.props.interactiveBorder;
		var basePlacement = getBasePlacement(popperState.placement);
		var offsetData = popperState.modifiersData.offset;
		if (!offsetData) return true;
		var topDistance = basePlacement === "bottom" ? offsetData.top.y : 0;
		var bottomDistance = basePlacement === "top" ? offsetData.bottom.y : 0;
		var leftDistance = basePlacement === "right" ? offsetData.left.x : 0;
		var rightDistance = basePlacement === "left" ? offsetData.right.x : 0;
		var exceedsTop = popperRect.top - clientY + topDistance > interactiveBorder;
		var exceedsBottom = clientY - popperRect.bottom - bottomDistance > interactiveBorder;
		var exceedsLeft = popperRect.left - clientX + leftDistance > interactiveBorder;
		var exceedsRight = clientX - popperRect.right - rightDistance > interactiveBorder;
		return exceedsTop || exceedsBottom || exceedsLeft || exceedsRight;
	});
}
function updateTransitionEndListener(box, action, listener) {
	var method = action + "EventListener";
	["transitionend", "webkitTransitionEnd"].forEach(function(event) {
		box[method](event, listener);
	});
}
function actualContains(parent, child) {
	var target = child;
	while (target) {
		var _target$getRootNode;
		if (parent.contains(target)) return true;
		target = target.getRootNode == null ? void 0 : (_target$getRootNode = target.getRootNode()) == null ? void 0 : _target$getRootNode.host;
	}
	return false;
}
var currentInput = { isTouch: false };
var lastMouseMoveTime = 0;
function onDocumentTouchStart() {
	if (currentInput.isTouch) return;
	currentInput.isTouch = true;
	if (window.performance) document.addEventListener("mousemove", onDocumentMouseMove);
}
function onDocumentMouseMove() {
	var now = performance.now();
	if (now - lastMouseMoveTime < 20) {
		currentInput.isTouch = false;
		document.removeEventListener("mousemove", onDocumentMouseMove);
	}
	lastMouseMoveTime = now;
}
function onWindowBlur() {
	var activeElement = document.activeElement;
	if (isReferenceElement(activeElement)) {
		var instance = activeElement._tippy;
		if (activeElement.blur && !instance.state.isVisible) activeElement.blur();
	}
}
function bindGlobalEventListeners() {
	document.addEventListener("touchstart", onDocumentTouchStart, TOUCH_OPTIONS);
	window.addEventListener("blur", onWindowBlur);
}
var isIE11 = typeof window !== "undefined" && typeof document !== "undefined" ? !!window.msCrypto : false;
var defaultProps = Object.assign({
	appendTo: TIPPY_DEFAULT_APPEND_TO,
	aria: {
		content: "auto",
		expanded: "auto"
	},
	delay: 0,
	duration: [300, 250],
	getReferenceClientRect: null,
	hideOnClick: true,
	ignoreAttributes: false,
	interactive: false,
	interactiveBorder: 2,
	interactiveDebounce: 0,
	moveTransition: "",
	offset: [0, 10],
	onAfterUpdate: function onAfterUpdate() {},
	onBeforeUpdate: function onBeforeUpdate() {},
	onCreate: function onCreate() {},
	onDestroy: function onDestroy() {},
	onHidden: function onHidden() {},
	onHide: function onHide() {},
	onMount: function onMount() {},
	onShow: function onShow() {},
	onShown: function onShown() {},
	onTrigger: function onTrigger() {},
	onUntrigger: function onUntrigger() {},
	onClickOutside: function onClickOutside() {},
	placement: "top",
	plugins: [],
	popperOptions: {},
	render: null,
	showOnCreate: false,
	touch: true,
	trigger: "mouseenter focus",
	triggerTarget: null
}, {
	animateFill: false,
	followCursor: false,
	inlinePositioning: false,
	sticky: false
}, {
	allowHTML: false,
	animation: "fade",
	arrow: true,
	content: "",
	inertia: false,
	maxWidth: 350,
	role: "tooltip",
	theme: "",
	zIndex: 9999
});
var defaultKeys = Object.keys(defaultProps);
var setDefaultProps = function setDefaultProps2(partialProps) {
	Object.keys(partialProps).forEach(function(key) {
		defaultProps[key] = partialProps[key];
	});
};
function getExtendedPassedProps(passedProps) {
	var pluginProps2 = (passedProps.plugins || []).reduce(function(acc, plugin) {
		var name = plugin.name, defaultValue = plugin.defaultValue;
		if (name) {
			var _name;
			acc[name] = passedProps[name] !== void 0 ? passedProps[name] : (_name = defaultProps[name]) != null ? _name : defaultValue;
		}
		return acc;
	}, {});
	return Object.assign({}, passedProps, pluginProps2);
}
function getDataAttributeProps(reference2, plugins) {
	return (plugins ? Object.keys(getExtendedPassedProps(Object.assign({}, defaultProps, { plugins }))) : defaultKeys).reduce(function(acc, key) {
		var valueAsString = (reference2.getAttribute("data-tippy-" + key) || "").trim();
		if (!valueAsString) return acc;
		if (key === "content") acc[key] = valueAsString;
		else try {
			acc[key] = JSON.parse(valueAsString);
		} catch (e) {
			acc[key] = valueAsString;
		}
		return acc;
	}, {});
}
function evaluateProps(reference2, props) {
	var out = Object.assign({}, props, { content: invokeWithArgsOrReturn(props.content, [reference2]) }, props.ignoreAttributes ? {} : getDataAttributeProps(reference2, props.plugins));
	out.aria = Object.assign({}, defaultProps.aria, out.aria);
	out.aria = {
		expanded: out.aria.expanded === "auto" ? props.interactive : out.aria.expanded,
		content: out.aria.content === "auto" ? props.interactive ? null : "describedby" : out.aria.content
	};
	return out;
}
var innerHTML = function innerHTML2() {
	return "innerHTML";
};
function dangerouslySetInnerHTML(element, html) {
	element[innerHTML()] = html;
}
function createArrowElement(value) {
	var arrow2 = div();
	if (value === true) arrow2.className = ARROW_CLASS;
	else {
		arrow2.className = SVG_ARROW_CLASS;
		if (isElement(value)) arrow2.appendChild(value);
		else dangerouslySetInnerHTML(arrow2, value);
	}
	return arrow2;
}
function setContent(content, props) {
	if (isElement(props.content)) {
		dangerouslySetInnerHTML(content, "");
		content.appendChild(props.content);
	} else if (typeof props.content !== "function") if (props.allowHTML) dangerouslySetInnerHTML(content, props.content);
	else content.textContent = props.content;
}
function getChildren(popper2) {
	var box = popper2.firstElementChild;
	var boxChildren = arrayFrom(box.children);
	return {
		box,
		content: boxChildren.find(function(node) {
			return node.classList.contains(CONTENT_CLASS);
		}),
		arrow: boxChildren.find(function(node) {
			return node.classList.contains(ARROW_CLASS) || node.classList.contains(SVG_ARROW_CLASS);
		}),
		backdrop: boxChildren.find(function(node) {
			return node.classList.contains(BACKDROP_CLASS);
		})
	};
}
function render(instance) {
	var popper2 = div();
	var box = div();
	box.className = BOX_CLASS;
	box.setAttribute("data-state", "hidden");
	box.setAttribute("tabindex", "-1");
	var content = div();
	content.className = CONTENT_CLASS;
	content.setAttribute("data-state", "hidden");
	setContent(content, instance.props);
	popper2.appendChild(box);
	box.appendChild(content);
	onUpdate(instance.props, instance.props);
	function onUpdate(prevProps, nextProps) {
		var _getChildren = getChildren(popper2), box2 = _getChildren.box, content2 = _getChildren.content, arrow2 = _getChildren.arrow;
		if (nextProps.theme) box2.setAttribute("data-theme", nextProps.theme);
		else box2.removeAttribute("data-theme");
		if (typeof nextProps.animation === "string") box2.setAttribute("data-animation", nextProps.animation);
		else box2.removeAttribute("data-animation");
		if (nextProps.inertia) box2.setAttribute("data-inertia", "");
		else box2.removeAttribute("data-inertia");
		box2.style.maxWidth = typeof nextProps.maxWidth === "number" ? nextProps.maxWidth + "px" : nextProps.maxWidth;
		if (nextProps.role) box2.setAttribute("role", nextProps.role);
		else box2.removeAttribute("role");
		if (prevProps.content !== nextProps.content || prevProps.allowHTML !== nextProps.allowHTML) setContent(content2, instance.props);
		if (nextProps.arrow) {
			if (!arrow2) box2.appendChild(createArrowElement(nextProps.arrow));
			else if (prevProps.arrow !== nextProps.arrow) {
				box2.removeChild(arrow2);
				box2.appendChild(createArrowElement(nextProps.arrow));
			}
		} else if (arrow2) box2.removeChild(arrow2);
	}
	return {
		popper: popper2,
		onUpdate
	};
}
render.$$tippy = true;
var idCounter = 1;
var mouseMoveListeners = [];
var mountedInstances = [];
function createTippy(reference2, passedProps) {
	var props = evaluateProps(reference2, Object.assign({}, defaultProps, getExtendedPassedProps(removeUndefinedProps(passedProps))));
	var showTimeout;
	var hideTimeout;
	var scheduleHideAnimationFrame;
	var isVisibleFromClick = false;
	var didHideDueToDocumentMouseDown = false;
	var didTouchMove = false;
	var ignoreOnFirstUpdate = false;
	var lastTriggerEvent;
	var currentTransitionEndListener;
	var onFirstUpdate;
	var listeners = [];
	var debouncedOnMouseMove = debounce(onMouseMove, props.interactiveDebounce);
	var currentTarget;
	var id = idCounter++;
	var popperInstance = null;
	var plugins = unique(props.plugins);
	var instance = {
		id,
		reference: reference2,
		popper: div(),
		popperInstance,
		props,
		state: {
			isEnabled: true,
			isVisible: false,
			isDestroyed: false,
			isMounted: false,
			isShown: false
		},
		plugins,
		clearDelayTimeouts,
		setProps,
		setContent: setContent2,
		show,
		hide: hide2,
		hideWithInteractivity,
		enable,
		disable,
		unmount,
		destroy
	};
	if (!props.render) return instance;
	var _props$render = props.render(instance), popper2 = _props$render.popper, onUpdate = _props$render.onUpdate;
	popper2.setAttribute("data-tippy-root", "");
	popper2.id = "tippy-" + instance.id;
	instance.popper = popper2;
	reference2._tippy = instance;
	popper2._tippy = instance;
	var pluginsHooks = plugins.map(function(plugin) {
		return plugin.fn(instance);
	});
	var hasAriaExpanded = reference2.hasAttribute("aria-expanded");
	addListeners();
	handleAriaExpandedAttribute();
	handleStyles();
	invokeHook("onCreate", [instance]);
	if (props.showOnCreate) scheduleShow();
	popper2.addEventListener("mouseenter", function() {
		if (instance.props.interactive && instance.state.isVisible) instance.clearDelayTimeouts();
	});
	popper2.addEventListener("mouseleave", function() {
		if (instance.props.interactive && instance.props.trigger.indexOf("mouseenter") >= 0) getDocument().addEventListener("mousemove", debouncedOnMouseMove);
	});
	return instance;
	function getNormalizedTouchSettings() {
		var touch = instance.props.touch;
		return Array.isArray(touch) ? touch : [touch, 0];
	}
	function getIsCustomTouchBehavior() {
		return getNormalizedTouchSettings()[0] === "hold";
	}
	function getIsDefaultRenderFn() {
		var _instance$props$rende;
		return !!((_instance$props$rende = instance.props.render) != null && _instance$props$rende.$$tippy);
	}
	function getCurrentTarget() {
		return currentTarget || reference2;
	}
	function getDocument() {
		var parent = getCurrentTarget().parentNode;
		return parent ? getOwnerDocument(parent) : document;
	}
	function getDefaultTemplateChildren() {
		return getChildren(popper2);
	}
	function getDelay(isShow) {
		if (instance.state.isMounted && !instance.state.isVisible || currentInput.isTouch || lastTriggerEvent && lastTriggerEvent.type === "focus") return 0;
		return getValueAtIndexOrReturn(instance.props.delay, isShow ? 0 : 1, defaultProps.delay);
	}
	function handleStyles(fromHide) {
		if (fromHide === void 0) fromHide = false;
		popper2.style.pointerEvents = instance.props.interactive && !fromHide ? "" : "none";
		popper2.style.zIndex = "" + instance.props.zIndex;
	}
	function invokeHook(hook, args, shouldInvokePropsHook) {
		if (shouldInvokePropsHook === void 0) shouldInvokePropsHook = true;
		pluginsHooks.forEach(function(pluginHooks) {
			if (pluginHooks[hook]) pluginHooks[hook].apply(pluginHooks, args);
		});
		if (shouldInvokePropsHook) {
			var _instance$props;
			(_instance$props = instance.props)[hook].apply(_instance$props, args);
		}
	}
	function handleAriaContentAttribute() {
		var aria = instance.props.aria;
		if (!aria.content) return;
		var attr = "aria-" + aria.content;
		var id2 = popper2.id;
		normalizeToArray(instance.props.triggerTarget || reference2).forEach(function(node) {
			var currentValue = node.getAttribute(attr);
			if (instance.state.isVisible) node.setAttribute(attr, currentValue ? currentValue + " " + id2 : id2);
			else {
				var nextValue = currentValue && currentValue.replace(id2, "").trim();
				if (nextValue) node.setAttribute(attr, nextValue);
				else node.removeAttribute(attr);
			}
		});
	}
	function handleAriaExpandedAttribute() {
		if (hasAriaExpanded || !instance.props.aria.expanded) return;
		normalizeToArray(instance.props.triggerTarget || reference2).forEach(function(node) {
			if (instance.props.interactive) node.setAttribute("aria-expanded", instance.state.isVisible && node === getCurrentTarget() ? "true" : "false");
			else node.removeAttribute("aria-expanded");
		});
	}
	function cleanupInteractiveMouseListeners() {
		getDocument().removeEventListener("mousemove", debouncedOnMouseMove);
		mouseMoveListeners = mouseMoveListeners.filter(function(listener) {
			return listener !== debouncedOnMouseMove;
		});
	}
	function onDocumentPress(event) {
		if (currentInput.isTouch) {
			if (didTouchMove || event.type === "mousedown") return;
		}
		var actualTarget = event.composedPath && event.composedPath()[0] || event.target;
		if (instance.props.interactive && actualContains(popper2, actualTarget)) return;
		if (normalizeToArray(instance.props.triggerTarget || reference2).some(function(el) {
			return actualContains(el, actualTarget);
		})) {
			if (currentInput.isTouch) return;
			if (instance.state.isVisible && instance.props.trigger.indexOf("click") >= 0) return;
		} else invokeHook("onClickOutside", [instance, event]);
		if (instance.props.hideOnClick === true) {
			instance.clearDelayTimeouts();
			instance.hide();
			didHideDueToDocumentMouseDown = true;
			setTimeout(function() {
				didHideDueToDocumentMouseDown = false;
			});
			if (!instance.state.isMounted) removeDocumentPress();
		}
	}
	function onTouchMove() {
		didTouchMove = true;
	}
	function onTouchStart() {
		didTouchMove = false;
	}
	function addDocumentPress() {
		var doc = getDocument();
		doc.addEventListener("mousedown", onDocumentPress, true);
		doc.addEventListener("touchend", onDocumentPress, TOUCH_OPTIONS);
		doc.addEventListener("touchstart", onTouchStart, TOUCH_OPTIONS);
		doc.addEventListener("touchmove", onTouchMove, TOUCH_OPTIONS);
	}
	function removeDocumentPress() {
		var doc = getDocument();
		doc.removeEventListener("mousedown", onDocumentPress, true);
		doc.removeEventListener("touchend", onDocumentPress, TOUCH_OPTIONS);
		doc.removeEventListener("touchstart", onTouchStart, TOUCH_OPTIONS);
		doc.removeEventListener("touchmove", onTouchMove, TOUCH_OPTIONS);
	}
	function onTransitionedOut(duration, callback) {
		onTransitionEnd(duration, function() {
			if (!instance.state.isVisible && popper2.parentNode && popper2.parentNode.contains(popper2)) callback();
		});
	}
	function onTransitionedIn(duration, callback) {
		onTransitionEnd(duration, callback);
	}
	function onTransitionEnd(duration, callback) {
		var box = getDefaultTemplateChildren().box;
		function listener(event) {
			if (event.target === box) {
				updateTransitionEndListener(box, "remove", listener);
				callback();
			}
		}
		if (duration === 0) return callback();
		updateTransitionEndListener(box, "remove", currentTransitionEndListener);
		updateTransitionEndListener(box, "add", listener);
		currentTransitionEndListener = listener;
	}
	function on(eventType, handler, options) {
		if (options === void 0) options = false;
		normalizeToArray(instance.props.triggerTarget || reference2).forEach(function(node) {
			node.addEventListener(eventType, handler, options);
			listeners.push({
				node,
				eventType,
				handler,
				options
			});
		});
	}
	function addListeners() {
		if (getIsCustomTouchBehavior()) {
			on("touchstart", onTrigger2, { passive: true });
			on("touchend", onMouseLeave, { passive: true });
		}
		splitBySpaces(instance.props.trigger).forEach(function(eventType) {
			if (eventType === "manual") return;
			on(eventType, onTrigger2);
			switch (eventType) {
				case "mouseenter":
					on("mouseleave", onMouseLeave);
					break;
				case "focus":
					on(isIE11 ? "focusout" : "blur", onBlurOrFocusOut);
					break;
				case "focusin":
					on("focusout", onBlurOrFocusOut);
					break;
			}
		});
	}
	function removeListeners() {
		listeners.forEach(function(_ref) {
			var node = _ref.node, eventType = _ref.eventType, handler = _ref.handler, options = _ref.options;
			node.removeEventListener(eventType, handler, options);
		});
		listeners = [];
	}
	function onTrigger2(event) {
		var _lastTriggerEvent;
		var shouldScheduleClickHide = false;
		if (!instance.state.isEnabled || isEventListenerStopped(event) || didHideDueToDocumentMouseDown) return;
		var wasFocused = ((_lastTriggerEvent = lastTriggerEvent) == null ? void 0 : _lastTriggerEvent.type) === "focus";
		lastTriggerEvent = event;
		currentTarget = event.currentTarget;
		handleAriaExpandedAttribute();
		if (!instance.state.isVisible && isMouseEvent(event)) mouseMoveListeners.forEach(function(listener) {
			return listener(event);
		});
		if (event.type === "click" && (instance.props.trigger.indexOf("mouseenter") < 0 || isVisibleFromClick) && instance.props.hideOnClick !== false && instance.state.isVisible) shouldScheduleClickHide = true;
		else scheduleShow(event);
		if (event.type === "click") isVisibleFromClick = !shouldScheduleClickHide;
		if (shouldScheduleClickHide && !wasFocused) scheduleHide(event);
	}
	function onMouseMove(event) {
		var target = event.target;
		var isCursorOverReferenceOrPopper = getCurrentTarget().contains(target) || popper2.contains(target);
		if (event.type === "mousemove" && isCursorOverReferenceOrPopper) return;
		if (isCursorOutsideInteractiveBorder(getNestedPopperTree().concat(popper2).map(function(popper3) {
			var _instance$popperInsta;
			var state2 = (_instance$popperInsta = popper3._tippy.popperInstance) == null ? void 0 : _instance$popperInsta.state;
			if (state2) return {
				popperRect: popper3.getBoundingClientRect(),
				popperState: state2,
				props
			};
			return null;
		}).filter(Boolean), event)) {
			cleanupInteractiveMouseListeners();
			scheduleHide(event);
		}
	}
	function onMouseLeave(event) {
		if (isEventListenerStopped(event) || instance.props.trigger.indexOf("click") >= 0 && isVisibleFromClick) return;
		if (instance.props.interactive) {
			instance.hideWithInteractivity(event);
			return;
		}
		scheduleHide(event);
	}
	function onBlurOrFocusOut(event) {
		if (instance.props.trigger.indexOf("focusin") < 0 && event.target !== getCurrentTarget()) return;
		if (instance.props.interactive && event.relatedTarget && popper2.contains(event.relatedTarget)) return;
		scheduleHide(event);
	}
	function isEventListenerStopped(event) {
		return currentInput.isTouch ? getIsCustomTouchBehavior() !== event.type.indexOf("touch") >= 0 : false;
	}
	function createPopperInstance() {
		destroyPopperInstance();
		var _instance$props2 = instance.props, popperOptions = _instance$props2.popperOptions, placement = _instance$props2.placement, offset2 = _instance$props2.offset, getReferenceClientRect = _instance$props2.getReferenceClientRect, moveTransition = _instance$props2.moveTransition;
		var arrow2 = getIsDefaultRenderFn() ? getChildren(popper2).arrow : null;
		var computedReference = getReferenceClientRect ? {
			getBoundingClientRect: getReferenceClientRect,
			contextElement: getReferenceClientRect.contextElement || getCurrentTarget()
		} : reference2;
		var modifiers = [
			{
				name: "offset",
				options: { offset: offset2 }
			},
			{
				name: "preventOverflow",
				options: { padding: {
					top: 2,
					bottom: 2,
					left: 5,
					right: 5
				} }
			},
			{
				name: "flip",
				options: { padding: 5 }
			},
			{
				name: "computeStyles",
				options: { adaptive: !moveTransition }
			},
			{
				name: "$$tippy",
				enabled: true,
				phase: "beforeWrite",
				requires: ["computeStyles"],
				fn: function fn2(_ref2) {
					var state2 = _ref2.state;
					if (getIsDefaultRenderFn()) {
						var box = getDefaultTemplateChildren().box;
						[
							"placement",
							"reference-hidden",
							"escaped"
						].forEach(function(attr) {
							if (attr === "placement") box.setAttribute("data-placement", state2.placement);
							else if (state2.attributes.popper["data-popper-" + attr]) box.setAttribute("data-" + attr, "");
							else box.removeAttribute("data-" + attr);
						});
						state2.attributes.popper = {};
					}
				}
			}
		];
		if (getIsDefaultRenderFn() && arrow2) modifiers.push({
			name: "arrow",
			options: {
				element: arrow2,
				padding: 3
			}
		});
		modifiers.push.apply(modifiers, (popperOptions == null ? void 0 : popperOptions.modifiers) || []);
		instance.popperInstance = createPopper(computedReference, popper2, Object.assign({}, popperOptions, {
			placement,
			onFirstUpdate,
			modifiers
		}));
	}
	function destroyPopperInstance() {
		if (instance.popperInstance) {
			instance.popperInstance.destroy();
			instance.popperInstance = null;
		}
	}
	function mount() {
		var appendTo = instance.props.appendTo;
		var parentNode;
		var node = getCurrentTarget();
		if (instance.props.interactive && appendTo === TIPPY_DEFAULT_APPEND_TO || appendTo === "parent") parentNode = node.parentNode;
		else parentNode = invokeWithArgsOrReturn(appendTo, [node]);
		if (!parentNode.contains(popper2)) parentNode.appendChild(popper2);
		instance.state.isMounted = true;
		createPopperInstance();
	}
	function getNestedPopperTree() {
		return arrayFrom(popper2.querySelectorAll("[data-tippy-root]"));
	}
	function scheduleShow(event) {
		instance.clearDelayTimeouts();
		if (event) invokeHook("onTrigger", [instance, event]);
		addDocumentPress();
		var delay = getDelay(true);
		var _getNormalizedTouchSe = getNormalizedTouchSettings(), touchValue = _getNormalizedTouchSe[0], touchDelay = _getNormalizedTouchSe[1];
		if (currentInput.isTouch && touchValue === "hold" && touchDelay) delay = touchDelay;
		if (delay) showTimeout = setTimeout(function() {
			instance.show();
		}, delay);
		else instance.show();
	}
	function scheduleHide(event) {
		instance.clearDelayTimeouts();
		invokeHook("onUntrigger", [instance, event]);
		if (!instance.state.isVisible) {
			removeDocumentPress();
			return;
		}
		if (instance.props.trigger.indexOf("mouseenter") >= 0 && instance.props.trigger.indexOf("click") >= 0 && ["mouseleave", "mousemove"].indexOf(event.type) >= 0 && isVisibleFromClick) return;
		var delay = getDelay(false);
		if (delay) hideTimeout = setTimeout(function() {
			if (instance.state.isVisible) instance.hide();
		}, delay);
		else scheduleHideAnimationFrame = requestAnimationFrame(function() {
			instance.hide();
		});
	}
	function enable() {
		instance.state.isEnabled = true;
	}
	function disable() {
		instance.hide();
		instance.state.isEnabled = false;
	}
	function clearDelayTimeouts() {
		clearTimeout(showTimeout);
		clearTimeout(hideTimeout);
		cancelAnimationFrame(scheduleHideAnimationFrame);
	}
	function setProps(partialProps) {
		if (instance.state.isDestroyed) return;
		invokeHook("onBeforeUpdate", [instance, partialProps]);
		removeListeners();
		var prevProps = instance.props;
		var nextProps = evaluateProps(reference2, Object.assign({}, prevProps, removeUndefinedProps(partialProps), { ignoreAttributes: true }));
		instance.props = nextProps;
		addListeners();
		if (prevProps.interactiveDebounce !== nextProps.interactiveDebounce) {
			cleanupInteractiveMouseListeners();
			debouncedOnMouseMove = debounce(onMouseMove, nextProps.interactiveDebounce);
		}
		if (prevProps.triggerTarget && !nextProps.triggerTarget) normalizeToArray(prevProps.triggerTarget).forEach(function(node) {
			node.removeAttribute("aria-expanded");
		});
		else if (nextProps.triggerTarget) reference2.removeAttribute("aria-expanded");
		handleAriaExpandedAttribute();
		handleStyles();
		if (onUpdate) onUpdate(prevProps, nextProps);
		if (instance.popperInstance) {
			createPopperInstance();
			getNestedPopperTree().forEach(function(nestedPopper) {
				requestAnimationFrame(nestedPopper._tippy.popperInstance.forceUpdate);
			});
		}
		invokeHook("onAfterUpdate", [instance, partialProps]);
	}
	function setContent2(content) {
		instance.setProps({ content });
	}
	function show() {
		var isAlreadyVisible = instance.state.isVisible;
		var isDestroyed = instance.state.isDestroyed;
		var isDisabled = !instance.state.isEnabled;
		var isTouchAndTouchDisabled = currentInput.isTouch && !instance.props.touch;
		var duration = getValueAtIndexOrReturn(instance.props.duration, 0, defaultProps.duration);
		if (isAlreadyVisible || isDestroyed || isDisabled || isTouchAndTouchDisabled) return;
		if (getCurrentTarget().hasAttribute("disabled")) return;
		invokeHook("onShow", [instance], false);
		if (instance.props.onShow(instance) === false) return;
		instance.state.isVisible = true;
		if (getIsDefaultRenderFn()) popper2.style.visibility = "visible";
		handleStyles();
		addDocumentPress();
		if (!instance.state.isMounted) popper2.style.transition = "none";
		if (getIsDefaultRenderFn()) {
			var _getDefaultTemplateCh2 = getDefaultTemplateChildren(), box = _getDefaultTemplateCh2.box, content = _getDefaultTemplateCh2.content;
			setTransitionDuration([box, content], 0);
		}
		onFirstUpdate = function onFirstUpdate2() {
			var _instance$popperInsta2;
			if (!instance.state.isVisible || ignoreOnFirstUpdate) return;
			ignoreOnFirstUpdate = true;
			popper2.offsetHeight;
			popper2.style.transition = instance.props.moveTransition;
			if (getIsDefaultRenderFn() && instance.props.animation) {
				var _getDefaultTemplateCh3 = getDefaultTemplateChildren(), _box = _getDefaultTemplateCh3.box, _content = _getDefaultTemplateCh3.content;
				setTransitionDuration([_box, _content], duration);
				setVisibilityState([_box, _content], "visible");
			}
			handleAriaContentAttribute();
			handleAriaExpandedAttribute();
			pushIfUnique(mountedInstances, instance);
			(_instance$popperInsta2 = instance.popperInstance) == null || _instance$popperInsta2.forceUpdate();
			invokeHook("onMount", [instance]);
			if (instance.props.animation && getIsDefaultRenderFn()) onTransitionedIn(duration, function() {
				instance.state.isShown = true;
				invokeHook("onShown", [instance]);
			});
		};
		mount();
	}
	function hide2() {
		var isAlreadyHidden = !instance.state.isVisible;
		var isDestroyed = instance.state.isDestroyed;
		var isDisabled = !instance.state.isEnabled;
		var duration = getValueAtIndexOrReturn(instance.props.duration, 1, defaultProps.duration);
		if (isAlreadyHidden || isDestroyed || isDisabled) return;
		invokeHook("onHide", [instance], false);
		if (instance.props.onHide(instance) === false) return;
		instance.state.isVisible = false;
		instance.state.isShown = false;
		ignoreOnFirstUpdate = false;
		isVisibleFromClick = false;
		if (getIsDefaultRenderFn()) popper2.style.visibility = "hidden";
		cleanupInteractiveMouseListeners();
		removeDocumentPress();
		handleStyles(true);
		if (getIsDefaultRenderFn()) {
			var _getDefaultTemplateCh4 = getDefaultTemplateChildren(), box = _getDefaultTemplateCh4.box, content = _getDefaultTemplateCh4.content;
			if (instance.props.animation) {
				setTransitionDuration([box, content], duration);
				setVisibilityState([box, content], "hidden");
			}
		}
		handleAriaContentAttribute();
		handleAriaExpandedAttribute();
		if (instance.props.animation) {
			if (getIsDefaultRenderFn()) onTransitionedOut(duration, instance.unmount);
		} else instance.unmount();
	}
	function hideWithInteractivity(event) {
		getDocument().addEventListener("mousemove", debouncedOnMouseMove);
		pushIfUnique(mouseMoveListeners, debouncedOnMouseMove);
		debouncedOnMouseMove(event);
	}
	function unmount() {
		if (instance.state.isVisible) instance.hide();
		if (!instance.state.isMounted) return;
		destroyPopperInstance();
		getNestedPopperTree().forEach(function(nestedPopper) {
			nestedPopper._tippy.unmount();
		});
		if (popper2.parentNode) popper2.parentNode.removeChild(popper2);
		mountedInstances = mountedInstances.filter(function(i) {
			return i !== instance;
		});
		instance.state.isMounted = false;
		invokeHook("onHidden", [instance]);
	}
	function destroy() {
		if (instance.state.isDestroyed) return;
		instance.clearDelayTimeouts();
		instance.unmount();
		removeListeners();
		delete reference2._tippy;
		instance.state.isDestroyed = true;
		invokeHook("onDestroy", [instance]);
	}
}
function tippy(targets, optionalProps) {
	if (optionalProps === void 0) optionalProps = {};
	var plugins = defaultProps.plugins.concat(optionalProps.plugins || []);
	bindGlobalEventListeners();
	var passedProps = Object.assign({}, optionalProps, { plugins });
	var instances = getArrayOfElements(targets).reduce(function(acc, reference2) {
		var instance = reference2 && createTippy(reference2, passedProps);
		if (instance) acc.push(instance);
		return acc;
	}, []);
	return isElement(targets) ? instances[0] : instances;
}
tippy.defaultProps = defaultProps;
tippy.setDefaultProps = setDefaultProps;
tippy.currentInput = currentInput;
var applyStylesModifier = Object.assign({}, applyStyles$1, { effect: function effect2(_ref) {
	var state = _ref.state;
	var initialStyles = {
		popper: {
			position: state.options.strategy,
			left: "0",
			top: "0",
			margin: "0"
		},
		arrow: { position: "absolute" },
		reference: {}
	};
	Object.assign(state.elements.popper.style, initialStyles.popper);
	state.styles = initialStyles;
	if (state.elements.arrow) Object.assign(state.elements.arrow.style, initialStyles.arrow);
} });
var createSingleton = function createSingleton2(tippyInstances, optionalProps) {
	var _optionalProps$popper;
	if (optionalProps === void 0) optionalProps = {};
	var individualInstances = tippyInstances;
	var references = [];
	var triggerTargets = [];
	var currentTarget;
	var overrides = optionalProps.overrides;
	var interceptSetPropsCleanups = [];
	var shownOnCreate = false;
	function setTriggerTargets() {
		triggerTargets = individualInstances.map(function(instance) {
			return normalizeToArray(instance.props.triggerTarget || instance.reference);
		}).reduce(function(acc, item) {
			return acc.concat(item);
		}, []);
	}
	function setReferences() {
		references = individualInstances.map(function(instance) {
			return instance.reference;
		});
	}
	function enableInstances(isEnabled) {
		individualInstances.forEach(function(instance) {
			if (isEnabled) instance.enable();
			else instance.disable();
		});
	}
	function interceptSetProps(singleton2) {
		return individualInstances.map(function(instance) {
			var originalSetProps2 = instance.setProps;
			instance.setProps = function(props) {
				originalSetProps2(props);
				if (instance.reference === currentTarget) singleton2.setProps(props);
			};
			return function() {
				instance.setProps = originalSetProps2;
			};
		});
	}
	function prepareInstance(singleton2, target) {
		var index = triggerTargets.indexOf(target);
		if (target === currentTarget) return;
		currentTarget = target;
		var overrideProps = (overrides || []).concat("content").reduce(function(acc, prop) {
			acc[prop] = individualInstances[index].props[prop];
			return acc;
		}, {});
		singleton2.setProps(Object.assign({}, overrideProps, { getReferenceClientRect: typeof overrideProps.getReferenceClientRect === "function" ? overrideProps.getReferenceClientRect : function() {
			var _references$index;
			return (_references$index = references[index]) == null ? void 0 : _references$index.getBoundingClientRect();
		} }));
	}
	enableInstances(false);
	setReferences();
	setTriggerTargets();
	var singleton = tippy(div(), Object.assign({}, removeProperties(optionalProps, ["overrides"]), {
		plugins: [{ fn: function fn2() {
			return {
				onDestroy: function onDestroy2() {
					enableInstances(true);
				},
				onHidden: function onHidden2() {
					currentTarget = null;
				},
				onClickOutside: function onClickOutside2(instance) {
					if (instance.props.showOnCreate && !shownOnCreate) {
						shownOnCreate = true;
						currentTarget = null;
					}
				},
				onShow: function onShow2(instance) {
					if (instance.props.showOnCreate && !shownOnCreate) {
						shownOnCreate = true;
						prepareInstance(instance, references[0]);
					}
				},
				onTrigger: function onTrigger2(instance, event) {
					prepareInstance(instance, event.currentTarget);
				}
			};
		} }].concat(optionalProps.plugins || []),
		triggerTarget: triggerTargets,
		popperOptions: Object.assign({}, optionalProps.popperOptions, { modifiers: [].concat(((_optionalProps$popper = optionalProps.popperOptions) == null ? void 0 : _optionalProps$popper.modifiers) || [], [applyStylesModifier]) })
	}));
	var originalShow = singleton.show;
	singleton.show = function(target) {
		originalShow();
		if (!currentTarget && target == null) return prepareInstance(singleton, references[0]);
		if (currentTarget && target == null) return;
		if (typeof target === "number") return references[target] && prepareInstance(singleton, references[target]);
		if (individualInstances.indexOf(target) >= 0) {
			var ref = target.reference;
			return prepareInstance(singleton, ref);
		}
		if (references.indexOf(target) >= 0) return prepareInstance(singleton, target);
	};
	singleton.showNext = function() {
		var first = references[0];
		if (!currentTarget) return singleton.show(0);
		var index = references.indexOf(currentTarget);
		singleton.show(references[index + 1] || first);
	};
	singleton.showPrevious = function() {
		var last = references[references.length - 1];
		if (!currentTarget) return singleton.show(last);
		var index = references.indexOf(currentTarget);
		var target = references[index - 1] || last;
		singleton.show(target);
	};
	var originalSetProps = singleton.setProps;
	singleton.setProps = function(props) {
		overrides = props.overrides || overrides;
		originalSetProps(props);
	};
	singleton.setInstances = function(nextInstances) {
		enableInstances(true);
		interceptSetPropsCleanups.forEach(function(fn2) {
			return fn2();
		});
		individualInstances = nextInstances;
		enableInstances(false);
		setReferences();
		setTriggerTargets();
		interceptSetPropsCleanups = interceptSetProps(singleton);
		singleton.setProps({ triggerTarget: triggerTargets });
	};
	interceptSetPropsCleanups = interceptSetProps(singleton);
	return singleton;
};
tippy.setDefaultProps({ render });
function createUtilButtons(viewer, allPlugins) {
	return [
		{
			id: "reset-settings",
			icon: resetSettings,
			tooltip: "Reset All Settings",
			onclick: async () => {
				if (!await viewer.dialog.confirm("Reset settings: Are you sure you want to reset all plugin settings?")) return;
				const ps = allPlugins.map((p) => viewer.getPlugin(p));
				for (const p of ps) await p?.resetDefaults?.();
			}
		},
		{
			id: "clear-scene",
			icon: trash,
			tooltip: "Clear Scene",
			onclick: async () => {
				if (!await viewer.dialog.confirm("Clear scene: Are you sure you want to clear the scene?")) return;
				viewer.scene.disposeSceneModels();
			}
		},
		{
			id: "fit-scene",
			icon: focus,
			tooltip: "Fit Object/Scene",
			onclick: async () => {
				await viewer.fitToView(viewer.getPlugin(Hs)?.getSelectedObject() || void 0);
			}
		},
		{
			id: "loop-cam-views",
			icon: loopCamViews,
			tooltip: "Loop Camera Views",
			toggle: true,
			onclick: async () => {
				if (!viewer.getPlugin(v1)) return;
				viewer.getPlugin(v1).viewLooping = !viewer.getPlugin(v1).viewLooping;
			}
		},
		{
			id: "play-animations",
			icon: playIcon,
			tooltip: "Animations",
			toggle: true,
			onclick: async () => {
				if (viewer.timeline.running) {
					viewer.timeline.reset();
					viewer.timeline.stop();
				} else {
					viewer.timeline.reset();
					viewer.timeline.start();
				}
			}
		},
		{
			id: "auto-rotate-cc",
			icon: autoRotateCC,
			tooltip: "Auto rotate",
			toggle: true,
			onclick: async () => {
				const controls = viewer.scene.mainCamera.controls;
				if (controls?.autoRotate === void 0) return;
				controls.autoRotate = !controls.autoRotate;
			}
		},
		{
			id: "pivot-controls",
			icon: pivotEdit,
			tooltip: "Pivot Controls",
			toggle: true,
			onclick: async () => {
				const pcp = viewer.getPlugin(kl);
				if (!pcp) return;
				pcp.enabled = !pcp.enabled;
				const pep = viewer.getPlugin(Xn);
				if (pep) pep.enabled = pcp.enabled;
			}
		},
		{
			id: "snapshot",
			icon: snapshot,
			tooltip: "Capture Snapshot",
			onclick: async () => {
				const image = await viewer.getScreenshotBlob({ mimeType: "image/png" });
				image && Km(image, "screenshot.png");
			}
		},
		{
			id: "glb-export",
			icon: download,
			tooltip: "Export GLB",
			onclick: async () => {
				const glb = await viewer.exportScene();
				glb && Km(glb, "scene.glb");
			}
		}
	];
}
function setupFullscreenButton(viewer) {
	const fullScreenButton = Da({
		innerHTML: expand,
		id: "fsToggle",
		classList: ["round-button"],
		addToBody: false
	});
	fullScreenButton.dataset.tippyContent = "Full-Screen";
	viewer.getPlugin(Sh)?.addEventListener("enter", () => {
		fullScreenButton.innerHTML = collapse;
		fullScreenButton.dataset.tippyContent = "Exit Full-Screen";
	});
	viewer.getPlugin(Sh)?.addEventListener("exit", () => {
		fullScreenButton.innerHTML = expand;
		fullScreenButton.dataset.tippyContent = "Full-Screen";
	});
	fullScreenButton.onclick = () => {
		viewer.getPlugin(Sh)?.toggle(viewer.container);
	};
	viewer.container.appendChild(fullScreenButton);
	tippy(fullScreenButton, { placement: "left" });
}
function setupUtilButtonsBar(viewer, allPlugins) {
	const utilButtonsContainer = Da({
		classList: ["button-bar", "util-buttons-container"],
		addToBody: false
	});
	viewer.container.appendChild(utilButtonsContainer);
	const utilButtons = createUtilButtons(viewer, allPlugins);
	for (const utilButton of utilButtons) {
		const button = Da({
			innerHTML: utilButton.icon,
			id: utilButton.id,
			classList: ["button-bar-button", "util-button"],
			addToBody: false
		});
		button.dataset.tippyContent = utilButton.tooltip;
		button.onclick = () => {
			if (utilButton.toggle) button.classList.toggle("button-bar-selected-box");
			utilButton.onclick();
		};
		utilButtonsContainer.appendChild(button);
	}
	createSingleton(tippy(".util-button"), {
		moveTransition: "transform 0.2s ease-out",
		placement: "top"
	});
}
function setupWebGiLogo(viewer) {
	const webgiLogo = Da({
		innerHTML: "",
		id: "webgi-logo",
		addToBody: false
	});
	if (eg("logo-img")) webgiLogo.style.backgroundImage = `url(${eg("logo-img")})`;
	webgiLogo.onclick = () => {
		window.open(eg("logo-link") || "https://webgi.dev", "_blank");
	};
	viewer.container.appendChild(webgiLogo);
	tippy(webgiLogo, {
		placement: "right",
		content: "Powered by Threepipe SDK"
	});
}
var styles = ".button-bar{background:var(--tp-base-background-color);width:fit-content;width:-moz-fit-content;height:auto;display:flex;flex-direction:row;justify-content:center;flex-wrap:wrap;z-index:200;padding:.25rem .5rem .5rem;border-radius:.5rem;pointer-events:auto;box-shadow:0 2px 4px var(--tp-base-shadow-color);gap:8px;font-size:.85rem;line-height:130%;font-family:Inter,Roboto Mono,Source Code Pro,Menlo,Courier,monospace;opacity:1;transition:all .25s}.button-bar-button{background-color:transparent;cursor:pointer;width:auto;height:auto;font-weight:500;padding:.35rem .5rem;position:relative;-webkit-user-select:none;user-select:none;color:var(--tp-input-foreground-color, #cccccc);transition:color .25s}.button-bar-button:hover,.button-bar-selected,.button-bar-selected-box{color:var(--tp-label-foreground-color, #eeeeee)}.button-bar>.button-bar-button:not(:last-child):after{content:\"\";position:absolute;right:-5px;top:20%;width:2px;height:60%;border-radius:1px;background-color:var(--tp-container-background-color-active, #413762)}.button-bar-button:before{left:50%;width:0;content:\"\";position:absolute}.button-bar-selected:before{left:25%;width:50%;bottom:0;height:2px;border-radius:1px;background-color:var(--tp-container-foreground-color, #cccccc);transition:width .25s,left .25s}.button-bar-selected-box{background-color:#eee5;border-radius:.25rem;transition:all .25s}.round-button{width:1rem;height:1rem;padding:.6rem;background-color:var(--tp-base-background-color);border-radius:1.2rem;color:#ccc;cursor:pointer;box-shadow:0 2px 4px var(--tp-base-shadow-color);transition:all .25s;box-sizing:content-box!important}.round-button:hover{color:#fff}.util-buttons-container{bottom:1.25rem;right:1.25rem;position:absolute;gap:8px;padding:.25rem}.util-button{position:relative;width:auto;height:1.2rem;aspect-ratio:1;box-sizing:content-box!important}.mode-buttons-container{border-top:0;top:0;left:0;right:0;margin-left:auto;margin-right:auto;position:absolute;min-width:6rem;border-radius:0 0 .5rem .5rem;gap:8px;flex-wrap:nowrap!important;overflow-x:scroll;pointer-events:auto;max-width:100%;align-content:center;justify-content:flex-start;align-items:center;box-sizing:border-box}.mode-buttons-container::-webkit-scrollbar{display:none}.mode-buttons-container{-ms-overflow-style:none;scrollbar-width:none}.mode-button{font-weight:500}#webgi-logo{background-image:url(https://static.webgi.xyz/logo.svg);background-size:contain;background-repeat:no-repeat;background-position:center;bottom:1.25rem;left:1rem;z-index:100;width:7.5rem;height:2.5rem;position:absolute;cursor:pointer}#webgi-logo:hover{filter:grayscale(100%)}#fsToggle{position:absolute;right:1.25rem;top:1.25rem;color:var(--tp-container-foreground-color, #dddddd)}#assetManagerPopup{position:absolute;margin:auto;inset:0;color:#fff;padding:1.5rem;font-size:.85rem;overflow-y:scroll;background-color:var(--tp-base-background-color)}::-webkit-scrollbar{width:8px;height:8px}::-webkit-scrollbar-track{background:#28223ccc!important;border-radius:6px}::-webkit-scrollbar-thumb{background:#fff6;border-radius:6px}::-webkit-scrollbar-corner{background:#00000080}.tippy-box[data-theme~=editor]{margin:.25rem!important;background-color:var(--tp-base-background-color)!important;font-size:.9rem!important;color:var(--tp-container-foreground-color, #dddddd)!important}#tweakpaneUiContainer{margin-top:3.5rem}@media only screen and (max-width: 920px){#tweakpaneUiContainer{height:calc(100% - 12.5rem)!important;max-height:calc(100% - 12.5rem)!important}}#mcanvas{width:100%;height:100%;max-width:100%;max-height:100%;z-index:-1;display:block}#canvas-container{width:100%;height:100%;position:fixed;top:0;z-index:5;display:flex;justify-content:center;align-items:center}@media only screen and (min-width: 920px){#canvas-container{width:calc(100% - 3.5rem - max(var(--tweakpane-ui-container-width, 300px),3rem))!important;height:calc(100% - 5rem);margin:3.5rem 1.5rem 1.5rem!important;border-radius:.5rem;box-shadow:#00000040 0 25px 50px -12px}#mcanvas{border-radius:.5rem}#tweakpaneUiContainer{margin-top:2.5rem!important}}body{transition:background-color .5s ease;background-color:#d1d4e7}body.tpTheme-light{background-color:#e7eff8}body.tpTheme-dark{background-color:#424852}body.tpTheme-blue{background-color:#d1d4e7}body.tpTheme-white{background-color:#dcdcdc}body.tpTheme-black{background-color:#48495d}html,body{overflow:hidden;width:100%;height:100%;margin:0;padding:0;display:block;font-family:Inter,sans-serif!important}.font-inter{font-family:Inter,sans-serif!important}.font-gilroy{font-family:Gilroy,sans-serif!important}";
var tippyStyles = ".tippy-box[data-animation=fade][data-state=hidden]{opacity:0}[data-tippy-root]{max-width:calc(100vw - 10px)}.tippy-box{position:relative;background-color:#333;color:#fff;border-radius:4px;font-size:14px;line-height:1.4;white-space:normal;outline:0;transition-property:transform,visibility,opacity}.tippy-box[data-placement^=top]>.tippy-arrow{bottom:0}.tippy-box[data-placement^=top]>.tippy-arrow:before{bottom:-7px;left:0;border-width:8px 8px 0;border-top-color:initial;transform-origin:center top}.tippy-box[data-placement^=bottom]>.tippy-arrow{top:0}.tippy-box[data-placement^=bottom]>.tippy-arrow:before{top:-7px;left:0;border-width:0 8px 8px;border-bottom-color:initial;transform-origin:center bottom}.tippy-box[data-placement^=left]>.tippy-arrow{right:0}.tippy-box[data-placement^=left]>.tippy-arrow:before{border-width:8px 0 8px 8px;border-left-color:initial;right:-7px;transform-origin:center left}.tippy-box[data-placement^=right]>.tippy-arrow{left:0}.tippy-box[data-placement^=right]>.tippy-arrow:before{left:-7px;border-width:8px 8px 8px 0;border-right-color:initial;transform-origin:center right}.tippy-box[data-inertia][data-state=visible]{transition-timing-function:cubic-bezier(.54,1.5,.38,1.11)}.tippy-arrow{width:16px;height:16px;color:#333}.tippy-arrow:before{content:\"\";position:absolute;border-color:transparent;border-style:solid}.tippy-content{position:relative;padding:5px 9px;z-index:1}";
var _TweakpaneEditorPlugin = class _TweakpaneEditorPlugin extends pt {
	constructor() {
		super();
		this.enabled = true;
		this.dependencies = [TweakpaneUiPlugin, Sh];
		this._selectedMode = 0;
		this.modeKeys = [];
		this.modePlugins = [];
		this.modeDivs = [];
	}
	onAdded(viewer) {
		super.onAdded(viewer);
		mh(styles);
		mh(tippyStyles);
		tippy.setDefaultProps({
			theme: "editor",
			duration: 300,
			arrow: true,
			appendTo: () => viewer.container
		});
		setupWebGiLogo(viewer);
		setupFullscreenButton(viewer);
	}
	loadPlugins(plugins = {}) {
		if (!this._viewer) throw new Error("Plugin not added to viewer.");
		setupUtilButtonsBar(this._viewer, Object.values(plugins).flat());
		this.uiPlugin = this._viewer.getPlugin(TweakpaneUiPlugin);
		const buttonsContainer = Da({
			classList: ["mode-buttons-container", "button-bar"],
			addToBody: true
		});
		this.modeKeys = Object.keys(plugins);
		this.modePlugins = this.modeKeys.map((key) => plugins[key]);
		this.modeDivs = this.modeKeys.map((key, i) => {
			const d = Da({
				innerHTML: "",
				classList: ["mode-button", "button-bar-button"]
			});
			d.textContent = key;
			d.onclick = () => this.setSelectedMode(i);
			buttonsContainer.appendChild(d);
			return d;
		});
		this.setSelectedMode(0);
	}
	setSelectedMode(mode) {
		this._selectedMode = mode;
		for (let i = 0; i < this.modePlugins.length; i++) {
			const plugins = this.modePlugins[i].map((p) => this._viewer?.getPlugin(p));
			const visible = i === mode;
			for (const plugin of plugins) {
				if (!plugin?.uiConfig) continue;
				if (!plugin.uiConfig.uiRef) this.uiPlugin?.setupPluginUi(plugin);
				An(plugin.uiConfig, "hidden", !visible, true);
			}
		}
		for (let i = 0; i < this.modeKeys.length; i++) this.modeDivs[i]?.classList[this._selectedMode !== i ? "remove" : "add"]("mode-button-selected", "button-bar-selected");
		this.uiPlugin?.refreshPluginsEnabled();
	}
};
_TweakpaneEditorPlugin.PluginType = "TweakpaneEditorPlugin";
var TweakpaneEditorPlugin = _TweakpaneEditorPlugin;
/**
* @license
* ts-browser-helpers v0.19.4
* Copyright 2022-2025 repalash <palash@shaders.app>
* MIT License
* See ./dependencies.txt for bundled third-party dependencies and licenses.
*/
function ye({ innerHTML: t = "", id: e, classList: i, addToBody: n = true, elementTag: r = "div" }) {
	const o = document.createElement(r);
	return o.id = e, o.innerHTML = t, i && o.classList.add(...i), n && document.body.appendChild(o), o;
}
function W(t, e = document.head) {
	const i = document.createElement("style");
	return i.type = "text/css", i.innerText = t, e?.appendChild(i), i;
}
var K = (t, ...e) => String.raw({ raw: t }, ...e);
function getDefaultExportFromCjs(x) {
	return x && x.__esModule && Object.prototype.hasOwnProperty.call(x, "default") ? x["default"] : x;
}
var tree = { exports: {} };
/*! For license information please see tree.js.LICENSE.txt */
var hasRequiredTree;
function requireTree() {
	if (hasRequiredTree) return tree.exports;
	hasRequiredTree = 1;
	(function(module, exports) {
		(function(e, n) {
			module.exports = n();
		})(self, (function() {
			return (function() {
				var e = {
					820: function(e2, n2, t2) {
						var r2 = t2(537), o = t2.n(r2), s = t2(645), i = t2.n(s)()(o());
						i.push([
							e2.id,
							".treejs {\n  -webkit-box-sizing: border-box;\n          box-sizing: border-box;\n  font-size: 14px;\n  margin-left: -18px;\n  -webkit-user-select: none;\n     -moz-user-select: none;\n      -ms-user-select: none;\n          user-select: none;\n}\n.treejs *:after,\n.treejs *:before {\n  -webkit-box-sizing: border-box;\n          box-sizing: border-box;\n}\n.treejs > .treejs-node {\n  padding-left: 0;\n}\n.treejs .treejs-nodes {\n  list-style: none;\n  padding-left: 18px;\n  margin: 0;\n  overflow: hidden;\n  -webkit-transition: height 150ms ease-out, opacity 150ms ease-out;\n  -o-transition: height 150ms ease-out, opacity 150ms ease-out;\n  transition: height 150ms ease-out, opacity 150ms ease-out;\n}\n.treejs .treejs-node {\n  cursor: pointer;\n  overflow: hidden;\n}\n.treejs .treejs-node.treejs-placeholder {\n  padding-left: 18px;\n}\n.treejs .treejs-switcher {\n  display: inline-block;\n  vertical-align: middle;\n  width: 20px;\n  height: 20px;\n  cursor: pointer;\n  position: relative;\n  -webkit-transition: -webkit-transform 150ms ease-out;\n  transition: -webkit-transform 150ms ease-out;\n  -o-transition: transform 150ms ease-out;\n  transition: transform 150ms ease-out;\n  transition: transform 150ms ease-out, -webkit-transform 150ms ease-out;\n}\n.treejs .treejs-switcher:before {\n  position: absolute;\n  top: 8px;\n  left: 6px;\n  display: block;\n  content: ' ';\n  border: 4px solid transparent;\n  border-top: 4px solid rgba(245, 245, 245, 0.7);\n  -webkit-transition: border-color 150ms;\n  -o-transition: border-color 150ms;\n  transition: border-color 150ms;\n}\n.treejs .treejs-switcher:hover:before {\n  border-top: 4px solid rgba(245, 245, 245, 0.96);\n}\n.treejs .treejs-node__close > .treejs-switcher {\n  -webkit-transform: rotate(-90deg);\n      -ms-transform: rotate(-90deg);\n          transform: rotate(-90deg);\n}\n.treejs .treejs-node__close > .treejs-nodes {\n  height: 0;\n}\n.treejs .treejs-checkbox {\n  display: inline-block;\n  vertical-align: middle;\n  width: 20px;\n  height: 20px;\n  cursor: pointer;\n  position: relative;\n}\n.treejs .treejs-checkbox:before {\n  -webkit-transition: all 0.3s;\n  -o-transition: all 0.3s;\n  transition: all 0.3s;\n  cursor: pointer;\n  position: absolute;\n  top: 2px;\n  content: ' ';\n  display: block;\n  width: 16px;\n  height: 16px;\n  border: 1px solid #d9d9d9;\n  border-radius: 2px;\n}\n.treejs .treejs-checkbox:hover:before {\n  -webkit-box-shadow: 0 0 2px 1px #1890ff;\n          box-shadow: 0 0 2px 1px #1890ff;\n}\n.treejs .treejs-node__checked > .treejs-checkbox:before {\n  background-color: #1890ff;\n  border-color: #1890ff;\n}\n.treejs .treejs-node__checked > .treejs-checkbox:after {\n  position: absolute;\n  content: ' ';\n  display: block;\n  top: 4px;\n  left: 5px;\n  width: 5px;\n  height: 9px;\n  border: 2px solid #fff;\n  border-top: none;\n  border-left: none;\n  -webkit-transform: rotate(45deg);\n      -ms-transform: rotate(45deg);\n          transform: rotate(45deg);\n}\n.treejs .treejs-node__halfchecked > .treejs-checkbox:before {\n  background-color: #1890ff;\n  border-color: #1890ff;\n}\n.treejs .treejs-node__halfchecked > .treejs-checkbox:after {\n  position: absolute;\n  content: ' ';\n  display: block;\n  top: 9px;\n  left: 3px;\n  width: 10px;\n  height: 2px;\n  background-color: #fff;\n}\n.treejs .treejs-node__disabled {\n  cursor: not-allowed;\n  color: rgba(255, 255, 255, 0.25);\n}\n.treejs .treejs-node__disabled .treejs-checkbox {\n  cursor: not-allowed;\n}\n.treejs .treejs-node__disabled .treejs-checkbox:before {\n  cursor: not-allowed;\n  border-color: #d9d9d9 !important;\n  background-color: #f5f5f5 !important;\n}\n.treejs .treejs-node__disabled .treejs-checkbox:hover:before {\n  -webkit-box-shadow: none !important;\n          box-shadow: none !important;\n}\n.treejs .treejs-node__disabled .treejs-node__checked > .treejs-checkbox:after {\n  border-color: #d9d9d9;\n}\n.treejs .treejs-node__disabled .treejs-node__halfchecked > .treejs-checkbox:after {\n  background-color: #d9d9d9;\n}\n.treejs .treejs-node__disabled.treejs-node__checked > .treejs-checkbox:after {\n  border-color: #d9d9d9;\n}\n.treejs .treejs-node__disabled.treejs-node__halfchecked > .treejs-checkbox:after {\n  background-color: #d9d9d9;\n}\n.treejs .treejs-label {\n  vertical-align: middle;\n}\n",
							"",
							{
								version: 3,
								sources: ["webpack://./src/index.less"],
								names: [],
								mappings: "AAKA;EACE,8BAAA;UAAA,sBAAA;EACA,eAAA;EACA,kBAAA;EACA,yBAAA;KAAA,sBAAA;MAAA,qBAAA;UAAA,iBAAA;AAJF;AAAA;;EAQI,8BAAA;UAAA,sBAAA;AAJJ;AAOE;EACE,eAAA;AALJ;AAPA;EAgBI,gBAAA;EACA,kBAAA;EACA,SAAA;EACA,gBAAA;EACA,iEAAA;EAAA,4DAAA;EAAA,yDAAA;AANJ;AAdA;EAwBI,eAAA;EACA,gBAAA;AAPJ;AASI;EACE,kBAAA;AAPN;AArBA;EAiCI,qBAAA;EACA,sBAAA;EACA,WAAA;EACA,YAAA;EACA,eAAA;EACA,kBAAA;EACA,oDAAA;EAAA,4CAAA;EAAA,uCAAA;EAAA,oCAAA;EAAA,sEAAA;AATJ;AAWI;EACE,kBAAA;EACA,QAAA;EACA,SAAA;EACA,cAAA;EACA,YAAA;EACA,6BAAA;EACA,8CAAA;EACA,sCAAA;EAAA,iCAAA;EAAA,8BAAA;AATN;AAWI;EACE,+CAAA;AATN;AA3CA;EAwDI,iCAAA;MAAA,6BAAA;UAAA,yBAAA;AAVJ;AA9CA;EA2DI,SAAA;AAVJ;AAjDA;EA+DI,qBAAA;EACA,sBAAA;EACA,WAAA;EACA,YAAA;EACA,eAAA;EACA,kBAAA;AAXJ;AAaI;EACE,4BAAA;EAAA,uBAAA;EAAA,oBAAA;EACA,eAAA;EACA,kBAAA;EACA,QAAA;EACA,YAAA;EACA,cAAA;EACA,WAAA;EACA,YAAA;EACA,yBAAA;EACA,kBAAA;AAXN;AAaI;EACE,uCAAA;UAAA,+BAAA;AAXN;AAgBM;EACE,yBAAA;EACA,qBAAA;AAdR;AAgBM;EACE,kBAAA;EACA,YAAA;EACA,cAAA;EACA,QAAA;EACA,SAAA;EACA,UAAA;EACA,WAAA;EACA,sBAAA;EACA,gBAAA;EACA,iBAAA;EACA,gCAAA;MAAA,4BAAA;UAAA,wBAAA;AAdR;AAoBM;EACE,yBAAA;EACA,qBAAA;AAlBR;AAoBM;EACE,kBAAA;EACA,YAAA;EACA,cAAA;EACA,QAAA;EACA,SAAA;EACA,WAAA;EACA,WAAA;EACA,sBAAA;AAlBR;AAvGA;EA+HI,mBAAA;EACA,gCAAA;AArBJ;AA3GA;EAkIM,mBAAA;AApBN;AAqBM;EACE,mBAAA;EACA,gCAAA;EACA,oCAAA;AAnBR;AAqBM;EACE,mCAAA;UAAA,2BAAA;AAnBR;AAwBQ;EACE,qBAAA;AAtBV;AA4BQ;EACE,yBAAA;AA1BV;AAiCM;EACE,qBAAA;AA/BR;AAqCM;EACE,yBAAA;AAnCR;AAlIA;EA2KI,sBAAA;AAtCJ",
								sourcesContent: ["@color-disable: #d4d4d4;\n@bgcolor-disable: #f5f5f5;\n@greyborder: #d9d9d9;\n@bluebg: #1890ff;\n\n.treejs {\n  box-sizing: border-box;\n  font-size: 14px;\n  margin-left: -18px;\n  user-select: none;\n\n  *:after,\n  *:before {\n    box-sizing: border-box;\n  }\n\n  & > .treejs-node {\n    padding-left: 0;\n  }\n\n  .treejs-nodes {\n    list-style: none;\n    padding-left: 18px;\n    margin: 0; //  for default ul...\n    overflow: hidden;\n    transition: height 150ms ease-out, opacity 150ms ease-out;\n  }\n\n  .treejs-node {\n    cursor: pointer;\n    overflow: hidden;\n\n    &.treejs-placeholder {\n      padding-left: 18px;\n    }\n  }\n\n  .treejs-switcher {\n    display: inline-block;\n    vertical-align: middle;\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    position: relative;\n    transition: transform 150ms ease-out;\n\n    &:before {\n      position: absolute;\n      top: 8px;\n      left: 6px;\n      display: block;\n      content: ' ';\n      border: 4px solid transparent;\n      border-top: 4px solid rgba(245, 245, 245, 0.7);\n      transition: border-color 150ms;\n    }\n    &:hover:before {\n      border-top: 4px solid rgba(245, 245, 245, 0.96);\n    }\n  }\n  .treejs-node__close > .treejs-switcher {\n    transform: rotate(-90deg);\n  }\n  .treejs-node__close > .treejs-nodes {\n    height: 0;\n  }\n\n  .treejs-checkbox {\n    display: inline-block;\n    vertical-align: middle;\n    width: 20px;\n    height: 20px;\n    cursor: pointer;\n    position: relative;\n\n    &:before {\n      transition: all 0.3s;\n      cursor: pointer;\n      position: absolute;\n      top: 2px;\n      content: ' ';\n      display: block;\n      width: 16px;\n      height: 16px;\n      border: 1px solid @greyborder;\n      border-radius: 2px;\n    }\n    &:hover:before {\n      box-shadow: 0 0 2px 1px @bluebg;\n    }\n  }\n  .treejs-node__checked {\n    & > .treejs-checkbox {\n      &:before {\n        background-color: @bluebg;\n        border-color: @bluebg;\n      }\n      &:after {\n        position: absolute;\n        content: ' ';\n        display: block;\n        top: 4px;\n        left: 5px;\n        width: 5px;\n        height: 9px;\n        border: 2px solid #fff;\n        border-top: none;\n        border-left: none;\n        transform: rotate(45deg);\n      }\n    }\n  }\n  .treejs-node__halfchecked {\n    & > .treejs-checkbox {\n      &:before {\n        background-color: @bluebg;\n        border-color: @bluebg;\n      }\n      &:after {\n        position: absolute;\n        content: ' ';\n        display: block;\n        top: 9px;\n        left: 3px;\n        width: 10px;\n        height: 2px;\n        background-color: #fff;\n      }\n    }\n  }\n\n  .treejs-node__disabled {\n    cursor: not-allowed;\n    color: rgba(255, 255, 255, 0.25);\n    .treejs-checkbox {\n      cursor: not-allowed;\n      &:before {\n        cursor: not-allowed;\n        border-color: @greyborder !important;\n        background-color: @bgcolor-disable !important;\n      }\n      &:hover:before {\n        box-shadow: none !important;\n      }\n    }\n    .treejs-node__checked {\n      & > .treejs-checkbox {\n        &:after {\n          border-color: @greyborder;\n        }\n      }\n    }\n    .treejs-node__halfchecked {\n      & > .treejs-checkbox {\n        &:after {\n          background-color: @greyborder;\n        }\n      }\n    }\n  }\n  .treejs-node__disabled.treejs-node__checked {\n    & > .treejs-checkbox {\n      &:after {\n        border-color: @greyborder;\n      }\n    }\n  }\n  .treejs-node__disabled.treejs-node__halfchecked {\n    & > .treejs-checkbox {\n      &:after {\n        background-color: @greyborder;\n      }\n    }\n  }\n\n  .treejs-label {\n    vertical-align: middle;\n  }\n}\n"],
								sourceRoot: ""
							}
						]), n2.Z = i;
					},
					645: function(e2) {
						e2.exports = function(e3) {
							var n2 = [];
							return n2.toString = function() {
								return this.map((function(n3) {
									var t2 = "", r2 = void 0 !== n3[5];
									return n3[4] && (t2 += "@supports (".concat(n3[4], ") {")), n3[2] && (t2 += "@media ".concat(n3[2], " {")), r2 && (t2 += "@layer".concat(n3[5].length > 0 ? " ".concat(n3[5]) : "", " {")), t2 += e3(n3), r2 && (t2 += "}"), n3[2] && (t2 += "}"), n3[4] && (t2 += "}"), t2;
								})).join("");
							}, n2.i = function(e4, t2, r2, o, s) {
								"string" == typeof e4 && (e4 = [[
									null,
									e4,
									void 0
								]]);
								var i = {};
								if (r2) for (var a = 0; a < this.length; a++) {
									var A = this[a][0];
									null != A && (i[A] = true);
								}
								for (var c = 0; c < e4.length; c++) {
									var d = [].concat(e4[c]);
									r2 && i[d[0]] || (void 0 !== s && (void 0 === d[5] || (d[1] = "@layer".concat(d[5].length > 0 ? " ".concat(d[5]) : "", " {").concat(d[1], "}")), d[5] = s), t2 && (d[2] ? (d[1] = "@media ".concat(d[2], " {").concat(d[1], "}"), d[2] = t2) : d[2] = t2), o && (d[4] ? (d[1] = "@supports (".concat(d[4], ") {").concat(d[1], "}"), d[4] = o) : d[4] = "".concat(o)), n2.push(d));
								}
							}, n2;
						};
					},
					537: function(e2) {
						e2.exports = function(e3) {
							var n2 = e3[1], t2 = e3[3];
							if (!t2) return n2;
							if ("function" == typeof btoa) {
								var r2 = btoa(unescape(encodeURIComponent(JSON.stringify(t2)))), o = "sourceMappingURL=data:application/json;charset=utf-8;base64,".concat(r2), s = "/*# ".concat(o, " */"), i = t2.sources.map((function(e4) {
									return "/*# sourceURL=".concat(t2.sourceRoot || "").concat(e4, " */");
								}));
								return [n2].concat(i).concat([s]).join("\n");
							}
							return [n2].join("\n");
						};
					},
					379: function(e2) {
						var n2 = [];
						function t2(e3) {
							for (var t3 = -1, r3 = 0; r3 < n2.length; r3++) if (n2[r3].identifier === e3) {
								t3 = r3;
								break;
							}
							return t3;
						}
						function r2(e3, r3) {
							for (var s = {}, i = [], a = 0; a < e3.length; a++) {
								var A = e3[a], c = r3.base ? A[0] + r3.base : A[0], d = s[c] || 0, l = "".concat(c, " ").concat(d);
								s[c] = d + 1;
								var u = t2(l), f = {
									css: A[1],
									media: A[2],
									sourceMap: A[3],
									supports: A[4],
									layer: A[5]
								};
								if (-1 !== u) n2[u].references++, n2[u].updater(f);
								else {
									var p = o(f, r3);
									r3.byIndex = a, n2.splice(a, 0, {
										identifier: l,
										updater: p,
										references: 1
									});
								}
								i.push(l);
							}
							return i;
						}
						function o(e3, n3) {
							var t3 = n3.domAPI(n3);
							return t3.update(e3), function(n4) {
								if (n4) {
									if (n4.css === e3.css && n4.media === e3.media && n4.sourceMap === e3.sourceMap && n4.supports === e3.supports && n4.layer === e3.layer) return;
									t3.update(e3 = n4);
								} else t3.remove();
							};
						}
						e2.exports = function(e3, o2) {
							var s = r2(e3 = e3 || [], o2 = o2 || {});
							return function(e4) {
								e4 = e4 || [];
								for (var i = 0; i < s.length; i++) {
									var a = t2(s[i]);
									n2[a].references--;
								}
								for (var A = r2(e4, o2), c = 0; c < s.length; c++) {
									var d = t2(s[c]);
									0 === n2[d].references && (n2[d].updater(), n2.splice(d, 1));
								}
								s = A;
							};
						};
					},
					216: function(e2) {
						e2.exports = function(e3) {
							var n2 = document.createElement("style");
							return e3.setAttributes(n2, e3.attributes), e3.insert(n2, e3.options), n2;
						};
					},
					636: function(e2, n2, t2) {
						e2.exports = function(e3) {
							var n3 = t2.nc;
							n3 && e3.setAttribute("nonce", n3);
						};
					},
					795: function(e2) {
						e2.exports = function(e3) {
							var n2 = e3.insertStyleElement(e3);
							return {
								update: function(t2) {
									(function(e4, n3, t3) {
										var r2 = "";
										t3.supports && (r2 += "@supports (".concat(t3.supports, ") {")), t3.media && (r2 += "@media ".concat(t3.media, " {"));
										var o = void 0 !== t3.layer;
										o && (r2 += "@layer".concat(t3.layer.length > 0 ? " ".concat(t3.layer) : "", " {")), r2 += t3.css, o && (r2 += "}"), t3.media && (r2 += "}"), t3.supports && (r2 += "}");
										var s = t3.sourceMap;
										s && "undefined" != typeof btoa && (r2 += "\n/", r2 += "*# sourceMappingURL=data:application/json;base64,".concat(btoa(unescape(encodeURIComponent(JSON.stringify(s)))), " *"), r2 += "/"), n3.styleTagTransform(r2, e4, n3.options);
									})(n2, e3, t2);
								},
								remove: function() {
									(function(e4) {
										if (null === e4.parentNode) return false;
										e4.parentNode.removeChild(e4);
									})(n2);
								}
							};
						};
					},
					589: function(e2) {
						e2.exports = function(e3, n2) {
							if (n2.styleSheet) n2.styleSheet.cssText = e3;
							else {
								for (; n2.firstChild;) n2.removeChild(n2.firstChild);
								n2.appendChild(document.createTextNode(e3));
							}
						};
					}
				}, n = {};
				function t(r2) {
					var o = n[r2];
					if (void 0 !== o) return o.exports;
					var s = n[r2] = {
						id: r2,
						exports: {}
					};
					return e[r2](s, s.exports, t), s.exports;
				}
				t.n = function(e2) {
					var n2 = e2 && e2.__esModule ? function() {
						return e2.default;
					} : function() {
						return e2;
					};
					return t.d(n2, { a: n2 }), n2;
				}, t.d = function(e2, n2) {
					for (var r2 in n2) t.o(n2, r2) && !t.o(e2, r2) && Object.defineProperty(e2, r2, {
						enumerable: true,
						get: n2[r2]
					});
				}, t.o = function(e2, n2) {
					return Object.prototype.hasOwnProperty.call(e2, n2);
				}, t.nc = void 0;
				var r = {};
				return (function() {
					t.d(r, { default: function() {
						return _;
					} });
					var e2 = t(379), n2 = t.n(e2), o = t(795), s = t.n(o), i = t(636), a = t.n(i), A = t(216), c = t.n(A), d = t(589), l = t.n(d), u = t(820), f = {};
					u.Z && u.Z.locals && (f.locals = u.Z.locals);
					var p, h = 0, b = {};
					b.styleTagTransform = l(), b.setAttributes = a(), b.insert = function(e3, n3) {
						(n3.target || document.head).appendChild(e3);
					}, b.domAPI = s(), b.insertStyleElement = c(), f.use = function(e3) {
						return b.options = e3 || {}, h++ || (p = n2()(u.Z, b)), f;
					}, f.unuse = function() {
						h > 0 && !--h && (p(), p = null);
					};
					var y = f;
					function v(e3, n3) {
						return (function(e4) {
							if (Array.isArray(e4)) return e4;
						})(e3) || (function(e4, n4) {
							var t2 = null == e4 ? null : "undefined" != typeof Symbol && e4[Symbol.iterator] || e4["@@iterator"];
							if (null != t2) {
								var r2, o2, s2 = [], i2 = true, a2 = false;
								try {
									for (t2 = t2.call(e4); !(i2 = (r2 = t2.next()).done) && (s2.push(r2.value), !n4 || s2.length !== n4); i2 = true);
								} catch (e5) {
									a2 = true, o2 = e5;
								} finally {
									try {
										i2 || null == t2.return || t2.return();
									} finally {
										if (a2) throw o2;
									}
								}
								return s2;
							}
						})(e3, n3) || (function(e4, n4) {
							if (e4) {
								if ("string" == typeof e4) return j(e4, n4);
								var t2 = Object.prototype.toString.call(e4).slice(8, -1);
								return "Object" === t2 && e4.constructor && (t2 = e4.constructor.name), "Map" === t2 || "Set" === t2 ? Array.from(e4) : "Arguments" === t2 || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(t2) ? j(e4, n4) : void 0;
							}
						})(e3, n3) || (function() {
							throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method.");
						})();
					}
					function j(e3, n3) {
						(null == n3 || n3 > e3.length) && (n3 = e3.length);
						for (var t2 = 0, r2 = new Array(n3); t2 < n3; t2++) r2[t2] = e3[t2];
						return r2;
					}
					function m(e3, n3) {
						var t2 = Object.keys(e3);
						if (Object.getOwnPropertySymbols) {
							var r2 = Object.getOwnPropertySymbols(e3);
							n3 && (r2 = r2.filter((function(n4) {
								return Object.getOwnPropertyDescriptor(e3, n4).enumerable;
							}))), t2.push.apply(t2, r2);
						}
						return t2;
					}
					function g(e3) {
						for (var n3 = 1; n3 < arguments.length; n3++) {
							var t2 = null != arguments[n3] ? arguments[n3] : {};
							n3 % 2 ? m(Object(t2), true).forEach((function(n4) {
								E(e3, n4, t2[n4]);
							})) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e3, Object.getOwnPropertyDescriptors(t2)) : m(Object(t2)).forEach((function(n4) {
								Object.defineProperty(e3, n4, Object.getOwnPropertyDescriptor(t2, n4));
							}));
						}
						return e3;
					}
					function E(e3, n3, t2) {
						return n3 in e3 ? Object.defineProperty(e3, n3, {
							value: t2,
							enumerable: true,
							configurable: true,
							writable: true
						}) : e3[n3] = t2, e3;
					}
					function k(e3, n3) {
						for (var t2 = 0; t2 < n3.length; t2++) {
							var r2 = n3[t2];
							r2.enumerable = r2.enumerable || false, r2.configurable = true, "value" in r2 && (r2.writable = true), Object.defineProperty(e3, r2.key, r2);
						}
					}
					function C(e3) {
						var n3 = {};
						return e3.reduce((function(e4, t2) {
							return n3[t2] || (n3[t2] = true, e4.push(t2)), e4;
						}), []);
					}
					function x(e3, n3) {
						requestAnimationFrame((function() {
							n3.enter(), requestAnimationFrame((function() {
								n3.active(), setTimeout((function() {
									n3.leave();
								}), e3);
							}));
						}));
					}
					function B(e3, n3) {
						try {
							var t2 = e3.liElementsById[n3.parent.id];
							t2.classList.contains("treejs-node__close") || t2.getElementsByClassName("treejs-switcher")[0].click();
						} catch (e4) {
							return;
						}
						Object.prototype.hasOwnProperty.call(n3, "parent") && B(e3, n3.parent);
					}
					function w(e3, n3) {
						var t2 = e3.liElementsById[n3.id];
						t2.classList.contains("treejs-node__close") && t2.getElementsByClassName("treejs-switcher")[0].click(), Object.prototype.hasOwnProperty.call(n3, "children") && n3.children.forEach((function(n4) {
							return w(e3, n4);
						}));
					}
					var _ = (function() {
						function e3(n4, t3) {
							(function(e4, n5) {
								if (!(e4 instanceof n5)) throw new TypeError("Cannot call a class as a function");
							})(this, e3), y.use({ target: "string" == typeof this.container ? document.querySelector(this.container) : this.container }), this.treeNodes = [], this.nodesById = {}, this.leafNodesById = {}, this.liElementsById = {}, this.willUpdateNodesById = {}, this.container = n4, this.options = Object.assign({
								values: [],
								disables: [],
								loaded: null,
								closeDepth: null
							}, t3), Object.defineProperties(this, {
								values: {
									get: function() {
										return this.getValues();
									},
									set: function(e4) {
										this.setValues(C(e4));
									}
								},
								disables: {
									get: function() {
										return this.getDisables();
									},
									set: function(e4) {
										this.setDisables(C(e4));
									}
								},
								selectedNodes: { get: function() {
									var e4 = [], n5 = this.nodesById;
									return Object.keys(n5).forEach((function(t4) {
										if (Object.prototype.hasOwnProperty.call(n5, t4) && (1 === n5[t4].status || 2 === n5[t4].status)) {
											var r3 = g({}, n5[t4]);
											delete r3.parent, delete r3.children, e4.push(r3);
										}
									})), e4;
								} },
								disabledNodes: { get: function() {
									var e4 = [], n5 = this.nodesById;
									return Object.keys(n5).forEach((function(t4) {
										if (Object.prototype.hasOwnProperty.call(n5, t4) && n5[t4].disabled) {
											var r3 = g({}, n5[t4]);
											delete r3.parent, e4.push(r3);
										}
									})), e4;
								} }
							}), this.init(this.options.data);
						}
						var n3, t2, r2;
						return n3 = e3, r2 = [
							{
								key: "onSwitcherClick",
								value: function(e4) {
									var n4 = e4.parentNode, t3 = n4.lastChild, r3 = t3.scrollHeight;
									n4.classList.contains("treejs-node__close") ? x(150, {
										enter: function() {
											t3.style.height = 0, t3.style.opacity = 0;
										},
										active: function() {
											t3.style.height = "".concat(r3, "px"), t3.style.opacity = 1;
										},
										leave: function() {
											t3.style.height = "", t3.style.opacity = "", n4.classList.remove("treejs-node__close");
										}
									}) : x(150, {
										enter: function() {
											t3.style.height = "".concat(r3, "px"), t3.style.opacity = 1;
										},
										active: function() {
											t3.style.height = 0, t3.style.opacity = 0;
										},
										leave: function() {
											t3.style.height = "", t3.style.opacity = "", n4.classList.add("treejs-node__close");
										}
									});
								}
							},
							{
								key: "parseTreeData",
								value: function(e4) {
									var n4, t3 = (n4 = e4, JSON.parse(JSON.stringify(n4))), r3 = {}, o2 = {}, s2 = [], i2 = [];
									return (function e5(n5, t4) {
										n5.forEach((function(n6) {
											r3[n6.id] = n6, n6.checked && s2.push(n6.id), n6.disabled && i2.push(n6.id), t4 && (n6.parent = t4), n6.children && n6.children.length ? e5(n6.children, n6) : o2[n6.id] = n6;
										}));
									})(t3), {
										treeNodes: t3,
										nodesById: r3,
										leafNodesById: o2,
										defaultValues: s2,
										defaultDisables: i2
									};
								}
							},
							{
								key: "createRootEle",
								value: function() {
									var e4 = document.createElement("div");
									return e4.classList.add("treejs"), e4;
								}
							},
							{
								key: "createUlEle",
								value: function() {
									var e4 = document.createElement("ul");
									return e4.classList.add("treejs-nodes"), e4;
								}
							},
							{
								key: "createLiEle",
								value: function(e4, n4) {
									var t3 = document.createElement("li");
									if (t3.classList.add("treejs-node"), n4 && t3.classList.add("treejs-node__close"), e4.children && e4.children.length) {
										var r3 = document.createElement("span");
										r3.classList.add("treejs-switcher"), t3.appendChild(r3);
									} else t3.classList.add("treejs-placeholder");
									var o2 = document.createElement("span");
									o2.classList.add("treejs-checkbox"), t3.appendChild(o2);
									var s2 = document.createElement("span");
									s2.classList.add("treejs-label");
									var i2 = document.createTextNode(e4.text);
									return s2.appendChild(i2), t3.appendChild(s2), t3.nodeId = e4.id, t3;
								}
							}
						], (t2 = [
							{
								key: "init",
								value: function(n4) {
									var t3 = e3.parseTreeData(n4), r3 = t3.treeNodes, o2 = t3.nodesById, s2 = t3.leafNodesById, i2 = t3.defaultValues, a2 = t3.defaultDisables;
									this.treeNodes = r3, this.nodesById = o2, this.leafNodesById = s2, this.render(this.treeNodes);
									var A2 = this.options, c2 = A2.values, d2 = A2.disables, l2 = A2.loaded;
									c2 && c2.length ? this.setValues(c2) : i2 && i2.length && this.setValues(i2), d2 && d2.length ? this.setDisables(d2) : a2 && a2.length && this.setDisables(a2), "function" == typeof l2 && l2.call(this);
								}
							},
							{
								key: "render",
								value: function(n4) {
									var t3 = e3.createRootEle();
									t3.appendChild(this.buildTree(n4, 0)), this.bindEvent(t3);
									var r3 = "string" == typeof this.container ? document.querySelector(this.container) : this.container;
									(function(e4) {
										for (; e4.firstChild;) e4.removeChild(e4.firstChild);
									})(r3), r3.appendChild(t3);
								}
							},
							{
								key: "buildTree",
								value: function(n4, t3) {
									var r3 = this, o2 = e3.createUlEle();
									return n4 && n4.length && n4.forEach((function(n5) {
										var s2 = e3.createLiEle(n5, t3 === r3.options.closeDepth - 1);
										r3.liElementsById[n5.id] = s2;
										var i2 = null;
										n5.children && n5.children.length && (i2 = r3.buildTree(n5.children, t3 + 1)), i2 && s2.appendChild(i2), o2.appendChild(s2);
									})), o2;
								}
							},
							{
								key: "bindEvent",
								value: function(n4) {
									var t3 = this;
									n4.addEventListener("click", (function(n5) {
										var r3 = n5.target;
										"SPAN" === r3.nodeName && r3.classList.contains("treejs-checkbox") ? t3.onItemClick(r3.parentNode.nodeId) : "SPAN" === r3.nodeName && r3.classList.contains("treejs-label") ? t3.onItemLabelClick(r3.parentNode.nodeId) : "LI" === r3.nodeName && r3.classList.contains("treejs-node") ? t3.onItemClick(r3.nodeId) : "SPAN" === r3.nodeName && r3.classList.contains("treejs-switcher") && e3.onSwitcherClick(r3);
									}), false);
								}
							},
							{
								key: "onItemClick",
								value: function(e4) {
									var n4 = this.nodesById[e4], t3 = this.options.onChange;
									n4.disabled || (this.setValue(e4), this.updateLiElements()), t3 && t3.call(this);
								}
							},
							{
								key: "onItemLabelClick",
								value: function(e4) {
									var n4 = this.options.onItemLabelClick;
									n4 && n4.call(this, e4);
								}
							},
							{
								key: "setValue",
								value: function(e4) {
									var n4 = this.nodesById[e4];
									if (n4) {
										var t3 = n4.status;
										n4.status = 1 === t3 || 2 === t3 ? 0 : 2, this.markWillUpdateNode(n4), this.walkUp(n4, "status"), this.walkDown(n4, "status");
									}
								}
							},
							{
								key: "getValues",
								value: function() {
									var e4 = this, n4 = [];
									return Object.keys(this.leafNodesById).forEach((function(t3) {
										Object.prototype.hasOwnProperty.call(e4.leafNodesById, t3) && (1 !== e4.leafNodesById[t3].status && 2 !== e4.leafNodesById[t3].status || n4.push(t3));
									})), n4;
								}
							},
							{
								key: "setValues",
								value: function(e4) {
									var n4 = this;
									this.emptyNodesCheckStatus(), e4.forEach((function(e5) {
										n4.setValue(e5);
									})), this.updateLiElements();
									var t3 = this.options.onChange;
									t3 && t3.call(this);
								}
							},
							{
								key: "setDisable",
								value: function(e4) {
									var n4 = this.nodesById[e4];
									n4 && (n4.disabled || (n4.disabled = true, this.markWillUpdateNode(n4), this.walkUp(n4, "disabled"), this.walkDown(n4, "disabled")));
								}
							},
							{
								key: "getDisables",
								value: function() {
									var e4 = this, n4 = [];
									return Object.keys(this.leafNodesById).forEach((function(t3) {
										Object.prototype.hasOwnProperty.call(e4.leafNodesById, t3) && e4.leafNodesById[t3].disabled && n4.push(t3);
									})), n4;
								}
							},
							{
								key: "setDisables",
								value: function(e4) {
									var n4 = this;
									this.emptyNodesDisable(), e4.forEach((function(e5) {
										n4.setDisable(e5);
									})), this.updateLiElements();
								}
							},
							{
								key: "emptyNodesCheckStatus",
								value: function() {
									this.willUpdateNodesById = this.getSelectedNodesById(), Object.values(this.willUpdateNodesById).forEach((function(e4) {
										e4.disabled || (e4.status = 0);
									}));
								}
							},
							{
								key: "emptyNodesDisable",
								value: function() {
									this.willUpdateNodesById = this.getDisabledNodesById(), Object.values(this.willUpdateNodesById).forEach((function(e4) {
										e4.disabled = false;
									}));
								}
							},
							{
								key: "getSelectedNodesById",
								value: function() {
									return Object.entries(this.nodesById).reduce((function(e4, n4) {
										var t3 = v(n4, 2), r3 = t3[0], o2 = t3[1];
										return 1 !== o2.status && 2 !== o2.status || (e4[r3] = o2), e4;
									}), {});
								}
							},
							{
								key: "getDisabledNodesById",
								value: function() {
									return Object.entries(this.nodesById).reduce((function(e4, n4) {
										var t3 = v(n4, 2), r3 = t3[0], o2 = t3[1];
										return o2.disabled && (e4[r3] = o2), e4;
									}), {});
								}
							},
							{
								key: "updateLiElements",
								value: function() {
									var e4 = this;
									Object.values(this.willUpdateNodesById).forEach((function(n4) {
										e4.updateLiElement(n4);
									})), this.willUpdateNodesById = {};
								}
							},
							{
								key: "markWillUpdateNode",
								value: function(e4) {
									this.willUpdateNodesById[e4.id] = e4;
								}
							},
							{
								key: "walkUp",
								value: function(e4, n4) {
									var t3 = e4.parent;
									if (t3) {
										if ("status" === n4) {
											var r3, o2 = t3.children.reduce((function(e5, n5) {
												return Number.isNaN(n5.status) ? e5 : e5 + n5.status;
											}), 0);
											if (r3 = o2 ? o2 === 2 * t3.children.length ? 2 : 1 : 0, t3.status === r3) return;
											t3.status = r3;
										} else {
											var s2 = t3.children.reduce((function(e5, n5) {
												return e5 && n5.disabled;
											}), true);
											if (t3.disabled === s2) return;
											t3.disabled = s2;
										}
										this.markWillUpdateNode(t3), this.walkUp(t3, n4);
									}
								}
							},
							{
								key: "walkDown",
								value: function(e4, n4) {
									var t3 = this;
									e4.children && e4.children.length && e4.children.forEach((function(r3) {
										"status" === n4 && r3.disabled || (r3[n4] = e4[n4], t3.markWillUpdateNode(r3), t3.walkDown(r3, n4));
									}));
								}
							},
							{
								key: "updateLiElement",
								value: function(e4) {
									var n4 = this.liElementsById[e4.id].classList;
									switch (e4.status) {
										case 0:
											n4.remove("treejs-node__halfchecked", "treejs-node__checked");
											break;
										case 1:
											n4.remove("treejs-node__checked"), n4.add("treejs-node__halfchecked");
											break;
										case 2: n4.remove("treejs-node__halfchecked"), n4.add("treejs-node__checked");
									}
									switch (e4.disabled) {
										case true:
											n4.contains("treejs-node__disabled") || n4.add("treejs-node__disabled");
											break;
										case false: n4.contains("treejs-node__disabled") && n4.remove("treejs-node__disabled");
									}
								}
							},
							{
								key: "collapseAll",
								value: function() {
									var e4 = this;
									Object.keys(this.leafNodesById).forEach((function(n4) {
										var t3 = e4.leafNodesById[n4];
										B(e4, t3);
									}));
								}
							},
							{
								key: "expandAll",
								value: function() {
									w(this, this.treeNodes[0]);
								}
							}
						]) && k(n3.prototype, t2), r2 && k(n3, r2), Object.defineProperty(n3, "prototype", { writable: false }), e3;
					})();
				})(), r.default;
			})();
		}));
	})(tree);
	return tree.exports;
}
var Tree = /* @__PURE__ */ getDefaultExportFromCjs(requireTree());
var _HierarchyUiPlugin = class _HierarchyUiPlugin extends pt {
	constructor(enabled = true) {
		super();
		this.enabled = true;
		this.toJSON = void 0;
		this.treeView = void 0;
		this._lastPointerShift = false;
		this._onPointerDown = (e) => {
			this._lastPointerShift = e.shiftKey || e.ctrlKey || e.metaKey;
		};
		this.hierarchyDiv = ye({
			innerHTML: "",
			id: "tpHierarchyContainer",
			addToBody: false
		});
		this.undoManager = void 0;
		this._selectedObjectChanged = () => {
			const picking = this._viewer?.getPlugin(Hs);
			if (!picking || !this.treeView) return;
			const liElem = this.treeView.liElementsById;
			const elems = Object.values(liElem);
			for (const li of elems) li.classList.remove("treejs-node-selected");
			const allSelected = picking.getSelectedObjects();
			for (const selected of allSelected) if (selected?.uuid) {
				const li = liElem[selected.uuid];
				if (li) li.classList.add("treejs-node-selected");
			}
			const primary = allSelected[0];
			if (primary?.uuid) {
				const li = liElem[primary.uuid];
				if (li) li.scrollIntoView({
					block: "nearest",
					inline: "nearest"
				});
			}
		};
		this._needsReset = false;
		this.uiConfig = {
			type: "folder",
			label: "Hierarchy",
			children: []
		};
		this._buildData = (data, obj) => {
			data.push({
				text: obj.name || "unnamed",
				id: obj.uuid,
				children: obj.children.reduce(this._buildData, [])
			});
			return data;
		};
		this._findVisible = (data, obj) => {
			if (!obj.visible) return data;
			data.push(obj.uuid);
			data.push(...obj.children.reduce(this._findVisible, []));
			return data;
		};
		this._setVisible = () => {
			this._viewer?.doOnce("postFrame", () => {
				const obj = this._viewer?.scene.modelRoot;
				if (!obj || !this.treeView) return;
				const changeMap = /* @__PURE__ */ new Map();
				function cAdd(o, v) {
					if (v !== (changeMap.get(o)?.[0] ?? o.visible)) changeMap.set(o, [v, o.visible]);
				}
				obj.traverse((o) => {
					if (o === obj) return;
					const node = this.treeView.nodesById[o.uuid];
					if (node) {
						cAdd(o, !!node.status);
						if (o.visible) o.traverseAncestors((p) => cAdd(p, true));
					}
				});
				const cmd = {
					redo: (refresh = true) => {
						let changed = false;
						changeMap.entries().forEach(([o, v]) => {
							if (o.visible === v[0]) return;
							o.visible = v[0];
							changed = true;
						});
						if (!changed) return;
						this._viewer?.scene?.setDirty({
							refreshScene: true,
							source: _HierarchyUiPlugin.PluginType,
							updateGround: false
						});
						refresh && this._refreshVisible();
					},
					undo: () => {
						let changed = false;
						changeMap.entries().forEach(([o, v]) => {
							if (o.visible === v[1]) return;
							o.visible = v[1];
							changed = true;
						});
						if (!changed) return;
						this._viewer?.scene?.setDirty({
							refreshScene: true,
							source: _HierarchyUiPlugin.PluginType,
							updateGround: false
						});
						this._refreshVisible();
					}
				};
				cmd.redo(false);
				this.undoManager?.record(cmd);
			});
		};
		this.enabled = enabled;
		this.reset = this.reset.bind(this);
		this._postFrame = this._postFrame.bind(this);
		this.uiConfig.domChildren = [this.hierarchyDiv];
		W(K`
#tpHierarchyContainer{
    width: 100%;
    height: auto;
    background-color: transparent;
    color: var(--tp-container-foreground-color, hsl(230, 7%, 75%));
    margin-top: 0;
}
.treejs .treejs-switcher:before {
    border-top: 6px solid var(--tp-container-foreground-color, hsl(230, 7%, 75%)) !important;
}
.treejs .treejs-switcher,.treejs-label,.treejs-checkbox {
    pointer-events: auto;
}

.treejs .treejs-node {
    pointer-events: none;
    position: relative;
}

.treejs .treejs-node.treejs-placeholder {
    padding-left: 20px !important;
}

.treejs .treejs-label {
    position: absolute;
    height: 16px;
    line-height: 16px;
    text-overflow: ellipsis;
    overflow: hidden;
    width: calc(100% - 50px);
    padding: 1px 4px;
    margin: 1px 0px;
    border-radius: 2px;
    box-sizing: content-box;
}

.treejs .treejs-node-selected .treejs-label {
    outline-offset: -1px;
    outline: solid 1px #1890ff;
}

.treejs .treejs-node-selected > .treejs-label {
    background-color: #067ce9;
    color: #eee;
    outline: none;
}
`);
	}
	reset(e) {
		if (e?.source === _HierarchyUiPlugin.PluginType) return;
		if (e && e.object && e.change === "visible" && this.treeView) {
			const nodeId = e.object.uuid;
			const node = this.treeView.nodesById[nodeId];
			if (node && !!node.status !== e.object.visible) {
				this.treeView.setValue(nodeId);
				this.treeView.updateLiElements();
			}
		}
		if (!e?.hierarchyChanged) return;
		if (e.object && (e.object.assetType === "widget" || e.object.userData?.isWidgetRoot)) return;
		this._needsReset = true;
	}
	async _reset() {
		this._needsReset = false;
		while (this.hierarchyDiv.firstChild) this.hierarchyDiv.firstChild.remove();
		const obj = this._viewer?.scene.modelRoot;
		if (!obj) return;
		const data = obj.children.reduce(this._buildData, []);
		let firstChange = false;
		return new Promise((resolve, _reject) => {
			this.treeView = new Tree(this.hierarchyDiv, {
				closeDepth: 1,
				data,
				loaded: function() {
					this.values = [];
					resolve();
				},
				onChange: () => {
					if (!firstChange) {
						firstChange = true;
						return;
					}
					this._setVisible();
				},
				onItemLabelClick: (item) => {
					const obj1 = this._viewer?.scene.modelRoot.getObjectByProperty("uuid", item);
					if (!obj1 || !obj.visible) return;
					const picking = this._viewer?.getPlugin(Hs);
					if (picking && this._lastPointerShift) picking.toggleSelectedObject(obj1);
					else obj1.dispatchEvent({
						type: "select",
						value: obj1,
						object: obj1,
						ui: true,
						bubbleToParent: true
					});
				}
			});
		}).then(() => {
			this._refreshVisible();
			this._selectedObjectChanged();
		});
	}
	_refreshVisible() {
		const obj = this._viewer?.scene.modelRoot;
		if (!obj) return;
		const visible = obj.children.reduce(this._findVisible, []);
		this.treeView?.emptyNodesCheckStatus();
		this.treeView?.treeNodes.map((n) => refreshVisible(n, visible, this.treeView));
		this.treeView?.updateLiElements();
	}
	onAdded(viewer) {
		super.onAdded(viewer);
		viewer.scene.addEventListener("sceneUpdate", this.reset);
		viewer.addEventListener("postFrame", this._postFrame);
		document.addEventListener("pointerdown", this._onPointerDown, true);
		viewer.forPlugin("PickingPlugin", (pi) => {
			pi.addEventListener("selectedObjectChanged", this._selectedObjectChanged);
		}, (pi) => {
			pi.removeEventListener("selectedObjectChanged", this._selectedObjectChanged);
		}, this);
		viewer.forPlugin("UndoManagerPlugin", (um) => {
			this.undoManager = um.undoManager;
		}, () => {
			this.undoManager = void 0;
		}, this);
		this.reset();
	}
	onRemove(viewer) {
		viewer.scene.removeEventListener("sceneUpdate", this.reset);
		viewer.removeEventListener("postFrame", this._postFrame);
		document.removeEventListener("pointerdown", this._onPointerDown, true);
		viewer.getPlugin(Hs)?.removeEventListener("selectedObjectChanged", this._selectedObjectChanged);
		return super.onRemove(viewer);
	}
	_postFrame() {
		if (this._needsReset) this._reset();
	}
	dispose() {}
};
_HierarchyUiPlugin.PluginType = "HierarchyUiPlugin";
var HierarchyUiPlugin = _HierarchyUiPlugin;
function refreshVisible(node, visibles, tree2) {
	const v = visibles.includes(node.id);
	const last = node.status;
	if (node.children.length) {
		let allVisible = true;
		for (const child of node.children) if (!refreshVisible(child, visibles, tree2)) allVisible = false;
		node.status = v ? allVisible ? 2 : 1 : 0;
	} else node.status = v ? 2 : 0;
	if (last !== node.status) tree2.willUpdateNodesById[node.id] = node;
	return node.status;
}
//#endregion
export { HierarchyUiPlugin, TweakpaneEditorPlugin };

//# sourceMappingURL=@threepipe_plugin-tweakpane-editor.js.map