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

    let lastPhoto = 0, lastFrame = 0, lastCount = 0, nextClick = 0;
    let label = 'Connecting…', retryPhoto;
    const retry = byId('retry-photo'), older = byId('older-photos');
    const radioError = () => {
        if (byId('connection').dataset.state !== 'live' ||
            connection.socket.readyState !== WebSocket.OPEN) return 'Waiting for telemetry';
        if (telemetryData?.receiver_lost) return 'RC signal lost';
        return '';
    };
    let cameraSocket;
    const jobs = new PhotoRequests({
        radioError, receive: fetchPhoto,
        retryUpload: id => {
            if (cameraSocket?.readyState === WebSocket.OPEN)
                cameraSocket.send(JSON.stringify({type:'retryUpload', id}));
        },
        send: id => connection.socket.send(photoPacket(id))
    });
    const steps = ['Send', 'Capture', 'Upload', 'Receive'];
    let lastLine, lastList;
    function renderProgress() {
        const job = jobs.current;
        const problem = radioError();
        button.disabled = Boolean(problem) || Date.now() < nextClick;
        button.title = problem;
        const previous = [...jobs.jobs.values()].filter(item => item !== job && item.failed);
        const list = previous.map(item => item.id).join();
        if (list !== lastList) {
            lastList = list;
            older.hidden = !previous.length;
            older.replaceChildren(new Option(previous.length + ' failed', ''));
            for (const item of previous) {
                const time = new Date(item.id * 1000).toLocaleTimeString();
                older.add(new Option('Retry ' + time + ' · ' + item.error, item.id));
            }
        }
        retry.hidden = !job?.failed;
        retry.title = job?.stage === 'send' ? 'Resend the same request' :
            job?.stage === 'upload' ? 'Retry the saved upload' : 'Download this photo again';
        const stage = job?.stage;
        const progress = {send:0, reply:0, capture:1, upload:2, download:3, done:4}[stage];
        const reason = job?.error;
        const attempt = job?.attempts || 0;
        const message = problem && (!job || stage === 'done') ? problem :
            !job ? 'Ready to capture' :
            job.failed ? reason :
            reason ? reason + ' · Retry ' + Math.max(1, Math.min(3, attempt - (stage === 'reply' || job.busy ? 1 : 0))) + '/3' : '';
        const key = [message, stage, job?.failed].join();
        if (lastLine === key) return;
        lastLine = key;
        status.dataset.state = job?.failed ? 'failed' : reason ? 'retry' : stage;
        status.title = message;
        status.textContent = message;
        if (!message) steps.forEach((name, index) => {
            if (index) status.append(' › ');
            const step = document.createElement(index === progress ? 'b' : 'span');
            if (index < progress) step.className = 'done';
            step.textContent = index === 3 && stage === 'done' ? 'Received ✓' : name;
            status.append(step);
        });
    }
    button.onclick = () => {
        if (radioError() || Date.now() < nextClick) return;
        nextClick = Date.now() + 1100;
        jobs.take(lastPhoto);
        renderProgress();
    };
    retry.onclick = () => { jobs.retry(jobs.current); renderProgress(); };
    older.onchange = () => {
        const job = jobs.jobs.get(Number(older.value));
        if (job) jobs.retry(job);
        renderProgress();
    };
    renderProgress();
    setInterval(() => {
        const now = Date.now();
        jobs.tick();
        renderProgress();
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

    async function fetchPhoto(expected = 0) {
        const path = '/latest.jpg' + (expected ? '?id=' + expected : '');
        const response = await fetch(path, {cache:'no-store', signal:AbortSignal.timeout(32000)});
        if (response.status === 404) return false;
        if (!response.ok) throw Error('Photo download failed');
        const id = Number(response.headers.get('X-Photo-Id'));
        if (!id || (expected && id !== expected)) return false;
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        try {
            const image = new Image();
            image.src = url;
            await image.decode();
        } catch (error) {
            URL.revokeObjectURL(url);
            throw error;
        }
        jobs.complete(id);
        if (id <= lastPhoto) {
            URL.revokeObjectURL(url);
            return true;
        }
        lastPhoto = id;
        if (original.hasAttribute('href')) URL.revokeObjectURL(original.href);
        original.href = download.href = url;
        original.download = download.download = 'drone-' + id + '.jpg';
        byId('photo-info').textContent = blob.size < 1e6
            ? Math.ceil(blob.size / 1000) + ' KB' : (blob.size / 1e6).toFixed(1) + ' MB';
        photo.src = url;
        photo.hidden = false;
        byId('no-photo').hidden = true;
        return true;
    }

    async function latest() {
        clearTimeout(retryPhoto);
        try { await fetchPhoto(); }
        catch { retryPhoto = setTimeout(latest, 5000); }
    }

    function connect() {
        const socket = cameraSocket = new WebSocket('ws://' + location.host + '/camera');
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
                if (msg.type === 'connected') return latest();
                if (msg.type === 'photo') {
                    if (!jobs.available(msg.id) && msg.id > lastPhoto) return latest();
                    return;
                }
                if (msg.type === 'capture') {
                    jobs.capture(msg);
                    renderProgress();
                    return;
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
