# CHD API

API REST para consultar datos de la Confederación Hidrográfica del Duero (CHD) desde el portal SIRCA Duero.

## Descripción

Esta API proporciona endpoints para acceder a información de las estaciones de aforo del río Duero, obteniendo y procesando datos desde SIRCA Duero (Sistema Integrado de Redes de Control Automáticas) de la Confederación Hidrográfica del Duero, que sustituye al antiguo portal SAIH (saihduero.es).

La API consulta la API JSON que usa la propia web [sirca.chduero.es](https://sirca.chduero.es/) (`https://sirca.chduero.es/api`). Es abierta pero no está documentada, así que puede cambiar sin previo aviso. De ella se obtiene:

- Listado de estaciones de aforo
- Detalles de cada estación
- Datos históricos de mediciones (nivel, caudal, temperatura ambiente, pluviometría)
- Visualización gráfica de los datos con Chart.js

Cada medición incluye la fecha en la zona horaria Europe/Madrid y en UTC.

## Características

- API REST sin autenticación
- Sin límite de peticiones (rate limiting)
- Caché en memoria con TTL de 5 minutos
- Validación de parámetros de entrada
- Fechas en UTC y en Europe/Madrid
- Datos obtenidos de la API JSON de SIRCA Duero
- Visualización gráfica interactiva con Chart.js
- Página principal (`/`) con listado de APIs y dashboards disponibles
- Documentación interactiva de la API con Swagger UI (`/api-docs`)
- Cobertura de tests superior al 85%
- Tests automáticos con GitHub Actions (CI)

## Tecnologías

- **Node.js** 26 (LTS; mínimo 24) - `fetch` e `Intl` nativos para las peticiones y las zonas horarias
- **Express** 5.x - Framework web
- **EJS** 7.x - Motor de plantillas
- **Chart.js** 4.x - Visualización de gráficos con escala de tiempo
- **Swagger UI** 5.x - Documentación interactiva de la API (OpenAPI 3.0)
- **Pino** 10.x - Logging estructurado (`pino-http` para las peticiones)
- **Ava** 8.x - Framework de testing
- **c8** 12.x - Cobertura de código

## Instalación

```bash
npm install
```

## Uso

### Modo producción

```bash
npm start
```

El servidor se ejecuta en `http://localhost:3000` por defecto. Se puede cambiar el puerto mediante la variable de entorno `PORT`.

### Modo desarrollo (con hot reload)

```bash
npm run dev
```

### Logging

Los logs usan [pino](https://getpino.io/), con niveles `debug`, `info`, `warn` y `error`:

- Cada petición a la API genera una línea (`method`, `url`, `status`, tiempo de respuesta).
- Cada petición a SIRCA genera una línea con la URL solicitada y, si responde, el status y el tiempo empleado; si falla (timeout, error de red, 404) se registra con el nivel adecuado.
- En desarrollo (`NODE_ENV` distinto de `production`) el formato es texto coloreado y legible (vía `pino-pretty`); en producción es JSON estructurado, listo para agregadores de logs.
- El nivel por defecto es `debug` en desarrollo e `info` en producción. Se puede forzar con la variable de entorno `LOG_LEVEL` (por ejemplo `LOG_LEVEL=debug` para ver el detalle de cada petición a SIRCA sin cambiar código ni redeploy).

### Docker

La imagen se publica automáticamente en el GitHub Container Registry (GHCR):

```bash
docker pull ghcr.io/arandadeduero/chd-api:latest
docker run -d -p 3000:3000 --name chd-api ghcr.io/arandadeduero/chd-api:latest
```

El servidor estará disponible en `http://localhost:3000`. El puerto interno del contenedor se puede cambiar mediante la variable de entorno `PORT`.

También se puede construir la imagen localmente:

```bash
docker build -t chd-api .
docker run -d -p 3000:3000 --name chd-api chd-api
```

#### Docker Compose

Copia [`docker-compose.example.yml`](docker-compose.example.yml) a `docker-compose.yml` y levanta el servicio:

```bash
cp docker-compose.example.yml docker-compose.yml
docker compose up -d
```

Usa la imagen publicada en GHCR, reinicia automáticamente el contenedor y comprueba `/health` mediante `healthcheck`. El puerto expuesto en el host se puede cambiar con la variable de entorno `PORT` (por defecto `3000`).

### Tests

```bash
npm test
```

Los tests incluyen cobertura de código y fixtures para validar el parsing de HTML.

### Integración Continua (CI)

El proyecto utiliza GitHub Actions para ejecutar tests automáticamente:

- En cada push a las ramas `main`, `master` o `develop`
- En cada Pull Request hacia estas ramas
- Tests en múltiples versiones de Node.js (24.x, 26.x y latest) y lint con ESLint
- Generación de reportes de cobertura

El workflow de CI se encuentra en `.github/workflows/ci.yml`.

### Publicación de la imagen Docker

En cada push a `main` (y en cada tag `v*.*.*`), el workflow `.github/workflows/docker-publish.yml` construye la imagen y la publica en el GitHub Container Registry como [`ghcr.io/arandadeduero/chd-api`](https://github.com/arandadeduero/chd-api/pkgs/container/chd-api).

## Página principal y documentación

### GET /

Página de inicio con el listado de APIs y dashboards disponibles (enlaces directos a cada endpoint y a Swagger UI).

### GET /api-docs

Documentación interactiva de la API generada con [Swagger UI](https://github.com/swagger-api/swagger-ui) a partir de la especificación OpenAPI 3.0 (`openapi.js`). Permite explorar cada endpoint, ver los esquemas de petición/respuesta y ejecutar peticiones reales ("Try it out") directamente desde el navegador.

### GET /sirca-docs

Documentación **no oficial** (Swagger UI) de la API JSON de SIRCA Duero de la que se obtienen los datos (`https://sirca.chduero.es/api`): aforos, pluviómetros, embalses, piezómetros, calidad del agua y avisos. La CHD no la documenta; está reconstruida a partir de las peticiones de su web y puede cambiar sin previo aviso. La especificación está en `sirca-openapi.js` y en `GET /sirca-openapi.json`.

### GET /openapi.json

Especificación OpenAPI 3.0 en formato JSON, útil para generar clientes o importarla en herramientas como Postman/Insomnia.

## Endpoints

### GET /health

Devuelve el estado del servidor y el tiempo de actividad.

**Respuesta:**

```json
{
  "status": "ok",
  "uptime": 123.456
}
```

---

### GET /station/aforo/all

Devuelve todas las estaciones de tipo "Aforo" disponibles. `alertLevel` es el nivel de aviso actual según SIRCA: `none`, `yellow`, `orange` o `red`.

**Respuesta:**

```json
[
  {
    "Tipo": "Aforo",
    "Descripción": "Aranda de Duero, 2013",
    "Río": "Duero",
    "Subcuenca": "Duero",
    "Provincia": "Burgos",
    "stationId": "EA013",
    "alertLevel": "none"
  }
]
```

---

### GET /station/aforo/:id

Devuelve los tipos de medición disponibles para una estación específica. `url` apunta a la serie histórica en la API de SIRCA Duero. `thresholds` son los umbrales de aviso amarillo, naranja y rojo en la unidad de la medición (`null` si no tiene, p. ej. temperatura).

**Parámetros:**

- `id` - Identificador de la estación (ej: `EA013`). Debe contener solo caracteres alfanuméricos, guiones o guiones bajos (máximo 20 caracteres).

**Respuesta:**

```json
[
  {
    "type": "nivel",
    "url": "https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EANI01",
    "thresholds": { "yellow": 3.7, "orange": 4.4, "red": 5.35 }
  },
  {
    "type": "caudal",
    "url": "https://sirca.chduero.es/api/gauges/EA013/historical?tagName=EA013_EAQU01",
    "thresholds": { "yellow": 129.58, "orange": 167.04, "red": 219.75 }
  }
]
```

---

### GET /station/aforo/:id/:type

Devuelve los datos históricos de una medición específica para una estación: últimos 90 días con resolución horaria.

**Parámetros:**

- `id` - Identificador de la estación (ej: `EA013`)
- `type` - Tipo de medición. Valores permitidos: `nivel`, `caudal`, `temperatura`, `pluviometria` (no todas las estaciones tienen todos)

**Respuesta:**

```json
[
  {
    "d": "07/12/2026 01:00",
    "v": 1.223,
    "@timestamp": "2026-12-07T00:00:00.000Z"
  },
  {
    "d": "07/12/2026 02:00",
    "v": 1.219,
    "@timestamp": "2026-12-07T01:00:00.000Z"
  }
]
```

**Campos:**

- `d` - Fecha y hora en Europe/Madrid (`DD/MM/YYYY HH:mm`)
- `v` - Valor de la medición
- `@timestamp` - Fecha y hora en formato ISO 8601 UTC

---

### GET /station/aforo/:id/:type/graph

Devuelve una visualización gráfica de los datos históricos usando Chart.js con escala de tiempo.

**Parámetros:**

- `id` - Identificador de la estación (ej: `EA013`)
- `type` - Tipo de medición: `nivel`, `caudal`, `temperatura` o `pluviometria`

**Respuesta:**

Página HTML interactiva con:

- Gráfico de líneas con escala de tiempo real
- Estadísticas: total de mediciones, mínimo, máximo, promedio y percentil 5%
- Línea de referencia visual del percentil 5% en el gráfico
- Diseño responsive con gradientes y animaciones
- Tooltips interactivos con información detallada
- Zoom y pan interactivo (rueda del ratón, botones o arrastrar)
- Enlaces para ver los datos en JSON y volver a la estación

**Ejemplo:**

```
http://localhost:3000/station/aforo/EA013/nivel/graph
```

## Caché

La API utiliza una caché en memoria con un TTL de **5 minutos**. Las respuestas de los tres endpoints de datos se cachean para reducir la carga sobre SIRCA Duero. La caché se comparte entre los endpoints `/station/aforo/:id/:type` y su variante `/graph`.

## Estructura del proyecto

```
chd-api/
├── .github/
│   └── workflows/
│       └── ci.yml               # Tests automáticos en CI
├── views/
│   └── graph.ejs                # Plantilla EJS para visualización
├── index.js                     # Servidor Express y rutas
├── sirca-openapi.js             # OpenAPI no oficial de la API de SIRCA
├── helpers.js                   # Peticiones a SIRCA y conversión de sus respuestas
├── tests/
│   ├── helpers.test.js          # Suite de tests
│   └── fixtures/                # Respuestas JSON reales de SIRCA (recortadas)
│       ├── gauges.json
│       ├── gauge-EA013.json
│       ├── gauge-EA000.json
│       ├── gauge-EA013-historical-nivel.json
│       ├── gauge-EA000-historical-temperatura.json
│       ├── rain-gauge-EA000-historical-pluviometria.json
│       └── rain-gauge-EA013-historical-empty.json
├── package.json
└── README.md
```

## Funciones principales (helpers.js)

### `parseStations(data)`

Convierte el listado de `GET /api/gauges` de SIRCA al formato de estaciones de esta API.

### `parseStationDetail(gauge, rain)`

Obtiene los tipos de medición de una estación a partir de las `metrics` de `GET /api/gauges/:id/historical` (nivel, caudal, temperatura ambiente) y `GET /api/rain-gauges/:id/historical` (pluviometría).

### `parseStationAforoType(data)`

Convierte los puntos de una serie histórica (`timeStamp` Unix + `value`) a `d` / `v` / `@timestamp`.

### `getAllStationsAforo()`

Obtiene todas las estaciones de aforo (wrapper async).

### `getStationDetail(stationId)`

Obtiene los detalles de una estación específica (wrapper async).

### `getStationAforoType(details, type)`

Obtiene los datos históricos de un tipo de medición a partir del resultado de `getStationDetail()` (wrapper async).

## Conversión de zona horaria

SIRCA devuelve cada medición como timestamp Unix (UTC). La API lo expone en **UTC** en el campo `@timestamp` y en **Europe/Madrid** (CET/CEST) en el campo `d`:

```
UTC: 2026-12-07T00:00:00.000Z
↓
Europe/Madrid: 07/12/2026 01:00 (CET, UTC+1)
```

## Licencia

[Licencia Pública de la Unión Europea (EUPL) v1.2](LICENSE), © Ayuntamiento de Aranda de Duero. Es la licencia común de todo el software del Ayuntamiento: ver [arandadeduero/licencia](https://github.com/arandadeduero/licencia).

## Autor

Guillermo Lopez <glopez@arandadeduero.es>
