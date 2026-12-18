// Share this phone's GPS as a bus. The page is phone.html; this file holds the logic.
// buildPayload and checkInputs are pure so `npm test` can run them without a browser.

export const SEND_EVERY_MS = 2000;

/** Returns an error message, or '' when the form is fine. */
export function checkInputs({ busId, route, server }) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(busId)) return 'Bus name: 1 to 64 letters, digits, - or _ (no spaces).';
  if (!route || route.length > 64) return 'Route: 1 to 64 characters, for example R1.';
  if (!/^https?:\/\//.test(server)) return 'Server address must start with http:// or https://';
  return '';
}

/** Turn a browser GeolocationPosition into the body the server expects. */
export function buildPayload(pos, busId, route) {
  const c = pos.coords;
  const metersPerSecond = Number.isFinite(c.speed) && c.speed > 0 ? c.speed : 0;
  return {
    bus_id: busId,
    route,
    lat: Number(c.latitude.toFixed(6)),
    lon: Number(c.longitude.toFixed(6)),
    speed_kmh: Math.round(metersPerSecond * 3.6 * 10) / 10,
    heading: Number.isFinite(c.heading) ? Math.round(c.heading * 10) / 10 : 0,
  };
}

/** Plain-language text for a geolocation error. */
export function geoErrorText(err) {
  if (err && err.code === 1) return 'Location permission was denied. Allow location for this page in the browser settings.';
  if (err && err.code === 2) return 'Your position is not available right now. Check that location services are on.';
  if (err && err.code === 3) return 'Getting your position took too long. Trying again.';
  return 'Could not read your location.';
}

// ---- Browser part (skipped when imported by the tests) ----
if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const store = {
    get: (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  const devPage = window.location.port === '5173'; // Vite dev server: the API is on port 3000
  $('busId').value = store.get('busId') || `phone-${Math.random().toString(36).slice(2, 6)}`;
  $('route').value = store.get('route') || 'R1';
  $('server').value = store.get('server') || (devPage ? `${window.location.protocol}//${window.location.hostname}:3000` : window.location.origin);
  $('key').value = store.get('key');

  let watchId = null;
  let lastSent = 0;
  let wakeLock = null;

  const say = (text, kind = '') => {
    $('status').textContent = text;
    $('status').className = `status ${kind}`;
  };

  async function send(pos) {
    const now = Date.now();
    if (now - lastSent < SEND_EVERY_MS) return;
    lastSent = now;
    const server = $('server').value.trim().replace(/\/$/, '');
    const body = buildPayload(pos, $('busId').value.trim(), $('route').value.trim());
    const headers = { 'content-type': 'application/json' };
    if ($('key').value) headers['x-api-key'] = $('key').value;
    try {
      const res = await fetch(`${server}/api/location`, { method: 'POST', headers, body: JSON.stringify(body) });
      if (res.status === 401) return stop('The server rejected the API key. Check it and press Start again.', 'bad');
      if (!res.ok) return say(`The server answered ${res.status}: ${await res.text()}`, 'bad');
      const acc = Math.round(pos.coords.accuracy);
      say(`Sharing. Last sent ${new Date().toLocaleTimeString()} (GPS accurate to about ${acc} m).`, 'ok');
    } catch {
      say('Cannot reach the server. Will keep trying.', 'bad');
    }
  }

  function start() {
    const inputs = { busId: $('busId').value.trim(), route: $('route').value.trim(), server: $('server').value.trim() };
    const problem = checkInputs(inputs);
    if (problem) return say(problem, 'bad');
    if (!navigator.geolocation) return say('This browser cannot read a location.', 'bad');
    for (const k of ['busId', 'route', 'server', 'key']) store.set(k, $(k).value.trim());
    lastSent = 0;
    say('Waiting for the first GPS reading...');
    watchId = navigator.geolocation.watchPosition(send, (e) => say(geoErrorText(e), 'bad'), {
      enableHighAccuracy: true, maximumAge: 1000, timeout: 15000,
    });
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((l) => { wakeLock = l; }).catch(() => {});
    $('toggle').textContent = 'Stop sharing';
    $('toggle').setAttribute('aria-pressed', 'true');
  }

  function stop(message = 'Stopped. Your bus disappears from the map after 30 seconds.', kind = '') {
    if (watchId !== null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    if (wakeLock) wakeLock.release().catch(() => {});
    wakeLock = null;
    $('toggle').textContent = 'Start sharing';
    $('toggle').setAttribute('aria-pressed', 'false');
    say(message, kind);
  }

  $('toggle').addEventListener('click', () => (watchId === null ? start() : stop()));
  if (!window.isSecureContext) {
    say('Location only works on https:// pages (or localhost). Open this page through the deployed https address.', 'bad');
  }
}
