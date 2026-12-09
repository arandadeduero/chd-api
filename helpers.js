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

// SIRCA's measurement networks, by the prefix of their station ids.
const NETWORKS = {
    EA: { path: 'gauges', tipo: 'Aforo' },
    EM: { path: 'reservoirs', tipo: 'Embalse' },
    PZ: { path: 'piezometers', tipo: 'Piezómetro' },
    EC: { path: 'saica', tipo: 'Calidad del agua' },
};
export const NETWORK_PREFIXES = Object.keys(NETWORKS);

function networkOf(stationId) {
    const prefix = String(stationId).slice(0, 2).toUpperCase();
    // hasOwn: "__proto__" and the like are not networks.
    if (!Object.hasOwn(NETWORKS, prefix)) throw new NotFoundError(`Station "${stationId}" not found`);
    return NETWORKS[prefix];
}

// "Oxígeno disuelto" → "oxigeno-disuelto": the URL name of a measurement.
export function slugify(name) {
    return name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// SIRCA writes "no such level" as null or as this number.
const NO_LEVEL = -777;

// Gauges and reservoirs have three rising levels (warning1..3). Water quality
// has two, on both sides of the normal range (warning2/3 Low and High).
export function parseThresholds(levels) {
    const result = {};
    for (const [key, level] of [
        ['yellow', levels?.warning1],
        ['orange', levels?.warning2 ?? levels?.warning2High],
        ['red', levels?.warning3 ?? levels?.warning3High],
        ['orangeLow', levels?.warning2Low],
        ['redLow', levels?.warning3Low],
    ]) {
        if (level != null && level !== NO_LEVEL) result[key] = level;
    }
    return Object.keys(result).length > 0 ? result : null;
}

// none | yellow | orange | red. A missing level compares false.
export function alertLevel(value, thresholds) {
    if (!thresholds || typeof value !== 'number') return 'none';
    if (value >= thresholds.red || value <= thresholds.redLow) return 'red';
    if (value >= thresholds.orange || value <= thresholds.orangeLow) return 'orange';
    if (value >= thresholds.yellow) return 'yellow';
    return 'none';
}

// Maps a SIRCA station list to the keys the old SAIH stations table produced,
// so API consumers and the views keep working unchanged. Gauges and
// reservoirs carry river and province at the top level; piezometers and
// water quality stations inside geographicData.
export function parseStations(data, tipo = 'Aforo') {
    if (!Array.isArray(data)) {
        parserLog.warn({ tipo }, 'SIRCA station list is not a list — API may have changed');
        return [];
    }

    return data.map(station => ({
        Tipo: tipo,
        // Water quality names already end with the code.
        'Descripción': station.name.endsWith(station.code) ? station.name : `${station.name}, ${station.code}`,
        'Río': station.river ?? station.geographicData?.river,
        // A piezometer has no river: its groundwater body goes here.
        Subcuenca: station.watershed ?? station.geographicData?.waterBody,
        Provincia: station.province ?? station.geographicData?.province,
        stationId: station.id,
        // none | yellow | orange | red
        alertLevel: station.alertLevel,
    }));
}

// Builds the list of measurement types of a station from the "metrics" of its
// two historical endpoints: gauges (nivel, caudal, temperatura ambiente) and
// rain-gauges (pluviometría, temperatura ambiente again). The warning
// thresholds come from the station record (/gauges/:id), keyed by tagName.
// The other networks have a single historical endpoint, named by `source`.
export function parseStationDetail(gauge, rain, station, source = 'gauges') {
    const result = [];
    const thresholds = new Map((station?.realtimeData ?? []).map(item => [item.id, item.thresholds]));

    for (const [endpoint, data] of [[source, gauge], ['rain-gauges', rain]]) {
        for (const metric of data?.metrics ?? []) {
            const type = metric.name.toLowerCase();
            // Temperatura ambiente is listed by both endpoints with the same tag.
            if (result.some(item => item.type === type)) continue;

            result.push({
                type,
                slug: slugify(metric.name),
                units: metric.units,
                url: `${baseURL}/${endpoint}/${encodeURIComponent(data.stationId)}/historical?tagName=${encodeURIComponent(metric.tagName)}`,
                // Metrics without warning levels (e.g. temperatura) come with nulls.
                thresholds: parseThresholds(thresholds.get(metric.tagName))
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

// Readings older than this, counted from the newest one of the station, are
// dead sensors: reservoirs list weather values last updated years ago.
const STALE_MS = 2 * 86400000;

// Current readings of a station record (/gauges/:id and its siblings), each
// with its alert level; the station takes the worst one.
export function parseStationNow(record, tipo) {
    const readings = (record?.realtimeData ?? [])
        .filter(item => item.datetime && typeof item.value === 'number');
    const latest = Math.max(...readings.map(item => Date.parse(item.datetime)));
    const metrics = readings
        .filter(item => latest - Date.parse(item.datetime) < STALE_MS)
        .map(item => ({
            name: item.name,
            slug: slugify(item.name),
            value: item.value,
            units: item.units,
            level: alertLevel(item.value, parseThresholds(item.thresholds)),
        }));

    return {
        stationId: record.id,
        name: record.name,
        tipo,
        updated: metrics.length > 0 ? new Date(latest).toISOString() : null,
        level: ['red', 'orange', 'yellow'].find(level => metrics.some(metric => metric.level === level)) ?? 'none',
        metrics,
    };
}

export async function getStationNow(stationId) {
    const { path, tipo } = networkOf(stationId);
    return parseStationNow(await fetchSirca(`${baseURL}/${path}/${stationId}`), tipo);
}

// Piezometers of one groundwater body, in the shape of parseStationNow().
// Their list already carries the current level, so one request serves all.
// They have no warning thresholds: level is null, not "none".
export function parsePiezometersNow(data, waterBody) {
    if (!Array.isArray(data)) return [];

    return data
        .filter(item => item.geographicData?.waterBody === waterBody && typeof item.level?.value === 'number')
        .map(item => ({
            stationId: item.id,
            name: item.name,
            tipo: NETWORKS.PZ.tipo,
            updated: item.lastUpdate,
            level: null,
            metrics: [{
                name: 'Nivel piezométrico',
                slug: 'nivel-piezometrico',
                value: item.level.value,
                units: item.level.units,
                level: 'none',
            }],
        }));
}

export async function getPiezometersNow(waterBody) {
    return parsePiezometersNow(await fetchSirca(`${baseURL}/piezometers`), waterBody);
}

// Station list of one network, by id prefix (EA, EM, PZ, EC).
export async function getStations(prefix) {
    const { path, tipo } = networkOf(prefix);
    // Let NotFoundError/UpstreamTimeoutError (and any other error) propagate to the caller.
    return parseStations(await fetchSirca(`${baseURL}/${path}`), tipo);
}

export const getAllStationsAforo = () => getStations('EA');

export async function getStationDetail(stationId) {
    const { path } = networkOf(stationId);
    // An unknown station is a 404 on all three; a gauge without rain gauge
    // answers 200 with no metrics. Only gauges share their site with one.
    const [main, rain, station] = await Promise.all([
        fetchSirca(`${baseURL}/${path}/${stationId}/historical`),
        path === 'gauges' ? fetchSirca(`${baseURL}/rain-gauges/${stationId}/historical`) : null,
        fetchSirca(`${baseURL}/${path}/${stationId}`)
    ]);
    const details = parseStationDetail(main, rain, station, path);

    if (details.length === 0) {
        sircaLog.debug({ stationId }, 'SIRCA responded but station has no metrics');
        throw new NotFoundError(`Station "${stationId}" not found`);
    }

    return details;
}

// `details` is the result of getStationDetail(): the caller caches it, so two
// types of one station do not fetch its metric lists twice.
export async function getStationAforoType(details, type) {
    // Find the entry matching the requested type, by slug or by SIRCA name
    const typeEntry = details.find(item => item.slug === type || item.type === type.toLowerCase());

    if (!typeEntry) {
        throw new NotFoundError(`Type "${type}" not found for this station`);
    }

    // SIRCA reads from/to as UTC dates (YYYY-MM-DD).
    const to = new Date();
    const from = new Date(to.getTime() - HISTORY_DAYS * 86400000);
    const day = (date) => date.toISOString().slice(0, 10);
    return parseStationAforoType(
        await fetchSirca(`${typeEntry.url}&period=custom&from=${day(from)}&to=${day(to)}`)
    );
}
