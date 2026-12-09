// Plain-language explanations shown next to the data: what each measurement
// network is (by station id prefix) and what each measurement means (by slug).
export const NETWORK_ABOUT = {
    EA: {
        name: 'Aforo',
        about: 'Punto del río donde se mide la altura del agua (nivel) y cuánta agua pasa cada segundo (caudal). Sirve para vigilar las crecidas: cada estación tiene sus umbrales de aviso amarillo, naranja y rojo. Algunas miden también la lluvia y la temperatura.',
    },
    EM: {
        name: 'Embalse',
        about: 'Agua retenida por una presa. Se mide cuánta guarda (volumen y porcentaje de su capacidad), hasta qué altura llega y cuánta suelta al río (caudal vertido). Lo que suelta un embalse llega después a los pueblos de aguas abajo.',
    },
    PZ: {
        name: 'Piezómetro',
        about: 'Sondeo estrecho, como un pozo, que mide a qué profundidad está el agua subterránea de un acuífero. Si el número baja, el agua está más cerca de la superficie y el acuífero se recarga; si sube, se está vaciando. Cambia despacio: una lectura al día.',
    },
    EC: {
        name: 'Calidad del agua',
        about: 'Estación automática que analiza el agua del río de forma continua (red SAICA) para detectar contaminación y vertidos: acidez, oxígeno, sales, turbidez... Cada medida tiene un rango normal; fuera de él salta un aviso.',
    },
};

export const METRIC_ABOUT = {
    'nivel': 'Altura del agua. En un aforo, sobre la referencia de la estación; en un embalse, cota sobre el nivel del mar.',
    'caudal': 'Cantidad de agua que pasa por ese punto del río cada segundo.',
    'temperatura-ambiente': 'Temperatura del aire en la estación.',
    'pluviometria': 'Lluvia recogida. 1 mm es un litro por metro cuadrado.',
    'caudal-vertido': 'Agua que el embalse suelta al río cada segundo.',
    'nivel-relativo': 'Altura del agua del embalse sobre la cota de referencia de la presa.',
    'porcentaje-de-volumen-embalsado': 'Cuánto de lleno está el embalse respecto a su capacidad máxima.',
    'volumen-embalsado': 'Agua almacenada. 1 hm³ son mil millones de litros.',
    'nivel-piezometrico': 'Profundidad a la que está el agua subterránea, medida desde el terreno. Menos metros es más agua en el acuífero.',
    'conductividad': 'Facilidad con que el agua conduce la electricidad: sube con las sales disueltas. Un salto brusco suele indicar un vertido.',
    'amonio': 'Compuesto de nitrógeno. Su presencia delata aguas residuales o purines.',
    'oxigeno-disuelto': 'Oxígeno disponible para los peces y el resto de la vida del río. Si baja mucho, hay contaminación orgánica.',
    'ph': 'Acidez del agua. 7 es neutro; por debajo es ácida y por encima, básica.',
    'sac': 'Coeficiente de absorción espectral: cuánta luz ultravioleta absorbe el agua. Estima la materia orgánica disuelta.',
    'temperatura-del-agua': 'Temperatura del agua del río. Cuanto más caliente, menos oxígeno retiene.',
    'turbidez': 'Lo turbia que baja el agua por las partículas en suspensión. Sube con las crecidas y con los vertidos.',
};
