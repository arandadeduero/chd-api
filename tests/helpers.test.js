import test from 'ava';
import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import sinon from 'sinon';
import axios from 'axios';
import request from 'supertest';
import {
    parseStations,
    parseStationDetail,
    parseStationAforoType,
    getAllStationsAforo,
    getStationDetail,
    getStationAforoType,
    resetStationDetailCache,
    NotFoundError,
    UpstreamTimeoutError
} from '../helpers.js';
import { app } from '../index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// getStationDetail() caches per station id; without this, tests that reuse
// the same station id (e.g. EA013) with different stubbed responses would
// see stale data left over from an earlier test.
test.beforeEach(() => {
    resetStationDetailCache();
});

const fixture = (name) => JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf-8'));

// Real responses captured from https://sirca.chduero.es/api (trimmed).
const gauges = fixture('gauges.json');
const gaugeEA013 = fixture('gauge-EA013-historical-nivel.json');
const rainEA013 = fixture('rain-gauge-EA013-historical-empty.json');
const gaugeEA000 = fixture('gauge-EA000-historical-temperatura.json');
const rainEA000 = fixture('rain-gauge-EA000-historical-pluviometria.json');

// Stubs axios.get, answering each request with the fixture of the first route
// whose key is contained in the URL; anything else is an upstream 404.
function stubSirca(routes) {
    return sinon.stub(axios, 'get').callsFake(async (url) => {
        const key = Object.keys(routes).find((route) => url.includes(route));
        if (!key) {
            const error = new Error('Request failed with status code 404');
            error.response = { status: 404 };
            throw error;
        }
        return { status: 200, data: routes[key] };
    });
}

// EA013 has no rain gauge; EA000 shares its site with one.
const EA013_ROUTES = { '/api/gauges/EA013/': gaugeEA013, '/api/rain-gauges/EA013/': rainEA013 };
const EA000_ROUTES = { '/api/gauges/EA000/': gaugeEA000, '/api/rain-gauges/EA000/': rainEA000 };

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
        stationId: 'EA013'
    });
});

test('parseStations returns empty array when the response is not a list', (t) => {
    t.deepEqual(parseStations('<html><body></body></html>'), []);
    t.deepEqual(parseStations({ error: 'nope' }), []);
});

test('parseStationDetail returns one entry per metric with its historical URL', (t) => {
    t.deepEqual(parseStationDetail(gaugeEA013, rainEA013), [
        { type: 'nivel', url: 'https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EANI01' },
        { type: 'caudal', url: 'https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EAQU01' }
    ]);
});

