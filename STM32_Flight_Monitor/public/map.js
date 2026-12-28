let route = null;
let sequence = 0;
let lastTelemetryAt = 0;
let telemetryData = null;
const map = L.map('map').setView([33.674394, -117.800962], 18);

// layers
const satellite = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {maxZoom: 19});
const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19}).addTo(map);
const baseMaps = {
    'Satellite': satellite,
    'Street': street,
};
var layerControl = L.control.layers(baseMaps).addTo(map);
const searchArea = createSearchArea(map);

// Each click goes to either the search boundary or the waypoint list.
var waypoints = [];
map.on('click', function(e) {
    if (searchArea.drawing) return searchArea.addPoint(e.latlng);
    let wpNumber = waypoints.length + 1;
    let icon = new L.MSIcon(wpNumber);
    let marker = L.marker([e.latlng.lat, e.latlng.lng], {
        icon: icon
    }).addTo(map);
    marker.on('click', function() {
        if (!searchArea.drawing) removeWaypoint(marker);
    });
    marker._iconObject = icon;
    marker._done = false;
    waypoints.push(marker);
    // change icon
    //icon.update(null,'lightgreen');
})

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
        let icon = new L.MSIcon('✈️');//🚁
        droneMarker = L.marker([tel.lat, tel.lon], {
            icon: icon,
        }).addTo(map);
        icon.update(null, 'maroon');
    }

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
    waypoints.forEach((marker, index) => {
        marker._iconObject.update(index + 1);
    });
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
            command.packet = generateWRPacket(lat, lng, command.id);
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
    route.marker._iconObject.update(null, 'done');
    route = null;
    commandStatus('Sequence complete');
    startWaypoints();
}

function cancelWaypointRoute(message = 'Connection lost. Sequence interrupted.') {
    if (!route) return;
    clearTimeout(route.timer);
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
}
