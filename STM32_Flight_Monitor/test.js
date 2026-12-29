const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const crc16 = require('./public/crc');
assert.equal(crc16(Buffer.from('123456789')), 0x29b1);

const sent = [], received = [];
let socket, checkAge, now = 0;
const elements = {};
function element(id) {
  return elements[id] ??= { dataset: {}, toggleAttribute() {}, replaceChildren(...rows) { this.rows = rows; } };
}
const title = element('connection-title'), countdown = element('countdown'), retry = element('retry');
const timers = new Map();
const map = { setView() { return this; }, on(name, fn) { this[name] = fn; }, removeLayer() {} };
const layer = { addTo() { return this; }, setLatLng() {} };
const symbol = { style: {}, classList: { toggle(name, enabled) { this[name] = enabled; } } };
const droneLayer = { ...layer, getElement: () => ({ firstElementChild: symbol }) };
const pathLine = { ...layer, setLatLngs(points) { this.points = Array.from(points); } };
const context = vm.createContext({
  L: {
    polyline(points, options) { pathLine.options = options; return pathLine; },
    map: () => map, divIcon: options => options, tileLayer: () => layer,
    marker: (_, {icon}) => icon.className === 'drone-position' ? droneLayer : layer,
    control: { layers: () => layer }, MSIcon: class { update() {} }
  },
  Date: class extends Date { static now() { return now; } constructor() { super(now); } },
  setInterval(fn) { checkAge = fn; },
  crc16, location: {host:'localhost:6060'},
  WebSocket: class {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = 1; }
    send(data) { sent.push(Buffer.from(data)); }
    close() { this.readyState = 3; }
  },
  document: {
    createElement() { return { append(id, label) { this.code = id.textContent; this.label = label; } }; },
    addEventListener(name, handler) { this[name] = handler; },
    dispatchEvent(e) { received.push(e.detail); this.telemetry(e); }, getElementById: element },
  CustomEvent: class { constructor(name, options) { this.detail = options.detail; } },
  setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
  clearTimeout(fn) { timers.delete(fn); }
});
vm.runInContext(fs.readFileSync(__dirname + '/public/search-area.js', 'utf8'), context);
vm.runInContext(fs.readFileSync(__dirname + '/public/map.js', 'utf8'), context);
vm.runInContext(fs.readFileSync(__dirname + '/public/connection.js', 'utf8'), context);
vm.runInContext(fs.readFileSync(__dirname + '/public/data.js', 'utf8'), context);
function serial(state, retryAt = 0) {
  socket.onmessage({data:JSON.stringify({state, path:'fake', retryAt})});
}
serial('open');
now = 5000;
checkAge();
assert.match(title.textContent, /No telemetry/);
assert.equal(retry.hidden, false);
assert.match(context.decodeTelemetry(Buffer.alloc(35)).flight_mode_str, /Disarmed.*IMU/);
const frame = Buffer.alloc(37);
frame.write('JB');
frame[3] = 3;
frame.writeUInt16LE(crc16(frame.subarray(0, 35)), 35);
const feed = data => socket.onmessage({data});
feed(frame);
assert.equal(title.textContent, 'Telemetry live');
assert.match(element('app').innerText, /Requested mode: Unavailable/);
assert.match(element('app').innerText, /Heading lock: Off/);
assert.equal(symbol.style.transform, 'rotate(0deg)');
const bad = Buffer.from(frame);
bad[5] ^= 1;
bad[6] ^= 1; // Cancels under XOR.
const beforeBad = received.length;
feed(bad);
feed(frame.subarray(0, 36));
assert.equal(received.length, beforeBad);
feed(Buffer.concat([frame.subarray(36), frame]));
assert.equal(received.length, beforeBad + 2);
const waypoint = Buffer.from(context.generateWRPacket(12, -120, 0x1234));
assert.equal(waypoint.length, 16);
assert.equal(waypoint.readUInt16LE(10), 0x1234);
assert.equal(waypoint.readUInt16LE(12), 0);
assert.equal(waypoint.readUInt16LE(14), crc16(waypoint.subarray(0, 14)));
assert.deepEqual([...context.generateWRPacket(12, -120, 0x1234, 12.5)],
  [87, 65, 0, 27, 183, 0, 0, 242, 216, 248, 52, 18, 125, 0, 99, 159]);
