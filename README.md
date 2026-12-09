# CHD API

API REST con el nivel, el caudal y los umbrales de aviso de los ríos de la cuenca del Duero, a partir de los datos de [SIRCA Duero](https://sirca.chduero.es/), la red de control automática de la Confederación Hidrográfica del Duero (CHD).

**En servicio en <https://chd-api.arandadeduero.dev>**

## Para qué sirve

La CHD publica sus mediciones en la web de SIRCA Duero, que sustituyó al antiguo portal SAIH (saihduero.es). Esa web lee de una API JSON propia, abierta pero sin documentar y que puede cambiar sin aviso.

Esta API pone delante una interfaz pequeña, estable y documentada, pensada para integrar los datos del río en otros servicios (paneles de ciudad inteligente, avisos de crecida, webs municipales) sin depender del formato interno de SIRCA:

- Las estaciones de aforo de la cuenca, con su nivel de aviso actual (`none`, `yellow`, `orange`, `red`).
- Las mediciones de cada estación: nivel, caudal, temperatura ambiente y pluviometría, según la estación.
- Lo mismo para embalses (`EM…`), piezómetros (`PZ…`) y estaciones de calidad del agua (`EC…`): volumen embalsado, nivel piezométrico, pH, oxígeno disuelto...
- Los umbrales de aviso amarillo, naranja y rojo de cada medición que los tenga.
- Los últimos 90 días de cada medición, hora a hora, con la fecha en UTC y en hora de Madrid.
- Un gráfico interactivo de cada medición, con los umbrales dibujados.

La [página de inicio](https://chd-api.arandadeduero.dev/) es un panel del Duero en Aranda: el aforo (`EA013`) y la calidad del agua (`EC211`) de la villa, y aguas arriba el embalse de la Cuerda del Pozo y los aforos del río hasta Vadocondes, cada uno con el color de su nivel de aviso; y los piezómetros de la masa de agua subterránea «Aranda de Duero».

## Documentación de la API

Los endpoints no se describen aquí: están en la propia API, siempre al día.

| | |
| --- | --- |
| [Swagger UI](https://chd-api.arandadeduero.dev/api-docs) | Referencia interactiva: se puede probar cada endpoint desde el navegador |
| [`/openapi.json`](https://chd-api.arandadeduero.dev/openapi.json) | Especificación OpenAPI 3.0, para generar clientes |
| [Estaciones y gráficos](https://chd-api.arandadeduero.dev/graph) | Buscador de estaciones con acceso a sus gráficos |
| [API de SIRCA (no oficial)](https://chd-api.arandadeduero.dev/sirca-docs) | Lo que hemos averiguado de la API de origen de la CHD, que no tiene documentación propia |

No hace falta autenticación ni hay límite de peticiones.

## Dónde está desplegada

En <https://chd-api.arandadeduero.dev>, como contenedor Docker en un servidor propio, detrás de nginx y Cloudflare.

Cada push a `main` pasa los tests y publica la imagen en el GitHub Container Registry: [`ghcr.io/arandadeduero/chd-api`](https://github.com/arandadeduero/chd-api/pkgs/container/chd-api). El servidor se actualiza a mano:

```bash
docker compose pull && docker compose up -d
```

## Ponerla en marcha

Con Docker:

```bash
docker run -d -p 3000:3000 --name chd-api ghcr.io/arandadeduero/chd-api:latest
```

Con Docker Compose, a partir de [`docker-compose.example.yml`](docker-compose.example.yml), que arranca el contenedor sin privilegios y con el disco en solo lectura:

```bash
cp docker-compose.example.yml docker-compose.yml
docker compose up -d
```

En local, con Node.js 26 (mínimo 24):

```bash
npm install
npm run dev    # recarga al guardar
npm start      # como en producción
```

Escucha en `http://localhost:3000`. Variables de entorno:

| Variable | Por defecto | Para qué |
| --- | --- | --- |
| `PORT` | `3000` | Puerto en el que escucha |
| `LOG_LEVEL` | `info` en producción, `debug` en desarrollo | Nivel de los logs ([pino](https://getpino.io/)): JSON en producción, texto legible en desarrollo |

## Cómo funciona

- **Origen de los datos.** Cada petición se resuelve contra `https://sirca.chduero.es/api`. Si SIRCA no responde en 60 segundos, la API devuelve un error.
- **Caché.** Las respuestas se guardan 5 minutos en memoria, así que varias peticiones seguidas hacen una sola llamada a SIRCA.
- **Fechas.** SIRCA da cada medición como timestamp Unix. La API la devuelve en UTC (`@timestamp`) y en hora de Madrid (`d`), con el cambio de hora de verano ya aplicado.
- **Aspecto.** Las páginas usan la paleta corporativa y la tipografía Outfit del [tema de la web municipal](https://github.com/arandadeduero/wp-tema-arandadeduero). La fuente se sirve desde la propia API, sin Google Fonts.

## Desarrollo

```bash
npm test       # tests con cobertura
npm run lint   # ESLint
```

Los tests no llaman a SIRCA: usan respuestas reales guardadas en `tests/fixtures/`. GitHub Actions los ejecuta en Node.js 24, 26 y la última versión.

| Archivo | Qué contiene |
| --- | --- |
| `index.js` | Rutas, validación de parámetros y caché |
| `helpers.js` | Llamadas a SIRCA y conversión de sus respuestas |
| `openapi.js` | Especificación OpenAPI de esta API |
| `sirca-openapi.js` | Especificación no oficial de la API de SIRCA |
| `views/` | Plantillas EJS de las páginas y del gráfico (Chart.js) |
| `public/fonts/` | Tipografía Outfit (licencia SIL OFL 1.1) |

## Licencia

[Licencia Pública de la Unión Europea (EUPL) v1.2](LICENSE), © Ayuntamiento de Aranda de Duero. Es la licencia común de todo el software del Ayuntamiento: ver [arandadeduero/licencia](https://github.com/arandadeduero/licencia).

Los datos son de la Confederación Hidrográfica del Duero.

## Autor

Guillermo Lopez <glopez@arandadeduero.es>
