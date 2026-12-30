/**
 * Smoke test for @jamesjiang8280/dsh-client-custom-skin.
 *
 * Simulates the DSH shell environment (window.__ModuleLoader__, localStorage,
 * a minimal DOM, and stub react / react/jsx-runtime) then:
 *   1. loads the client bundle factory,
 *   2. runs apply(ctx) against a fake client context,
 *   3. verifies the dedicated settings section + child item slot,
 *   4. verifies the backdrop element, body attribute and CSS variables,
 *   5. verifies the sidebar-transparency mapping and its independence,
 *   6. verifies background-tone detection driving the Appearance preference,
 *   7. exercises the preference store and the settings row component.
 *
 * Run: node smoke-test.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));

// ---------------------------------------------------------------------------
// Minimal DOM
// ---------------------------------------------------------------------------
function createClassList() {
	const set = new Set();
	return {
		add(...names) { for (const n of names) set.add(n); },
		remove(...names) { for (const n of names) set.delete(n); },
		contains(name) { return set.has(name); },
		toString() { return [...set].join(" "); }
	};
}

class FakeNode {
	constructor(tag = "div") {
		this.tag = tag;
		this.children = [];
		this.parent = null;
		this.attributes = new Map();
		this.style = {
			props: new Map(),
			setProperty(k, v) { this.props.set(k, v); },
			removeProperty(k) { this.props.delete(k); },
			getPropertyValue(k) { return this.props.get(k) ?? ""; }
		};
		this.dataset = {};
		this.classList = createClassList();
		this.hidden = false;
		this.textContent = "";
		this.value = "";
		this.files = null;
	}
	append(...nodes) {
		for (const n of nodes) {
			n.parent = this;
			this.children.push(n);
		}
	}
	appendChild(node) {
		node.parent = this;
		this.children.push(node);
		return node;
	}
	prepend(...nodes) {
		for (const n of nodes) {
			n.parent = this;
			this.children.unshift(n);
		}
	}
	insertBefore(node, ref) {
		const i = ref ? this.children.indexOf(ref) : -1;
		node.parent = this;
		if (i === -1) this.children.push(node);
		else this.children.splice(i, 0, node);
	}
	remove() {
		if (this.parent) {
			const i = this.parent.children.indexOf(this);
			if (i !== -1) this.parent.children.splice(i, 1);
			this.parent = null;
		}
	}
	contains(node) {
		if (node === this) return true;
		return this.children.some((c) => c.contains(node));
	}
	setAttribute(k, v) { this.attributes.set(k, String(v)); }
	getAttribute(k) { return this.attributes.get(k) ?? null; }
	removeAttribute(k) { this.attributes.delete(k); }
	hasAttribute(k) { return this.attributes.has(k); }
	addEventListener() {}
	removeEventListener() {}
	querySelector() { return null; }
	querySelectorAll() { return []; }
	focus() {}
	click() { this.clicked = (this.clicked ?? 0) + 1; }
}

function createDocument() {
	const body = new FakeNode("body");
	const head = new FakeNode("head");
	const html = new FakeNode("html");
	html.append(body);
	const doc = {
		head,
		body,
		documentElement: html,
		createElement(tag) { return new FakeNode(tag); },
		createTextNode(text) { const n = new FakeNode("#text"); n.textContent = text; return n; },
		querySelector() { return null; },
		querySelectorAll() { return []; },
		addEventListener() {},
		removeEventListener() {}
	};
	body.parent = html;
	return doc;
}

// ---------------------------------------------------------------------------
// localStorage
// ---------------------------------------------------------------------------
function createLocalStorage() {
	const map = new Map();
	return {
		getItem(k) { return map.has(k) ? map.get(k) : null; },
		setItem(k, v) { map.set(k, String(v)); },
		removeItem(k) { map.delete(k); },
		clear() { map.clear(); },
		_map: map
	};
}

// ---------------------------------------------------------------------------
// Minimal IndexedDB (only what the large-media background path uses)
// ---------------------------------------------------------------------------
function createIndexedDB() {
	const dbs = new Map(); // dbName -> Map(storeName -> Map(key, value))

	function ensureDb(name) {
		let stores = dbs.get(name);
		const created = !stores;
		if (!stores) {
			stores = new Map();
			dbs.set(name, stores);
		}
		return { stores, created };
	}

	return {
		open(name) {
			const request = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, error: null };
			setTimeout(() => {
				const { stores, created } = ensureDb(name);
				const db = {
					objectStoreNames: { contains(store) { return stores.has(store); } },
					createObjectStore(store) {
						if (!stores.has(store)) stores.set(store, new Map());
					},
					transaction(storeName) {
						const map = stores.get(storeName);
						const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
						const completeLater = () => setTimeout(() => { if (typeof tx.oncomplete === "function") tx.oncomplete(); }, 0);
						const run = (req, operation) => {
							setTimeout(() => {
								try {
									operation();
									if (typeof req.onsuccess === "function") req.onsuccess();
									completeLater();
								} catch (error) {
									req.error = error;
									tx.error = error;
									if (typeof req.onerror === "function") req.onerror();
									if (typeof tx.onerror === "function") tx.onerror();
								}
							}, 0);
							return req;
						};
						tx.objectStore = () => ({
							put(value, key) {
								const req = { result: undefined, onsuccess: null, onerror: null, error: null };
								return run(req, () => { map.set(key, value); });
							},
							get(key) {
								const req = { result: undefined, onsuccess: null, onerror: null, error: null };
								return run(req, () => { req.result = map.get(key); });
							},
							delete(key) {
								const req = { result: undefined, onsuccess: null, onerror: null, error: null };
								return run(req, () => { map.delete(key); });
							}
						});
						return tx;
					},
					close() {}
				};
				request.result = db;
				if (created && typeof request.onupgradeneeded === "function") request.onupgradeneeded();
				if (typeof request.onsuccess === "function") request.onsuccess();
			}, 0);
			return request;
		},
		peek(dbName, storeName, key) {
			const stores = dbs.get(dbName);
			const map = stores && stores.get(storeName);
			return map ? map.get(key) : undefined;
		},
		seed(dbName, storeName, key, value) {
			const { stores } = ensureDb(dbName);
			if (!stores.has(storeName)) stores.set(storeName, new Map());
			stores.get(storeName).set(key, value);
		}
	};
}

// ---------------------------------------------------------------------------
// stub react + jsx runtime
// ---------------------------------------------------------------------------
function createStubReact() {
	const React = {
		useState(init) {
			const value = typeof init === "function" ? init() : init;
			return [value, () => {}];
		},
		useRef(init) { return { current: init ?? null }; },
		useSyncExternalStore(subscribe, getSnapshot) {
			subscribe(() => {});
			return getSnapshot();
		},
		useEffect() {},
		useMemo(fn) { return fn(); },
		useCallback(fn) { return fn; }
	};
	const jsxRuntime = {
		jsx(type, props) { return { $$typeof: Symbol.for("react.element"), type, props: props ?? {} }; },
		jsxs(type, props) { return { $$typeof: Symbol.for("react.element"), type, props: props ?? {} }; },
		Fragment: Symbol.for("react.fragment")
	};
	return { React, jsxRuntime };
}

// ---------------------------------------------------------------------------
// environment + module loader
// ---------------------------------------------------------------------------
const document_ = createDocument();
const localStorage_ = createLocalStorage();
const indexedDB_ = createIndexedDB();

/** Pixel buffer handed back by the stubbed canvas getImageData(). */
const canvasPixels = new Uint8ClampedArray(32 * 32 * 4);
function fillPixels(r, g, b, a = 255) {
	for (let i = 0; i < canvasPixels.length; i += 4) {
		canvasPixels[i] = r;
		canvasPixels[i + 1] = g;
		canvasPixels[i + 2] = b;
		canvasPixels[i + 3] = a;
	}
}

