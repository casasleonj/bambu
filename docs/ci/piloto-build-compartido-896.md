# Piloto manual #896: un build para ocho shards compatibles

**Apagado por defecto.** Solo `workflow_dispatch` de `CI` con
`reuse_e2e_build=true` crea el artefacto. Los PR, pushes, nightly y el
dispatch sin esa opción mantienen el build independiente por shard. El
Hub V2 conserva su propio build y sus pruebas; el productor excluye `main` y tags incluso al optar por el piloto. No apunta a
Vercel ni puede habilitar saltos entre corridas o releases.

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
  evidencias y las mismas pruebas. Opt-in con build faltante/tocado
  falla cerrado. El gate manual exige matriz completa **y** Hub V2
  exitoso, además de las guardas existentes. No se cambia el gate de PR
  ni el de release.

## Ensayo y vuelta atrás

1. Confirmar el código en una rama aislada basada en `dev`, sin combinarlo
   con cambios de reglas de release ni desplegar. En Actions → CI →
   Run workflow, seleccionar esa rama. Registrar SHA y perfil
   `pedidos_v2` (OFF para la primera comparación).
2. Ejecutar A con `reuse_e2e_build=false` y B con `true` **desde el mismo
   SHA y con el mismo perfil**, en corridas separadas. Verificar ocho shards,
   Hub, integración y gate; comparar tiempos de build, transferencia,
   colas, pared y minutos totales de runner. No extrapolar de una muestra.
3. Antes de habilitar a más gente, verificar formato real del artefacto,
   ausencia de datos y equivalencia en un par de muestras de cada perfil
   pertinente. Un fallo no habilita fallback silencioso: investigar,
   repetir toda la corrida o lanzar otra sin el piloto. **Re-run failed
   jobs** no basta para reutilizar un artefacto de un intento anterior.
4. Rollback: desmarcar el input. No habilitar el piloto para PR/push o
   release sin una decisión ulterior respaldada por las mediciones.

Pruebas locales del protocolo (no ejecutan Next ni acceden a un servicio):
`python3 -m unittest discover -s scripts/ci -p 'test_e2e_build_artifact.py'`.

Fuentes: [Next.js Standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output),
[Actions: compartir datos entre jobs](https://docs.github.com/en/actions/tutorials/store-and-share-data).