for (const invalid of [0, -1, 120.1, NaN, 1.01])
  assert.throws(() => context.generateWRPacket(12, -120, 1, invalid), /Invalid waypoint altitude/);
const beforeDisconnect = sent.length;
feed(frame.subarray(0, 20));
serial('offline', now + 4000);
assert.match(title.textContent, /Serial port/);
assert.equal(countdown.textContent, 'Retry in 4 s');
now += 1000;
checkAge();
assert.equal(countdown.textContent, 'Retry in 3 s');
retry.onclick();
assert.equal(sent.pop().toString(), 'retry');
assert.equal(retry.hidden, true);
serial('opening');
serial('open');
const beforeRecovery = received.length;
feed(frame.subarray(20));
assert.equal(received.length, beforeRecovery);
feed(frame);
assert.equal(received.length, beforeRecovery + 1);
assert.equal(title.textContent, 'Telemetry live');
assert.equal(sent.length, beforeDisconnect);
for (const seconds of [2, 4, 8, 16, 32, 60, 60]) {
  const previous = socket;
  socket.close();
  socket.onclose({code:1006});
  assert.match(title.textContent, /disconnected/);
  assert.equal(countdown.textContent, 'Retry in ' + seconds + ' s');
  if (seconds === 4) retry.onclick();
  else {
    now += seconds * 1000;
    checkAge();
  }
  assert.notEqual(socket, previous);
}
serial('open');
now += 5000;
checkAge();
assert.match(title.textContent, /Stale telemetry/);
feed(frame);
assert.equal(retry.hidden, true);
assert.equal(received.length, beforeRecovery + 2);
now += 2000;
checkAge();
assert.equal(countdown.textContent, 'Retry in 2 s');
feed(frame);
assert.equal(countdown.textContent, '');
console.log('Browser reconnect tests passed');

const { EventEmitter } = require('node:events');
const hub = new EventEmitter();
hub.clients = new Set();
const attempts = [], retries = [];
class FakePort extends EventEmitter {
  write(data) { this.written = data; }
  open() { attempts.push(this); this.isOpen = true; this.emit('open'); }
  close() { this.isOpen = false; this.emit('close'); }
}
vm.runInNewContext(fs.readFileSync(__dirname + '/server.js', 'utf8'), {
  process: {argv: ['node','server.js','fake'], env: {}, loadEnvFile() {} }, __dirname, console,
  setTimeout(fn, ms) { retries.push({fn, ms}); return fn; },
  clearTimeout(fn) { const i = retries.findIndex(item => item.fn === fn); if (i >= 0) retries.splice(i, 1); },
  require(name) {
    if (name === 'serialport') return {SerialPort: FakePort};
    if (name === 'http') return {createServer: () => ({listen() {}, on() {}})};
    if (name === 'ws') return {OPEN: 1, Server: class { constructor() { return hub; } }};
    return require(name);
  }
});
function client() {
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.close = code => { ws.code = code; hub.clients.delete(ws); };
  ws.send = data => { ws.data = data; };
  hub.clients.add(ws);
  hub.emit('connection', ws);
  return ws;
}
const original = client();
attempts[0].emit('error', Error('Simulated unplug'));
assert.equal(JSON.parse(original.data).state, 'offline');
assert.equal(retries[0].ms, 2000);
const other = client();
assert.equal(original.data, other.data);
original.emit('message', Buffer.from('retry'), false);
other.emit('message', Buffer.from('retry'), false);
assert.equal(attempts.length, 2);
assert.equal(retries.length, 0);
attempts[1].emit('error', Error('Simulated failed reopen'));
assert.equal(retries[0].ms, 4000);
retries.shift().fn();
assert.equal(JSON.parse(original.data).state, 'open');
attempts[2].emit('data', frame);
assert.equal(original.data, frame);
original.emit('message', waypoint, true);
retries.shift().fn();
assert.equal(attempts[2].written, waypoint);
const photoContext = vm.createContext({crc16, startCamera() {}, module:{exports:{}}});
vm.runInContext(fs.readFileSync(__dirname + '/public/camera.js', 'utf8'), photoContext);
const photo = Buffer.from(photoContext.photoPacket(1234567890));
assert.deepEqual([...photo], [80,72,210,2,150,73,0,0,0,0,0,0,0,0,88,109]);
original.emit('message', photo, true);
assert.equal(attempts[2].written, waypoint);
retries.shift().fn();
assert.equal(attempts[2].written, photo);
const invalidPhoto = Buffer.from(photo);
invalidPhoto[6] = 1;
invalidPhoto.writeUInt16LE(crc16(invalidPhoto.subarray(0,14)),14);
other.emit('message', invalidPhoto, true);
assert.equal(other.code, 1008);
attempts[2].close();
assert.equal(retries.length, 1);
assert.equal(retries[0].ms, 2000);
console.log('Serial reconnect tests passed');

