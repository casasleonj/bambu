# Flujo de entrega · procedimiento vigente reorganizado

> Procedimiento canónico para PR, CI, aprobación, merge y recuperación. Mantiene las fases y los diez pasos del documento anterior, y añade el paso 3 (QA en navegador) como gate obligatorio antes de producción. Corrige cuatro afirmaciones no seguras sobre flags, atribución, E2E y rollback. **Las 94 líneas originales permanecen literalmente en** [fuente-original/05-flujo-entrega-anterior.md](fuente-original/05-flujo-entrega-anterior.md). La norma de investigación/aprobación está en [protocolo-investigacion.md](protocolo-investigacion.md). Cualquier excepción debe justificarse con evidencia en el PR.

# Flujo de Entrega

**Ruta rápida:** issue → worktree desde `origin/dev` → validación aislada → PR con `Refs #N` hacia `dev` → CI/revisión/QA y autorización → verificar `dev` → PR de lote `dev → main` con aprobación de publicación → verificar SHA activo. Para evitar que GitHub sugiera `main` como base, elegir `dev` explícitamente en cada PR de trabajo.

```bash
# Desde un checkout autorizado, sin cambiar su rama actual:
git fetch origin
git worktree add -b fix/123-descripcion ../bambu-123 origin/dev
cd ../bambu-123
# Después de validar y publicar la rama de trabajo:
gh pr create --base dev --head fix/123-descripcion --title "Descripción del cambio" --body "Refs #123"
```

Estos comandos no conceden aprobación ni generan un despliegue. `gh pr create` no fusiona. Los checks de GitHub no reemplazan la aprobación del PO.

**Objetivo:** evitar acumular deuda de integración, reducir conflictos de rebase, mantener `main` estable, y minimizar el contexto innecesario que un agente debe procesar.

**Regla de oro: una fase = una rama = un PR. Cada fase entra a `dev` ANTES de empezar la siguiente. NUNCA apilar ramas silenciosamente** (fase N+1 ramificada de fase N sin mergear = deuda de integración + rebases con conflictos en código sensible).

**Regla fundamental:** *una fase no se cierra cuando el código está terminado. Se cierra cuando está implementada, validada, integrada por PR + merge, y `dev` ha sido verificado post-merge.*

Aplica DESPUÉS de la aprobación del plan tras las tres iteraciones R1+R2 del [protocolo vigente](protocolo-investigacion.md). Si existe un feature flag adecuado (`NEXT_PUBLIC_*` u otro), mantenerlo **OFF** durante la fase cuando corresponda, pero verificar que el cambio no produce efectos indirectos en servidor, jobs, migraciones, cargas o API. **OFF no demuestra por sí solo que el merge sea seguro.** El *flip* del flag a ON es su propia decisión, gated por soak period — no es parte de este flujo.

## Los 11 pasos

### 0. PLAN + APROBACIÓN
- objetivo · alcance y fuera de alcance · criterios de aceptación · dependencias con otras fases
- dividir en slices TDD cuando corresponda
- aprobación explícita del equipo/PO (mensaje relatado por el usuario). Una fase no empieza con requisitos ambiguos.

### 1. IMPLEMENTAR FASE
- **Un worktree dedicado por issue activo**, con rama desde el `dev` más reciente y verificado. Si se ejecuta la app o sus pruebas con persistencia, usar **una base de QA separada por issue** con datos sintéticos, conexión explícita y, cuando aplique, Redis/colas aislados y puertos propios. No compartir bases ni procesos entre issues en paralelo. Cambios puramente documentales no necesitan base.
- El lote integrado se prueba desde otro worktree/instancia con **una tercera base de QA** (distinta de las bases de issues y de producción).
- slices pequeños y coherentes · TDD cuando corresponda
- cambios enfocados: nada no relacionado, ningún refactor oportunista que no pertenezca a la fase
- commits coherentes y explicables · el doc de plan de la fase se actualiza como parte de "terminar"

### 2. VALIDACIÓN LOCAL
- `npx tsc --noEmit` · `npx eslint .` (o los paths tocados) · `npm run test` (unit)
- Integration / E2E relevantes cuando el alcance de la fase los afecta (login, creación, offline, cierre)
- si algo falla → corregir → re-ejecutar → continuar **solo** cuando esté estable

### 3. QA EN NAVEGADOR (gate obligatorio antes de producción)