const registry = { factory: null, id: null };
const window_ = {
	__ModuleLoader__: {
		load(entry) {
			registry.id = entry.id;
			registry.factory = entry.factory;
		}
	},
	localStorage: localStorage_,
	addEventListener() {},
	removeEventListener() {},
	alert(msg) { (window_.alerts ??= []).push(msg); },
	innerWidth: 1440,
	innerHeight: 900,
	location: { href: "http://127.0.0.1:3080/", origin: "http://127.0.0.1:3080" }
};

globalThis.window = window_;
globalThis.document = document_;
globalThis.localStorage = localStorage_;
globalThis.indexedDB = indexedDB_;
globalThis.MutationObserver = class {
	constructor(cb) { this.cb = cb; }
	observe() {}
	disconnect() {}
	takeRecords() { return []; }
};
// Real browsers fire onload asynchronously after a src assignment.
globalThis.Image = class {
	constructor() {
		this.naturalWidth = 1600;
		this.naturalHeight = 900;
		this.onload = null;
		this.onerror = null;
	}
	set src(_v) {
		const self = this;
		Promise.resolve().then(() => { if (typeof self.onload === "function") self.onload(); });
	}
};
globalThis.FileReader = class {
	readAsDataURL() {
		this.result = "data:image/jpeg;base64,AAAA";
		setTimeout(() => this.onload && this.onload(), 0);
	}
};
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
globalThis.performance = { now: () => Date.now() };

// canvas support: the resize path (toDataURL) and the tone probe (getImageData)
const originalCreateElement = document_.createElement;
document_.createElement = function (tag) {
	if (tag === "canvas") {
		return {
			width: 0,
			height: 0,
			getContext() {
				return {
					drawImage() {},
					getImageData() { return { data: canvasPixels }; }
				};
			},
			toDataURL() { return "data:image/jpeg;base64,AAAA"; }
		};
	}
	return originalCreateElement(tag);
};