function sendErrors(extra, live) {
  const f = Buffer.from(frame);
  f[2] = extra;
  f[16] = 1 | (live << 1);
  f.writeUInt16LE(crc16(f.subarray(0, 35)), 35);
  feed(f);
  assert.equal(received.at(-1).heading_lock, 1);
  return element('error-list').rows.map(row => row.code);
}
const degraded = Buffer.from(frame);
degraded[3] = 2;
degraded[16] = 1 | (0x18 << 1);
degraded[18] = 0x43;
degraded.writeUInt16LE(crc16(degraded.subarray(0, 35)), 35);
feed(degraded);
assert.equal(received.at(-1).fix_type, 3);
assert.match(element('app').innerText, /Requested mode: 4-Return home \(failsafe\)/);
assert.match(element('app').innerText, /Actual mode: 2-Altitude hold/);
assert.match(element('app').innerText, /Heading lock: On/);
const history = () => element('error-history').rows;
assert.equal(history().length, 2);
assert.match(history()[0].code, /^\d\d:\d\d:\d\d$/);
feed(degraded);
assert.equal(history().length, 2);
assert.deepEqual(sendErrors(0x80, 8), ['E04']);
assert.match(history()[0].label, /Cleared · E08/);
assert.equal(history().length, 3);
assert.equal(sendErrors(0x8f, 0x7f).length, 11);
assert.deepEqual(sendErrors(0x81, 0x30), ['E08', 'E01', 'E03']);
assert.deepEqual(sendErrors(0x81, 0x20), ['E01', 'E03']);
assert.deepEqual(sendErrors(1, 0x20), ['E01']);
assert.deepEqual(sendErrors(0x90, 1), ['E09']);
assert.match(element('error-list').rows[0].label, /Startup/);
const eventsBeforeTimeout = history().length;
now += 2000;
checkAge();
assert.equal(element('error-age').hidden, false);
assert.equal(history().length, eventsBeforeTimeout);
assert.deepEqual(sendErrors(0x80, 0), []);
assert.equal(element('error-age').hidden, true);
assert.equal(element('error-count').textContent, 'None reported');
assert.match(history()[0].label, /Cleared · E09/);
for (let i = 0; i < 110; ++i) sendErrors(0x80, i % 2);
assert.equal(history().length, 100);
assert.match(history()[0].label, /Reported · E09/);
console.log('Mode, heading lock, active errors and history tests passed');

for (const [heading, faults, visible] of [[90, 0, true], [270, 4, false], [180, 1, false], [65535, 0, false], [359, 0, true]]) {
  const packet = Buffer.from(frame);
  packet.writeUInt16LE(heading, 14);
  packet[16] = faults << 1;
  packet.writeUInt16LE(crc16(packet.subarray(0, 35)), 35);
  feed(packet);
  assert.equal(symbol.classList['has-heading'], visible);
  if (visible) assert.equal(symbol.style.transform, `rotate(${heading}deg)`);
}
console.log('Drone heading tests passed');

