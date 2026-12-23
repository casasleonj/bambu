# #896: un build para ocho shards compatibles en dev

**Rollout acotado a dev.** Cuando el plan exige E2E, un PR interno hacia
`dev` o un push a `dev` prepara un build compartido para los ocho shards.
La ruta manual `workflow_dispatch` con `reuse_e2e_build=true` conserva el
ensayo fuera de main/tags. PRs externos, main, nightly y dispatch sin opt-in
mantienen builds independientes. El Hub V2 conserva su propio build y pruebas.
No se omiten suites ni se reutilizan resultados entre runs. Con el build compartido activo, el gate exige el Hub también en push dev y dispatch manual. El gate de main conserva su política previa. El verificador de reutilización de CI de main/nocturno no admite productor compartido exitoso: ese resultado no certifica reuso de release.
Interruptor: `BAMBU_CI_896_SHARED_DEV=false` restaura builds por shard en dev.

## Qué comparten y qué se mantiene aislado

- El productor se construye desde el SHA exacto del checkout de GitHub, con
  Node 22 resuelto una vez y `npm ci` sobre el lock comprobado. Cada shard
  comprueba SHA, repositorio/workflow, run/reintento, imagen, SO/arquitectura/libc,
  Node exacto, lock y perfil `NEXT_PUBLIC_PEDIDOS_V2` antes de usar el build.
- El productor no usa credenciales ni bases de datos de ejecución. Instala
  y compila con entorno limpio, sin dotenv, sin secretos de Actions ni
  credenciales Git persistidas y con PostgreSQL/Redis de placebo en
  loopback cerrado. Si Next intenta leer durante el build, no tiene datos
  de ejecución. La lista explícita de rutas prerenderizadas solo admite
  artefactos Serwist, páginas de error del framework y exactamente
  `/favicon.ico`. Ese icono no es una autorización general para otras rutas:
  el cuerpo standalone debe coincidir byte por byte con `HEAD:src/app/favicon.ico`
  y traer los metadatos estáticos esperados, antes de subirlo y al restaurarlo.
- En el tar solo se aceptan el servidor standalone, sus dependencias de
  runtime, `.next/server`, manifiestos autorizados y `public`/`.next/static`.
  No cache, fuentes de entorno ni resultados de pruebas. Se rechazan
  traversal, enlaces (incluidos hardlinks de tar), archivos especiales,
  duplicados, dotenv, formatos de credenciales y canarios de build
  incrustados. Se comprueba SHA-256 y se publica con retención de un día.
- Turbopack genera siete aliases privados bajo `.next/node_modules` para
  dependencias concretas del build. **El TAR no contiene esos enlaces.**
  El packer exige el juego exacto observado, destinos relativos e internos
  dentro de `node_modules` y las referencias exactas en el servidor compilado.
  Solo se reconstruyen esos aliases al terminar la verificación del TAR,
  no los de un paquete nuevo, un nombre distinto ni un destino ausente.
- Next genera claves de framework efímeras para los servidores localhost de
  este build, no credenciales de acceso a infraestructura. No se reescriben
  manifiestos de Next: su forma se valida y, si una clave local aparece fuera
  del manifiesto privado previsto, se bloquea el paquete. Estos artefactos
  nunca se reutilizan fuera de esta corrida ni para despliegues.
- Cada shard conserva sus propios contenedores PostgreSQL/Redis, sus
  migraciones y datos sintéticos, su secreto Auth runtime, Playwright,
  evidencias y las mismas pruebas. Con build compartido faltante/tocado se falla cerrado. El gate recalcula el plan y exige productor, matriz completa **y** Hub V2 exitosos, además de las guardas existentes. Main conserva la ruta previa.

## Ensayo anterior (evidencia observada, no estimación de facturación)

