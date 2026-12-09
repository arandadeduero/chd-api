import test from 'ava';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import sinon from 'sinon';
import request from 'supertest';
import {
    parseStations,
    parseStationDetail,
    parseStationAforoType,
    parseStationNow,
    parsePiezometersNow,
    parseThresholds,
    alertLevel,
    slugify,
    getAllStationsAforo,
    getStationDetail,
    getStationAforoType,
    NotFoundError,
    UpstreamTimeoutError
} from '../helpers.js';
import { app } from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const fixture = (name) => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf-8'));

// Real responses captured from https://sirca.chduero.es/api (trimmed).
const gauges = fixture('gauges.json');
const gaugeEA013 = fixture('gauge-EA013-historical-nivel.json');
const rainEA013 = fixture('rain-gauge-EA013-historical-empty.json');
const gaugeEA000 = fixture('gauge-EA000-historical-temperatura.json');
const rainEA000 = fixture('rain-gauge-EA000-historical-pluviometria.json');
const stationEA013 = fixture('gauge-EA013.json');
const stationEA000 = fixture('gauge-EA000.json');

// Stubs fetch, answering each request with the fixture of the first route
// whose key is contained in the URL; anything else is an upstream 404.
function stubSirca(routes) {
    return sinon.stub(globalThis, 'fetch').callsFake(async (url) => {
        const key = Object.keys(routes).find((route) => url.includes(route));
        return key
            ? Response.json(routes[key])
            : Response.json({ message: 'Not found', statusCode: 404 }, { status: 404 });
    });
}

// What fetch rejects with when AbortSignal.timeout() fires.
const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError');

// The three requests of a station detail. Historical goes first so the
// station record key does not match its URL. EA013 has no rain gauge; EA000
// shares its site with one.
const stationRoutes = (id, gauge, rain, station) => ({
    [`/api/gauges/${id}/historical`]: gauge,
    [`/api/rain-gauges/${id}/`]: rain,
    [`/api/gauges/${id}`]: station
});
const EA013_ROUTES = stationRoutes('EA013', gaugeEA013, rainEA013, stationEA013);
const EA000_ROUTES = stationRoutes('EA000', gaugeEA000, rainEA000, stationEA000);
// What getStationDetail() resolves to, for the helpers that take it.
const detailEA013 = parseStationDetail(gaugeEA013, rainEA013, stationEA013);

test('parseStations maps SIRCA gauges to the station list shape', (t) => {
    const result = parseStations(gauges);

    t.is(result.length, gauges.length);
    result.forEach((station) => {
        t.is(station.Tipo, 'Aforo');
        t.regex(station.stationId, /^[A-Z]{2}\d{3}$/);
    });

    t.deepEqual(result.find((station) => station.stationId === 'EA013'), {
        Tipo: 'Aforo',
        'Descripción': 'Aranda de Duero, 2013',
        'Río': 'Duero',
        Subcuenca: 'Duero',
        Provincia: 'Burgos',
        stationId: 'EA013',
        alertLevel: 'none'
    });
});

test('parseStations returns empty array when the response is not a list', (t) => {
    t.deepEqual(parseStations('<html><body></body></html>'), []);
    t.deepEqual(parseStations({ error: 'nope' }), []);
});

test('parseStationDetail returns one entry per metric with its historical URL and warning thresholds', (t) => {
    t.deepEqual(parseStationDetail(gaugeEA013, rainEA013, stationEA013), [
        {
            type: 'nivel',
            slug: 'nivel',
            units: 'm',
            url: 'https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EANI01',
            thresholds: { yellow: 3.7, orange: 4.4, red: 5.35 }
        },
        {
            type: 'caudal',
            slug: 'caudal',
            units: 'm³/s',
            url: 'https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EAQU01',
            thresholds: { yellow: 129.58, orange: 167.04, red: 219.75 }
        }
    ]);
});