function reportMode(mode, ack = sent.at(-1)?.readUInt16LE(10) || 0) {
  const packet = Buffer.from(frame);
  packet[3] = mode;
  packet[9] = 2;
  packet.writeUInt16LE(ack, 33);
  packet.writeInt32LE(1000000, 19);
  packet.writeUInt16LE(crc16(packet.subarray(0, 35)), 35);
  feed(packet);
}
function runTimers() {
  for (const fn of [...timers.keys()]) {
    if (timers.delete(fn)) fn();
  }
}
function beginRoute() {
  sent.length = 0;
  reportMode(3);
  context.waypoints = [2, 3].map(lat => ({
    _done: false, getLatLng: () => ({ lat, lng: 1 }), getElement: () => ({ classList: { add() {} } })
  }));
  context.startWaypoints();
}
const destinations = () => sent.map(packet => packet.readInt32LE(2) / 1e6);
for (const action of ['stopWaypoints', 'clearWaypoints']) {
  beginRoute();
  context.startWaypoints();
  context[action]();
  runTimers();
  assert.deepEqual(destinations(), []);
  assert.equal(context.waypoints.length, action === 'clearWaypoints' ? 0 : 2);

  for (const confirmed of [false, true]) {
    beginRoute();
    runTimers();
    if (confirmed) reportMode(9);
    context[action]();
    runTimers();
    reportMode(9);
    reportMode(3);
    runTimers();
    assert.deepEqual(destinations(), [2, 1]); // Only the original target and hold request.
  }

  beginRoute();
  runTimers();
  reportMode(9);
  reportMode(3);
  context[action]();
  runTimers();
  assert.deepEqual(destinations(), [2]);
}

beginRoute();
serial('offline', now + 2000);
serial('open');
runTimers();
assert.deepEqual(destinations(), []);

beginRoute();
runTimers();
reportMode(9);
context.stopWaypoints();
serial('offline', now + 2000);
serial('open');
runTimers();
assert.deepEqual(destinations(), [2]);

beginRoute();
runTimers();
reportMode(9);
now += 2100;
context.clearWaypoints();
runTimers();
assert.deepEqual(destinations(), [2]);

beginRoute();
for (let i = 0; i < 2; ++i) {
  runTimers();
  reportMode(9);
  reportMode(3);
}
assert.deepEqual(destinations(), [2, 3]);
assert.equal(timers.size, 0);
console.log('Waypoint cancellation and sequencing tests passed');