Procedimiento completo: [.agents/skills/qa-navegador/SKILL.md](../../.agents/skills/qa-navegador/SKILL.md).
Comando: `/qa <issues o rutas> [entorno]`.

- Recorrer la tarea completa como una persona: login real con el rol del caso → acción → efecto en la pantalla siguiente → recarga (persistencia) → camino adversarial (cancelar, filtro, rol sin permiso, campo vacío).
- Entorno seguro por orden: local con datos sintéticos → QA aislado por HTTPS privado para el PO; preview de Vercel solo por excepción autorizada. Producción **solo lectura** no sustituye QA. Nunca guardar, pagar, entregar, cerrar caja ni disparar procesos en producción.
- Escritorio y viewport móvil ~390×844 cuando el cambio afecte layout, overlays o botones. Lo visual solo se juzga con captura inspeccionada, nunca deducido del árbol de accesibilidad.
- Evidencia en `.qa/pr-<N>.md` con el bloque `### QA en navegador`. Un hook `PreToolUse` rechaza `gh pr merge` sin estado `PASÓ` o `NO APLICA`; el bypass es solo explícito (`QA_GATE=off`).
- `NO EJECUTADO` si no hay navegador operativo o entorno aislado: no se convierte en un falso PASÓ. Un defecto encontrado se registra con `/hallazgo` y bloquea el merge.

### 4. SINCRONIZACIÓN OBLIGATORIA CON `dev` (antes de abrir el PR)
- `git fetch origin && git rebase origin/dev`
- conflictos: identificar archivos → **entender la intención de ambos cambios** → resolver explícitamente → `git add` → `git rebase --continue`. **NUNCA** `ours`/`theirs` mecánico, en especial en lógica financiera, cálculos, persistencia, autorizaciones o reglas de negocio.
- si hay que cancelar: `git rebase --abort`
- si el rebase reescribe historia de una rama ya publicada: `git push --force-with-lease` (NUNCA `--force` salvo razón excepcional aprobada)
- **revalidar completamente** (repetir paso 2) — el rebase pudo introducir un conflicto semántico que git no marcó
- **el PR no se abre hasta que rebase + resolución + validación post-rebase estén completos**

### 5. ABRIR PR
- base = `dev` actualizado y validado (salvo stacks explícitos). Usar `Refs #N`; no cerrar un issue por integrarlo a `dev`.
- contiene: objetivo · resumen de cambios · criterios de aceptación · dependencias · validaciones ejecutadas · limitaciones conocidas · info para QA
- describir autoría y asistencia realmente utilizada. **Nunca atribuir a Claude Code, Codex u otro agente un trabajo que no realizó**; no imponer una firma falsa como requisito universal.

### 5.1 CADENCIA DE PRs Y CI PROGRESIVO (#1023, parte de #896)