test('parseStationDetail adds rain gauge metrics without duplicating temperatura', (t) => {
    const result = parseStationDetail(gaugeEA000, rainEA000, stationEA000);

    t.deepEqual(result.map((item) => [item.type, item.url]), [
        ['nivel', 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EANI01'],
        ['caudal', 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EAQU01'],
        ['temperatura ambiente', 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EATE01'],
        ['pluviometría', 'https://sirca.chduero.es/api/rain-gauges/EA000/historical?tagName=EA000_ECPL01']
    ]);
    // Temperatura comes with null levels and pluviometría has no record at all.
    t.deepEqual(result.map((item) => item.thresholds), [
        { yellow: 0.75, orange: 0.95, red: 1.05 },
        { yellow: 23, orange: 36, red: 44 },
        null,
        null
    ]);
});

test('parseStationDetail returns empty array for responses without metrics', (t) => {
    t.deepEqual(parseStationDetail(rainEA013, rainEA013), []);
    t.deepEqual(parseStationDetail('<html></html>', undefined), []);
});

test('parseStationAforoType converts points to d / v / @timestamp', (t) => {
    const result = parseStationAforoType(gaugeEA013);

    t.is(result.length, gaugeEA013.points[0].points.length);

    // 1796601600 = 2026-12-07 00:00 UTC = 01:00 in Madrid (CET = UTC+1)
    t.deepEqual(result[0], { d: '07/12/2026 01:00', v: 1.223, '@timestamp': '2026-12-07T00:00:00.000Z' });

    result.forEach((entry) => {
        t.regex(entry.d, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
        t.is(typeof entry.v, 'number');
        t.regex(entry['@timestamp'], /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    });
});

test('parseStationAforoType uses summer time (CEST = UTC+2) for d', (t) => {
    // 1782864000 = 2026-07-01 00:00 UTC
    const result = parseStationAforoType({ points: [{ points: [{ timeStamp: 1782864000, value: 3 }] }] });

    t.deepEqual(result, [{ d: '01/07/2026 02:00', v: 3, '@timestamp': '2026-07-01T00:00:00.000Z' }]);
});

test('parseStationAforoType skips points without a numeric value', (t) => {
    const result = parseStationAforoType({
        points: [{ points: [{ timeStamp: 1782864000, value: null }, { timeStamp: 1782867600, value: 0 }] }]
    });

    t.is(result.length, 1);
    t.is(result[0].v, 0);
});

test('parseStationAforoType returns empty array when there is no series', (t) => {
    t.deepEqual(parseStationAforoType(rainEA013), []);
    t.deepEqual(parseStationAforoType('<html></html>'), []);
});

test('parseStationAforoType extracts temperatura and pluviometría series', (t) => {
    t.is(parseStationAforoType(gaugeEA000)[0].v, -0.7);
    t.is(parseStationAforoType(rainEA000)[0].v, 0);
});

// Tests for async functions with mocked fetch - Error cases (these properly test error handling)
test.serial('getAllStationsAforo propagates network errors', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(new Error('Network error'));

    try {
        await t.throwsAsync(() => getAllStationsAforo(), { message: 'Network error' });
    } finally {
        stub.restore();
    }
});

test.serial('getStationDetail propagates network errors', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(new Error('Station not found'));

    try {
        await t.throwsAsync(() => getStationDetail('EA999'), { message: 'Station not found' });
    } finally {
        stub.restore();
    }
});

test.serial('getStationAforoType propagates network errors', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(new Error('Data not available'));

    try {
        await t.throwsAsync(() => getStationAforoType(detailEA013, 'nivel'), { message: 'Data not available' });
    } finally {
        stub.restore();
    }
});

test.serial('getAllStationsAforo requests the SIRCA gauges list', async (t) => {
    const stub = stubSirca({ '/api/gauges': gauges });

    try {
        const stations = await getAllStationsAforo();
        t.is(stations.length, gauges.length);
        t.is(stub.firstCall.args[0], 'https://sirca.chduero.es/api/gauges');
    } finally {
        stub.restore();
    }
});

test.serial('getStationAforoType requests the last 90 days of the series', async (t) => {
    const stub = stubSirca(EA013_ROUTES);

    try {
        const data = await getStationAforoType(detailEA013, 'nivel');
        t.is(data[0].v, 1.223);

        const url = new URL(stub.lastCall.args[0]);
        t.is(url.pathname, '/api/gauges/EA013/historical');
        t.is(url.searchParams.get('tagName'), 'EA013_EANI01');
        t.is(url.searchParams.get('period'), 'custom');
        const days = (Date.parse(url.searchParams.get('to')) - Date.parse(url.searchParams.get('from'))) / 86400000;
        t.is(days, 90);
    } finally {
        stub.restore();
    }
});

// ── Timeout → 500 ───────────────────────────────────────────────────────────

test.serial('requests to SIRCA use a 60s timeout', async (t) => {
    const stub = stubSirca({ '/api/gauges': gauges });
    const timeout = sinon.spy(AbortSignal, 'timeout');

    try {
        await getAllStationsAforo();
        t.true(timeout.calledOnceWithExactly(60000));
        t.is(stub.firstCall.args[1].signal, timeout.firstCall.returnValue);
    } finally {
        timeout.restore();
        stub.restore();
    }
});

test.serial('getAllStationsAforo fails when SIRCA answers with a server error', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').resolves(new Response('Bad Gateway', { status: 502 }));

    try {
        await t.throwsAsync(() => getAllStationsAforo(), { message: /SIRCA responded 502/ });
    } finally {
        stub.restore();
    }
});

test.serial('getAllStationsAforo throws UpstreamTimeoutError when SIRCA does not answer in time', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(timeoutError());

    try {
        const err = await t.throwsAsync(() => getAllStationsAforo());
        t.true(err instanceof UpstreamTimeoutError);
        t.is(err.statusCode, 500);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/all returns 500 when SIRCA times out', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(timeoutError());

    try {
        const res = await request(app).get('/station/aforo/all');
        t.is(res.status, 500);
    } finally {
        stub.restore();
    }
});

test.serial('GET /graph/:id returns 500 with a clear message when SIRCA times out', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(timeoutError());

    try {
        const res = await request(app).get('/graph/EA153');
        t.is(res.status, 500);
        t.is(res.body.error, 'SIRCA did not respond in time');
    } finally {
        stub.restore();
    }
});