// ---------------------------------------------------------------------------
// load + run
// ---------------------------------------------------------------------------
const code = readFileSync(here("./lib/client.js"), "utf8");
// The bundle's outer scope takes these as parameters so the harness can supply
// them explicitly; every one must be passed or the name shadows the global.
const fn = new Function("window", "document", "localStorage", "MutationObserver", "Image", "FileReader", code);
fn(window_, document_, localStorage_, globalThis.MutationObserver, globalThis.Image, globalThis.FileReader);

if (typeof registry.factory !== "function") throw new Error("factory was not registered");
const { React, jsxRuntime } = createStubReact();
const requireStub = (id) => {
	if (id === "react") return React;
	if (id === "react/jsx-runtime") return jsxRuntime;
	if (id === "@deepseek-ai/dsh-client-ui-primitives/client") return { Tooltip: "Tooltip" };
	throw new Error("unexpected require(" + JSON.stringify(id) + ")");
};
const exports_ = registry.factory(requireStub);

if (typeof exports_.apply !== "function") throw new Error("apply export missing");
if (!Array.isArray(exports_.inject)) throw new Error("inject export missing");

// --- fake client context -----------------------------------------------------
const registeredSlots = [];
const localeNamespaces = [];
const effects = [];
const themeCalls = [];
let themePreference = "light";
const themeStub = {
	getTheme() {
		return {
			preference: themePreference,
			active: { colorScheme: themePreference === "dark" ? "dark" : "light" }
		};
	},
	setTheme(id) {
		themeCalls.push(id);
		themePreference = id;
	}
};

const ctx = {
	get(name) { return name === "theme" ? themeStub : undefined; },
	on() { return () => {}; },
	off() {},
	effect(fn, label) {
		const dispose = fn();
		effects.push({ label, dispose });
		return dispose;
	},
	locale: {
		register(ns, dictionaries) {
			localeNamespaces.push({ ns, dictionaries });
			return () => {};
		},
		bind(ns) { return (key) => ns + ":" + key; }
	},
	slots: {
		inject(name, fn) { fn(); },
		register(options, component) {
			registeredSlots.push({ name: options.name, id: options.id, order: options.order, options, component });
			return () => {};
		}
	}
};

exports_.apply(ctx);

// ---------------------------------------------------------------------------
// assertions
// ---------------------------------------------------------------------------
const assert = (cond, msg) => { if (!cond) throw new Error("ASSERT: " + msg); };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));
// Drains the requestAnimationFrame stub AND the apply() it schedules. Two
// macrotask turns are needed: the first runs the rAF callback (which calls
// apply()), the second guarantees any effects apply() queued have settled.
const settle = async () => { await tick(); await tick(); };
const waitFor = async (predicate, message) => {
	for (let i = 0; i < 60; i += 1) {
		if (predicate()) return;
		await tick();
	}
	assert(false, message);
};

assert(registry.id === "@jamesjiang8280/dsh-client-custom-skin", "bundle id");
assert(localeNamespaces.some((x) => x.ns === "custom-skin"), "locale registered");

// A dedicated settings section + its own child item slot (no longer in General).
const sectionSlot = registeredSlots.find((s) => s.name === "settings.section");
const itemSlot = registeredSlots.find((s) => s.name === "settings.customSkin.item" && s.id === "custom-skin");
assert(registeredSlots.length === 5, "exactly five slots registered, got " + registeredSlots.length);
assert(sectionSlot !== undefined, "settings.section registered");
assert(sectionSlot.id === "custom-skin", "section id");
assert(typeof sectionSlot.options.label === "function", "section label is a lazy translator");
assert(sectionSlot.options.label() === "custom-skin:sectionNav", "section nav copy resolves, got " + sectionSlot.options.label());
assert(sectionSlot.options.children["settings.customSkin.item"].kind === "list", "section declares the list child");
assert(itemSlot !== undefined, "settings.customSkin.item registered");
assert(itemSlot.id === "custom-skin", "item id");
assert(!registeredSlots.some((s) => s.name === "settings.general.item"), "General row must be gone");

// The preset manager is a second occupant of the same list slot, ordered after
// the skin controls so it renders below them, and it receives the same scope.
const presetSlot = registeredSlots.find((s) => s.name === "settings.customSkin.item" && s.id === "custom-skin-presets");
assert(presetSlot !== undefined, "preset manager registered");
assert(presetSlot.order > itemSlot.order, "preset manager renders after the skin controls");
const presetInject = presetSlot.options.inject();
assert(presetInject.scope === itemSlot.options.inject().scope, "preset manager shares the skin store");
assert(typeof presetInject.t === "function", "preset manager receives the translator");
const presetTree = presetSlot.component({ scope: presetInject.scope, t: presetInject.t });
assert(JSON.stringify(presetTree).includes("cs-presets"), "preset manager renders its container");

