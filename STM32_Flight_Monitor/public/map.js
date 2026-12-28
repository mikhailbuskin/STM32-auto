let route = null;
let sequence = 0;
let lastTelemetryAt = 0;
let telemetryData = null;
const map = L.map('map').setView([33.674394, -117.800962], 18);

// Magnify existing tiles above level 19 without requesting unsupported tile levels.
const tileZoom = { maxNativeZoom: 19, maxZoom: 23 };
const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', tileZoom);
const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', tileZoom).addTo(map);
const baseMaps = {
    'Satellite': satellite,
    'Street': street,
};
var layerControl = L.control.layers(baseMaps).addTo(map);
const searchArea = createSearchArea(map);
const waypointPath = L.polyline([], {
    color: '#1757b5', weight: 2, opacity: 0.4, interactive: false
}).addTo(map);

// Each click goes to either the search boundary or the waypoint list.
var waypoints = [];
map.on('click', function(e) {
    if (searchArea.drawing) return searchArea.addPoint(e.latlng);
    addWaypoint(e.latlng);
});

function addWaypoint(latlng) {
    const marker = L.marker(latlng, {
        icon: L.divIcon({ className: 'waypoint-dot', iconSize: [20, 20] }),
        title: 'Click to add a waypoint here · Right-click to remove'
    }).addTo(map);
    marker.on('click', () => {
        if (!searchArea.drawing) addWaypoint(marker.getLatLng());
    });
    marker.on('contextmenu', () => {
        if (!searchArea.drawing && route?.marker !== marker) removeWaypoint(marker);
    });
    marker.altitudeInput = addAltitudeInput(marker);
    marker._done = false;
    waypoints.push(marker);
    layoutWaypoints();
}

function layoutWaypoints() {
    waypointPath.setLatLngs(waypoints.map(marker => marker.getLatLng()));

    // Offset only the icons. Every point in a stack keeps its exact flight coordinates.
    const stacks = new Map();
    waypoints.forEach((marker, index) => {
        const {lat, lng} = marker.getLatLng();
        const key = lat + ',' + lng;
        if (!stacks.has(key)) stacks.set(key, []);
        stacks.get(key).push(marker.getElement());
        marker.getElement().dataset.number = index + 1;
    });
    const spacing = 24;
    for (const stack of stacks.values()) {
        stack[0].style.setProperty('--stack-span', (stack.length - 1) * spacing + 'px');
        stack.forEach((dot, index) => {
            dot.style.marginTop = (-10 - index * spacing) + 'px';
            dot.classList.toggle('stacked', stack.length > 1);
            dot.classList.toggle('stack-base', index === 0 && stack.length > 1);
        });
    }
}

function addAltitudeInput(marker) {
    const label = document.createElement('label');
    label.className = 'waypoint-altitude';
    label.title = 'Altitude above takeoff (1–120 m). Leave blank to hold altitude.';
    const input = document.createElement('input');
    Object.assign(input, { type: 'number', min: '1', max: '120', step: '0.1', placeholder: 'Hold' });
    input.setAttribute('aria-label', 'Waypoint altitude above takeoff in metres');
    const current = telemetryData?.altitude_meters;
    if (Date.now() - lastTelemetryAt < 2000 && current >= 1 && current <= 120) {
        input.value = current;
    }
    label.append(input, 'm');
    L.DomEvent.disableClickPropagation(label);
    L.DomEvent.disableScrollPropagation(label);
    label.onkeydown = event => {
        event.stopPropagation();
        if (event.key === 'Enter' && input.reportValidity()) input.blur();
    };
    marker.getElement().append(label);
    return input;
}

// watch for drone coordinates updates
let homeMarker = null;
let droneMarker = null;
document.addEventListener('telemetry', function(event) {
    let tel = telemetryData = event.detail;
    lastTelemetryAt = Date.now();
    updateWaypointRoute(tel);
    if (droneMarker) {
        droneMarker.setLatLng([tel.lat, tel.lon]);
    } else {
        // init map position
        map.setView([tel.lat, tel.lon], 18);
        const icon = L.divIcon({
            className: 'drone-position',
            iconSize: [26, 26],
            html: `<svg viewBox="0 0 26 26" width="26" height="26" fill="#d63630"
                        stroke="white" stroke-width="2" stroke-linejoin="round">
                     <path d="M13 2 L22 23 L13 19 L4 23 Z"/>
                     <circle cx="13" cy="13" r="6"/>
                   </svg>`
        });
        droneMarker = L.marker([tel.lat, tel.lon], {
            icon, interactive: false, keyboard: false, zIndexOffset: 1000
        }).addTo(map);
    }
    const heading = tel.actual_compass_heading;
    const valid = heading >= 0 && heading < 360 && !tel.errors.some(({code}) => code === 9 || code === 11);
    // Rotate the symbol independently of Leaflet's position transform.
    const symbol = droneMarker.getElement().firstElementChild;
    symbol.style.transform = `rotate(${valid ? heading : 0}deg)`;
    symbol.classList.toggle('has-heading', valid);

    // home position
    if (tel.start == 2) {   
        if (homeMarker == null) {
            let icon = new L.MSIcon('🏠');
            homeMarker = L.marker([tel.lat, tel.lon], {
                icon: icon,
            }).addTo(map);
            icon.update(null, 'lightblue');
        }
    }
    if (tel.start == 0) {
        if (homeMarker) {
            map.removeLayer(homeMarker);
            homeMarker = null;
        }
    }
});

