import express from 'express';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import path from 'node:path';
import { getStations, getStationDetail, getStationAforoType, getStationNow, getPiezometersNow, NETWORK_PREFIXES, NotFoundError, UpstreamTimeoutError } from './helpers.js';
import { openapiSpec } from './openapi.js';
import { sircaOpenapiSpec } from './sirca-openapi.js';
import { logger } from './logger.js';
import { NETWORK_ABOUT, METRIC_ABOUT } from './glossary.js';

const app = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');

// Set up EJS as template engine
app.set('view engine', 'ejs');
app.set('views', path.join(import.meta.dirname, 'views'));

// Every view explains what it shows with these.
app.locals.networkAbout = NETWORK_ABOUT;
app.locals.metricAbout = METRIC_ABOUT;

// Self-hosted font files.
app.use(express.static(path.join(import.meta.dirname, 'public'), { maxAge: '30d' }));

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

// Station list of one network, by id prefix (EA, EM, PZ, EC).
const stationList = (prefix) => cached(`stations_${prefix}`, () => getStations(prefix));
const stationDetail = (id) => cached(`station_${id}`, () => getStationDetail(id));
const stationSeries = (id, type) =>
    cached(`station_${id}_${type}`, async () => getStationAforoType(await stationDetail(id), type));
const stationNow = (id) => cached(`now_${id}`, () => getStationNow(id));
const piezometersNow = (waterBody) => cached(`piezometers_${waterBody}`, () => getPiezometersNow(waterBody));

// A type is the slug of the SIRCA metric name ("oxigeno-disuelto"); which
// ones exist depends on the station. These older short names still work.
const TYPE_ALIASES = { temperatura: 'temperatura-ambiente' };
const TYPE_RE = /^[a-z0-9-]{1,60}$/;

// Home dashboard: what matters in Aranda de Duero. The Duero stations go in
// river order, from the reservoir at its head down to the last gauge before
// the town.
// shortcut: fixed ids, not a search by name or position; edit when SIRCA adds a station.
const DASHBOARD = [
    { title: 'Aranda de Duero', desc: 'El río y la calidad del agua en la villa.', ids: ['EA013', 'EC211'] },
    {
        title: 'Aguas arriba',
        desc: 'El Duero antes de llegar a Aranda, desde el embalse de la Cuerda del Pozo: lo que pasa aquí llega después.',
        ids: ['EM001', 'EA001', 'EA002', 'EA163', 'EA004', 'EA017', 'EA522'],
    },
    {
        title: 'Aguas subterráneas',
        desc: 'Piezómetros de la masa de agua subterránea «Aranda de Duero». No tienen umbrales de aviso.',
        // The name SIRCA gives the groundwater body, not the town.
        waterBody: 'Aranda de Duero',
    },
];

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
    if (!TYPE_RE.test(slug)) {
        return res.status(400).json({ error: 'Invalid type' });
    }
    // hasOwn, not `in`: "constructor" is not an alias.
    req.params.type = Object.hasOwn(TYPE_ALIASES, slug) ? TYPE_ALIASES[slug] : slug;
    next();
});

// Routes. Express 5 forwards a rejected handler promise to the error handler.

app.get('/', async (req, res) => {
    // A station SIRCA fails to answer for is left out (fetchSirca logged it):
    // the home page must render even with SIRCA down.
    const groups = await Promise.all(DASHBOARD.map(async ({ ids, waterBody, ...group }) => ({
        ...group,
        stations: ids
            ? (await Promise.allSettled(ids.map(stationNow)))
                .filter(result => result.status === 'fulfilled')
                .map(result => result.value)
            : await piezometersNow(waterBody).catch(() => []),
    })));
    res.render('home', { groups });
});

app.get('/openapi.json', (req, res) => {
    res.json(openapiSpec);
});

const swaggerUiOptions = {
    customSiteTitle: 'CHD API · Docs',
    customCss: '.swagger-ui .topbar { display: none; }',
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
    res.render('stations', { stations: (await Promise.all(NETWORK_PREFIXES.map(stationList))).flat() });
});

app.get('/graph/:id', async (req, res) => {
    const { id } = req.params;
    // The detail goes first: it is what answers 404 for an unknown network.
    const detail = await stationDetail(id);
    const stationInfo = (await stationList(id.slice(0, 2))).find(s => s.stationId === id) || null;

    res.render('station', { stationId: id, stationInfo, detail });
});

app.get(['/graph/:id/:type', '/station/aforo/:id/:type/graph'], async (req, res) => {
    const { id, type } = req.params;
    const [detail, chartData] = await Promise.all([stationDetail(id), stationSeries(id, type)]);
    // stationSeries() already answered 404 if the station lacks this type.
    const { type: typeName, units, thresholds } = detail.find(item => item.slug === type);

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

    res.render('graph', { stationId: id, type: typeName, typeSlug: type, units, chartData, stats, thresholds });
});

app.get('/station/aforo/all', async (req, res) => {
    res.json(await stationList('EA'));
});

app.get('/station/aforo/:id', async (req, res) => {
    res.json(await stationDetail(req.params.id));
});

// Before /:id/:type: "now" is not a measurement type.
app.get('/station/aforo/:id/now', async (req, res) => {
    res.json(await stationNow(req.params.id));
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
