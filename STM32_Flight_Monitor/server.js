const http = require('http');
const path = require('path');
const express = require('express');
const WebSocket = require('ws');
const { SerialPort } = require('serialport');
const { findPort, listPorts } = require('./port');

async function start() {
    if (process.argv[2] === 'list') return listPorts();
    const device = process.argv[2] || process.env.SERIAL_PORT || (await findPort('wch.cn'))?.path;
    if (!device) {
        console.error('No matching serial port. Run node server.js list and specify a path.');
        process.exitCode = 1;
        return;
    }
    // Use the macOS callout device for outgoing connections, including
    // paths returned by SerialPort.list() under /dev/tty.*.
    const serialPath = process.platform === 'darwin'
        ? device.replace(/^\/dev\/tty\./, '/dev/cu.') : device;
    const number = Number(process.env.HTTP_PORT || 6060);
    const app = express();
    app.use(express.static(path.join(__dirname, 'public')));
    const server = http.createServer(app);
    const wss = new WebSocket.Server({
        server, maxPayload: 13,
        verifyClient: ({ origin }) => ['localhost', '127.0.0.1'].some(
            host => origin === 'http://' + host + ':' + number)
    });
    const binding = process.platform === 'darwin'
        ? require('./mac-serial')(SerialPort.binding)
        : SerialPort.binding;
    server.listen(number, '127.0.0.1', () =>
        console.log('Monitor at http://127.0.0.1:' + number));
    let port;
    function openPort() {
        // A write error can destroy the stream. Start each attempt with a fresh one.
        const current = new SerialPort({ path: serialPath, baudRate: 9600, binding, autoOpen: false });
        port = current;
        function disconnect(error) {
            if (port !== current) return;
            port = null;
            console.warn('Retrying', serialPath, 'in 2 seconds.', error?.message || '');
            setTimeout(openPort, 2000);
            for (const ws of wss.clients) ws.close(1013, 'Serial port unavailable');
            if (current.isOpen) current.close();
        }
        current.on('close', disconnect);
        current.on('error', disconnect);
        current.on('open', () => console.log('Monitoring', serialPath));
        current.on('data', data => {
            if (current !== port) return;
            for (const ws of wss.clients)
                if (ws.readyState === WebSocket.OPEN) ws.send(data);
        });
        current.open();
    }
    wss.on('connection', ws => {
        ws.on('error', console.error);
        if (!port?.isOpen) return ws.close(1013, 'Serial port unavailable');
        ws.on('message', (data, binary) => {
            if (ws.readyState !== WebSocket.OPEN) return;
            if (!port?.isOpen) return ws.close(1013, 'Serial port unavailable');
            if (!binary || data.length !== 13) return ws.close(1008, 'Invalid waypoint');
            port.write(data);
        });
    });
    openPort();
}
start().catch(error => { console.error(error); process.exitCode = 1; });
