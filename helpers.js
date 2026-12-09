import { logger } from './logger.js';

const sircaLog = logger.child({ module: 'sirca' });
const parserLog = logger.child({ module: 'parser' });

// JSON backend of the SIRCA Duero web app (https://sirca.chduero.es), which
// replaced saihduero.es. It is the API the site's own frontend calls: open,
// but undocumented, so its shape may change without notice.
const baseURL = 'https://sirca.chduero.es/api';

// Max time to wait for a response from SIRCA before giving up.
const REQUEST_TIMEOUT_MS = 60000;

// SIRCA returns only 7 days unless a custom range is requested. The old SAIH
// site served roughly three months of hourly data, so keep that window.
const HISTORY_DAYS = 90;

// Station detail (list of measurement types + URLs) practically never
// changes, so this cache never expires — only a process restart clears it.
// getStationAforoType() calls getStationDetail() internally, so without
// this, querying two types for the same station (e.g. nivel then caudal)
// would fetch the station's metric lists from SIRCA twice.
const stationDetailCache = new Map();

function getCachedStationDetail(stationId) {
    return stationDetailCache.get(stationId) ?? null;
}

function setCachedStationDetail(stationId, details) {
    stationDetailCache.set(stationId, details);
}

// Exposed for tests only, so cached state from one test doesn't leak into
// the next when they reuse the same station id.
export function resetStationDetailCache() {
    stationDetailCache.clear();
}

// Thrown when a station or a measurement type/element doesn't exist upstream.
export class NotFoundError extends Error {
    constructor(message) {
        super(message);
        this.name = 'NotFoundError';
        this.statusCode = 404;
    }
}

// Thrown when SIRCA doesn't answer within REQUEST_TIMEOUT_MS.
export class UpstreamTimeoutError extends Error {
    constructor(message) {
        super(message);
        this.name = 'UpstreamTimeoutError';
        this.statusCode = 500;
    }
}

// Returns the parsed JSON body.
async function fetchSirca(url) {
    const startedAt = Date.now();
    sircaLog.debug({ url }, 'Requesting SIRCA');

    let response;
    let data;
    try {
        // The signal also covers reading the body, not just the headers.
        response = await fetch(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
        if (response.ok) data = await response.json();
        // An unread body would keep the connection busy.
        else await response.body?.cancel();
    } catch (error) {
        const elapsedMs = Date.now() - startedAt;
        if (error.name === 'TimeoutError') {
            // Treat as a recoverable, expected failure mode rather than a bug on our side.
            sircaLog.warn({ url, elapsedMs }, 'SIRCA did not respond in time');
            throw new UpstreamTimeoutError(`SIRCA did not respond within ${REQUEST_TIMEOUT_MS / 1000}s: ${url}`);
        }
        sircaLog.error({ url, elapsedMs, code: error.cause?.code ?? error.name, message: error.message }, 'SIRCA request failed');
        throw error;
    }

    const elapsedMs = Date.now() - startedAt;
    if (response.status === 404) {
        sircaLog.debug({ url, status: 404 }, 'SIRCA resource not found');
        throw new NotFoundError(`Not found upstream: ${url}`);
    }
    if (!response.ok) {
        sircaLog.error({ url, elapsedMs, status: response.status }, 'SIRCA request failed');
        throw new Error(`SIRCA responded ${response.status}: ${url}`);
    }
    sircaLog.info({ url, status: response.status, elapsedMs }, 'SIRCA responded');
    return data;
}

// Maps SIRCA's /gauges list to the keys the old SAIH stations table produced,
// so API consumers and the views keep working unchanged.
export function parseStations(data) {
    if (!Array.isArray(data)) {
        parserLog.warn('SIRCA gauges response is not a list — API may have changed');
        return [];
    }

    return data.map(station => ({
        Tipo: 'Aforo',
        'Descripción': `${station.name}, ${station.code}`,
        'Río': station.river,
        Subcuenca: station.watershed,
        Provincia: station.province,
        stationId: station.id,
        // none | yellow | orange | red
        alertLevel: station.alertLevel,
    }));
}

// Builds the list of measurement types of a station from the "metrics" of its
// two historical endpoints: gauges (nivel, caudal, temperatura ambiente) and
// rain-gauges (pluviometría, temperatura ambiente again). The warning
// thresholds come from the station record (/gauges/:id), keyed by tagName.
export function parseStationDetail(gauge, rain, station) {
    const result = [];
    const thresholds = new Map((station?.realtimeData ?? []).map(item => [item.id, item.thresholds]));

    for (const [source, data] of [['gauges', gauge], ['rain-gauges', rain]]) {
        for (const metric of data?.metrics ?? []) {
            const type = metric.name.toLowerCase();
            // Temperatura ambiente is listed by both endpoints with the same tag.
            if (result.some(item => item.type === type)) continue;

            // Metrics without warning levels (e.g. temperatura) come with nulls.
            const levels = thresholds.get(metric.tagName);

            result.push({
                type,
                url: `${baseURL}/${source}/${encodeURIComponent(data.stationId)}/historical?tagName=${encodeURIComponent(metric.tagName)}`,
                thresholds: levels?.warning1 != null
                    ? { yellow: levels.warning1, orange: levels.warning2, red: levels.warning3 }
                    : null
            });
        }
    }

    return result;
}

// en-GB gives "07/12/2026, 01:00"; the comma is dropped below.
const madridFormat = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
});

