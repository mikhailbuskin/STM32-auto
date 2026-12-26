// The bridge owns serial retries. The browser owns WebSocket and stream retries.
function monitorConnection(onData, onDisconnect) {
  const panel = document.getElementById('connection');
  const title = document.getElementById('connection-title');
  const detail = document.getElementById('connection-detail');
  const ageLabel = document.getElementById('last-update');
  const timer = document.getElementById('countdown');
  const retry = document.getElementById('retry');
  const app = document.getElementById('app');
  let socket, path, deadline, retryAt, serialRetry;
  let delay = 2000;
  let lastFrameAt;

  function show(state, message, description = '') {
    panel.dataset.state = state;
    title.textContent = message;
    detail.textContent = description;
    retry.hidden = true;
    timer.textContent = '';
    deadline = retryAt = 0;
    app.toggleAttribute('data-stale', state !== 'live');
    document.getElementById('error-age').hidden = state === 'live' || lastFrameAt === undefined;
  }

  function countdown() {
    const remaining = Math.ceil((retryAt - Date.now()) / 1000);
    timer.textContent = remaining > 0 ? 'Retry in ' + remaining + ' s' : 'Retrying…';
    retry.hidden = remaining <= 0;
  }

  function failed(message, description, serialDeadline) {
    show('error', message, description);
    serialRetry = Boolean(serialDeadline);
    retryAt = serialDeadline || Date.now() + delay;
    if (!serialRetry) delay = Math.min(60000, delay * 2);
    countdown();
  }

  function retryNow() {
    if (!retryAt) return;
    if (serialRetry && socket.readyState === WebSocket.OPEN) {
      show('waiting', 'Opening serial port…', path);
      socket.send('retry');
    } else {
      connect();
    }
  }
  retry.onclick = retryNow;

  function connect() {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.onclose = socket.onmessage = null;
      socket.close();
      onDisconnect();
    }
    show('waiting', 'Connecting to monitor…', location.host);
    deadline = Date.now() + 10000;
    const current = new WebSocket('ws://' + location.host);
    socket = current;
    current.binaryType = 'arraybuffer';
    current.onclose = event => {
      if (current !== socket) return;
      onDisconnect(event);
      failed('Monitor disconnected', location.host);
    };
    current.onmessage = event => {
      if (typeof event.data !== 'string') {
        onData(event);
        return;
      }
      const status = JSON.parse(event.data);
      path = status.path;
      if (status.state === 'offline') {
        onDisconnect();
        failed('Serial port unavailable', path, status.retryAt);
      } else if (status.state === 'opening') {
        show('waiting', 'Opening serial port…', path);
      } else {
        show('waiting', 'Waiting for telemetry…', path);
        deadline = Date.now() + 5000;
      }
    };
  }

  setInterval(() => {
    if (deadline && Date.now() >= deadline) {
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.close();
        deadline = 0;
        return;
      }
      failed(lastFrameAt === undefined ? 'No telemetry received' : 'Stale telemetry', path);
    }
    if (lastFrameAt !== undefined && panel.dataset.state !== 'live') {
      const age = Math.floor((Date.now() - lastFrameAt) / 1000);
      ageLabel.textContent = 'Last update ' + age + ' s ago';
    }
    if (!retryAt) return;
    if (!serialRetry && Date.now() >= retryAt) retryNow();
    else countdown();
  }, 250);

  connect();
  return {
    get socket() { return socket; },
    received() {
      if (panel.dataset.state !== 'live') {
        show('live', 'Telemetry live', path);
        ageLabel.textContent = '';
      }
      delay = 2000;
      lastFrameAt = Date.now();
      deadline = lastFrameAt + 2000;
    }
  };
}
