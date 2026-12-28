const http = require('http');
const path = require('path');
const express = require('express');
const WebSocket = require('ws');
const { SerialPort } = require('serialport');
const { listPorts } = require('./port');

async function start() {
    if (process.argv[2] === 'list') return listPorts();
    const device = process.argv[2] || process.env.SERIAL_PORT || '/dev/tty.usbserial-1140';
    // Use the macOS callout device for outgoing connections, including
    // paths returned by SerialPort.list() under /dev/tty.*.
    const serialPath = process.platform === 'darwin'
        ? device.replace(/^\/dev\/tty\./, '/dev/cu.') : device;
    const number = Number(process.env.HTTP_PORT || 6060);
    const app = express();
    app.use(express.static(path.join(__dirname, 'public')));
    const server = http.createServer(app);
    const wss = new WebSocket.Server({
        server, maxPayload: 16,
        verifyClient: ({ origin }) => ['localhost', '127.0.0.1'].some(
            host => origin === 'http://' + host + ':' + number)
    });
    const binding = process.platform === 'darwin'
        ? require('./mac-serial')(SerialPort.binding)
        : SerialPort.binding;
    server.listen(number, '127.0.0.1', () =>
        console.log('Monitor at http://127.0.0.1:' + number));
    let port, retryTimer, serialStatus;
    let retryDelay = 2000;
    function reportSerial(state, retryAt = 0) {
        serialStatus = JSON.stringify({ state, path: serialPath, retryAt });
        for (const ws of wss.clients)
            if (ws.readyState === WebSocket.OPEN) ws.send(serialStatus);
    }
    function openPort() {
        if (port) return;
        clearTimeout(retryTimer);
        reportSerial('opening');
        // A write error can destroy the stream. Start each attempt with a fresh one.
        const current = new SerialPort({ path: serialPath, baudRate: 9600, binding, autoOpen: false });
        port = current;
        function disconnect(error) {
            if (port !== current) return;
            port = null;
            console.warn(serialPath, error?.message || 'Serial port closed');
            retryTimer = setTimeout(openPort, retryDelay);
            reportSerial('offline', Date.now() + retryDelay);
            retryDelay = Math.min(60000, retryDelay * 2);
            if (current.isOpen) current.close();
        }
        current.on('close', disconnect);
        current.on('error', disconnect);
        current.on('open', () => {
            if (current !== port) return;
            console.log('Monitoring', serialPath);
            reportSerial('open');
        });
        current.on('data', data => {
            if (current !== port) return;
            retryDelay = 2000;
            for (const ws of wss.clients)
                if (ws.readyState === WebSocket.OPEN) ws.send(data);
        });
        current.open();
    }
    wss.on('connection', ws => {
        ws.on('error', console.error);
        ws.send(serialStatus);
        ws.on('message', (data, binary) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!binary && data.toString() === 'retry') {
                if (!port) openPort();
                else ws.send(serialStatus);
                return;
            }
            if (!port?.isOpen) return ws.send(serialStatus);
            if (!binary || data.length !== 16 || data.toString('ascii', 0, 2) !== 'WA') return ws.close(1008, 'Invalid waypoint');
            port.write(data);
        });
    });
    openPort();
}
start().catch(error => { console.error(error); process.exitCode = 1; });