const commandStatus = () => element('command-status').textContent;
beginRoute();
reportMode(3, 500);
runTimers();
assert.equal(sent[0].readUInt16LE(10), 501);
reportMode(9, 500);
reportMode(3, 500);
runTimers();
assert.deepEqual(sent[1], sent[0]);
reportMode(3, 501);
assert.match(commandStatus(), /#501 accepted/);
assert.equal(timers.size, 0);
assert.equal(context.waypoints[0]._done, false);
reportMode(9, 501);
reportMode(3, 501);
runTimers();
assert.equal(sent[2].readUInt16LE(10), 502);
reportMode(9, 503);
assert.match(commandStatus(), /interrupted/);
assert.equal(timers.size, 0);

beginRoute();
for (let i = 0; i < 4; i++) {
  reportMode(3, 503);
  runTimers();
}
assert.equal(sent.length, 3);
assert.deepEqual(sent[0], sent[2]);
assert.match(commandStatus(), /unconfirmed/);
assert.equal(timers.size, 0);
reportMode(9);
reportMode(3);
assert.equal(context.waypoints[0]._done, false);

beginRoute();
runTimers();
const originalID = sent[0].readUInt16LE(10);
context.stopWaypoints();
runTimers();
assert.equal(sent[1].readUInt16LE(10), originalID + 1);
reportMode(9, originalID);
runTimers();
assert.deepEqual(sent[1], sent[2]);
reportMode(3);
assert.match(commandStatus(), /Hold .* accepted/);
assert.equal(timers.size, 0);

sent.length = 0;
// Use map pixels as coordinates to exercise both click modes together.
const layers = new Set();
function mapLayer(latlng, options) {
  return {
    options, getLatLng: () => Array.isArray(latlng) ? {lat: latlng[0], lng: latlng[1]} : latlng,
    dataset: {}, style: { setProperty(name, value) { this[name] = value; } },
    classList: { add() {}, toggle(name, enabled) { this[name] = enabled; } },
    getElement() { return this; },
    append(label) { this.label = label; },
    addTo() { layers.add(this); return this; },
    remove() { layers.delete(this); },
    on(name, fn) { this[name] = fn; },
    setLatLngs(points) { this.points = points; },
    setStyle(style) { Object.assign(this.options, style); return this; }
  };
}
function pixel({lat, lng}) {
  return { x: lng, y: lat, round() { return this; }, distanceTo(p) { return Math.hypot(p.x - lng, p.y - lat); } };
}
Object.assign(map, {
  getContainer: () => element('map'), removeLayer: layer => layers.delete(layer),
  project: pixel, getMaxZoom: () => 19, latLngToLayerPoint: pixel,
  doubleClickZoom: {
    active: true, enabled() { return this.active; },
    enable() { this.active = true; }, disable() { this.active = false; }
  }
});
Object.assign(context.L, {
  DomEvent: { disableClickPropagation() {}, disableScrollPropagation() {} },
  polygon: mapLayer, marker: mapLayer, circleMarker: mapLayer,
  bounds(a, b) {
    return {
      a, b, intersects({a: c, b: d}) {
        return ['x', 'y'].every(k => Math.max(a[k], b[k]) >= Math.min(c[k], d[k]) &&
                                    Math.max(c[k], d[k]) >= Math.min(a[k], b[k]));
      }
    };
  }
});
const createElement = context.document.createElement;
context.document.createElement = tag => {
  if (tag === 'label') return { append(input) { this.input = input; } };
  if (tag !== 'input') return createElement(tag);
  return {
    value: '', setAttribute() {},
    get valueAsNumber() { return Number(this.value); },
    reportValidity() {
      return this.value === '' || (this.valueAsNumber >= Number(this.min) && this.valueAsNumber <= Number(this.max));
    }
  };
};
const click = (lat, lng) => map.click({latlng: {lat, lng}});
const draw = element('draw-area'), finish = element('finish-area'), undo = element('undo-point');
context.waypoints = [];
click(10, 10);
const originalWaypoint = context.waypoints[0];
assert.equal(pathLine.options.interactive, false);
draw.onclick();
assert.equal(map.doubleClickZoom.enabled(), false);
assert.equal(undo.disabled, true);
originalWaypoint.click();
originalWaypoint.contextmenu();
click(0, 0);
click(0, 40);
click(0, 40);
click(0, 0);
assert.equal(finish.disabled, true);
click(0, 80);
assert.equal(finish.disabled, true); // Collinear vertices.
undo.onclick();
click(40, 0);
assert.equal(finish.disabled, false);
click(40, 40);
assert.equal(finish.disabled, true); // Closing edge crosses the second edge.
undo.onclick();
click(2, 2); // Close near the first corner.
assert.equal(map.doubleClickZoom.enabled(), true);
assert.equal(context.waypoints.length, 1);
assert.equal(context.waypoints[0], originalWaypoint);
assert.equal(layers.size, 2);
const area = [...layers].find(layer => layer.points);
assert.equal(area.points.length, 3);
assert.equal(area.options.interactive, false);
draw.onclick();
click(0, 0);
context.document.keydown({key: 'Escape'});
assert.ok(layers.has(area));
assert.equal(layers.size, 2);
draw.onclick();
click(0, 0);
click(0, 40);
click(40, 40);
click(40, 0);
finish.onclick();
assert.equal(layers.has(area), false);
assert.equal(layers.size, 2);
function reportAltitude(metres) {
  const packet = Buffer.from(frame);
  packet[9] = 2;
  packet.writeUInt16LE(1000 + metres, 10);
  packet.writeUInt16LE(crc16(packet.subarray(0, 35)), 35);
  feed(packet);
}
reportAltitude(18);
click(20, 20);
assert.equal(context.waypoints.length, 2);
element('clear-area').onclick();
assert.equal(layers.size, 2);
assert.equal(context.waypoints.length, 2);
originalWaypoint.click();
assert.equal(context.waypoints.length, 3);
const duplicate = context.waypoints[2];
assert.deepEqual(duplicate.getLatLng(), originalWaypoint.getLatLng());
assert.deepEqual(pathLine.points, [{lat: 10, lng: 10}, {lat: 20, lng: 20}, {lat: 10, lng: 10}]);
assert.equal(duplicate.style.marginTop, '-34px');
assert.equal(originalWaypoint.classList.stacked, true);
assert.equal(originalWaypoint.classList['stack-base'], true);
assert.equal(duplicate.classList['stack-base'], false);
assert.equal(originalWaypoint.style['--stack-span'], '24px');
duplicate.click();
const third = context.waypoints[3];
assert.equal(third.style.marginTop, '-58px');
assert.equal(originalWaypoint.style['--stack-span'], '48px');
duplicate.contextmenu();
assert.equal(originalWaypoint.style['--stack-span'], '24px');
assert.equal(third.style.marginTop, '-34px');
assert.equal(third.dataset.number, 3);
originalWaypoint.contextmenu();
assert.equal(third.classList.stacked, false);
assert.equal(third.classList['stack-base'], false);
assert.equal(third.style.marginTop, '-10px');
third.contextmenu();
assert.equal(context.waypoints[0].dataset.number, 1);
assert.equal(context.waypoints.length, 1);
assert.equal(sent.length, 0);
console.log('Search area drawing and waypoint isolation tests passed');

const second = context.waypoints[0];
const altitude = second.label.input;
assert.equal(altitude.valueAsNumber, 18);
reportAltitude(23);
assert.equal(altitude.valueAsNumber, 18);
altitude.value = '121';
context.startWaypoints();
runTimers();
assert.equal(sent.length, 0);
altitude.value = '12.5';
context.startWaypoints();
runTimers();
assert.equal(sent.at(-1).readUInt16LE(12), 125);
assert.equal(altitude.readOnly, true);
second.contextmenu();
assert.equal(context.waypoints.length, 1);
second.click();
assert.deepEqual(context.waypoints[1].getLatLng(), second.getLatLng());
const next = context.waypoints[1].label.input;
assert.equal(next.valueAsNumber, 23);
assert.equal(altitude.valueAsNumber, 12.5);
reportMode(9);
reportMode(3);
assert.equal(next.readOnly, true);
runTimers();
assert.equal(sent.at(-1).readUInt16LE(12), 230);
context.stopWaypoints();
assert.equal(next.readOnly, false);
runTimers();
assert.equal(sent.at(-1).readUInt16LE(12), 0);
reportAltitude(20);
now += 2000;
click(35, 35);
assert.equal(context.waypoints.at(-1).label.input.value, '');
console.log('Waypoint altitude tests passed');
click(40, 45);
context.waypoints[2].contextmenu();
assert.deepEqual(pathLine.points, [{lat: 20, lng: 20}, {lat: 20, lng: 20}, {lat: 40, lng: 45}]);
context.clearWaypoints();
assert.deepEqual(pathLine.points, []);
console.log('Waypoint path tests passed');
reportMode(3);
beginRoute();
reportMode(3, 65535);
runTimers();
assert.equal(sent.length, 0);
assert.match(commandStatus(), /ID limit/);
console.log('Waypoint acknowledgment tests passed');