Mismo HEAD `c3af0943db8e055e1ff4b7b4e7989f03d8cb32e2`, 20/12, matriz V2 OFF:
- [Control sin build compartido](https://github.com/casasleonj/bambu/actions/runs/50569709765): 61,07 min de jobs de matriz; 100,13 min de todos los jobs.
- [Piloto](https://github.com/casasleonj/bambu/actions/runs/50567408101) intento 1: productor + matriz 53,77 min; todos 98,17 min; diferencia de 7,30 y 1,96 minutos respectivamente. El reintento selectivo del shard 6 conserva productor del intento original; los datos de intento 2 no equivalen a un segundo run independiente.
- [Ensayo anterior](https://github.com/casasleonj/bambu/actions/runs/50520062891) también verde, en otro HEAD. No comparar como par exacto.
- Cambiar ocho builds por uno elimina siete compilaciones del perfil compatible. La latencia total puede estar dominada por otras pruebas; el ahorro neto varía. No inferir facturación ni prometer un porcentaje general. Certificar el nuevo candidato sobre dev con CI real antes de fusionar.

## Ensayo y vuelta atrás

1. Confirmar el código en una rama aislada basada en `dev`, sin combinarlo
   con cambios de reglas de release ni desplegar. En Actions → CI →
   Run workflow, seleccionar esa rama. Registrar SHA y perfil
   `pedidos_v2` (OFF para la primera comparación).
2. Ejecutar A con `reuse_e2e_build=false` y B con `true` **desde el mismo
   SHA y con el mismo perfil**, en corridas separadas. Verificar ocho shards,
   Hub, integración y gate; comparar tiempos de build, transferencia,
   colas, pared y minutos totales de runner. No extrapolar de una muestra.
3. Antes de fusionar el rollout dev V2 OFF, verificar formato real del artefacto,
   ausencia de datos, equivalencia de las suites y revisión independiente.
   Antes de ampliar a otros perfiles, medir cada uno con pares A/B propios. Un fallo no habilita fallback silencioso: investigar,
   repetir toda la corrida o lanzar otra sin el piloto. Re-run failed jobs usa únicamente el artefacto identificado por el intento del productor exitoso del mismo run; si expiró se requiere nueva corrida.
4. Rollback: para dev, fijar la variable a false; para dispatch desmarcar el input. No extender a main/release sin una decisión ulterior respaldada por mediciones.

Pruebas locales del protocolo (no ejecutan Next ni acceden a un servicio):
`python3 -m unittest discover -s scripts/ci -p 'test_e2e_build_artifact.py'`.

Fuentes: [Next.js Standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output),
[Actions: compartir datos entre jobs](https://docs.github.com/en/actions/tutorials/store-and-share-data).

## Evidencia del candidato 23/12/2026

- HEAD `1971c04d71e57e941073931d485061022cbb7256`, base
  `baa71f22da186dac078d1f1052906b287051b520`. [CI real](https://github.com/casasleonj/bambu/actions/runs/51383994327)
  15/15 jobs, 2066/2066 pruebas PostgreSQL. El productor y los ocho
  consumidores pasaron; los ocho builds individuales se omitieron, no las pruebas.
  Hub V2 independiente: 120 aprobadas + 1 intermitente #930 (pasó al
  reintentar), 10/10 session limits. 59,97 runner-min productor+matriz;
  101,00 runner-min totales. No es un par A/B de este SHA.
- Revisión independiente Claude Sonnet 5.5: [evidencia técnica anterior](https://github.com/casasleonj/bambu/pull/1271#issuecomment-8001182585).
  D1: el flag del productor y los shards se define al nivel del job en ambos.
  D2: el Hub corre cuando E2E es exigible en dispatch y push dev;
  su exigencia extra en shared-gate es deliberada y no afecta main.
  Dispatch V2 ON y piloto cosmético opt-in: sin certificación real nueva.
- Límites: no extender a nuevos perfiles ni autorizar reuso entre runs, no
  convertir un éxito del contrato en prueba de accesibilidad o despliegue.
  Aliases nuevos o cambios de dependencia pueden fallar cerrado; revisar
  su contenido, no ampliar listas a ciegas. El TAR normaliza archivos
  regulares y rechaza enlaces en extracción, no conserva hardlinks del FS.
