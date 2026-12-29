const {cameraBridge, validCommand} = require('./camera-bridge');
const http = require('http');
const path = require('path');
const express = require('express');
const WebSocket = require('ws');
const { SerialPort } = require('serialport');
const { listPorts } = require('./port');

async function start() {
    if (process.argv[2] === 'list') return listPorts();
    const settings = path.join(__dirname, '.env');
    if (require('node:fs').existsSync(settings)) process.loadEnvFile(settings);
    const device = process.argv[2] || process.env.SERIAL_PORT || '/dev/tty.usbserial-1140';
    // Use the macOS callout device for outgoing connections, including
    // paths returned by SerialPort.list() under /dev/tty.*.
    const serialPath = process.platform === 'darwin'
        ? device.replace(/^\/dev\/tty\./, '/dev/cu.') : device;
    const number = Number(process.env.HTTP_PORT || 6060);
    const app = express();
    app.use(express.static(path.join(__dirname, 'public')));
    const server = http.createServer(app);
    const verifyClient = ({origin}) => ['localhost', '127.0.0.1'].some(
        host => origin === 'http://' + host + ':' + number);
    const wss = new WebSocket.Server({noServer:true, maxPayload:16, verifyClient});
    cameraBridge(app, server, verifyClient);
    server.on('upgrade', (req, socket, head) => {
        if (req.url === '/camera') return;
        if (req.url !== '/') return socket.destroy();
        wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
    });
    let nextWrite = 0;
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
            if (!binary || !validCommand(data)) return ws.close(1008, 'Invalid command');
            // 16 bytes at 9600 baud + >50 ms idle for the STM32 edge decoder.
            const current = port;
            const now = Date.now();
            const delay = Math.max(0, nextWrite - now);
            if (delay > 240) return ws.close(1008, 'Command rate exceeded');
            nextWrite = now + delay + 90;
            setTimeout(() => {
                if (port === current && current.isOpen && ws.readyState === WebSocket.OPEN)
                    current.write(data);
            }, delay);
        });
    });
    openPort();
}
start().catch(error => { console.error(error); process.exitCode = 1; });
