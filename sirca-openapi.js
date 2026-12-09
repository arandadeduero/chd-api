// Especificación NO OFICIAL de la API JSON de SIRCA Duero (sirca.chduero.es/api).
// La CHD no la documenta: está reconstruida observando las peticiones que hace
// su propia web (diciembre de 2026). Los esquemas recogen solo los campos
// comprobados; puede cambiar sin previo aviso.

const idParam = (example, description) => ({
    name: 'id',
    in: 'path',
    required: true,
    description,
    schema: { type: 'string' },
    example,
});

const json = (schema) => ({ 'application/json': { schema } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const notFound = { description: 'El punto de control no existe.', content: json(ref('Error')) };

const list = (tag, summary, schemaName) => ({
    get: {
        tags: [tag],
        summary,
        responses: { 200: { description: 'Listado con el último valor de cada punto.', content: json({ type: 'array', items: ref(schemaName) }) } },
    },
});

const detail = (tag, summary, example) => ({
    get: {
        tags: [tag],
        summary,
        parameters: [idParam(example, 'Identificador del punto de control (no distingue mayúsculas).')],
        responses: { 200: { description: 'Ficha del punto de control.', content: json(ref('Station')) }, 404: notFound },
    },
});

const historical = (tag, example, metrics) => ({
    get: {
        tags: [tag],
        summary: 'Serie histórica horaria',
        description:
            `Métricas habituales: ${metrics}. La lista real de cada punto viene en \`metrics\`. ` +
            'Sin `tagName` devuelve solo la primera métrica.',
        parameters: [
            idParam(example, 'Identificador del punto de control.'),
            {
                name: 'period',
                in: 'query',
                description: 'Periodo. Con `custom` hay que enviar `from` y `to`.',
                schema: { type: 'string', enum: ['7days', '1month', 'custom'], default: '7days' },
            },
            {
                name: 'from',
                in: 'query',
                description: 'Inicio del periodo `custom` (fecha UTC). Máximo 730 días hasta `to`.',
                schema: { type: 'string', format: 'date' },
                example: '2026-12-01',
            },
            {
                name: 'to',
                in: 'query',
                description: 'Fin del periodo `custom` (fecha UTC). Una fecha futura se recorta a ahora.',
                schema: { type: 'string', format: 'date' },
                example: '2026-12-09',
            },
            {
                name: 'tagName',
                in: 'query',
                description: 'Una o varias métricas separadas por comas, tal como aparecen en `metrics[].tagName`.',
                schema: { type: 'string' },
                example: `${example}_EANI01`,
            },
        ],
        responses: {
            200: { description: 'Serie histórica.', content: json(ref('Historical')) },
            400: { description: 'Parámetros de periodo inválidos.', content: json(ref('Error')) },
            404: notFound,
        },
    },
});

const measure = (example, units) => ({
    type: 'object',
    properties: { value: { type: 'number', nullable: true, example }, units: { type: 'string', example: units } },
});

export const sircaOpenapiSpec = {
    openapi: '3.0.3',
    info: {
        title: 'SIRCA Duero (no oficial)',
        version: '2026-12',
        description:
            'Documentación **no oficial** de la API JSON que usa la web [sirca.chduero.es](https://sirca.chduero.es/) ' +
            'de la Confederación Hidrográfica del Duero. No requiere autenticación y admite CORS, pero la CHD no la ' +
            'documenta ni garantiza: puede cambiar sin previo aviso. Los datos en tiempo real son provisionales.\n\n' +
            'La alternativa oficial, solo con el último valor de cada estación, es el portal de datos abiertos ' +
            '[datos.chduero.es](https://datos.chduero.es/dataset/).',
    },
    servers: [{ url: 'https://sirca.chduero.es/api' }],
    tags: [
        { name: 'Aforos', description: 'Estaciones de aforo en ríos (`EAxxx`): nivel, caudal y temperatura' },
        { name: 'Pluviómetros', description: 'Pluviometría y temperatura. Comparten identificador con el aforo del mismo emplazamiento' },
        { name: 'Embalses', description: 'Embalses (`EMxxx`)' },
        { name: 'Piezómetros', description: 'Niveles de aguas subterráneas (`PZxxx`)' },
        { name: 'Calidad del agua', description: 'Estaciones SAICA (`ECxxx`)' },
        { name: 'General', description: 'Avisos y fichas combinadas' },
    ],
    paths: {
        '/gauges': list('Aforos', 'Listar estaciones de aforo', 'GaugeSummary'),
        '/gauges/{id}': detail('Aforos', 'Ficha de una estación de aforo, con umbrales de aviso', 'EA013'),
        '/gauges/{id}/historical': historical('Aforos', 'EA013', 'Nivel (`EANI01`), Caudal (`EAQU01`), Temperatura ambiente (`EATE01`)'),

        '/rain-gauges/{id}': detail('Pluviómetros', 'Ficha de un pluviómetro', 'EA000'),
        '/rain-gauges/{id}/historical': historical('Pluviómetros', 'EA000', 'Pluviometría (`ECPL01`), Temperatura ambiente (`EATE01`)'),

        '/reservoirs': list('Embalses', 'Listar embalses', 'ReservoirSummary'),
        '/reservoirs/{id}': detail('Embalses', 'Ficha de un embalse', 'EM001'),
        '/reservoirs/{id}/historical': historical(
            'Embalses',
            'EM001',
            'Nivel (`EANI01`), Nivel relativo (`EANI02`), Volumen embalsado (`EAVO01`), Porcentaje de volumen (`EAPV01`), Caudal vertido (`EAQD00_X`)'
        ),
        '/reservoir-status': {
            get: {
                tags: ['Embalses'],
                summary: 'Parte de estado de los embalses por sistema y provincia',
                responses: { 200: { description: 'Parte con volumen actual, del año anterior y media de 10 años.', content: json({ type: 'object' }) } },
            },
        },

        '/piezometers': list('Piezómetros', 'Listar piezómetros', 'PiezometerSummary'),
        '/piezometers/{id}': detail('Piezómetros', 'Ficha de un piezómetro', 'PZ001'),
        '/piezometers/{id}/historical': historical('Piezómetros', 'PZ001', 'Nivel piezométrico (`EANI01`)'),

        '/saica': list('Calidad del agua', 'Listar estaciones de calidad del agua', 'SaicaSummary'),
        '/saica/{id}': detail('Calidad del agua', 'Ficha de una estación de calidad', 'EC201'),
        '/saica/{id}/historical': historical(
            'Calidad del agua',
            'EC201',
            'Conductividad (`EACE01`), Amonio (`EANH01`), Oxígeno disuelto (`EAOD01`), pH (`EAPH01`), Temperatura del agua (`EATA01`), Turbidez (`EATU01`)'
        ),

        '/warnings': {
            get: {
                tags: ['General'],
                summary: 'Avisos hidrológicos activos',
                responses: { 200: { description: 'Lista de avisos; vacía si no hay ninguno.', content: json({ type: 'array', items: { type: 'object' } }) } },
            },
        },
        '/control-points/{type}/{id}': {
            get: {
                tags: ['General'],
                summary: 'Ficha combinada de un punto de control',
                description: 'La que usa la página `/fichas/{id}`: datos del punto, tiempo real, estadísticas y nivel de aviso.',
                parameters: [
                    {
                        name: 'type',
                        in: 'path',
                        required: true,
                        schema: { type: 'string', enum: ['gauge', 'reservoir', 'pluviometer', 'piezometer', 'saica'] },
                        example: 'gauge',
                    },
                    idParam('EA013', 'Identificador del punto de control.'),
                ],
                responses: {
                    200: {
                        description: 'Ficha del punto de control.',
                        content: json({
                            type: 'object',
                            properties: {
                                alertLevel: { type: 'string', example: 'none' },
                                data: { type: 'object', description: 'controlPoint, realTimeData, statistics, historical…' },
                            },
                        }),
                    },
                    400: { description: 'Tipo no válido.', content: json({ type: 'object', properties: { error: { type: 'string' } } }) },
                    404: notFound,
                },
            },
        },
    },
    components: {
        schemas: {
            Error: {
                type: 'object',
                properties: {
                    message: { type: 'string', example: 'Gauge with id ZZ999 not found' },
                    error: { type: 'string', example: 'Not Found' },
                    statusCode: { type: 'integer', example: 404 },
                },
            },
            GaugeSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'EA013' },
                    code: { type: 'string', example: '2013' },
                    name: { type: 'string', example: 'Aranda de Duero' },
                    province: { type: 'string', example: 'Burgos' },
                    river: { type: 'string', example: 'Duero' },
                    watershed: { type: 'string', example: 'Duero' },
                    level: measure(1.27, 'm'),
                    flow: measure(14.13, 'm³/s'),
                    alertLevel: { type: 'string', example: 'none' },
                    lastUpdate: { type: 'string', format: 'date-time', nullable: true },
                    mapLat: { type: 'number', example: 41.654017 },
                    mapLng: { type: 'number', example: -3.680586 },
                },
            },
            ReservoirSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'EM001' },
                    code: { type: 'string', example: 'E2001' },
                    name: { type: 'string', example: 'Cuerda del Pozo' },
                    province: { type: 'string', example: 'Soria' },
                    river: { type: 'string', example: 'Duero' },
                    reservoirType: { type: 'integer', example: 1 },
                    capacity: measure(248, 'hm³'),
                    volume: measure(153.16, 'hm³'),
                    volumePercent: measure(61.56, '%'),
                    outflow: measure(0.99, 'm³/s'),
                    lastUpdate: { type: 'string', format: 'date-time' },
                },
            },
            PiezometerSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'PZ001' },
                    code: { type: 'string', example: 'PZ.02.01.004' },
                    codeMirame: { type: 'string', example: '2900861' },
                    name: { type: 'string', example: 'Crémenes' },
                    type: { type: 'string', example: 'Ecolog 1000' },
                    level: measure(7.7, 'm'),
                    lastUpdate: { type: 'string', format: 'date-time' },
                    geographicData: { type: 'object' },
                },
            },
            SaicaSummary: {
                type: 'object',
                properties: {
                    id: { type: 'string', example: 'EC201' },
                    code: { type: 'string', example: '201' },
                    name: { type: 'string', example: 'Villamuriel de Cerrato, 201' },
                    geographicData: { type: 'object' },
                },
            },
            Station: {
                type: 'object',
                description: 'Campos comunes de las fichas; cada tipo de punto añade los suyos.',
                properties: {
                    id: { type: 'string', example: 'EA013' },
                    code: { type: 'string', example: '2013' },
                    name: { type: 'string', example: 'Aranda de Duero, 2013' },
                    geographicData: {
                        type: 'object',
                        description: 'Río, localidad, provincia y coordenadas UTM (`x`, `y`, `utmZone`, `altitude`).',
                    },
                    realtimeData: {
                        type: 'array',
                        items: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', example: 'EA013_EANI01', description: 'Sirve como `tagName` del histórico.' },
                                name: { type: 'string', example: 'Nivel' },
                                value: { type: 'number', nullable: true, example: 1.27 },
                                units: { type: 'string', example: 'm' },
                                datetime: { type: 'string', format: 'date-time' },
                                thresholds: {
                                    type: 'object',
                                    nullable: true,
                                    description: 'Umbrales de aviso amarillo, naranja y rojo.',
                                    properties: {
                                        warning1: { type: 'number', example: 3.7 },
                                        warning2: { type: 'number', example: 4.4 },
                                        warning3: { type: 'number', example: 5.35 },
                                    },
                                },
                            },
                        },
                    },
                    statisticalData: {
                        type: 'array',
                        description: 'Por métrica: `avgPrevDay`, `minMonth`, `maxMonth`, `minYear`, `maxYear`, `avgPrevYear`, `avgCurrMonth`.',
                        items: { type: 'object' },
                    },
                },
            },
            Historical: {
                type: 'object',
                properties: {
                    stationId: { type: 'string', example: 'EA013' },
                    stationCode: { type: 'string', example: '2013' },
                    periodRequested: { type: 'string', example: '7days' },
                    periodApplied: { type: 'string', example: '7days' },
                    range: {
                        type: 'object',
                        description: 'Segundos Unix (UTC).',
                        properties: {
                            requestedFrom: { type: 'integer', nullable: true },
                            requestedTo: { type: 'integer', nullable: true },
                            effectiveFrom: { type: 'integer', example: 1796256000 },
                            effectiveTo: { type: 'integer', example: 1796785458 },
                            anchoredAt: { type: 'string', example: 'today' },
                        },
                    },
                    metrics: {
                        type: 'array',
                        description: 'Todas las métricas del punto, se pidan o no.',
                        items: {
                            type: 'object',
                            properties: {
                                tagName: { type: 'string', example: 'EA013_EANI01' },
                                name: { type: 'string', example: 'Nivel' },
                                units: { type: 'string', example: 'm' },
                            },
                        },
                    },
                    selectedTagName: { type: 'array', nullable: true, items: { type: 'string' }, example: ['EA013_EANI01'] },
                    unitsByTag: { type: 'object', additionalProperties: { type: 'string' }, example: { EA013_EANI01: 'm' } },
                    points: {
                        type: 'array',
                        description: 'Una serie por métrica pedida.',
                        items: {
                            type: 'object',
                            properties: {
                                tagName: { type: 'string', example: 'EA013_EANI01' },
                                name: { type: 'string', example: 'Nivel' },
                                units: { type: 'string', example: 'm' },
                                points: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: {
                                            timeStamp: { type: 'integer', example: 1796256000, description: 'Segundos Unix (UTC).' },
                                            value: { type: 'number', example: 1.219 },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    meta: {
                        type: 'object',
                        properties: {
                            maxCustomRangeDays: { type: 'integer', example: 730 },
                            cappedToToday: { type: 'boolean' },
                            granularity: { type: 'string', example: 'hour' },
                        },
                    },
                },
            },
        },
    },
};