// Four preset shortcut buttons live in the conversation header utilities.
const quickSlot = registeredSlots.find((s) => s.name === "conversation.session.header.utilities" && s.id === "custom-skin-presets");
assert(quickSlot !== undefined, "header preset shortcuts registered");
const quickInject = quickSlot.options.inject();
assert(quickInject.scope === itemSlot.options.inject().scope, "header shortcuts share the skin store");
const quickTree = quickSlot.component({ scope: quickInject.scope, t: quickInject.t });
const quickJson = JSON.stringify(quickTree);
assert(quickJson.includes("cs-quick") && quickJson.includes("cs-quick__btn"), "header shortcuts render");
assert(quickTree.props.children.length === 4, "header shortcuts always render four buttons");
const quickButtonLabels = quickTree.props.children.map((tip) => tip.props.children.props.children);
assert(quickButtonLabels.join(",") === "1,2,3,4", "shortcuts show the slot numbers, got " + quickButtonLabels.join(","));
assert(quickTree.props.children.every((tip) => tip.props.children.props.disabled === true), "empty slots are disabled");
assert(quickTree.props.children.every((tip) => typeof tip.props.label === "string" && tip.props.label.length > 0), "each shortcut has a hover label");

// The leading header slot is always mounted (including the blank/new-session
// header), so it carries a second copy pinned to the same corner; CSS hides it
// once the session-header utilities copy is rendered.
const leadingSlot = registeredSlots.find((s) => s.name === "conversation.header.leading");
assert(leadingSlot !== undefined, "leading header shortcut copy registered");
const leadingInject = leadingSlot.options.inject();
assert(leadingInject.scope === itemSlot.options.inject().scope, "leading shortcuts share the skin store");
const leadingTree = leadingSlot.component({ scope: leadingInject.scope, t: leadingInject.t });
assert(leadingTree.props.children.length === 4, "leading shortcuts render four buttons");

// The section component projects its child slot.
const renderedSlots = [];
const sectionTree = sectionSlot.component({
	renderSlot(name) { renderedSlots.push(name); return { projected: name }; }
});
assert(renderedSlots.includes("settings.customSkin.item"), "section renders its child slot");
assert(JSON.stringify(sectionTree).includes("cs-section"), "section column class");

// Store surface from the item slot's injected face.
const scope = itemSlot.options.inject().scope;
assert(typeof scope.getSnapshot === "function", "scope snapshot");
assert(scope.getSnapshot().autoTheme === true, "autoTheme defaults on");
assert(scope.getSnapshot().detectedTone === null, "no tone before an image");

// No image yet -> no backdrop, no body attribute.
assert(!document_.body.hasAttribute("data-cs-skin"), "no skin attribute before image");

// --- set an image: backdrop appears ------------------------------------------
// apply() is coalesced onto requestAnimationFrame (one apply per frame at
// most), so the DOM is only guaranteed after the scheduled frame has run.
scope.setImage("data:image/png;base64,AAAA", "file");
scope.setContrast(140);
scope.setWash(55);
await settle();

assert(document_.body.hasAttribute("data-cs-skin"), "skin attribute after image");
const root = document_.body.children.find((n) => n.className === "cs-root");
assert(root !== undefined, "backdrop root created");
assert(document_.body.style.props.get("--cs-contrast") === "1.4", "contrast var, got " + document_.body.style.props.get("--cs-contrast"));
assert(document_.body.style.props.get("--cs-wash").includes("0.55"), "wash var, got " + document_.body.style.props.get("--cs-wash"));
// Layered backdrop: blur wrapper -> media <img>, plus the veil sibling.
const blurEl = root.children.find((n) => n.className === "cs-blur");
assert(blurEl !== undefined, "blur wrapper created");
const mediaEl = blurEl.children.find((n) => n.className === "cs-media");
assert(mediaEl !== undefined, "media layer created");
assert(mediaEl.tag === "img", "media is a real <img> (async decode), got " + mediaEl.tag);
assert(typeof mediaEl.src === "string" && mediaEl.src.includes("data:image/png"), "image src set");
assert(root.children.some((n) => n.className === "cs-wash"), "veil layer created");

// --- sidebar transparency maps to the complement of the fill alpha -----------
scope.setSidebar(0);
await settle();
let sidebar = document_.body.style.props.get("--cs-sidebar");
assert(/\/ 1\)$/.test(sidebar), "sidebar 0% must be fully opaque, got " + sidebar);
scope.setSidebar(100);
await settle();
sidebar = document_.body.style.props.get("--cs-sidebar");
assert(/\/ 0\)$/.test(sidebar), "sidebar 100% must be fully transparent, got " + sidebar);
scope.setSidebar(40);
await settle();
sidebar = document_.body.style.props.get("--cs-sidebar");
assert(sidebar.includes("0.6"), "sidebar 40% -> alpha 0.6, got " + sidebar);
const sideBefore = document_.body.style.props.get("--cs-sidebar");
scope.setSurface(95);
await settle();
assert(document_.body.style.props.get("--cs-sidebar") === sideBefore, "surface must not move sidebar");

// --- automatic appearance: a bright image drives `light` ---------------------
// Analysis runs once per image URL, so switch to a fresh URL to force it.
fillPixels(255, 255, 255);
themePreference = "dark";             // start on the "wrong" side
themeCalls.length = 0;
scope.setImage("data:image/png;base64,AAAA-bright", "file");
await settle();
assert(scope.getSnapshot().detectedTone === "light", "bright image detected as light, got " + scope.getSnapshot().detectedTone);
assert(themeCalls.includes("light"), "Appearance driven to light, got " + JSON.stringify(themeCalls));

