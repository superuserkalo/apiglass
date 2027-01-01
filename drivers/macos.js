// macOS desktop driver. Reads one JSON request on stdin, prints one JSON reply.
// Runs under `osascript -l JavaScript` and talks to the Accessibility API directly.
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.import('Foundation');

class Fail extends Error {
  constructor(kind, message) { super(message); this.kind = kind; }
}

const sleep = (ms) => $.NSThread.sleepForTimeInterval(ms / 1000);

const CANNOT_COMPLETE = -25204; // The app was too busy to answer. Worth asking again.
function attribute(el, name) {
  for (let attempt = 0; ; attempt++) {
    const ref = Ref();
    const code = $.AXUIElementCopyAttributeValue(el, $(name), ref);
    if (code === 0) return ref[0];
    if (code !== CANNOT_COMPLETE || attempt === 4) return undefined;
    sleep(50);
  }
}
function text(el, name) {
  const raw = attribute(el, name);
  if (raw === undefined) return undefined;
  let value;
  try { value = ObjC.deepUnwrap(ObjC.castRefToObject(raw)); } catch { return undefined; }
  if (value === undefined || value === null || typeof value === 'object') return undefined;
  // Apps wrap text in invisible direction marks. Nobody wants those in their data.
  return String(value).replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '');
}
function list(el, name) {
  const raw = attribute(el, name);
  if (raw === undefined) return [];
  const array = ObjC.castRefToObject(raw);
  const out = [];
  for (let i = 0; i < array.count; i++) out.push(array.objectAtIndex(i));
  return out;
}

const roleOf = (el) => (text(el, 'AXRole') || '').replace(/^AX/, '').toLowerCase();
function nameOf(el) {
  const direct = text(el, 'AXTitle') || text(el, 'AXDescription');
  if (direct) return direct;
  const label = attribute(el, 'AXTitleUIElement');
  if (label !== undefined) {
    const named = text(ObjC.castRefToObject(label), 'AXValue');
    if (named) return named;
  }
  return text(el, 'AXPlaceholderValue') || undefined;
}

function findApp(name) {
  const running = $.NSWorkspace.sharedWorkspace.runningApplications;
  for (let i = 0; i < running.count; i++) {
    const app = running.objectAtIndex(i);
    if (ObjC.unwrap(app.localizedName) === name || ObjC.unwrap(app.bundleIdentifier) === name) return app;
  }
}
function connect(name, launch) {
  if (!name) throw new Fail('failed', 'This recipe does not name a macOS app.');
  let app = findApp(name);
  if (!app && launch) {
    const task = $.NSTask.launchedTaskWithLaunchPathArguments('/usr/bin/open', $(['-a', name]));
    task.waitUntilExit;
    for (let i = 0; i < 50 && !app; i++) { sleep(200); app = findApp(name); }
  }
  if (!app) throw new Fail('not_running', `${name} is not running.`);
  const el = $.AXUIElementCreateApplication(app.processIdentifier);
  if (launch) for (let i = 0; i < 50 && !list(el, 'AXWindows').length; i++) sleep(200);
  return { app, el };
}

function* walk(roots, depth = 25) {
  const queue = roots.map((el) => [el, 0]);
  while (queue.length) {
    const [el, level] = queue.shift();
    yield el;
    if (level < depth) for (const child of list(el, 'AXChildren')) queue.push([child, level + 1]);
  }
}
function matches(el, want) {
  if (want.role && roleOf(el) !== want.role.toLowerCase().replace(/^ax/, '')) return false;
  if (want.id && text(el, 'AXIdentifier') !== want.id) return false;
  if (want.name && nameOf(el) !== want.name && !(roleOf(el) === 'statictext' && text(el, 'AXValue') === want.name)) return false;
  return true;
}
function find(root, want) {
  let skip = want.index || 0;
  // The front window first, so a dialog wins over what is behind it.
  for (const el of walk(list(root, 'AXWindows'))) if (matches(el, want) && skip-- === 0) return el;
}
const show = (want) => Object.entries(want).map(([k, v]) => `${k} "${v}"`).join(', ');
function need(root, want, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const el = find(root, want);
    if (el) return el;
    if (Date.now() > end) throw new Fail('not_found', `No control with ${show(want)}.`);
    sleep(100);
  }
}

function press(el, want) {
  for (const action of ['AXPress', 'AXPick', 'AXConfirm']) {
    if ($.AXUIElementPerformAction(el, $(action)) === 0) return;
  }
  throw new Fail('failed', `The control with ${show(want)} cannot be clicked.`);
}

