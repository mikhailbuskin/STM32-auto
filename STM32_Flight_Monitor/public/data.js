// Error IDs match the controller's in-flight LED codes.
const errorLabels = [
  '', 'Low battery', 'Control loop overrun', 'Level calibration failed',
  'GPS fix unavailable', 'Invalid hover throttle', 'Takeoff not detected',
  'Takeoff throttle out of range', 'Receiver signal missing',
  'IMU unavailable', 'Barometer unavailable', 'Compass unavailable'
];

function decodeErrors(errorByte, faults) {
  const codes = [9, 10, 11, 4, 8, 1, 2].filter((_, bit) => faults & (1 << bit));
  if (errorByte & 0x80) {
    [3, 5, 6, 7].forEach((code, bit) => {
      if (errorByte & (1 << bit)) codes.push(code);
    });
  } else if (errorByte && !codes.includes(errorByte)) {
    codes.push(errorByte); // Earlier frames sent one priority code.
  }
  const startup = (errorByte & 0x90) === 0x90;
  return codes.map(code => ({
    code, label: (startup ? 'Startup · ' : '') + (errorLabels[code] || 'Unknown error')
  }));
}

// History is local to this page. Only valid telemetry can clear a fault.
const historyRows = [];
let lastErrors = new Map();
function recordChanges(errors) {
  const current = new Map(errors.map(error => [error.code, error.label]));
  const time = new Date().toTimeString().slice(0, 8);
  function entry(code, label, cleared) {
    const row = document.createElement('li');
    row.className = cleared ? 'cleared' : 'reported';
    const stamp = document.createElement('span');
    stamp.textContent = time;
    row.append(stamp, (cleared ? 'Cleared' : 'Reported') + ' · E' +
      String(code).padStart(2, '0') + ' ' + label);
    historyRows.unshift(row);
  }
  for (const [code, label] of lastErrors)
    if (!current.has(code)) entry(code, label, true);
  for (const [code, label] of current)
    if (!lastErrors.has(code)) entry(code, label, false);
  lastErrors = current;
  if (historyRows.length > 100) historyRows.length = 100;
  document.getElementById('error-history').replaceChildren(...historyRows);
}

let previousErrors;
function renderErrors(errors) {
  const key = errors.map(error => error.code + error.label).join(',');
  if (previousErrors === key) return;
  previousErrors = key;
  recordChanges(errors);
  const count = document.getElementById('error-count');
  count.textContent = errors.length ? errors.length + ' reported' : 'None reported';
  count.dataset.state = errors.length ? 'error' : 'clear';
  document.getElementById('error-list').replaceChildren(...errors.map(({code, label}) => {
    const row = document.createElement('li');
    const id = document.createElement('span');
    id.textContent = 'E' + String(code).padStart(2, '0');
    row.append(id, label);
    return row;
  }));
}

function receiveTelemetry(event) {
  for (const tel of parseTelemetryData(event.data)) {
    connection.received();
    renderErrors(tel.errors);
    // send document event to update the UI
    document.dispatchEvent(new CustomEvent('telemetry', { detail: tel }));

    const request = tel.requested_mode_str || 'Unavailable';
    const source = tel.requested_mode && tel.receiver_lost ? ' (failsafe)' : '';
    const text = `Requested mode: ${request}${source}
    Actual mode: ${tel.flight_mode_str || tel.flight_mode}
    Heading lock: ${tel.heading_lock ? 'On' : 'Off'}
    Battery voltage: ${tel.battery_voltage} V
    Temperature: ${tel.temperature} °C
    Roll angle: ${tel.roll_angle} °
    Pitch angle: ${tel.pitch_angle} °
    Compass heading: ${tel.actual_compass_heading} °
    Satellites count: ${tel.number_used_sats}
    Altitude: ${tel.altitude_meters} m
    Start: ${tel.start}
    `

    //document.getElementById('app').innerText = JSON.stringify(tel, null, 2);
    document.getElementById('app').hidden = false;
    document.getElementById('app').innerText = text;
  }
};

const connection = monitorConnection(receiveTelemetry, () => {
  buffer = new Uint8Array();
  cancelWaypointRoute();
  telemetryData = null;
});

let buffer = new Uint8Array();
function* parseTelemetryData(data) {
  const chunk = new Uint8Array(data);
  const bytes = new Uint8Array(buffer.length + chunk.length);
  bytes.set(buffer);
  bytes.set(chunk, buffer.length);
  let i = 0;
  while (i < bytes.length) {
    if (bytes[i] !== 74 || (i + 1 < bytes.length && bytes[i + 1] !== 66)) {
      i++;
      continue;
    }
    if (bytes.length - i < 37) break;
    const frame = bytes.subarray(i, i + 37);
    if (crc16(frame.subarray(0, 35)) !== (frame[35] | frame[36] << 8)) {
      i++;
      continue;
    }
    i += 37;
    yield decodeTelemetry(frame.subarray(2));
  }
  buffer = bytes.slice(i);
}