function removeWaypoint(waypoint) {
    map.removeLayer(waypoint);
    waypoints = waypoints.filter(marker => marker !== waypoint);
    layoutWaypoints();
}

function commandStatus(message) {
    document.getElementById('command-status').textContent = message;
}

function startWaypoints() {
    if (route) return;
    const marker = waypoints.find(wp => !wp._done);
    if (marker) queueCommand(marker, marker.getLatLng());
}

function queueCommand(marker, {lat, lng}) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
        commandStatus('Invalid waypoint coordinates');
        return;
    }
    const command = { marker, attempts: 0, name: marker ? 'Waypoint' : 'Hold' };
    const input = marker?.altitudeInput;
    if (input && !input.reportValidity()) {
        commandStatus('Enter a waypoint altitude of 1–120 m or leave blank to hold.');
        return;
    }
    const altitude = input?.value ? input.valueAsNumber : null;
    if (input) input.readOnly = true;
    route = command;
    commandStatus(command.name + ' queued');

    function send() {
        if (route !== command) return;
        if (!telemetryData || Date.now() - lastTelemetryAt >= 2000 ||
            connection.socket.readyState !== WebSocket.OPEN ||
            telemetryData.start !== 2 || ![3, 9].includes(telemetryData.flight_mode)) {
            cancelWaypointRoute(command.name + ' unavailable. Check telemetry and GPS hold.');
            return;
        }
        if (!command.packet) {
            if (sequence >= 65535) {
                cancelWaypointRoute('ID limit reached. Restart on the ground and reload the monitor.');
                return;
            }
            command.id = ++sequence;
            command.packet = generateWRPacket(lat, lng, command.id, altitude);
        }
        if (command.attempts === 3) {
            cancelWaypointRoute(command.name + ' #' + command.id + ' unconfirmed');
            return;
        }
        connection.socket.send(command.packet);
        command.attempts++;
        commandStatus(command.name + ' #' + command.id + ' awaiting confirmation (' + command.attempts + '/3)');
        command.timer = setTimeout(send, 1000);
    }

    // Preserve the gap between packets needed by the serial decoder.
    command.timer = setTimeout(send, marker ? 1000 : 100);
}

function updateWaypointRoute({waypointAck, flight_mode, start}) {
    sequence = Math.max(sequence, waypointAck);
    if (!route?.attempts) return;
    if (start !== 2 || ![3, 9].includes(flight_mode) || waypointAck > route.id) {
        cancelWaypointRoute('Sequence interrupted');
        return;
    }
    if (waypointAck !== route.id) return;
    if (!route.accepted) {
        clearTimeout(route.timer);
        route.accepted = true;
        commandStatus(route.name + ' #' + route.id + ' accepted');
        if (!route.marker) {
            route = null;
            return;
        }
    }
    // Acceptance alone does not mean the controller has finished the leg.
    if (flight_mode === 9) route.started = true;
    if (!route.started || flight_mode !== 3) return;
    route.marker._done = true;
    route.marker.getElement().classList.add('done');
    route = null;
    commandStatus('Sequence complete');
    startWaypoints();
}

function cancelWaypointRoute(message = 'Connection lost. Sequence interrupted.') {
    if (!route) return;
    clearTimeout(route.timer);
    if (route.marker?.altitudeInput) route.marker.altitudeInput.readOnly = false;
    route = null;
    commandStatus(message);
}

function stopWaypoints() {
    if (route && !route.marker) return;
    const sent = route?.attempts;
    cancelWaypointRoute('Sequence stopped');
    if ((sent || telemetryData?.flight_mode === 9) && telemetryData) {
        queueCommand(null, {lat: telemetryData.lat, lng: telemetryData.lon});
    }
}

function clearWaypoints() {
    stopWaypoints();
    waypoints.forEach((marker) => {
        map.removeLayer(marker);
    });
    waypoints = [];
    layoutWaypoints();
}