const KEYS = { return: 36, enter: 36, tab: 48, space: 49, delete: 51, escape: 53, esc: 53, left: 123, right: 124, down: 125, up: 126, f1: 122, f2: 120, f3: 99, f4: 118, f5: 96 };
const LETTERS = { a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17, o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46 };
const FLAGS = { cmd: 1 << 20, command: 1 << 20, shift: 1 << 17, alt: 1 << 19, option: 1 << 19, ctrl: 1 << 18, control: 1 << 18 };
function keys(app, combo) {
  const parts = combo.toLowerCase().split('+');
  const key = parts.pop();
  const code = KEYS[key] !== undefined ? KEYS[key] : LETTERS[key];
  if (code === undefined) throw new Fail('failed', `Unknown key "${key}".`);
  const flags = parts.reduce((sum, part) => sum | (FLAGS[part] || 0), 0);
  for (const down of [true, false]) {
    const event = $.CGEventCreateKeyboardEvent($(), code, down);
    $.CGEventSetFlags(event, flags);
    // Sent to this app only, whatever window has the focus.
    $.CGEventPostToPid(app.processIdentifier, event);
  }
  sleep(80);
}

function menu(root, path) {
  const bar = attribute(root, 'AXMenuBar');
  let level = bar === undefined ? [] : list(ObjC.castRefToObject(bar), 'AXChildren');
  for (const [i, title] of path.entries()) {
    const item = level.find((el) => text(el, 'AXTitle') === title);
    if (!item) throw new Fail('not_found', `No menu item "${path.slice(0, i + 1).join(' > ')}".`);
    if (i === path.length - 1) return press(item, { name: title });
    level = list(item, 'AXChildren').flatMap((el) => list(el, 'AXChildren'));
  }
}

function read(el) {
  const own = text(el, 'AXValue');
  if (own !== undefined) return own;
  const inner = [...walk(list(el, 'AXChildren'), 4)].map((child) => text(child, 'AXValue')).filter((v) => v !== undefined);
  return inner.length ? inner.join(' ') : text(el, 'AXTitle') || '';
}
function readTable(el) {
  const headers = [];
  const header = attribute(el, 'AXHeader');
  if (header !== undefined) for (const cell of list(ObjC.castRefToObject(header), 'AXChildren')) headers.push(nameOf(cell) || read(cell));
  return list(el, 'AXRows').map((row) => {
    const cells = list(row, 'AXChildren').map(read);
    return headers.length ? Object.fromEntries(cells.map((cell, i) => [headers[i] || `column${i + 1}`, cell])) : cells;
  });
}

function tree(el, depth, values) {
  const node = { role: roleOf(el) };
  const name = nameOf(el);
  const id = text(el, 'AXIdentifier');
  const value = values ? text(el, 'AXValue') : undefined;
  if (name) node.name = name;
  if (id) node.id = id;
  if (value !== undefined) node.value = value;
  const children = depth > 0 ? list(el, 'AXChildren').map((child) => tree(child, depth - 1, values)) : [];
  if (children.length) node.children = children;
  return node;
}

function perform(input) {
  if (!$.AXIsProcessTrusted()) throw new Fail('no_permission', 'This terminal is not allowed to control other apps.');
  const name = input.app.mac;
  if (input.action === 'tree') {
    const { el } = connect(name, false);
    return { ok: true, tree: list(el, 'AXWindows').map((win) => tree(win, input.depth, input.values)) };
  }
  const launch = input.steps.some((step) => step.launch);
  const { app, el } = connect(name, launch);
  const outputs = {};
  for (const step of input.steps) {
    if (step.menu) menu(el, step.menu);
    else if (step.click) press(need(el, step.click), step.click);
    else if (step.set) {
      const field = need(el, step.set);
      $.AXUIElementSetAttributeValue(field, $('AXFocused'), $(true));
      if ($.AXUIElementSetAttributeValue(field, $('AXValue'), $(step.value)) !== 0) {
        throw new Fail('failed', `The control with ${show(step.set)} does not accept text.`);
      }
    } else if (step.keys) keys(app, step.keys);
    else if (step.wait) need(el, step.wait, step.timeoutMs || 10000);
    else if (step.read) outputs[step.as] = read(need(el, step.read));
    else if (step.readTable) outputs[step.as] = readTable(need(el, step.readTable));
    sleep(30);
  }
  return { ok: true, outputs };
}

function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const input = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
  try {
    return JSON.stringify(perform(input));
  } catch (error) {
    return JSON.stringify({ ok: false, kind: error.kind || 'failed', message: error.message });
  }
}
