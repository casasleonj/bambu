# CI por impacto y build de E2E: operación de Hermes (#896)

Esta guía es para pruebas en `dev`. No autoriza liberar `main`, cambiar Vercel, tocar producción, activar el piloto cosmético ni usar credenciales reales. Se sigue exigiendo `CI gate (resumen)`; el turno y el permiso de merge se validan aparte.

## Antes de ejecutar

1. **Coordinador:** confirma issue, responsable, reserva, worktree, rama base, SHA de base, SHA del PR y, en GitHub Actions, SHA real del candidato de integración. Dev usa el verificador de `dev` de Hermes. Lee `AGENTS.md` y [Flujo de entrega](../agentes/flujo-entrega.md) al SHA verificado, no el checkout auxiliar ni mensajes antiguos. Cuando no haya esos objetos, entrega un bundle verificado o consulta GitHub al SHA exacto; no suplas evidencia antigua.
2. **Dev:** trabaja en un worktree exclusivo, dependencias del lockfile y Node 22. Corre `node --test scripts/ci/__tests__/*.node.test.mjs` desde la raíz. Nunca corre un workflow manual fuera de una rama de prueba autorizada; CI automático del PR hacia `dev` es el flujo regular.
3. **QA y Revisor:** prueban el mismo candidato desde copias separadas. Registran evento, refs, SHA/árbol, decisión del clasificador, checks, duración, logs y lo no verificado. CI verde no reemplaza QA de navegador cuando corresponda. Un cambio de SHA invalida la evidencia afectada. Para cierre de revisión usar PASÓ/FALLÓ/NO VERIFICADO.

## Qué significa cada resultado

- **Declarativo:** conserva la ruta actual. E2E y Hub pueden omitirse por la clasificación vigente; integración y calidad no se eximen.
- **Cosmético elegible en el piloto:** En esta fase solo `src/app/not-found.tsx`: cambio exclusivo del nivel del encabezado estático de la pantalla 404, sin cambiar texto, estilo, padres ni otros bytes. El selector de impacto del ERP sigue conservador; Sugerencias y flujos de negocio no están autorizados. No significa «sin CI» ni «sin impacto de accesibilidad»: mantén la prueba focal, integración y calidad; comprueba jerarquía visible, pantalla y recarga. Cualquier diff mezclado, estructural, de código crítico o que el selector no pueda demostrar sigue en la ruta completa. No cambiar un workflow, un selector, pruebas, permisos, datos, migraciones o flags para obtener rápido.
- **Completo:** PR no elegible, push a `dev`/`main`, release y regresión suplementaria se validan sin excepción cosmética. Los controles de migración y Vercel conservan el flujo vigente. «Hub ejecutado» no significa que su estatus sea requerido en todos los eventos; revisa el gate de ese evento.
- **Borrador diferido:** solo feedback. No certificar merge con checks pospuestos; al pasarlo a listo rigen los controles del candidato exacto. No sustituir certificación con un CI nocturno ni compartir resultados entre PRs.

## Compilación compartida en dev

- El plan lo habilita automáticamente para E2E exigible de PR interno a dev y push dev. Main, forks y nocturno conservan builds independientes. El interruptor de emergencia es BAMBU_CI_896_SHARED_DEV=false. Una corrida manual no sustituye la certificación normal del PR.
- Los ocho shards compatibles pueden consumir el mismo build solo dentro del mismo run y para el mismo SHA, entorno y flags. Hub V2 sigue compilando aparte. Ningún shard reutiliza PostgreSQL, Redis o fixtures de otro. El artefacto no contiene `.env`, estado de servicios ni credenciales; el checkout y el proveedor solo entregan un paquete verificado. Si el plan exige compartir y falta artefacto, integridad o equivalencia, no declarar verde ni recurrir a un build viejo.
- En el ensayo compara con una corrida control equivalente: checks y número de tests por shard, tiempo de runner, wall time, tamaño/tiempo de transferencia, y flakiness. El rollout limitado a dev se apoya en el ensayo A/B documentado; no declarar ahorro universal ni ampliar su alcance sin evidencia comparable adicional. No publicar artefactos sintéticos en workflows privilegiados ni usarlos en Vercel.

## Invocación de pilotos

El build compartido conserva las suites existentes. Cuando está activo, el gate exige además el éxito real del productor, los ocho shards y el Hub (incluido push dev y dispatch explícito). Esto no cambia el gate de push main ni del deploy de producción. El piloto cosmético se estudia con `BAMBU_CI_896_COSMETIC_PILOT=true` **solo después de la aprobación del alcance**; para volver al comportamiento anterior, retirar la activación o dejarla en `false`. No habilitarlo como remedio de un CI rojo ni con credenciales de producción. Typecheck, integración y la prueba de clasificación siguen siendo exigibles. Una prueba automatizada de forma no certifica cómo se renderiza la pantalla.

La ruta adicional de ensayo manual se prueba desde una rama técnica verificada con permiso específico de ejecutar Actions (nunca desde `main` ni como publicación). Conservar un enlace y el SHA real del run:

```bash
gh workflow run ci.yml --repo casasleonj/bambu --ref <rama-tecnica-verificada> -f reuse_e2e_build=true
```

Consultar [cómo GitHub selecciona la rama del run manual](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow). Si Hermes carece de permiso de ejecución remota, entrega el comando y la evidencia local al operador; no amplíes permisos ni inventes un estado verde. En dispatch, reejecutar sin activar la entrada restablece el build independiente; en dev se usa BAMBU_CI_896_SHARED_DEV=false para el rollback. En un reintento selectivo, el shard solo puede recuperar el artefacto del productor exitoso del mismo run, SHA y entorno, usando el intento registrado por ese productor. Si el productor vuelve a ejecutarse, emite su nuevo intento. Una restauración faltante, vencida o incongruente falla sin recompilar; en ese caso se requiere una nueva corrida completa si se quiere repetir el piloto. Antes de integrar el rollout, comprobar la matriz completa y conservar evidencia del reintento selectivo en Actions. [GitHub: el reintento selectivo conserva outputs de jobs no incluidos](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs). `main` y los tags no son compatibles con el piloto.

## Evidencia requerida antes de integrar o ampliar

Valida la ruta compartida y el rollback en dev, luego el piloto de selector sobre un PR de ejemplo controlado y conserva capturas de QA cuando corresponda. Repite con mezcla crítica, PR externo/indeterminado y cambio de base; deben ejecutar full o bloquear. Para el build, comprueba que la descarga es del mismo run y que se prueban todos los shards y el Hub; repite con artefacto faltante o identidad incompatible, que no pueden certificar un gate. Si no se puede realizar una corrida real, documentar NO VERIFICADO; no confundir tests locales del contrato con una certificación del workflow.

Referencias: [Gates de CI de Bambú](GATES.md), [artefactos de un workflow en GitHub](https://docs.github.com/en/actions/tutorials/store-and-share-data), [salida standalone de Next.js](https://nextjs.org/docs/app/api-reference/config/next-config-js/output).
