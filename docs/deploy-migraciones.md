# Migraciones: QA aislado y liberación

> El procedimiento manual de la migración histórica de ledgers se conserva como [registro histórico](https://github.com/casasleonj/bambu/blob/2c66ceaa4b470dca2134963c11c4cb2f4ad027b6/docs/deploy-migraciones.md). No ejecutarlo como flujo vigente.

## Integrar en `dev` no migra producción

- Confirmar por separado conexión, base y SHA. Usar PostgreSQL descartable con una base por issue y otra para el lote integrado, con datos sintéticos, sin credenciales reales ni conexión a producción. Para QA local, usar una conexión de loopback y verificar el nombre de la base antes de ejecutar SQL. No reutilizar una base mientras otra sesión la esté usando.
- **Base nueva para CI:** `db push` más la lista autorizada de [SQL complementario](../scripts/migraciones-sql-crudas.txt) prepara una base sintética. No demuestra que la migración del PR actualice una base ya existente.
- **Prueba de actualización:** levantar el esquema del SHA base (para un lote, usar el último esquema publicado), con solo el SQL complementario de esa base; sembrar registros anteriores. Aplicar a continuación **el SQL nuevo del candidato**, en orden de migración, con parada en el primer error (por ejemplo, `psql -X -v ON_ERROR_STOP=1` contra la conexión local verificada). No hacer antes `db push` del candidato. Verificar preservación, valores anteriores y nuevos, restricciones e índices; probar el reintento cuando el SQL se declara idempotente. No certificar el ledger de Prisma si solo se ejecutó SQL directamente. Para probar el ledger, preparar una línea base sintética ya conciliada y usar `prisma migrate deploy` allí.
- No intentar reconstruir el historial completo con `migrate deploy` sobre una base vacía: hay antecedentes de inicializaciones duplicadas. No reparar ni reescribir migraciones históricas para hacer pasar esta prueba.
- Registrar SHA base y SHA candidato, migraciones, entorno y resultado. Separar la corrida que demuestra la actualización del recorrido del lote. Usar otra base desechable o restaurar una instantánea sintética posterior a la migración y verificar los fixtures, sin conservar escrituras previas de QA. Un fallo bloquea la integración o liberación afectada. No iniciar la app candidata contra una base persistente de QA que aún tenga el esquema anterior.

## Liberar a producción

El [workflow productivo](../.github/workflows/migrate-deploy.yml) ejecuta `prisma migrate deploy`, solo en `main`, con preflight y acceso del entorno de producción. La [política de liberación](../.github/workflows/release-migration-gate.yml) certifica el SHA de `main`. La mera existencia de ese workflow no confirma que Vercel espere su resultado. Seguir el [control de publicación](agentes/flujo-entrega.md#liberación-de-lote-dev--main); ni `db push`, ni reasignar manualmente el ledger, ni usar credenciales productivas forman parte de QA.

## Recuperar una migración aplicada pero no registrada (#1017)

**Síntoma:** `migrate-deploy` falla en "Conciliar checksum e historial ANTES de DDL" con `Migración histórica no registrada: <nombre>` en pushes que no tocan esa migración. Ocurre cuando el run del push de la migración falló (token, red) y su SQL quedó aplicado fuera del flujo sin fila en `_prisma_migrations`.

**No** se relaja el preflight ni se escribe a mano en producción. Procedimiento (workflow `migrate-recover.yml`, solo `workflow_dispatch` en `main`, con aprobación del entorno `production`, sin DDL):

1. Leer el `migration.sql` y listar **todos** los objetos que crea, con la gramática: `tabla:X`, `columna:tabla.col`, `funcion:f`, `trigger:tabla.trg`, `indice:idx` (separados por coma).
2. Lanzar el workflow con `registrar=false`. Verifica que la migración existe en Git, que es la **única** sin registrar, que no tiene filas previas (fallida/revertida exige revisión manual), que el resto del ledger y sus checksums son íntegros y que cada objeto declarado existe en producción (consultas de catálogo de solo lectura).
3. Si pasó, lanzar de nuevo con `registrar=true`: ejecuta `prisma migrate resolve --applied <nombre>` (checksum = sha256 del archivo, el mismo de `migrate deploy`) y concilia el ledger completo (`--postflight`).
4. Reintentar ("Re-run failed jobs") los runs fallidos de `migrate-deploy` del SHA que se quiera liberar: `release-migration-gate` exige un run exitoso de ese SHA exacto.

**Límite:** la lista de objetos la declara una persona; el código prueba que existen, no que el SQL se aplicó completo (p. ej. una migración sin transacción que falló a mitad). La aprobación del entorno `production` es el control humano. Si falta un objeto, el workflow se detiene: detener la publicación y revisar con el PO.
