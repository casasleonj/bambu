# #896: piloto A/B aislado de build standalone

No es un cambio al CI obligatorio. Solo se dispara al actualizar la rama experimental `ci/896-piloto-build-compartido`, derivada del SHA `b180fb5f63375709e2ddeadb8216de208775aa3f` de `dev`. Sin Vercel, migraciones productivas, cambios de protecciones ni credenciales reales. No se fusiona esta rama para activar un flujo de trabajo.

- **A, control:** compilar por separado para cada suite de muestra.
- **B, compartido:** compilar una vez en el perfil legacy; empacar standalone, estáticos y `public/`; verificar identidad de SHA, lockfile, Node, imagen, arquitectura, libc, OpenSSL y flags al descargar. Cada runner igual instala sus dependencias de pruebas, inicializa PostgreSQL/Redis y siembra datos ficticios por separado.
- Muestra inicial: el mismo login y la misma PWA/offline con Chromium, un worker y reglas existentes. No se cambia el Hub V2. Si el perfil, artefacto, casos, reintentos o resultado difieren, el piloto queda en rojo; no hay fallback que maquille el resultado.
- Medir por separado: segundos de npm build, bytes, duración de subida/bajada, minutos acumulados de jobs y latencia. Los controles se ejecutan después del job productor en este piloto para conservar la comparación, así que el tiempo de reloj de la corrida completa no estima la ruta crítica de producción.
- Esta muestra prueba compatibilidad básica del artefacto. Para proponer cambio al CI obligatorio: mismo A/B con los 8 shards completos, más de una corrida, cobertura íntegra y comparación con el Hub y la integración. No asumir ahorro de factura de Vercel ni saltar CI postmerge.

Referencias: [Next.js standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output), [Playwright CI](https://playwright.dev/docs/ci), [artifacts de GitHub](https://github.com/actions/upload-artifact/tree/v4).

## Resultado de la muestra y segunda fase

[Corrida de muestra](https://github.com/casasleonj/bambu/actions/runs/50451762918): cinco casos Auth y dos PWA offline, equivalencia de resultados y reintentos; artefacto de 60,5 MB, 2 s de subida y 2–7 s de descarga por consumidor. Esta muestra de dos grupos resultó 66 s más cara en suma de segundos de runners en B (508 s) que A (442 s), excluyendo comparador común. No extrapolar ahorro a un lote de dos.

La segunda corrida compara 8/8 shards legacy contra 8/8 del mismo commit. A comienza sin esperar al productor; B sí. Se conserva el mismo comando, workers, fixtures y servicios por shard. Comparar minutos sumados, tiempo hasta el último shard de cada brazo desde arranque, tamaño de artefacto, y los casos, sus estados y reintentos; el Hub se queda sin cambios y fuera de este ensayo. Un fallo o un flaky deja la equivalencia sin certificar; no habilita ningún bypass. Para reintentar, volver a ejecutar la corrida completa con sus artefactos de un solo intento.