// ── Not found → 404 ──────────────────────────────────────────────────────────

test.serial('getStationDetail throws NotFoundError when SIRCA answers 404', async (t) => {
    const stub = stubSirca({});

    try {
        const err = await t.throwsAsync(() => getStationDetail('ZZ999'));
        t.true(err instanceof NotFoundError);
        t.is(err.statusCode, 404);
    } finally {
        stub.restore();
    }
});

test.serial('getStationDetail throws NotFoundError when station has no metrics', async (t) => {
    const stub = stubSirca(stationRoutes('ZZ999', rainEA013, rainEA013, {}));

    try {
        const err = await t.throwsAsync(() => getStationDetail('ZZ999'));
        t.true(err instanceof NotFoundError);
        t.is(err.statusCode, 404);
    } finally {
        stub.restore();
    }
});

test.serial('getStationAforoType throws NotFoundError when the type does not exist for the station', async (t) => {
    const stub = stubSirca(EA013_ROUTES);

    try {
        const err = await t.throwsAsync(() => getStationAforoType(detailEA013, 'pluviometría'));
        t.true(err instanceof NotFoundError);
        t.is(err.statusCode, 404);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id returns 404 for a station that does not exist', async (t) => {
    const stub = stubSirca({});

    try {
        const res = await request(app).get('/station/aforo/ZZ999');
        t.is(res.status, 404);
        t.truthy(res.body.error);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id/:type returns 404 when type not found for station', async (t) => {
    const stub = stubSirca(EA013_ROUTES);

    try {
        const res = await request(app).get('/station/aforo/EA013/pluviometria');
        t.is(res.status, 404);
        t.truthy(res.body.error);
    } finally {
        stub.restore();
    }
});

// ── Response cache (index.js) ───────────────────────────────────────────────
// The cache has no reset, so each of these tests uses a station id of its own.

test.serial('a failed lookup is not cached', async (t) => {
    // A station with no data yet (or a transient SIRCA glitch) must not get
    // stuck as "not found": the next request retries against SIRCA.
    let stub = stubSirca({});

    try {
        t.is((await request(app).get('/station/aforo/EA003')).status, 404);
        stub.restore();
        stub = stubSirca(stationRoutes('EA003', gaugeEA013, rainEA013, stationEA013));
        const res = await request(app).get('/station/aforo/EA003');
        t.is(res.status, 200);
        t.is(res.body.length, 2);
        t.is(stub.callCount, 3);
    } finally {
        stub.restore();
    }
});

test.serial('a station detail is fetched once and again only after the cache expires', async (t) => {
    const clock = sinon.useFakeTimers({ toFake: ['setTimeout'] });
    const stub = stubSirca(stationRoutes('EA004', gaugeEA013, rainEA013, stationEA013));

    try {
        await request(app).get('/station/aforo/EA004');
        await request(app).get('/station/aforo/EA004');
        // Historical of gauges and rain-gauges + station record, all from the first request.
        t.is(stub.callCount, 3);

        clock.tick(5 * 60 * 1000);
        await request(app).get('/station/aforo/EA004');
        t.is(stub.callCount, 6);
    } finally {
        stub.restore();
        clock.restore();
    }
});

test.serial('two types of one station share its cached detail', async (t) => {
    // The fixtures say stationId EA000, so the series URLs point there.
    const stub = stubSirca({ ...stationRoutes('EA005', gaugeEA000, rainEA000, stationEA000), ...EA000_ROUTES });

    try {
        await request(app).get('/station/aforo/EA005/temperatura');
        await request(app).get('/station/aforo/EA005/pluviometria');
        // 3 for the detail (not repeated) + 1 per series.
        t.is(stub.callCount, 5);
        t.true(stub.lastCall.args[0].includes('/api/rain-gauges/EA000/historical?tagName=EA000_ECPL01'));
    } finally {
        stub.restore();
    }
});

// ── HTTP route integration tests ──────────────────────────────────────────────

test('GET /health returns ok', async (t) => {
    const res = await request(app).get('/health');
    t.is(res.status, 200);
    t.is(res.body.status, 'ok');
});

// Serial (they stub fetch) and before the tests below that fill the caches.
test.serial('GET / still renders, with links to the API docs and stations, when SIRCA is down', async (t) => {
    const stub = sinon.stub(globalThis, 'fetch').rejects(new Error('down'));

    try {
        const res = await request(app).get('/');
        t.is(res.status, 200);
        t.regex(res.text, /SIRCA no responde/);
        t.regex(res.text, /\/api-docs/);
        t.regex(res.text, /href="\/graph"/);
    } finally {
        stub.restore();
    }
});

test.serial('GET / is a dashboard of Aranda and the Duero upstream, each station toned by its alert level', async (t) => {
    // Aranda's level above its red threshold (5.35 m).
    const flooded = structuredClone(stationEA013);
    flooded.realtimeData[0].value = 6;
    const stub = stubSirca({
        '/api/gauges/EA013': flooded,
        '/api/saica/EC211': fixture('saica-EC211.json'),
        '/api/reservoirs/EM001': fixture('reservoir-EM001.json'),
    });

    try {
        const res = await request(app).get('/');
        t.is(res.status, 200);
        t.regex(res.text, /dash-card level-red">\s*<div class="dash-head">\s*<a class="dash-name" href="\/graph\/EA013"/);
        t.regex(res.text, /dash-card level-none">\s*<div class="dash-head">\s*<a class="dash-name" href="\/graph\/EM001">Cuerda del Pozo/);
        t.true(res.text.includes('href="/graph/EC211/oxigeno-disuelto"'));
        t.true(res.text.includes('href="/graph/EM001/porcentaje-de-volumen-embalsado"'));
    } finally {
        stub.restore();
    }
});

test('slugify turns a SIRCA metric name into its URL name', (t) => {
    t.is(slugify('Oxígeno disuelto'), 'oxigeno-disuelto');
    t.is(slugify('Pluviometría'), 'pluviometria');
    t.is(slugify('pH'), 'ph');
});

test('parseThresholds reads rising levels and two-sided water quality levels, dropping -777', (t) => {
    t.deepEqual(parseThresholds({ warning1: 1, warning2: 2, warning3: 3 }), { yellow: 1, orange: 2, red: 3 });
    t.deepEqual(
        parseThresholds({ warning3Low: -777, warning2Low: 5, warning2High: 16, warning3High: 18 }),
        { orange: 16, red: 18, orangeLow: 5 }
    );
    t.is(parseThresholds({ warning1: null, warning2: null, warning3: null }), null);
    t.is(parseThresholds(null), null);
});

test('alertLevel gives the worst level reached, above or below', (t) => {
    const rising = { yellow: 3.7, orange: 4.4, red: 5.35 };
    t.is(alertLevel(1.2, rising), 'none');
    t.is(alertLevel(3.7, rising), 'yellow');
    t.is(alertLevel(5, rising), 'orange');
    t.is(alertLevel(9, rising), 'red');

    const oxygen = { orange: 16, red: 18, orangeLow: 5, redLow: 4.5 };
    t.is(alertLevel(9.5, oxygen), 'none');
    t.is(alertLevel(4.8, oxygen), 'orange');
    t.is(alertLevel(4, oxygen), 'red');
    // A value of 0 with no low levels is not an alert.
    t.is(alertLevel(0, { orange: 0.2, red: 0.6 }), 'none');
    t.is(alertLevel(3, null), 'none');
});

test('parseStationNow keeps the live readings of a reservoir and drops dead sensors', (t) => {
    const now = parseStationNow(fixture('reservoir-EM001.json'), 'Embalse');

    t.is(now.stationId, 'EM001');
    t.is(now.level, 'none');
    // Dirección del viento (2024) and Caudal entrante (no date) are out.
    t.deepEqual(now.metrics.map((metric) => metric.slug), ['caudal-vertido', 'porcentaje-de-volumen-embalsado']);
});

test('parsePiezometersNow keeps the piezometers of one groundwater body, with no alert level', (t) => {
    const piezometer = (id, waterBody, value) => ({
        id, name: `Pozo ${id}`, level: { value, units: 'm' }, lastUpdate: '2026-12-09T00:00:00.000Z', geographicData: { waterBody }
    });
    const result = parsePiezometersNow([
        piezometer('PZ061', 'Aranda de Duero', 42.64),
        // Another body that only contains the name, and one without a reading.
        piezometer('PZ211', 'Aluvial del Duero: Aranda-Tordesillas', 4.91),
        piezometer('PZ062', 'Aranda de Duero', null),
    ], 'Aranda de Duero');

    t.deepEqual(result.map((item) => item.stationId), ['PZ061']);
    t.is(result[0].level, null);
    t.deepEqual(result[0].metrics, [
        { name: 'Nivel piezométrico', slug: 'nivel-piezometrico', value: 42.64, units: 'm', level: 'none' }
    ]);
    t.deepEqual(parsePiezometersNow({ error: 'nope' }, 'Aranda de Duero'), []);
});

test.serial('GET /graph/:id/:type charts a water quality station, with its two-sided thresholds and units', async (t) => {
    const stub = stubSirca({
        '/api/saica/EC211/historical': fixture('saica-EC211-historical-ph.json'),
        '/api/saica/EC211': fixture('saica-EC211.json'),
    });

    try {
        const res = await request(app).get('/graph/EC211/ph');
        t.is(res.status, 200);
        t.true(res.text.includes('const THRESHOLDS = {"orange":9.5,"red":10,"orangeLow":6,"redLow":5.5};'));
        t.true(res.text.includes('const UNIT = "pH";'));
        // No rain gauge request outside the gauges network.
        t.false(stub.getCalls().some((call) => call.args[0].includes('rain-gauges')));
    } finally {
        stub.restore();
    }
});

test.serial('the pages say what the kind of station and the measurement are', async (t) => {
    const stub = stubSirca({
        '/api/saica/EC211/historical': fixture('saica-EC211-historical-ph.json'),
        '/api/saica/EC211': fixture('saica-EC211.json'),
        '/api/saica': [],
    });

    try {
        const graph = await request(app).get('/graph/EC211/ph');
        t.regex(graph.text, /<strong>Qué mide\.<\/strong> Acidez del agua/);
        t.regex(graph.text, /<strong>Calidad del agua\.<\/strong> Estación automática/);

        const station = await request(app).get('/graph/EC211');
        t.regex(station.text, /<strong>Calidad del agua\.<\/strong>/);
        t.true(station.text.includes('Lo turbia que baja el agua'));
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id/now returns the current readings with their alert level', async (t) => {
    // Oxygen below its red low threshold (4.5 ppm). EC209: an id no other test caches.
    const record = fixture('saica-EC211.json');
    record.realtimeData.find((item) => item.name === 'Oxígeno disuelto').value = 4;
    const stub = stubSirca({ '/api/saica/EC209': record });

    try {
        const res = await request(app).get('/station/aforo/EC209/now');
        t.is(res.status, 200);
        t.is(res.body.level, 'red');
        t.is(res.body.metrics.length, 8);
        t.like(res.body.metrics.find((metric) => metric.slug === 'oxigeno-disuelto'), { value: 4, units: 'ppm', level: 'red' });
        t.is(res.body.metrics.find((metric) => metric.slug === 'ph').level, 'none');
    } finally {
        stub.restore();
    }
});

test('GET /graph/:id returns 404 for an id of no known network', async (t) => {
    t.is((await request(app).get('/graph/ZZ001')).status, 404);
});

test('the pages use the self-hosted Outfit font, not Google Fonts', async (t) => {
    const page = await request(app).get('/');
    t.true(page.text.includes("url('/fonts/outfit-variable-latin.woff2')"));
    t.false(page.text.includes('fonts.googleapis.com'));

    const font = await request(app).get('/fonts/outfit-variable-latin.woff2');
    t.is(font.status, 200);
    t.is(font.headers['content-type'], 'font/woff2');
});

test('GET /openapi.json returns the OpenAPI spec', async (t) => {
    const res = await request(app).get('/openapi.json');
    t.is(res.status, 200);
    t.is(res.body.openapi, '3.0.3');
    t.truthy(res.body.paths['/health']);
});

test('GET /api-docs serves the Swagger UI', async (t) => {
    const res = await request(app).get('/api-docs/');
    t.is(res.status, 200);
    t.regex(res.text, /swagger-ui/);
});

test('GET /sirca-docs documents the upstream SIRCA API without replacing our own docs', async (t) => {
    const spec = await request(app).get('/sirca-openapi.json');
    t.is(spec.status, 200);
    t.is(spec.body.servers[0].url, 'https://sirca.chduero.es/api');
    t.truthy(spec.body.paths['/gauges/{id}/historical']);

    const page = await request(app).get('/sirca-docs/');
    t.is(page.status, 200);
    t.regex(page.text, /swagger-ui/);

    // Each Swagger UI must load its own spec.
    const sircaInit = await request(app).get('/sirca-docs/swagger-ui-init.js');
    const ownInit = await request(app).get('/api-docs/swagger-ui-init.js');
    t.regex(sircaInit.text, /SIRCA Duero \(no oficial\)/);
    t.notRegex(ownInit.text, /SIRCA Duero \(no oficial\)/);
    t.regex(ownInit.text, /\/station\/aforo\/all/);
});

test('GET /station/aforo/:id/:type rejects a malformed type', async (t) => {
    const res = await request(app).get('/station/aforo/EA013/ni_vel');
    t.is(res.status, 400);
    t.truthy(res.body.error);
});

test('GET /station/aforo/:id/:type rejects invalid station id', async (t) => {
    // Express normalises path traversal before routing, so the request never
    // matches the route and returns 404 rather than reaching our validation.
    const res = await request(app).get('/station/aforo/../../etc/passwd/nivel');
    t.true(res.status === 400 || res.status === 404);
});

test.serial('GET /station/aforo/:id returns the measurement types of a station', async (t) => {
    const stub = stubSirca(EA013_ROUTES);

    try {
        const res = await request(app).get('/station/aforo/EA013');
        t.is(res.status, 200);
        t.deepEqual(res.body.map((item) => item.type), ['nivel', 'caudal']);
        t.deepEqual(res.body[0].thresholds, { yellow: 3.7, orange: 4.4, red: 5.35 });
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id/:type returns data for temperatura slug', async (t) => {
    const stub = stubSirca(EA000_ROUTES);

    try {
        const res = await request(app).get('/station/aforo/EA000/temperatura');
        t.is(res.status, 200);
        t.true(Array.isArray(res.body));
        t.true(res.body.length > 0);
        t.is(res.body[0].v, -0.7);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id/:type returns data for pluviometria slug', async (t) => {
    const stub = stubSirca(EA000_ROUTES);

    try {
        const res = await request(app).get('/station/aforo/EA000/pluviometria');
        t.is(res.status, 200);
        t.true(Array.isArray(res.body));
        t.true(res.body.length > 0);
        t.is(res.body[0].v, 0);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/:id/:type does not take names inherited from Object.prototype as types', async (t) => {
    const stub = stubSirca(EA013_ROUTES);
    const res = await request(app).get('/station/aforo/EA013/constructor').then((r) => r).finally(() => stub.restore());
    t.is(res.status, 404);
});

test.serial('concurrent requests for the same station share one call to SIRCA, whatever the case of the id', async (t) => {
    const stub = stubSirca(stationRoutes('EA002', gaugeEA013, rainEA013, stationEA013));

    try {
        const [upper, lower] = await Promise.all([
            request(app).get('/station/aforo/EA002'),
            request(app).get('/station/aforo/ea002')
        ]);
        t.is(upper.status, 200);
        t.deepEqual(lower.body, upper.body);
        // The three requests of one detail, not six.
        t.is(stub.callCount, 3);
        t.true(stub.firstCall.args[0].includes('/EA002/'));
    } finally {
        stub.restore();
    }
});

test.serial('GET /graph/:id/:type returns 404 for a type the station does not have', async (t) => {
    const stub = stubSirca(EA013_ROUTES);
    const res = await request(app).get('/graph/EA013/humidity').then((r) => r).finally(() => stub.restore());
    t.is(res.status, 404);
    t.truthy(res.body.error);
});

test.serial('GET /graph/:id/:type gives the chart the warning thresholds of that measurement', async (t) => {
    const stub = stubSirca({ ...EA013_ROUTES, ...EA000_ROUTES });

    try {
        const nivel = await request(app).get('/graph/EA013/nivel');
        t.is(nivel.status, 200);
        t.true(nivel.text.includes('const THRESHOLDS = {"yellow":3.7,"orange":4.4,"red":5.35};'));

        // Temperatura has no warning levels.
        const temperatura = await request(app).get('/graph/EA000/temperatura');
        t.true(temperatura.text.includes('const THRESHOLDS = null;'));
    } finally {
        stub.restore();
    }
});

test.serial('GET /graph/:id/:type renders graph for temperatura', async (t) => {
    const stub = stubSirca(EA000_ROUTES);

    try {
        const res = await request(app).get('/graph/EA000/temperatura');
        t.is(res.status, 200);
        t.true(res.text.includes('EA000'));
        t.true(res.text.includes('temperatura'));
    } finally {
        stub.restore();
    }
});

test.serial('GET /graph/:id/:type renders graph for pluviometria', async (t) => {
    const stub = stubSirca(EA000_ROUTES);

    try {
        const res = await request(app).get('/graph/EA000/pluviometria');
        t.is(res.status, 200);
        t.true(res.text.includes('EA000'));
        t.true(res.text.includes('pluviometr'));
    } finally {
        stub.restore();
    }
});

// Last on purpose: it fills index.js's station list cache, which the timeout
// tests above need empty.
test.serial('GET /graph/:id renders the station page with its types', async (t) => {
    const stub = stubSirca({ ...EA013_ROUTES, '/api/gauges': gauges });

    try {
        const res = await request(app).get('/graph/EA013');
        t.is(res.status, 200);
        t.true(res.text.includes('Aranda de Duero, 2013'));
        t.true(res.text.includes('/graph/EA013/caudal'));
    } finally {
        stub.restore();
    }
});
