const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const sent = [], received = [];
let socket, checkAge, now = 0;
const elements = {};
function element(id) {
  return elements[id] ??= { dataset: {}, toggleAttribute() {} };
}
const title = element('connection-title'), countdown = element('countdown'), retry = element('retry');
const context = vm.createContext({
  Date: { now: () => now },
  setInterval(fn) { checkAge = fn; },
  location: {host:'localhost:6060'}, stopWaypointsProcess:null,
  WebSocket: class {
    static OPEN = 1;
    constructor() { socket = this; this.readyState = 1; }
    send(data) { sent.push(Buffer.from(data)); }
    close() { this.readyState = 3; }
  },
  document: { dispatchEvent(e) { received.push(e.detail); }, getElementById: element },
  CustomEvent: class { constructor(name, options) { this.detail = options.detail; } },
  clearTimeout() {}
});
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
const frame = Buffer.alloc(34);
frame.write('JB');
frame[3] = frame[33] = 3;
const feed = data => socket.onmessage({data});
feed(frame);
assert.equal(title.textContent, 'Telemetry live');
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
  open() { attempts.push(this); this.isOpen = true; this.emit('open'); }
  close() { this.isOpen = false; this.emit('close'); }
}
vm.runInNewContext(fs.readFileSync(__dirname + '/server.js', 'utf8'), {
  process: {argv: ['node','server.js','fake'], env: {}}, __dirname, console,
  setTimeout(fn, ms) { retries.push({fn, ms}); return fn; },
  clearTimeout(fn) { const i = retries.findIndex(item => item.fn === fn); if (i >= 0) retries.splice(i, 1); },
  require(name) {
    if (name === 'serialport') return {SerialPort: FakePort};
    if (name === 'http') return {createServer: () => ({listen() {}})};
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
attempts[2].close();
assert.equal(retries.length, 1);
assert.equal(retries[0].ms, 2000);
console.log('Serial reconnect tests passed');
