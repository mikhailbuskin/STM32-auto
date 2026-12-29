const WS = require('ws');
const crc16 = require('./public/crc');

function validCommand(data) {
    if (data.length !== 16 || data.readUInt16LE(14) !== crc16(data.subarray(0,14))) return false;
    const type = data.toString('latin1',0,2);
    return type === 'WA' || (type === 'PH' && data.readUInt32LE(2) !== 0 &&
        data.subarray(6,14).every(byte => byte === 0));
}

function cameraBridge(app, server, verifyClient) {
    const url = process.env.CAMERA_URL?.replace(/\/$/, '');
    const token = process.env.CAMERA_TOKEN;
    if (url && !/^https:\/\//.test(url) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(url))
        throw Error('Use an HTTPS CAMERA_URL');
    const headers = {Authorization:'Bearer '+token};
    const viewers = new WS.Server({noServer:true, verifyClient, maxPayload:65536});
    server.on('upgrade', (req, socket, head) => {
        if (req.url !== '/camera') return;
        viewers.handleUpgrade(req, socket, head, local => {
            local.on('error', () => local.terminate());
            if (!url || !token) return local.close(4000, 'Camera not configured');
            const relay = new WS(url.replace(/^http/, 'ws')+'/viewer', {headers, handshakeTimeout:10000});
            let alive = true;
            const heartbeat = setInterval(() => {
                if (relay.readyState !== WS.OPEN) return;
                if (!alive) return relay.terminate();
                alive = false;
                relay.ping();
            }, 15000);
            relay.on('pong', () => { alive = true; });
            relay.on('open', () => local.send(JSON.stringify({type:'connected'})));
            relay.on('message', data => local.send(data.toString()));
            local.on('message', data => {
                if (relay.readyState === WS.OPEN) relay.send(data.toString());
            });
            relay.on('error', () => relay.terminate());
            relay.on('close', code => local.close(code === 4001 ? 4001 : 1011));
            local.on('close', () => { clearInterval(heartbeat); relay.close(); });
        });
    });
    app.get('/latest.jpg', async (req,res) => {
        if (!url || !token) return res.sendStatus(503);
        try {
            const id = req.query.id;
            if (id !== undefined && (typeof id !== 'string' || !/^[1-9]\d{0,9}$/.test(id)))
                return res.sendStatus(400);
            const response = await fetch(url+'/latest'+(id ? '?id='+id : ''),
                {headers, signal:AbortSignal.timeout(30000)});
            if (!response.ok) return res.sendStatus(response.status);
            res.set('Cache-Control','no-store').set('X-Photo-Id', response.headers.get('x-photo-id'))
                .type('image/jpeg').send(Buffer.from(await response.arrayBuffer()));
        } catch { res.sendStatus(502); }
    });
}
module.exports = {validCommand, cameraBridge};
