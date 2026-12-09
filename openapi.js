const stationIdParam = {
    name: 'id',
    in: 'path',
    required: true,
    description: 'Identificador de la estación (solo alfanumérico, guiones o guiones bajos, máx. 20 caracteres). Su prefijo indica la red: `EA` aforo, `EM` embalse, `PZ` piezómetro, `EC` calidad del agua. Pese al nombre de la ruta, valen las cuatro.',
    schema: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,20}$' },
    example: 'EA013',
};

const typeParam = {
    name: 'type',
    in: 'path',
    required: true,
    description: 'Tipo de medición: el `slug` que devuelve `/station/aforo/{id}`, distinto según la estación (`nivel`, `caudal`, `pluviometria`, `volumen-embalsado`, `ph`, `oxigeno-disuelto`...). `temperatura` equivale a `temperatura-ambiente`.',
    schema: { type: 'string', pattern: '^[a-z0-9-]{1,60}$' },
    example: 'nivel',
};

const errorResponse = (description) => ({
    description,
    content: {
        'application/json': {
            schema: {
                type: 'object',
                properties: { error: { type: 'string' } },
            },
        },
    },
});

export const openapiSpec = {
    openapi: '3.0.3',
    info: {
        title: 'CHD API',
        version: '1.0.0',
        description:
            'API REST para consultar datos de la Confederación Hidrográfica del Duero (CHD) desde el portal SIRCA Duero.',
        contact: { name: 'Guillermo López', url: 'https://github.com/arandadeduero/chd-api' },
        license: { name: 'EUPL-1.2', url: 'https://eupl.eu/1.2/es/' },
    },
    externalDocs: {
        description: 'Repositorio en GitHub',
        url: 'https://github.com/arandadeduero/chd-api',
    },
    tags: [
        { name: 'Sistema', description: 'Estado del servicio' },
        { name: 'Estaciones', description: 'Datos de estaciones de aforo (JSON)' },
    ],
    paths: {
        '/health': {
            get: {
                tags: ['Sistema'],
                summary: 'Estado del servidor',
                responses: {
                    200: {
                        description: 'El servidor está operativo.',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        status: { type: 'string', example: 'ok' },
                                        uptime: { type: 'number', example: 123.456 },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        },
        '/station/aforo/all': {
            get: {
                tags: ['Estaciones'],
                summary: 'Listar todas las estaciones de aforo',
                responses: {
                    200: {
                        description: 'Listado de estaciones de tipo "Aforo".',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: {
                                            Tipo: { type: 'string', example: 'Aforo' },
                                            'Descripción': { type: 'string', example: 'Aranda de Duero, 2013' },
                                            'Río': { type: 'string', example: 'Duero' },
                                            Subcuenca: { type: 'string', example: 'Duero' },
                                            Provincia: { type: 'string', example: 'Burgos' },
                                            stationId: { type: 'string', example: 'EA013' },
                                            alertLevel: {
                                                type: 'string',
                                                enum: ['none', 'yellow', 'orange', 'red'],
                                                description: 'Nivel de aviso hidrológico actual de la estación, según SIRCA.',
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    500: errorResponse('SIRCA no respondió a tiempo.'),
                },
            },
        },
        '/station/aforo/{id}': {
            get: {
                tags: ['Estaciones'],
                summary: 'Tipos de medición disponibles para una estación',
                parameters: [stationIdParam],
                responses: {
                    200: {
                        description: 'Tipos de medición disponibles para la estación.',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: {
                                            type: { type: 'string', example: 'nivel', description: 'Nombre de la medición en SIRCA, en minúsculas.' },
                                            slug: { type: 'string', example: 'nivel', description: 'Nombre para la URL: el `type` de las demás rutas.' },
                                            units: { type: 'string', example: 'm' },
                                            url: {
                                                type: 'string',
                                                format: 'uri',
                                                description: 'Serie histórica en la API de SIRCA Duero.',
                                                example: 'https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EANI01',
                                            },
                                            thresholds: {
                                                type: 'object',
                                                nullable: true,
                                                description: 'Umbrales de aviso, en la unidad de la medición; solo aparecen los que existen. Aforos y embalses: amarillo, naranja y rojo. Calidad del agua: naranja y rojo por arriba y por abajo (`orangeLow`, `redLow`). `null` si no tiene (p. ej. temperatura).',
                                                properties: {
                                                    yellow: { type: 'number', example: 3.7 },
                                                    orange: { type: 'number', example: 4.4 },
                                                    red: { type: 'number', example: 5.35 },
                                                    orangeLow: { type: 'number', example: 5 },
                                                    redLow: { type: 'number', example: 4.5 },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    400: errorResponse('Identificador de estación inválido.'),
                    404: errorResponse('La estación no existe.'),
                    500: errorResponse('SIRCA no respondió a tiempo.'),
                },
            },
        },
        '/station/aforo/{id}/now': {
            get: {
                tags: ['Estaciones'],
                summary: 'Lecturas actuales de una estación, con su nivel de aviso',
                description: 'Último valor de cada medición y el nivel de aviso que le corresponde según sus umbrales. Pensado para alertas: `level` de la estación es el peor de sus mediciones. Se omiten los sensores sin lectura reciente.',
                parameters: [stationIdParam],
                responses: {
                    200: {
                        description: 'Lecturas actuales.',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'object',
                                    properties: {
                                        stationId: { type: 'string', example: 'EC211' },
                                        name: { type: 'string', example: 'Aranda de Duero, 211' },
                                        tipo: { type: 'string', example: 'Calidad del agua' },
                                        updated: { type: 'string', format: 'date-time', nullable: true },
                                        level: { type: 'string', enum: ['none', 'yellow', 'orange', 'red'] },
                                        metrics: {
                                            type: 'array',
                                            items: {
                                                type: 'object',
                                                properties: {
                                                    name: { type: 'string', example: 'Oxígeno disuelto' },
                                                    slug: { type: 'string', example: 'oxigeno-disuelto' },
                                                    value: { type: 'number', example: 9.5 },
                                                    units: { type: 'string', example: 'ppm' },
                                                    level: { type: 'string', enum: ['none', 'yellow', 'orange', 'red'] },
                                                },
                                            },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    400: errorResponse('Identificador de estación inválido.'),
                    404: errorResponse('La estación no existe.'),
                    500: errorResponse('SIRCA no respondió a tiempo.'),
                },
            },
        },
        '/station/aforo/{id}/{type}': {
            get: {
                tags: ['Estaciones'],
                summary: 'Histórico de mediciones de un tipo para una estación',
                description: 'Últimos 90 días con resolución horaria.',
                parameters: [stationIdParam, typeParam],
                responses: {
                    200: {
                        description: 'Serie histórica de mediciones.',
                        content: {
                            'application/json': {
                                schema: {
                                    type: 'array',
                                    items: {
                                        type: 'object',
                                        properties: {
                                            d: { type: 'string', example: '07/12/2026 01:00', description: 'Fecha/hora en Europe/Madrid' },
                                            v: { type: 'number', example: 1.223, description: 'Valor de la medición' },
                                            '@timestamp': { type: 'string', format: 'date-time', description: 'Fecha/hora en UTC (ISO 8601)' },
                                        },
                                    },
                                },
                            },
                        },
                    },
                    400: errorResponse('Identificador de estación o tipo inválido.'),
                    404: errorResponse('La estación o el tipo de medición no existe.'),
                    500: errorResponse('SIRCA no respondió a tiempo.'),
                },
            },
        },
        '/station/aforo/{id}/{type}/graph': {
            get: {
                tags: ['Estaciones'],
                summary: 'Gráfico interactivo del histórico de una medición',
                description: 'Devuelve una página HTML con un gráfico Chart.js interactivo (no JSON).',
                parameters: [stationIdParam, typeParam],
                responses: {
                    200: { description: 'Página HTML con el gráfico.', content: { 'text/html': { schema: { type: 'string' } } } },
                    400: errorResponse('Identificador de estación o tipo inválido.'),
                    404: errorResponse('La estación o el tipo de medición no existe.'),
                    500: errorResponse('SIRCA no respondió a tiempo.'),
                },
            },
        },
    },
};
