function photoPacket(id) {
    const packet = new Uint8Array(16);
    const view = new DataView(packet.buffer);
    packet.set([80,72]);
    view.setUint32(2, id, true);
    view.setUint16(14, crc16(packet.subarray(0,14)), true);
    return packet;
}

function startCamera() {
    const byId = id => document.getElementById(id);
    const panel = byId('camera');
    if (matchMedia('(max-width: 680px), (max-height: 540px)').matches) panel.open = false;
    // Reserve space for the route controls even when a waypoint message appears.
    const controls = byId('app2').parentElement;
    new ResizeObserver(() => {
        panel.style.setProperty('--controls-height', controls.offsetHeight + 'px');
    }).observe(controls);
    const video = byId('feed'), state = byId('stream-state'), button = byId('take-photo');
    const status = byId('photo-state'), original = byId('original');
    const photo = byId('latest'), download = byId('photo-download');
    // Share a height, not a fixed aspect ratio. Use the available feed as a
    // placeholder for the other column until both sets of dimensions are known.
    function sizeMedia() {
        const liveRatio = video.videoWidth / video.videoHeight;
        const stillRatio = photo.naturalWidth / photo.naturalHeight;
        const left = liveRatio || stillRatio || 1;
        const right = stillRatio || liveRatio || 1;
        panel.style.setProperty('--media-ratio', left + right);
        panel.style.setProperty('--media-columns', `minmax(0, ${left * 2}fr) minmax(0, ${right * 2}fr)`);
        panel.classList.toggle('has-video', Boolean(liveRatio));
    }
    video.addEventListener('resize', sizeMedia);
    video.addEventListener('emptied', sizeMedia);
    photo.addEventListener('load', sizeMedia);
    sizeMedia();

    let request = 0, lastPhoto = 0, sentAt = 0, lastFrame = 0, lastCount = 0;
    let label = 'Connecting…', retryPhoto;
    const radio = () => byId('connection').dataset.state === 'live' &&
        connection.socket.readyState === WebSocket.OPEN;
    button.onclick = () => {
        if (!radio()) return;
        sentAt = Date.now();
        request = Math.max(Math.floor(sentAt / 1000), request + 1, lastPhoto + 1);
        connection.socket.send(photoPacket(request));
        button.disabled = true;
        status.textContent = 'Waiting for Pixel…';
    };
    setInterval(() => {
        const now = Date.now();
        button.disabled = !radio() || now - sentAt < 1100;
        if (!request && !lastPhoto) status.textContent = radio() ? 'Ready to capture' : 'Waiting for telemetry';
        if (sentAt && now - sentAt > 30000) {
            status.textContent = 'Delivery unconfirmed';
            sentAt = 0;
        }
        const count = video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
        if (count !== lastCount && video.readyState >= 2 && !video.paused) {
            lastCount = count;
            lastFrame = now;
        }
        const live = now - lastFrame < 2500;
        state.textContent = live ? 'Live' : lastFrame ? 'Video stalled' : label;
        state.classList.toggle('live', live);
        byId('no-feed').hidden = live;
        byId('no-feed').textContent = lastFrame ? 'Video stalled' : 'Waiting for video';
    }, 300);

    async function latest() {
        clearTimeout(retryPhoto);
        try {
            const response = await fetch('/latest.jpg', {cache:'no-store'});
            if (response.status === 404) return;
            if (!response.ok) throw Error();
            const id = Number(response.headers.get('X-Photo-Id'));
            const blob = await response.blob();
            if (!id || id <= lastPhoto) return;
            lastPhoto = id;
            if (original.hasAttribute('href')) URL.revokeObjectURL(original.href);
            original.href = URL.createObjectURL(blob);
            original.download = 'drone-' + id + '.jpg';
            download.href = original.href;
            download.download = original.download;
            download.hidden = false;
            byId('photo-info').textContent = blob.size < 1e6
                ? Math.ceil(blob.size / 1000) + ' KB' : (blob.size / 1e6).toFixed(1) + ' MB';
            photo.src = original.href;
            photo.hidden = false;
            byId('no-photo').hidden = true;
            if (id >= request) {
                sentAt = 0;
                status.textContent = 'Photo received';
            }
        } catch {
            retryPhoto = setTimeout(latest, 5000);
        }
    }

    function connect() {
        const socket = new WebSocket('ws://' + location.host + '/camera');
        let pc, pending = [], watchdog, session = 0;
        function reset() {
            session++;
            clearInterval(watchdog);
            pc?.close();
            pc = null;
            video.srcObject = null;
            lastCount = lastFrame = 0;
            pending = [];
        }
        const send = msg => socket.send(JSON.stringify(msg));
        socket.onmessage = async event => {
            const msg = JSON.parse(event.data);
            try {
                if (msg.type === 'connected' || msg.type === 'photo') return latest();
                if (msg.type === 'capture' && msg.id === request && request > lastPhoto) {
                    status.textContent = msg.status;
                    if (msg.failed) sentAt = 0;
                }
                if (msg.type === 'offline') {
                    reset();
                    label = 'Pixel offline';
                }
                if (msg.type === 'ready') {
                    reset();
                    label = 'Connecting…';
                    const peer = pc = new RTCPeerConnection({iceServers:msg.iceServers});
                    const current = session;
                    const started = Date.now();
                    watchdog = setInterval(() => {
                        const stalled = Date.now() - (lastFrame || started) > 20000;
                        if (stalled && (!lastFrame || !video.paused)) socket.close();
                    }, 2000);
                    peer.ontrack = e => { video.srcObject = new MediaStream([e.track]); };
                    peer.addTransceiver('video', {direction:'recvonly'});
                    await peer.setLocalDescription(await peer.createOffer());
                    if (session !== current) return;
                    send({type:'offer', sdp:peer.localDescription.sdp});
                    peer.onicecandidate = e => {
                        if (e.candidate && session === current) send({type:'ice', candidate:e.candidate});
                    };
                } else if (msg.type === 'answer' && pc) {
                    const peer = pc;
                    await peer.setRemoteDescription(msg);
                    if (pc === peer) for (const ice of pending.splice(0)) await peer.addIceCandidate(ice);
                } else if (msg.type === 'ice' && pc) {
                    if (pc.remoteDescription) await pc.addIceCandidate(msg.candidate);
                    else pending.push(msg.candidate);
                }
            } catch { socket.close(); }
        };
        socket.onclose = event => {
            reset();
            if (event.code === 4000) label = 'Relay not configured';
            else if (event.code === 4001) label = 'Open in another monitor';
            else {
                label = 'Relay offline';
                setTimeout(connect, 4000);
            }
        };
    }
    connect();
}
if (typeof module !== 'undefined') module.exports = photoPacket;
else startCamera();