// Expects a historical response requested for a single tagName.
export function parseStationAforoType(data) {
    const points = data?.points?.[0]?.points ?? [];

    return points
        .filter(point => typeof point.value === 'number')
        .map(point => {
            // SIRCA timestamps are Unix seconds (UTC).
            const date = new Date(point.timeStamp * 1000);

            return {
                d: madridFormat.format(date).replace(',', ''),
                v: point.value,
                '@timestamp': date.toISOString()
            };
        });
}

export async function getAllStationsAforo() {
    // Let NotFoundError/UpstreamTimeoutError (and any other error) propagate to the caller.
    return parseStations(await fetchSirca(`${baseURL}/gauges`));
}

export async function getStationDetail(stationId) {
    const cached = getCachedStationDetail(stationId);
    if (cached) {
        sircaLog.debug({ stationId }, 'Station detail cache hit');
        return cached;
    }

    // An unknown station is a 404 on all three; a gauge without rain gauge
    // answers 200 with no metrics.
    const [gauge, rain, station] = await Promise.all([
        fetchSirca(`${baseURL}/gauges/${stationId}/historical`),
        fetchSirca(`${baseURL}/rain-gauges/${stationId}/historical`),
        fetchSirca(`${baseURL}/gauges/${stationId}`)
    ]);
    const details = parseStationDetail(gauge, rain, station);

    if (details.length === 0) {
        sircaLog.debug({ stationId }, 'SIRCA responded but station has no metrics');
        throw new NotFoundError(`Station "${stationId}" not found`);
    }

    setCachedStationDetail(stationId, details);
    return details;
}

export async function getStationAforoType(stationId, type) {
    // Throws NotFoundError if the station itself doesn't exist.
    const details = await getStationDetail(stationId);

    // Find the entry matching the requested type
    const typeEntry = details.find(item => item.type === type.toLowerCase());

    if (!typeEntry) {
        throw new NotFoundError(`Type "${type}" not found for station ${stationId}`);
    }

    // SIRCA reads from/to as UTC dates (YYYY-MM-DD).
    const to = new Date();
    const from = new Date(to.getTime() - HISTORY_DAYS * 86400000);
    const day = (date) => date.toISOString().slice(0, 10);
    return parseStationAforoType(
        await fetchSirca(`${typeEntry.url}&period=custom&from=${day(from)}&to=${day(to)}`)
    );
}