// --- automatic appearance: a dark image drives `dark` ------------------------
fillPixels(12, 14, 20);
themePreference = "light";
themeCalls.length = 0;
scope.setImage("data:image/png;base64,BBBB", "file");
await settle();
assert(scope.getSnapshot().detectedTone === "dark", "dark image detected as dark, got " + scope.getSnapshot().detectedTone);
assert(themeCalls.includes("dark"), "Appearance driven to dark, got " + JSON.stringify(themeCalls));

// --- turning auto-appearance off stops detection and clears the readout ------
scope.setAutoTheme(false);
await settle();
assert(scope.getSnapshot().detectedTone === null, "tone readout cleared when auto is off");
themeCalls.length = 0;
fillPixels(255, 255, 255);
scope.setImage("data:image/png;base64,CCCC", "file");
await settle();
assert(scope.getSnapshot().detectedTone === null, "no detection while auto is off");
assert(themeCalls.length === 0, "Appearance untouched while auto is off");
assert(localStorage_._map.get("dsh-custom-skin:auto-theme") === "0", "autoTheme persisted off");
scope.setAutoTheme(true);

// --- independent base color: only the sidebar can be customized --------------
assert(scope.getSnapshot().sidebarColor === "", "no sidebar color by default");
assert(document_.body.style.props.get("--cs-sidebar-fill") === undefined, "no sidebar fill var by default");

// Pinned transparency so the alpha arithmetic is unambiguous: the published
// color alpha is colorAlpha × (1 − sidebar/100), i.e. the transparency slider
// also scales the picked color (0% transparency = the color's own opacity).
scope.setSidebar(0);
scope.setSidebarColor("#3366ff");
scope.setSidebarColorAlpha(40);
await settle();
let fill = document_.body.style.props.get("--cs-sidebar-fill");
assert(fill === "rgb(51 102 255 / 0.4)", "sidebar fill honors color + alpha, got " + fill);
// Transparency scales the picked color's alpha too (40% -> 0.4 × 0.6).
scope.setSidebar(40);
await settle();
assert(document_.body.style.props.get("--cs-sidebar-fill") === "rgb(51 102 255 / 0.24)", "transparency scales the color alpha, got " + document_.body.style.props.get("--cs-sidebar-fill"));
scope.setSidebar(0);
await settle();

// No dialog fill is ever published: dialogs (incl. installation / settings
// modals) must stay the solid theme color, so the opacity slider exists only
// for the sidebar.
assert(document_.body.style.props.get("--cs-dialog-fill") === undefined, "no dialog fill var at all");

// 3-digit hex expansion and alpha clamping.
scope.setSidebarColor("#0af");
await settle();
assert(document_.body.style.props.get("--cs-sidebar-fill") === "rgb(0 170 255 / 0.4)", "3-digit hex expands, got " + document_.body.style.props.get("--cs-sidebar-fill"));
scope.setSidebarColorAlpha(500);
assert(scope.getSnapshot().sidebarColorAlpha === 100, "alpha clamps to 100");

// Clearing the sidebar color hands it back to the theme.
scope.setSidebarColor(null);
await settle();
assert(document_.body.style.props.get("--cs-sidebar-fill") === undefined, "sidebar fill var removed when auto");

// Invalid hex is ignored rather than emitting a broken value.
scope.setSidebarColor("not-a-color");
await settle();
assert(document_.body.style.props.get("--cs-sidebar-fill") === undefined, "invalid hex yields no sidebar fill");
scope.setSidebarColor("#3366ff");
await settle();

// Sidebar fill persists, no dialog keys exist.
assert(localStorage_._map.get("dsh-custom-skin:sidebar-color") === "#3366ff", "sidebar color persisted");
assert(!localStorage_._map.has("dsh-custom-skin:dialog-color"), "no dialog-color key ever written");
assert(!localStorage_._map.has("dsh-custom-skin:dialog-match-sidebar"), "no dialog-match-sidebar key ever written");

// --- token mapping: chat typing area follows the sidebar fill; everything else stays theme ---
const styleText = document_.head.children.map((n) => n.textContent || "").join("\n");
assert(styleText.length > 0, "the scoped stylesheet was injected into <head>");
assert(styleText.includes("--dsw-specific-input-major:var(--cs-sidebar-fill"), "composer/typing token follows the sidebar fill");
assert(!styleText.includes("--dsw-alias-bg-layer-2:var(--cs-dialog-fill"), "dialog panel must not follow a dialog fill");
assert(styleText.includes("--dsw-specific-sidebar-fill:var(--cs-sidebar-fill"), "sidebar token stays independent");