test('parseStationDetail adds rain gauge metrics without duplicating temperatura', (t) => {
    t.deepEqual(parseStationDetail(gaugeEA000, rainEA000), [
        { type: 'nivel', url: 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EANI01' },
        { type: 'caudal', url: 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EAQU01' },
        { type: 'temperatura ambiente', url: 'https://sirca.chduero.es/api/gauges/EA000/historical?tagName=EA000_EATE01' },
        { type: 'pluviometría', url: 'https://sirca.chduero.es/api/rain-gauges/EA000/historical?tagName=EA000_ECPL01' }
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

// Tests for async functions with mocked axios - Error cases (these properly test error handling)
test.serial('getAllStationsAforo propagates network errors', async (t) => {
    const stub = sinon.stub(axios, 'get').rejects(new Error('Network error'));

    try {
        await t.throwsAsync(() => getAllStationsAforo(), { message: 'Network error' });
    } finally {
        stub.restore();
    }
});

test.serial('getStationDetail propagates network errors', async (t) => {
    const stub = sinon.stub(axios, 'get').rejects(new Error('Station not found'));

    try {
        await t.throwsAsync(() => getStationDetail('invalid'), { message: 'Station not found' });
    } finally {
        stub.restore();
    }
});

test.serial('getStationAforoType propagates network errors', async (t) => {
    const stub = sinon.stub(axios, 'get').rejects(new Error('Data not available'));

    try {
        await t.throwsAsync(() => getStationAforoType('aranda', 'nivel'), { message: 'Data not available' });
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
        const data = await getStationAforoType('EA013', 'nivel');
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

    try {
        await getAllStationsAforo();
        t.is(stub.firstCall.args[1].timeout, 60000);
    } finally {
        stub.restore();
    }
});

test.serial('getAllStationsAforo throws UpstreamTimeoutError when SIRCA does not answer in time', async (t) => {
    const timeoutError = new Error('timeout of 6000ms exceeded');
    timeoutError.code = 'ECONNABORTED';
    const stub = sinon.stub(axios, 'get').rejects(timeoutError);

    try {
        const err = await t.throwsAsync(() => getAllStationsAforo());
        t.true(err instanceof UpstreamTimeoutError);
        t.is(err.statusCode, 500);
    } finally {
        stub.restore();
    }
});

test.serial('GET /station/aforo/all returns 500 when SIRCA times out', async (t) => {
    const timeoutError = new Error('timeout of 6000ms exceeded');
    timeoutError.code = 'ECONNABORTED';
    const stub = sinon.stub(axios, 'get').rejects(timeoutError);

    try {
        const res = await request(app).get('/station/aforo/all');
        t.is(res.status, 500);
    } finally {
        stub.restore();
    }
});

test.serial('getAllStationsAforo throws UpstreamTimeoutError when the response stream is aborted mid-download', async (t) => {
    // axios reports a timeout that fires after response headers were already
    // received (upstream slow to finish the body) as a stream abort rather than
    // ECONNABORTED — see helpers.js isTimeoutError().
    const streamAbortedError = new Error('stream has been aborted');
    streamAbortedError.code = 'ERR_BAD_RESPONSE';
    const stub = sinon.stub(axios, 'get').rejects(streamAbortedError);

    try {
        const err = await t.throwsAsync(() => getAllStationsAforo());
        t.true(err instanceof UpstreamTimeoutError);
        t.is(err.statusCode, 500);
    } finally {
        stub.restore();
    }
});

test.serial('GET /graph/:id returns 500 (not an unhandled 500) when the response stream is aborted mid-download', async (t) => {
    const streamAbortedError = new Error('stream has been aborted');
    streamAbortedError.code = 'ERR_BAD_RESPONSE';
    const stub = sinon.stub(axios, 'get').rejects(streamAbortedError);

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
    const stub = stubSirca({ '/api/gauges/ZZ999/': rainEA013, '/api/rain-gauges/ZZ999/': rainEA013 });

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
        const err = await t.throwsAsync(() => getStationAforoType('EA013', 'pluviometría'));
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

test.serial('getStationDetail does not cache a NotFoundError result', async (t) => {
    // A station with no data yet (or a transient SIRCA glitch) must not get
    // permanently stuck as "not found" — the cache only ever remembers
    // successful lookups, so the next call retries against SIRCA.
    let stub = stubSirca({});

    try {
        await t.throwsAsync(() => getStationDetail('EA013'));
        stub.restore();
        stub = stubSirca(EA013_ROUTES);
        const details = await getStationDetail('EA013');
        t.is(details.length, 2);
        t.is(stub.callCount, 2);
    } finally {
        stub.restore();
    }
});

// ── Station detail caching ──────────────────────────────────────────────────

test.serial('getStationDetail only fetches the station metrics once for repeated calls', async (t) => {
    const stub = stubSirca(EA013_ROUTES);

    try {
        const first = await getStationDetail('EA013');
        const second = await getStationDetail('EA013');
        t.deepEqual(first, second);
        // One request to gauges + one to rain-gauges, both from the first call.
        t.is(stub.callCount, 2);
    } finally {
        stub.restore();
    }
});

test.serial('getStationAforoType reuses the cached station detail across types', async (t) => {
    const stub = stubSirca(EA000_ROUTES);

    try {
        // getStationAforoType() expects the exact metric name (as resolved by
        // index.js's TYPE_SLUG_MAP), not the URL slug.
        await getStationAforoType('EA000', 'temperatura ambiente');
        await getStationAforoType('EA000', 'pluviometría');
        // 2 for the detail (not repeated) + 1 per series.
        t.is(stub.callCount, 4);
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

test('GET / renders the home page with links to the API docs and dashboards', async (t) => {
    const res = await request(app).get('/');
    t.is(res.status, 200);
    t.regex(res.text, /\/api-docs/);
    t.regex(res.text, /\/graph/);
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

test('GET /station/aforo/:id/:type rejects invalid type', async (t) => {
    const res = await request(app).get('/station/aforo/EA013/unknown');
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

test('GET /graph/:id/:type rejects unknown type', async (t) => {
    const res = await request(app).get('/graph/EA013/humidity');
    t.is(res.status, 400);
    t.truthy(res.body.error);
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