let max_altitude_meters = -Infinity;
function decodeTelemetry(packet) {
  const home_lat_gps = 0, home_lon_gps = 0;
  const errorByte = packet[0];
  let flight_mode = packet[1];
  let flight_mode_str = "";
  if (flight_mode == 0) flight_mode_str = "0-Disarmed (IMU unavailable)";
  if (flight_mode == 1) flight_mode_str = "1-Auto level";
  if (flight_mode == 2) flight_mode_str = "2-Altitude hold";
  if (flight_mode == 3) flight_mode_str = "3-GPS hold";
  if (flight_mode == 4) flight_mode_str = "4-RTH active";
  if (flight_mode == 5) flight_mode_str = "5-RTH Increase altitude";
  if (flight_mode == 6) flight_mode_str = "6-RTH Returning to home position";
  if (flight_mode == 7) flight_mode_str = "7-RTH Landing";
  if (flight_mode == 8) flight_mode_str = "8-RTH finished";
  if (flight_mode == 9) flight_mode_str = "9-Fly to waypoint";


  let battery_voltage = packet[2] / 10.0;
  let battery_bar_level = packet[2];

  // convert int16_t to num
  var temperature = (packet[4] << 8) | packet[3];
  if (temperature & 0x8000) {
    temperature = temperature - 0x10000;
  }
  // convert to Celsius, format to two decimal places

  temperature = (temperature / 340.0 + 36.53);
  temperature = temperature.toFixed(2);

  let roll_angle = packet[5] - 100;
  let pitch_angle = packet[6] - 100;
  let start = packet[7];
  let altitude_meters = (packet[8] | (packet[9] << 8)) - 1000;
  max_altitude_meters = Math.max(max_altitude_meters, altitude_meters);
  let takeoff_throttle = packet[10] | (packet[11] << 8);
  let actual_compass_heading = packet[12] | (packet[13] << 8);
  const heading_lock = packet[14] & 1;
  const faults = packet[14] >> 1;
  let number_used_sats = packet[15];
  const fix_type = packet[16] & 0x0f;
  const requested_mode = packet[16] >> 4;
  const requested_mode_str = [null, '1-Auto level', '2-Altitude hold', '3-GPS hold', '4-Return home'][requested_mode];
  let lat = (packet[17] | (packet[18] << 8) | (packet[19] << 16) | (packet[20] << 24)) / 1000000.0;
  let lon = (packet[21] | (packet[22] << 8) | (packet[23] << 16) | (packet[24] << 24)) / 1000000.0;
  let adjustable_setting_1 = (packet[25] | (packet[26] << 8)) / 100.0;
  let adjustable_setting_2 = (packet[27] | (packet[28] << 8)) / 100.0;
  let adjustable_setting_3 = (packet[29] | (packet[30] << 8)) / 100.0;

  // Calculate ground distance
  let ground_distance_x = Math.pow(((lat - home_lat_gps) ** 2) * 0.111, 2);
  let ground_distance_y = Math.pow((lon - home_lon_gps) * Math.cos((lat / 1000000) * 0.017453) * 0.111, 2);
  let ground_distance = Math.sqrt(ground_distance_x + ground_distance_y);

  // Calculate line-of-sight (LOS) distance
  let los_distance = Math.sqrt(ground_distance ** 2 + altitude_meters ** 2);

  // Return the structured telemetry data
  return {
    waypointAck: packet[31] | (packet[32] << 8),
    errors: decodeErrors(errorByte, faults),
    flight_mode,
    flight_mode_str,
    requested_mode,
    requested_mode_str,
    receiver_lost: Boolean(faults & 0x10),
    battery_voltage,
    battery_bar_level,
    temperature,
    roll_angle,
    pitch_angle,
    start,
    altitude_meters,
    max_altitude_meters,
    takeoff_throttle,
    actual_compass_heading,
    heading_lock,
    number_used_sats,
    fix_type,
    lat,
    lon,
    adjustable_setting_1,
    adjustable_setting_2,
    adjustable_setting_3,
    ground_distance,
    los_distance,
  };
}

function generateWRPacket(lat, lon, id, altitudeMeters = null) {
  const decimeters = altitudeMeters === null ? 0 : altitudeMeters * 10;
  if (altitudeMeters !== null && (!Number.isInteger(decimeters) || decimeters < 10 || decimeters > 1200))
    throw new RangeError('Invalid waypoint altitude');
  const bytes = new Uint8Array(16);
  const view = new DataView(bytes.buffer);
  bytes.set([87, 65]); // WA
  view.setInt32(2, Math.floor(lat * 1e6), true);
  view.setInt32(6, Math.floor(lon * 1e6), true);
  view.setUint16(10, id, true);
  view.setUint16(12, decimeters, true);
  view.setUint16(14, crc16(bytes.subarray(0, 14)), true);
  return bytes;
}