// --- the Settings modal is exempt: it must stay solid theme black/white ------
assert(styleText.includes("[data-shortcut-modal='settings']"), "settings panel exclusion rule exists");
const lightReset = /html body\[data-cs-skin='on'\] \[data-shortcut-modal='settings'\]\{([^}]*)\}/.exec(styleText);
const darkReset = /html body\[data-cs-skin='on'\]\[data-ds-dark-theme\] \[data-shortcut-modal='settings'\]\{([^}]*)\}/.exec(styleText);
assert(lightReset !== null, "light reset rule for the settings panel");
assert(darkReset !== null, "dark reset rule for the settings panel");
for (const tok of ["--dsw-alias-bg-layer-1", "--dsw-alias-bg-layer-2", "--dsw-alias-bg-layer-3", "--dsw-specific-sidebar-fill", "--dsw-specific-input-major", "--dsw-specific-menu", "--dsw-alias-bg-module-platform"]) {
	assert(lightReset[1].includes(tok + ":"), "light reset restores " + tok);
	assert(darkReset[1].includes(tok + ":"), "dark reset restores " + tok);
}
assert(lightReset[1].includes("--dsw-alias-bg-layer-2:var(--dsw-static-neutral-bluish-00)"), "light panel = solid theme white");
assert(darkReset[1].includes("--dsw-alias-bg-layer-2:var(--dsw-static-neutral-bluish-850)"), "dark panel = solid theme dark");
assert(!lightReset[1].includes("--cs-"), "panel reset must not reference skin variables");
assert(!darkReset[1].includes("--cs-"), "panel reset must not reference skin variables");

// --- skin presets: capture the live skin and write a slot back ----------------
// A fresh, deterministic skin state: inline GIF background + distinct values.
scope.setImage("data:image/gif;base64,R0lGODlhAQABAAAAACw=", "file");
scope.setEnabled(true);
scope.setContrast(130);
scope.setBrightness(90);
scope.setBlur(7);
scope.setWash(35);
scope.setSurface(80);
scope.setSidebar(25);
scope.setAutoTheme(false);
scope.setSidebarColor("#112233");
scope.setSidebarColorAlpha(55);
await settle();

const { capturePreset, applyPreset, materializePresetBackground } = exports_.__test;
// Capture splits an inline data URL into media and keeps everything else as
// plain strings, with the transient tone read-out excluded.
const captured = capturePreset(scope);
assert(captured.media && captured.media.mime === "image/gif", "inline background captured as media");
assert(captured.media.base64 === "R0lGODlhAQABAAAAACw=", "media base64 excludes the data: prefix");
assert(!("image" in captured.prefs) && !("kind" in captured.prefs), "media keys not duplicated into prefs");
assert(!("detectedTone" in captured.prefs), "transient tone read-out is not a preference");
assert(captured.prefs.contrast === "130" && captured.prefs.blur === "7" && captured.prefs.wash === "35", "filters captured");
assert(captured.prefs.sidebarColor === "#112233" && captured.prefs.sidebarColorAlpha === "55", "sidebar color captured");
assert(captured.prefs.autoTheme === "0", "booleans captured in their persisted form");

// An https:// background is not stored as a URL in the preset; it is handed off
// to be downloaded into the slot's own media file.
scope.setImage("https://example.test/bg.mp4", "video");
await settle();
const urlCaptured = capturePreset(scope);
assert(urlCaptured.media === null, "remote background is not inline media");
assert(urlCaptured.backgroundUrl === "https://example.test/bg.mp4", "remote background resolves to a URL to copy");
assert(!("image" in urlCaptured.prefs) && !("kind" in urlCaptured.prefs), "remote background is not duplicated in prefs");

