import express from 'express';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import path from 'node:path';
import { getAllStationsAforo, getStationDetail, getStationAforoType, NotFoundError, UpstreamTimeoutError } from './helpers.js';
import { openapiSpec } from './openapi.js';
import { sircaOpenapiSpec } from './sirca-openapi.js';
import { logger } from './logger.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');

// Set up EJS as template engine
app.set('view engine', 'ejs');
app.set('views', path.join(import.meta.dirname, 'views'));

// One line per request (method, url, status, response time) — level follows
// the status code so a healthy /health poll doesn't drown out real problems.
app.use(pinoHttp({
    logger,
    customLogLevel: (req, res, err) => {
        if (err || res.statusCode >= 500) return 'error';
        if (res.statusCode >= 400) return 'warn';
        return 'info';
    },
    serializers: {
        req: (req) => ({ method: req.method, url: req.url }),
        res: (res) => ({ statusCode: res.statusCode }),
    },
}));

// In-memory TTL cache. It stores the promise, so concurrent requests for the
// same key share a single call to SIRCA.
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const cache = new Map();

function cached(key, load) {
    if (cache.has(key)) return cache.get(key);

    const value = load();
    cache.set(key, value);
    // Only if it is still this entry: a retry may have replaced a failed one.
    const drop = () => { if (cache.get(key) === value) cache.delete(key); };
    // Expired entries are removed, not just ignored: a 90-day series is big.
    setTimeout(drop, CACHE_TTL_MS).unref();
    // Failures are not cached: the next request retries.
    value.catch(drop);
    return value;
}

const allStations = () => cached('all_stations', getAllStationsAforo);
const stationDetail = (id) => cached(`station_${id}`, () => getStationDetail(id));
const stationSeries = (id, type) =>
    cached(`station_${id}_${type}`, async () => getStationAforoType(await stationDetail(id), TYPE_SLUG_MAP[type]));

// Map URL-safe slugs → exact SIRCA metric names (lowercase)
const TYPE_SLUG_MAP = {
    'nivel':         'nivel',
    'caudal':        'caudal',
    'temperatura':   'temperatura ambiente',
    'pluviometria':  'pluviometría',
};

// Input validation, shared by every route with these params.
const STATION_ID_RE = /^[A-Za-z0-9_-]{1,20}$/;

app.param('id', (req, res, next, id) => {
    if (!STATION_ID_RE.test(id)) {
        return res.status(400).json({ error: 'Invalid station id' });
    }
    // SIRCA ignores case: one spelling per station keeps the caches bounded.
    req.params.id = id.toUpperCase();
    next();
});

app.param('type', (req, res, next, type) => {
    const slug = type.toLowerCase();
    // hasOwn, not `in`: "constructor" must not pass as a type.
    if (!Object.hasOwn(TYPE_SLUG_MAP, slug)) {
        return res.status(400).json({ error: `Invalid type. Allowed: ${Object.keys(TYPE_SLUG_MAP).join(', ')}` });
    }
    req.params.type = slug;
    next();
});

// Routes. Express 5 forwards a rejected handler promise to the error handler.

app.get('/', (req, res) => {
    res.render('home');
});

app.get('/openapi.json', (req, res) => {
    res.json(openapiSpec);
});

const swaggerUiOptions = {
    customSiteTitle: 'CHD API · Docs',
    customCss: `
        body { background: #0d1117; }
        .swagger-ui { filter: invert(0.88) hue-rotate(180deg); }
        .swagger-ui .topbar { display: none; }
        .swagger-ui img,
        .swagger-ui .microlight { filter: invert(1) hue-rotate(180deg); }
    `,
};
// serveFiles (not serve) so each Swagger UI keeps its own spec: with serve,
// both pages would show whichever spec was set up last.
app.use('/api-docs', swaggerUi.serveFiles(openapiSpec, swaggerUiOptions), swaggerUi.setup(openapiSpec, swaggerUiOptions));

// Unofficial docs of the upstream SIRCA API this service reads from.
app.get('/sirca-openapi.json', (req, res) => {
    res.json(sircaOpenapiSpec);
});
const sircaUiOptions = { ...swaggerUiOptions, customSiteTitle: 'SIRCA Duero (no oficial) · Docs' };
app.use('/sirca-docs', swaggerUi.serveFiles(sircaOpenapiSpec, sircaUiOptions), swaggerUi.setup(sircaOpenapiSpec, sircaUiOptions));

app.get('/health', (req, res) => {
    res.json({ status: 'ok', uptime: process.uptime() });
});

app.get('/graph', async (req, res) => {
    res.render('stations', { stations: await allStations() });
});

app.get('/graph/:id', async (req, res) => {
    const { id } = req.params;
    const [stations, detail] = await Promise.all([allStations(), stationDetail(id)]);
    const stationInfo = stations.find(s => s.stationId === id) || null;

    res.render('station', { stationId: id, stationInfo, detail, typeSlugMap: TYPE_SLUG_MAP });
});

app.get(['/graph/:id/:type', '/station/aforo/:id/:type/graph'], async (req, res) => {
    const { id, type } = req.params;
    const [detail, chartData] = await Promise.all([stationDetail(id), stationSeries(id, type)]);
    const thresholds = detail.find(item => item.type === TYPE_SLUG_MAP[type])?.thresholds ?? null;

    const values = chartData.map(item => item.v);
    const hasData = values.length > 0;

    const stats = {
        total: chartData.length,
        min: hasData ? Math.min(...values) : null,
        max: hasData ? Math.max(...values) : null,
        avg: hasData ? values.reduce((a, b) => a + b, 0) / values.length : null,
        startDate: chartData[0]?.d || 'N/A',
        endDate: chartData.at(-1)?.d || 'N/A'
    };

    res.render('graph', { stationId: id, type: TYPE_SLUG_MAP[type], typeSlug: type, chartData, stats, thresholds });
});

app.get('/station/aforo/all', async (req, res) => {
    res.json(await allStations());
});

app.get('/station/aforo/:id', async (req, res) => {
    res.json(await stationDetail(req.params.id));
});

app.get('/station/aforo/:id/:type', async (req, res) => {
    res.json(await stationSeries(req.params.id, req.params.type));
});

// Error handler
app.use((err, req, res, _next) => {
    // req.log is a pino-http child logger already carrying the request id,
    // so this correlates with the "request completed" line for the same call.
    const log = req.log ?? logger;
    if (err instanceof NotFoundError) {
        log.info({ err }, 'Not found');
        return res.status(404).json({ error: err.message });
    }
    if (err instanceof UpstreamTimeoutError) {
        log.warn({ err }, 'SIRCA timeout');
        return res.status(500).json({ error: 'SIRCA did not respond in time' });
    }
    log.error({ err }, 'Unhandled error');
    res.status(500).json({ error: 'Internal server error' });
});

export { app };

// Start server only when run directly
if (import.meta.main) {
    app.listen(PORT, () => {
        logger.info({ port: PORT }, `CHD API server running on http://localhost:${PORT}`);
    });
}
