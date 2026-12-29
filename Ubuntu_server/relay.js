// Run separately behind HTTPS on the public host. No serial access.
const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const WS = require('ws');

function createRelay(token, directory, iceServers = []) {
    if (!token || token.length < 32) throw Error('Set CAMERA_TOKEN to a random secret of at least 32 characters');
    const authorized = req => req.headers.authorization === 'Bearer ' + token;
    const app = express();
    const server = http.createServer(app);
    const wss = new WS.Server({noServer: true, maxPayload: 65536});
    const peers = new Map();
    const send = (role, message) => peers.get(role)?.send(JSON.stringify(message));
    server.on('upgrade', (req, socket, head) => {
        const role = req.url;
        if (!authorized(req) || !['/pixel', '/viewer'].includes(role)) return socket.destroy();
        wss.handleUpgrade(req, socket, head, ws => {
            const other = role === '/pixel' ? '/viewer' : '/pixel';
            peers.get(role)?.close(4001, 'Replaced');
            peers.set(role, ws);
            ws.on('error', () => ws.terminate());
            ws.on('close', () => {
                if (peers.get(role) !== ws) return;
                peers.delete(role);
                send(other, {type:'offline'});
            });
            ws.on('message', data => {
                if (peers.get(role) !== ws) return;
                let message;
                try { message = JSON.parse(data); } catch { return ws.close(1008); }
                const allowed = role === '/viewer' ? ['offer','ice'] : ['answer','ice','capture'];
                if (role === '/viewer' && message?.type === 'retryUpload' &&
                    Number.isInteger(message.id) && message.id > 0 && message.id <= 0xffffffff) {
                    send('/pixel', {type:'retryUpload', id:message.id});
                } else if (allowed.includes(message?.type)) send(other, message);
            });
            if (peers.has(other)) {
                send('/pixel', {type:'ready', iceServers});
                send('/viewer', {type:'ready', iceServers});
            } else send(role, {type:'offline'});
        });
    });
    app.use((req, res, next) => authorized(req) ? next() : res.sendStatus(401));
    // IDs are monotonic request times. Retried uploads must not roll back the preview.
    const photo = id => path.resolve(directory, id + '.jpg');
    let latestId = 0;
    const ready = fs.mkdir(directory, {recursive:true}).then(async () => {
        for (const file of await fs.readdir(directory)) {
            if (/^\d+\.jpg$/.test(file)) latestId = Math.max(latestId, parseInt(file,10));
        }
    });
    app.get('/latest', async (req,res,next) => {
        try {
            await ready;
            const id = req.query.id === undefined ? latestId : Number(req.query.id);
            if (!Number.isInteger(id) || id < 1 || id > 0xffffffff) return res.sendStatus(404);
            res.set('X-Photo-Id', String(id)).sendFile(photo(id), err => {
                if (err?.code === 'ENOENT') res.sendStatus(404);
                else if (err) next(err);
            });
        } catch (err) { next(err); }
    });
    let writing = false;
    app.put('/photos/:id', express.raw({type:'image/jpeg',limit:'32mb'}), async (req,res,next) => {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id < 1 || id > 0xffffffff ||
            !Buffer.isBuffer(req.body) || req.body.length < 4 ||
            req.body.readUInt16BE() !== 0xffd8 || req.body.readUInt16BE(req.body.length-2) !== 0xffd9)
            return res.sendStatus(400);
        if (writing) return res.sendStatus(409);
        writing = true;
        try {
            await ready;
            const file = photo(id);
            const existing = await fs.stat(file).catch(err => {
                if (err.code !== 'ENOENT') throw err;
            });
            if (!existing) {
                await fs.writeFile(file+'.part', req.body);
                await fs.rename(file+'.part', file);
            }
            latestId = Math.max(latestId, id);
            // A late arrival still confirms its own request without replacing the latest preview.
            send('/viewer', {type:'photo', id});
            res.sendStatus(204);
        } catch (err) { next(err); }
        finally { writing = false; }
    });
    return server;
}
module.exports = createRelay;
if (require.main === module)
    createRelay(process.env.CAMERA_TOKEN, process.env.PHOTO_DIR || 'photos',
        JSON.parse(process.env.ICE_SERVERS || '[]')).listen(8080, '127.0.0.1');