// Same-origin URLs are fetched in the browser (they may need the session
// cookie); cross-origin URLs are left for the host to fetch.
const realFetch = globalThis.fetch;
const fetchCalls = [];
globalThis.fetch = function (url, options) {
	fetchCalls.push({ url, credentials: options && options.credentials });
	return Promise.resolve({
		ok: true,
		status: 200,
		headers: { get(name) { return name.toLowerCase() === "content-type" ? "image/png" : null; } },
		blob() { return Promise.resolve(new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" })); }
	});
};
const sameOriginMedia = await materializePresetBackground({
	prefs: { contrast: "100" },
	media: null,
	backgroundUrl: "http://127.0.0.1:3080/dsh-custom-skin/preset-media/2"
});
assert(fetchCalls.length === 1, "same-origin background is fetched once");
assert(fetchCalls[0].credentials === "same-origin", "same-origin fetch carries the session cookie");
assert(sameOriginMedia.media && sameOriginMedia.media.base64 === "AAAA", "same-origin background becomes preset media");
assert(sameOriginMedia.backgroundUrl === null, "materialized background drops the URL");
const crossOriginMedia = await materializePresetBackground({
	prefs: { contrast: "100" },
	media: null,
	backgroundUrl: "https://example.test/bg.mp4"
});
assert(fetchCalls.length === 1, "cross-origin background is left for the host");
assert(crossOriginMedia.backgroundUrl === "https://example.test/bg.mp4", "cross-origin background keeps its URL for host fetch");
globalThis.fetch = realFetch;

// Apply a slot with media: every scalar is restored through the store (so
// clamping still applies) and the background points at the host media route.
applyPreset(scope, {
	slot: 3,
	prefs: { contrast: "150", brightness: "120", blur: "12", wash: "70", surface: "90", sidebar: "60", autoTheme: "1", enabled: "1", sidebarColor: "#445566", sidebarColorAlpha: "40", unknownKey: "x", image: "ignored", kind: "ignored" },
	media: { mime: "video/mp4" }
});
await settle();
let snap = scope.getSnapshot();
assert(snap.contrast === 150 && snap.brightness === 120 && snap.blur === 12, "filters restored");
assert(snap.wash === 70 && snap.surface === 90 && snap.sidebar === 60, "veil/surface/sidebar restored");
assert(snap.autoTheme === true, "autoTheme restored from \"1\"");
assert(snap.sidebarColor === "#445566" && snap.sidebarColorAlpha === 40, "sidebar color restored");
assert(snap.image === "dsh-custom-skin/preset-media/3" && snap.kind === "video", "background points at the host media route, got " + snap.image + " / " + snap.kind);

// Clamping still applies on the way in (no out-of-range value can leak).
applyPreset(scope, { slot: 1, prefs: { contrast: "9999", blur: "-50" } });
await settle();
snap = scope.getSnapshot();
assert(snap.contrast === 200 && snap.blur === 0, "restored values are clamped");

// Apply a slot without media and without an image: the background is cleared.
applyPreset(scope, { slot: 1, prefs: { contrast: "100" } });
await settle();
assert(scope.getSnapshot().image === null, "media-less preset clears the background");

// Apply a slot whose background was a remote URL: it is restored verbatim.
applyPreset(scope, { slot: 2, prefs: { image: "https://example.test/pic.jpg", kind: "url" } });
await settle();
snap = scope.getSnapshot();
assert(snap.image === "https://example.test/pic.jpg" && snap.kind === "url", "remote background restored verbatim");

// --- render the row component (called directly; hooks are stubbed) -----------
// No custom color so the "follows theme" fallback text is rendered.
scope.setSidebarColor(null);
const row = itemSlot.component({ t: (k) => k, scope });
assert(row && row.type === "div", "row renders a div");
const flat = JSON.stringify(row);
for (const needle of ["cs-group", "contrast", "wash", "sidebar", "autoTheme", "cs-color__picker", "colorInherit"]) {
	assert(flat.includes(needle), "row has " + needle);
}
for (const nope of ["dialogColor", "dialogMatchSidebar", "对话框底色", "与侧边栏相同", "Dialog base color", "Same as sidebar"]) {
	assert(!flat.includes(nope), "row must not contain " + nope);
}

// --- disable / re-enable -----------------------------------------------------
scope.setEnabled(false);
await settle();
assert(!document_.body.hasAttribute("data-cs-skin"), "skin attribute removed on disable");
scope.setEnabled(true);
await settle();
assert(document_.body.hasAttribute("data-cs-skin"), "skin attribute back on enable");

// --- deferred persistence: a drag writes storage once, on release ------------
// Regression guard for the flicker fix: while a slider is being dragged the
// snapshot must move (so the preview tracks the pointer) but localStorage must
// NOT be written on every tick; the accumulated value lands on flush().
assert(typeof scope.beginPreview === "function" && typeof scope.flush === "function", "scope exposes beginPreview/flush");
scope.setContrast(130);
localStorage_._map.delete("dsh-custom-skin:contrast");
scope.beginPreview();
scope.setContrast(150);
scope.setContrast(160);
scope.setContrast(170);
// Snapshot advanced on every tick (the presenter reads it on the next frame)...
assert(scope.getSnapshot().contrast === 170, "preview updates the snapshot live");
// ...but nothing reached storage yet.
assert(!localStorage_._map.has("dsh-custom-skin:contrast"), "no storage write during a drag");
// A second beginPreview while one is active must not discard the pending write.
scope.beginPreview();
scope.setContrast(180);
scope.flush();
assert(localStorage_._map.get("dsh-custom-skin:contrast") === "180", "flush persists the final value only");
// Outside preview mode writes are immediate again (toggles, pickers, reset).
scope.setContrast(140);
assert(localStorage_._map.get("dsh-custom-skin:contrast") === "140", "immediate write outside preview mode");
// flush() with nothing pending is a harmless no-op.
scope.flush();
assert(localStorage_._map.get("dsh-custom-skin:contrast") === "140", "empty flush is a no-op");

// --- rAF coalescing: a burst of changes yields one DOM update ---------------
// Reset the counter the harness uses to observe apply() runs.
document_.body._attrWrites = 0;
const origSetAttribute = document_.body.setAttribute.bind(document_.body);
document_.body.setAttribute = function (k, v) { if (k === "data-cs-skin") document_.body._attrWrites++; return origSetAttribute(k, v); };
// Whatever value is currently applied must survive the burst untouched until
// the scheduled frame runs (the exact value depends on the tests above).
const washBeforeBurst = document_.body.style.props.get("--cs-wash");
scope.setWash(20); scope.setWash(30); scope.setWash(40); scope.setWash(50);
// Nothing has been applied yet: the frame has not run.
assert(document_.body.style.props.get("--cs-wash") === washBeforeBurst, "burst is not applied synchronously");
await settle();
assert(document_.body.style.props.get("--cs-wash").includes("0.5"), "burst lands the latest value, got " + document_.body.style.props.get("--cs-wash"));
assert(document_.body._attrWrites <= 1, "burst coalesced into a single apply, got " + document_.body._attrWrites);
document_.body.setAttribute = origSetAttribute;

// --- persistence round-trip --------------------------------------------------
// The preset tests above replaced the background; set a known one again.
scope.setImage("data:image/png;base64,CCCC", "file");
scope.setContrast(140);
assert(localStorage_._map.get("dsh-custom-skin:image") === "data:image/png;base64,CCCC", "image persisted");
assert(localStorage_._map.get("dsh-custom-skin:contrast") === "140", "contrast persisted");

// --- reset keeps the image, restores filter defaults -------------------------
scope.reset();
assert(scope.getSnapshot().contrast === 100, "reset contrast");
assert(scope.getSnapshot().sidebar === 15, "reset sidebar");
assert(scope.getSnapshot().image === "data:image/png;base64,CCCC", "reset keeps image");
assert(scope.getSnapshot().sidebarColor === null, "reset clears sidebar color");
assert(localStorage_._map.get("dsh-custom-skin:sidebar-color") === "", "reset persists the cleared sidebar color");

// --- video backgrounds: 10 MiB limit and IndexedDB for large local media ----
const { readVideoFile, createPreferenceStore, shouldStoreMediaInDb } = exports_.__test;
assert(shouldStoreMediaInDb("data:video/mp4;base64,AAAA") === true, "local video data URL goes to IndexedDB");
assert(shouldStoreMediaInDb("data:image/png;base64,AAAA") === false, "small image stays in localStorage");
assert(shouldStoreMediaInDb("https://example.test/bg.mp4") === false, "remote URL is not stored in IndexedDB");
const tooBig = await readVideoFile({ type: "video/mp4", size: 10 * 1024 * 1024 + 1 }).then(() => null, (error) => error.message);
assert(tooBig === "VIDEO_TOO_LARGE", "video above 10 MiB is rejected, got " + tooBig);
const atLimit = await readVideoFile({ type: "video/mp4", size: 10 * 1024 * 1024 }).then((value) => value, () => null);
assert(typeof atLimit === "string", "video at the 10 MiB limit is accepted");

// A local video data URL is represented by a marker in localStorage and the
// real data lives in IndexedDB.
const videoData = "data:video/mp4;base64," + "A".repeat(128);
scope.setImage(videoData, "video");
await settle();
const videoMarker = localStorage_._map.get("dsh-custom-skin:image");
assert(typeof videoMarker === "string" && videoMarker.startsWith("idb:background:"), "video is stored behind an IndexedDB marker, got " + videoMarker);
assert(!videoMarker.includes("base64"), "the marker is short, not the data URL");
assert(localStorage_._map.get("dsh-custom-skin:image-kind") === "video", "kind stays video");
await waitFor(() => indexedDB_.peek("dsh-custom-skin-media", "background", "media") === videoData, "video data written to IndexedDB");
assert(scope.getSnapshot().image === videoData, "in-memory snapshot keeps the video data URL");

// Clearing removes the marker and the IndexedDB record.
scope.clearImage();
await settle();
assert(!localStorage_._map.has("dsh-custom-skin:image"), "marker removed on clear");
await waitFor(() => indexedDB_.peek("dsh-custom-skin-media", "background", "media") === undefined, "clearing removes the IndexedDB record");

// Simulate a page reload: localStorage holds a marker written by an earlier
// session and a fresh store hydrates the data URL asynchronously.
const hydratedValue = "data:video/mp4;base64," + "B".repeat(128);
localStorage_.setItem("dsh-custom-skin:image", "idb:background:reload-test");
localStorage_.setItem("dsh-custom-skin:image-kind", "video");
indexedDB_.seed("dsh-custom-skin-media", "background", "media", hydratedValue);
const freshScope = createPreferenceStore();
await waitFor(() => freshScope.getSnapshot().image === hydratedValue, "a fresh store hydrates the video from IndexedDB");
assert(freshScope.getSnapshot().kind === "video", "hydrated background keeps kind video");
freshScope.dispose();

// --- dispose every effect without throwing ----------------------------------
for (const { dispose } of effects) {
	if (typeof dispose === "function") dispose();
}

console.log("SMOKE TEST PASSED — bundle id:", registry.id);
console.log("  slots    :", registeredSlots.map((s) => s.name + "#" + s.id).join(", "));
console.log("  locales  :", localeNamespaces.map((l) => l.ns).join(", "));
console.log("  section  :", sectionSlot.options.label());
console.log("  detected :", scope.getSnapshot().detectedTone, "| appearance calls:", JSON.stringify(themeCalls));
