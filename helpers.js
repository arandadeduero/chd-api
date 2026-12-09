import axios from 'axios';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc.js';
import timezone from 'dayjs/plugin/timezone.js';
import { logger } from './logger.js';

dayjs.extend(utc);
dayjs.extend(timezone);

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

function isTimeoutError(error) {
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') {
        return true;
    }
    // When our timeout fires after response headers were already received
    // (upstream slow to finish sending the body), axios/follow-redirects abort
    // the response stream instead of raising ECONNABORTED. Same root cause.
    return error.code === 'ERR_BAD_RESPONSE' && error.message === 'stream has been aborted';
}

async function fetchSirca(url) {
    const startedAt = Date.now();
    sircaLog.debug({ url }, 'Requesting SIRCA');
    try {
        const response = await axios.get(url, { timeout: REQUEST_TIMEOUT_MS });
        sircaLog.info({ url, status: response.status, elapsedMs: Date.now() - startedAt }, 'SIRCA responded');
        return response;
    } catch (error) {
        const elapsedMs = Date.now() - startedAt;
        if (isTimeoutError(error)) {
            // Treat as a recoverable, expected failure mode rather than a bug on our side.
            sircaLog.warn({ url, elapsedMs, code: error.code, message: error.message }, 'SIRCA did not respond in time');
            throw new UpstreamTimeoutError(`SIRCA did not respond within ${REQUEST_TIMEOUT_MS / 1000}s: ${url}`);
        }
        if (error.response?.status === 404) {
            sircaLog.debug({ url, status: 404 }, 'SIRCA resource not found');
            throw new NotFoundError(`Not found upstream: ${url}`);
        }
        sircaLog.error({ url, elapsedMs, code: error.code ?? error.name, message: error.message }, 'SIRCA request failed');
        throw error;
    }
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
    }));
}

// Builds the list of measurement types of a station from the "metrics" of its
// two historical endpoints: gauges (nivel, caudal, temperatura ambiente) and
// rain-gauges (pluviometría, temperatura ambiente again).
export function parseStationDetail(gauge, rain) {
    const result = [];

    for (const [source, data] of [['gauges', gauge], ['rain-gauges', rain]]) {
        for (const metric of data?.metrics ?? []) {
            const type = metric.name.toLowerCase();
            // Temperatura ambiente is listed by both endpoints with the same tag.
            if (result.some(item => item.type === type)) continue;

            result.push({
                type,
                url: `${baseURL}/${source}/${data.stationId}/historical?tagName=${encodeURIComponent(metric.tagName)}`
            });
        }
    }

    return result;
}

// Expects a historical response requested for a single tagName.
export function parseStationAforoType(data) {
    const points = data?.points?.[0]?.points ?? [];

    return points
        .filter(point => typeof point.value === 'number')
        .map(point => {
            // SIRCA timestamps are Unix seconds (UTC).
            const date = dayjs.unix(point.timeStamp);

            return {
                d: date.tz('Europe/Madrid').format('DD/MM/YYYY HH:mm'),
                v: point.value,
                '@timestamp': date.utc().format('YYYY-MM-DDTHH:mm:ss.SSS[Z]')
            };
        });
}

export async function getAllStationsAforo() {
    // Let NotFoundError/UpstreamTimeoutError (and any other error) propagate to the caller.
    const response = await fetchSirca(`${baseURL}/gauges`);
    return parseStations(response.data);
}

export async function getStationDetail(stationId) {
    const cached = getCachedStationDetail(stationId);
    if (cached) {
        sircaLog.debug({ stationId }, 'Station detail cache hit');
        return cached;
    }

    // An unknown station is a 404 on both; a gauge without rain gauge answers
    // 200 with no metrics.
    const [gauge, rain] = await Promise.all([
        fetchSirca(`${baseURL}/gauges/${stationId}/historical`),
        fetchSirca(`${baseURL}/rain-gauges/${stationId}/historical`)
    ]);
    const details = parseStationDetail(gauge.data, rain.data);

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

    // SIRCA reads from/to as UTC dates.
    const to = dayjs.utc();
    const from = to.subtract(HISTORY_DAYS, 'day');
    const response = await fetchSirca(
        `${typeEntry.url}&period=custom&from=${from.format('YYYY-MM-DD')}&to=${to.format('YYYY-MM-DD')}`
    );
    return parseStationAforoType(response.data);
}