**DECISIÓN PO · 25/11/2026:** procedimiento y piloto aprobados por el PO; [registro de aprobación en #1023](https://github.com/casasleonj/bambu/issues/1023#issuecomment-7170432955). Se completa la regla inicial integrada por [PR #1024](https://github.com/casasleonj/bambu/pull/1024), conservando una sola sección canónica. Su alcance es la certificación final e integración, manteniendo desarrollo y pruebas locales en paralelo. La elección de borrador respeta la elegibilidad real de `diffAptoBorrador` en `scripts/ci/politica-ci.mjs`: un diff no apto puede ejecutar E2E completo en borrador y de nuevo al pasar a listo. Para esos casos, preparar localmente y abrir listo cuando corresponda al turno puede evitar una certificación prematura, siempre con toda la evidencia exigible. No se promete ahorro por usar borrador; al salir de él se exige la certificación completa aplicable, respetando la clasificación documental. No sustituye los pasos 2–9, el ruleset `strict`, las revisiones, QA, migraciones ni la aprobación de merge de cada PR.

**Elegibilidad vigente (#1030, decisión del PO · 25/11/2026):** el borrador difiere el E2E largo cuando todo el diff son archivos normales A/M/D de cualquier carpeta (`src/`, `docs/`, `e2e/`, `prisma/`, `package.json`, lockfiles, configuración o evidencia `.qa/`). Mantiene la ruta conservadora, con E2E completo en borrador, si hay renombres, copias, symlinks o cambios de modo, o si se toca la maquinaria del gate (`.github/workflows/ci.yml`, `scripts/ci/**`, `scripts/__tests__/clasificar-cambios.test.ts`), porque un error ahí debe verse antes de pasar a listo. En borrador siguen corriendo type check, pruebas unitarias, integración y lint; el gate falla a propósito y no certifica merge. Al pasar a listo se ejecutan los checks aplicables. El E2E completo corre cuando el clasificador lo exige (§6); un diff declarativo conserva su excepción. Diferir E2E no certifica el PR. Validar en local antes y, si falla, volver el PR a borrador antes de corregir. Para diffs no aptos, preparar localmente y abrir listo cuando corresponda puede evitar dos corridas completas; la apertura preliminar necesaria para conocer N conserva sus límites. Un diff realmente documental conserva su clasificación vigente.

1. **Un responsable de coordinación:** el PO, o una única persona/agente que designe expresamente para el piloto, concede y libera turnos. El registro autoritativo de concesiones, suspensiones y liberaciones se mantiene en comentarios del issue existente #896, enlazando el PR; las solicitudes y evidencias siguen en cada PR. No abrir otro backlog. Un comentario de solicitud, una etiqueta o la ausencia de turno visible no concede permiso de integración. Esta es coordinación cooperativa: no hay un bloqueo técnico frente a agentes que ignoren la regla, y la autoría de cuenta compartida no demuestra por sí sola quién actuó.
2. **Solicitar estando listo para certificar:** implementación, decisiones, pruebas locales, revisión preliminar y QA exigibles preparados; no se exige CI final verde para solicitar el turno. Las aprobaciones de producto y los defectos conocidos se resuelven antes del turno. La revisión final dependiente de CI sigue siendo obligatoria en el paso 6. Registrar en el PR fecha de solicitud, responsable, HEAD, base conocida, evidencia y dependencias. Conceder por fecha de solicitud válida; desempatar por número de PR. Una urgencia cambia el orden solo con decisión explícita del PO y motivo. La hora de solicitud se conserva para medir la espera, aunque el PR permanezca en borrador.
3. **Antes del CI final:** con turno concedido, recuperar `dev`, actualizar la rama según el paso 4 y repetir las verificaciones afectadas. Registrar candidato HEAD/base y enlace del run en el registro de coordinación. Preparar los commits de código y evidencia antes de esa certificación; el número del PR puede requerir una apertura preliminar. Por eso la regla es «evidencia antes de la certificación final», no «`.qa/pr-N.md` antes del primer push». Un borrador que toque la maquinaria del gate o tenga estructura dudosa ejecuta CI completo con la política actual: no se promete evitar esa ejecución. No cambiar triggers ni flags para omitirla.
4. **Conservar el candidato:** una vez certificado, actualizar estado y resultados mediante comentarios o el cuerpo del PR. Si cambia el árbol, repetir los checks aplicables; no conservar un verde previo por decisión manual. Antes de fusionar comprobar HEAD, base vigente y gates reales, además de autorización de merge. Si otro merge adelanta `dev`, se detiene la integración y se actualiza/revalida: el turno no elimina esta necesidad ni autoriza un bypass.
5. **Liberación explícita:** mantener un solo PR en certificación/integración hasta completar la verificación postmerge exigida por el paso 9, o suspender/cancelar expresamente antes de fusionar. Registrar PR, responsable, evento, HEAD/base, run/evidencia y resultado. Un fallo o espera de decisión libera el turno para trabajo preparado cuando el coordinador lo suspenda; el PR corregido vuelve a solicitar turno. No caducar ni apropiarse de un turno automáticamente por silencio o temporizador. La sustitución de coordinador y la revocación de una concesión deben quedar explícitas antes de conceder otra.
6. **Medir sin ocultar esperas:** conservar creación→merge y último `ready_for_review`→merge, añadir solicitud→concesión→merge y registrar repeticiones con su causa verificable. Separar nuevo código/evidencia, cambio de base, reintento, fallo real y caso sin evidencia. No atribuir todas las cancelaciones a concurrencia. Los minutos de jobs no son tiempo de espera ni facturación. Mantener todos los controles. Para E2E exigible en PR interno a dev y push dev se comparte un build por corrida entre ocho shards compatibles; el Hub conserva su perfil independiente. Main, forks y regresión nocturna conservan el flujo anterior; el interruptor de emergencia se describe en la guía. Ver [operación de los pilotos en Hermes](../ci/operacion-896-hermes.md).

Formato mínimo de evento del coordinador en #896: `INTEGRACION-1023 | concesión/certificación/suspensión/liberación | PR #N | responsable | HEAD | base | run/evidencia | motivo`. El enlace y `created_at` del comentario conservan la secuencia; una solicitud no es una concesión. Estos eventos no pueden reemplazar ninguna aprobación o check de seguridad.

Piloto y evidencia: [línea base y criterios #1023](../ci/serializacion-integracion-1023.md). La aprobación no es evidencia de ahorro: falta observar el piloto real y #1023 permanece abierto. No se aplica una comparación favorable a costa de ocultar tiempo en borrador o de omitir el paso 9.

### 6. CI / REVIEW
- esperar y revisar todos los checks: Typecheck · Lint · Unit · Integration · E2E · build/deploy checks cuando correspondan
- **bloqueantes verdes:** Typecheck + Unit + Integration
- **Gate por tipo de cambio (#778).** `detect-changes` (`scripts/ci/clasificar-cambios.mjs`) decide si corresponde correr la suite E2E del ERP. La regla es **fail-closed**: la carga de la prueba la tiene el diff, no el revisor.
  - `e2e_required=false` **solo** cuando todo el diff es declarativo: `docs/**`, `AGENTS.md`, la evidencia de QA con la ruta **exacta** `.qa/pr-<N>.md` (N numérico, modo normal; #1025), o Markdown dentro de `.agents/skills/<n>/` y `.claude/skills/<n>/`. El resto de `.qa/` (README, subcarpetas, variantes de nombre) sigue exigiendo E2E. En ese caso se omiten los 8 shards **y** el Hub, y siguen corriendo typecheck, unit e integración. La **auditoría de skills** (`agent-guidance-audit.yml`) corre por su propio filtro de rutas, no la ejecuta este gate: un PR de skills Markdown sí la dispara, pero nada aquí lo verifica. No se presume ejecutada.
  - Por defecto, todo lo demás exige E2E completo: cualquier archivo ejecutable o de configuración dentro de una skill (`scripts/**`, `*.py`, `*.ts`, `*.sh`, `package.json`, lockfiles), `.github/**`, código de producto, ruta desconocida, symlink, cambio de modo, rename entre clases distintas, o diff vacío/ilegible.
  - **Un rename no es documentación.** Se compara con `git diff --raw -z`, que trae los dos extremos y los modos; `--name-only` reportaba solo el destino y dejaba pasar `git mv src/x.ts docs/x.md`.
  - **Nunca se marca `skip` en un spec existente ni se debilita una aserción para conseguir verde.** Omitir el E2E no es rebajar un test: es no ejecutar una suite que el cambio no puede afectar.
  - El `ci-gate` acepta un job `skipped` solo si la ruta exigible lo justifica. La documentación usa `e2e_required=false`. Una prueba cosmética opt-in solo puede omitir la suite extensa si el workflow deja prueba explícita del caso compatible; no aplica a push, release ni nocturno. Un omitido sin causa válida falla y el feedback diferido de borrador tampoco certifica merge.
  - **Limitación conocida:** el E2E tampoco valida el comportamiento de un agente. Una skill declarativa pasa la auditoría de rutas, no demuestra que el agente se comporte bien. Eso es `QA AGENTE PENDIENTE`, y no se declara aprobado por un check estático.
- **Regla de baseline E2E** (antecedente histórico: `Known Issues #20`; no presume que el CI actual falle):
  - baseline = qué specs E2E fallan en el SHA de la rama base antes del PR (`dev` para integración, `main` para liberación); citar el run exacto
  - un fallo que ya está en el baseline **no** es regresión del PR — pero **tampoco** justifica ignorar fallos nuevos
  - comparación explícita: rama base antes → baseline · PR → ¿aparecieron fallos nuevos? · fallos nuevos = regresión → **corregir**
  - un cambio de specs gated y sin fixtures compartidas **puede** tener otros efectos (config, imports, build); documentar por qué la suite afectada no puede experimentar regresión, y comparar cuando la evidencia o el riesgo lo requieran. La mera presencia de `test.skip` no equivale a una prueba.
  - dejar constancia en el PR: "E2E: N fallos = baseline de la rama base (run #…)" o "E2E: 1 regresión nueva en `foo.spec.ts`, corrigiendo"

### 7. CORRECCIONES
- si CI / review / QA detectan un problema atribuible al cambio: corregir → validar localmente → actualizar el PR → volver a 5
- no avanzar al merge mientras existan fallos atribuibles al cambio

### 7.1 Evidencia de ejecución, no de intención

Un «verde» sin ejecución trazable es un autoinforme. Verifica el alcance, el candidato y el resultado de la prueba antes de usarlo para una decisión.

Reglas operativas, para agentes y para quien revise su trabajo:

- **Un resultado de prueba se reporta con su comando, su salida y su código de salida.** «Los tests pasan» no es evidencia; `32/32 · node --test · exit 0` sí. Sin salida pegada, el estado es `NO PROBADO`.
- **El verde caduca al tocar el árbol.** Cualquier edición posterior invalida un chequeo previo: hay que repetirlo antes de declarar nada. Declarar limpio un typecheck corrido antes del último parche es una afirmación falsa, aunque el comando fuera real.
- **El resumen de un subagente es un autoinforme, no un hecho.** Exigir un identificador verificable (URL, SHA, ruta absoluta, número de PR) y comprobarlo antes de darlo por bueno.
- **Contrastar el `git diff` real con lo que se dice haber tocado.** Es la comprobación de cobertura: si el archivo no está en el diff, el cambio no existe por mucho que el informe lo describa.
- **Un fallo encontrado por otro (CI, revisor, usuario) obliga a corregir la causa y repetir toda la validación afectada**, no solo el punto señalado.

### 8. MERGE A `dev` (no publica)
- Exigir aprobación de integración, CI del candidato vigente, revisión y QA aplicables. Para ramas cortas se permite squash; no confundir autorización de integración con autorización de despliegue.
- Si cambia Prisma: aplicar el **SQL candidato** sobre el esquema anterior y datos sintéticos en una base aislada. Probar conservación de datos, nuevas operaciones y reintento según el contrato. `db push` del candidato antes del SQL invalida esta verificación.
- Ningún PR hacia `dev` aplica migraciones ni requiere credenciales de producción ([flujo de integración #1266](https://github.com/casasleonj/bambu/pull/1266)). No reinterpretar por ello ningún requisito específico de migración productiva de un ADR o plan aprobado: conservar su secuencia, compatibilidad y autorización aparte. Si una mención anterior a «merge» no identifica la rama o las reglas discrepan, resolver el alcance con evidencia y el PO antes de liberar; nunca convertir una nota editorial en permiso de DDL.

### 9. POST-MERGE EN `dev`
- Verificar el SHA integrado desde un worktree dedicado, sin cambiar de rama en un checkout compartido. Registrar HEAD/base y árbol del candidato efectivamente probado por CI/QA, además del SHA y árbol integrados en `dev` (`git rev-parse "<SHA>^{tree}"`). Si CI probó el merge sintético, su árbol es el que se compara, no el HEAD de trabajo. Si los árboles difieren o falta el árbol probado, no heredar el verde: revalidar el SHA integrado, documentar la diferencia y verificar que preserva el alcance aprobado antes de cerrar o liberar.
- Revisar CI y repetir smoke/integración/E2E críticos según impacto. Si cambió el esquema, preparar o migrar el entorno de QA antes de iniciar ese build. Si falla, detener y corregir en `dev`; no enviar el lote a producción.

- Una rama temporal puede quedar lista para cerrar aquí; borrarla es una operación aparte. Ver [limpieza segura](#limpieza-segura-de-ramas-de-trabajo).

### 10. CREAR LA SIGUIENTE RAMA
- Partir del `origin/dev` actualizado después de integrar sus dependencias. No apilar ramas silenciosamente.

### 11. INICIAR SIGUIENTE FASE
- vuelve al paso 0

## Limpieza segura de ramas de trabajo

**No borrar `dev`, `main` ni otras ramas protegidas o permanentes.** El cierre de un issue, la antigüedad de la rama y el silencio de un grupo no autorizan borrarla. No activar el borrado automático ni hacer limpieza masiva: GitHub no conoce las reservas ni los worktrees de Hermes.

### Cuándo se puede borrar

Una rama temporal es candidata solo cuando su PR ya está **fusionado a `dev`**, el paso 9 está certificado y el HEAD remoto es **exactamente el SHA de origen certificado** del PR, no un commit posterior. No hace falta esperar el lote a `main`. Con squash, verificar en GitHub el PR, su HEAD certificado y el commit integrado presente en `dev`; el HEAD original puede no ser ancestro de `dev`. La presencia del squash no acredita equivalencia del árbol: exigir la evidencia del paso 9. No usar `git branch --merged` ni una etiqueta o un CI antiguo como veredicto. Si el PR se cerró sin fusionar, solo conservar o archivar el trabajo; cualquier descarte requiere una decisión separada que identifique qué se perdería.

### Cómo saber si alguien la está usando

1. **GitHub:** listar **todos** los PRs abiertos, incluidos borradores, y comprobar referencias como origen (`head`) **o base** (`base`), identificando repositorio y nombre de rama. Un PR apilado cuenta aunque el PR padre esté cerrado. El listado del repositorio no descarta dependencias abiertas en otros repositorios o forks: si el equipo registra alguno, verificarlo allí; si la búsqueda o la confirmación es incompleta, conservar la rama. Contrastar también las dependencias registradas y sus cambios de base recientes: un PR ya retargeteado no aparece bajo el nombre anterior. Si existe una dependencia, no borrar ni permitir que GitHub cambie la base automáticamente: primero hay que resolverla, cambiar la base de forma explícita y repetir su validación.
2. **Coordinación y Hermes:** en el **tablero J → Coordinación** (o `python3 coordinacion.py estado` desde el tablero), revisar fichas, reservas, cola e historial por issue y rama. En Hermes, abrir todos los grupos vinculados y contrastar los últimos mensajes, asignaciones, validaciones, reintentos y trabajos pendientes de Dev, QA y Reviewer. Una pausa, una reserva vencida o un grupo que no está ejecutando **no** equivalen a liberación. El responsable y los grupos vinculados deben confirmar expresamente que no queda trabajo ni dependencia; registrar quién, cuándo y qué SHA libera. Si falta acceso, una máquina está fuera de línea o no se sabe quién es el dueño, conservar la rama.
3. **Copias de trabajo:** en cada clon registrado (Dev, QA, Reviewer y equipos personales o adicionales usados por el grupo), ejecutar `git worktree list --porcelain`. En cada worktree relevante comprobar `git status --porcelain=v1 --untracked-files=all`, el SHA de `git rev-parse HEAD` y si está en la rama o usa su trabajo en modo separado (`detached HEAD`). Comparar el HEAD local y las refs de trabajo con la punta remota verificada (`git log --oneline <SHA-remoto>..<SHA-local>`), y consultar `git stash list` y los candidatos pendientes reportados por el grupo. Si hay edits sin guardar, archivos sin seguimiento, commits exclusivos/no publicados, un candidato sin entregar, un stash relacionado o un worktree que aún depende de la rama, no borrar. La salida de un solo clon no cubre otros dispositivos.

Para revisar GitHub desde un clon autorizado, confirmar primero que `git remote get-url origin` corresponde a `casasleonj/bambu` (`rama` es el nombre literal, sin `refs/heads/`), ejecutar el bloque en Bash; estos comandos **solo leen**. Se espera cero PRs y exactamente un SHA remoto; si un comando devuelve estado distinto de cero, la lista es incompleta o no se ejecutó en Bash, el chequeo no pasó:

```bash
set -o pipefail
repo=casasleonj/bambu
rama='fix/123-descripcion'
git ls-remote --exit-code --heads origin "refs/heads/$rama"
gh api --paginate "repos/$repo/pulls?state=open&per_page=100" |
  jq -s --arg repo "$repo" --arg rama "$rama" '
    add | .[] | select(
      ((.head.repo.full_name // "" | ascii_downcase) == $repo and .head.ref == $rama)
      or ((.base.repo.full_name // "" | ascii_downcase) == $repo and .base.ref == $rama))
    | {number, draft, url: .html_url, head: .head.label, base: .base.label}'
```

### Cierre y protección contra carreras

- Registrar issue/PR, SHA de la punta, commit integrado, enlace al CI postmerge, inventario de copias revisadas y la liberación del responsable/grupos. Confirmar un respaldo de recuperación que conserve y permita recuperar ese SHA exacto incluso después del borrado (referencia retenida o bundle verificado y accesible al equipo); anotar dónde se guarda. Guardar el SHA solo no retiene el objeto.
- El coordinador registra una **reserva exclusiva de limpieza** en el tablero o, si el tablero no tiene ese estado, un bloqueo explícito en la ficha y en los grupos afectados. No asignar, apilar ni hacer push a esa rama mientras dure. Justo antes de borrar, repetir los chequeos de GitHub (ambos lados) y coordinación y volver a leer el SHA remoto. La reserva coordina a las personas; la comprobación condicional del SHA protege contra un push concurrente. Ninguna detecta por sí sola todo uso local.
- El borrado remoto se hace **solo con autorización explícita para la rama y SHA revisados**, sin bypass y como operación de una sola ref. Si el SHA, un PR, la reserva o el estado cambian, abortar y volver a revisar; nunca usar `--force` ni repetir con una expectativa nueva sin verificar. Tras un borrado autorizado, verificar que la ref ya no existe, conservar el registro y liberar la reserva. La limpieza local es aparte y no debe forzar cambios en copias ajenas.
- El operador autorizado debe usar la opción explícita `--force-with-lease=refs/heads/<rama>:<SHA-validado>` sobre el destino de borrado único `:refs/heads/<rama>`. No usar el lease implícito basado en el último fetch ni el botón de borrado si no permiten exigir el SHA validado.

Referencias: [GitHub: lo que sucede con PRs dependientes al borrar una rama](https://docs.github.com/en/pull-requests/how-tos/commit-changes/managing-branches-within-your-repository#deleting-a-branch), [Git: inventario de worktrees](https://git-scm.com/docs/git-worktree), [Git: operación condicional con `--force-with-lease=<refname>:<expect>`](https://git-scm.com/docs/git-push).

## Liberación de lote `dev → main`

1. Preparar un PR de `dev` a `main` con alcance, migraciones, flags, SHA del candidato y evidencias. Probar el lote en QA en base aislada, incluida transición de esquema si aplica. Registrar HEAD de `dev`, base de `main` y SHA/árbol de la fusión de prueba. Antes de fusionar, volver a comparar esos datos; después verificar que el árbol del merge corresponde a lo probado. Si entra otro cambio al lote, revisar y revalidar el nuevo candidato.
2. Exigir aprobación explícita de publicación, CI y QA aplicables, y confirmar que `main` es la rama de producción. Usar **merge commit**, conservar `dev` y no hacer squash del lote ni borrarla: mantener la relación de ancestros para el próximo PR. No hacer push directo ni usar `vercel --prod` como flujo normal.
3. **Si hay migraciones:** no fusionar hasta comprobar que Vercel bloqueará la promoción hasta el `Production migration gate` del mismo SHA; si ese control no está confirmado, no publicar el lote ni por la interfaz ni manualmente. Una expansión previa autorizada debe ser compatible con la versión anterior, probada y con su registro verificado; no sustituye el control de publicación. Ver [guía de migraciones](../deploy-migraciones.md). No asumir que un CI verde ordena migración y despliegue.
4. Confirmar el SHA activo en Vercel, migración aplicable, smoke de producción y monitoreo. Un revert del código no revierte datos ni DDL. Reportar «integrado en dev», «fusionado a main» y «publicado y verificado» por separado.

## Política de tamaño y contexto

El objetivo **no** es maximizar el número de commits — es minimizar el trabajo innecesario de comprensión, integración y corrección.

- slices pequeños y cambios enfocados · evitar PRs innecesariamente grandes
- no acumular fases sin integrar
- dar al agente **solo** el contexto necesario; no obligarlo a reconstruir la historia completa del proyecto
- commits chicos = trazabilidad y recuperación, pero el tamaño del cambio relevante importa más que el conteo de commits

## Regla de integración

**No acumular fases terminadas sin integrar.** Si una fase depende de otra que todavía no puede integrarse, **declarar explícitamente la dependencia y usar stacked PRs encadenados**, en lugar de acumular deuda de integración silenciosa. Un stack explícito y documentado en los PRs es aceptable; un stack silencioso no.

## Notas

- **Squash es la práctica para ramas cortas, no para liberar el lote `dev → main`.** Con ramas de vida corta el squash deja de causar el problema de rebase (ya no hay commits compartidos entre ramas).
- Este flujo **no arregla** `Known Issues #20` (E2E flaky) — lo convive vía la regla de baseline del paso 6.
- **Fase con migración Prisma:** separar bootstrap de QA, actualización de esquema y liberación según la [guía de migraciones](../deploy-migraciones.md).

