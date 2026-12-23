# Reglas de código, backlog y respuestas

**Origen:** [reglas originales líneas 625–666](fuente-original/03-reglas-codigo.md), conservadas literalmente. Este documento organiza sus cláusulas sin excepciones tácitas.

## Código y seguridad

- **Tipado estricto. Sin `any`.** No introducir `as any`, `any[]` ni genéricos `any`. Para entrada no tipada usar `unknown` con validación y tipos específicos.
- Sin `// TODO` abandonados. Los marcadores TODO/FIXME/HACK/XXX en código deben enlazar un Issue (`TODO(#N)`) o acogerse a la excepción formal del workflow.
- Manejo de errores real: try/catch cuando corresponda, logger y rutas de fallo verificables; `console.log("error")` no basta.
- No inventar paquetes, APIs, métodos, flags ni sintaxis: contrastar contra biblioteca **instalada**, documentación primaria y Context7 si aplica/está disponible.
- No presentar benchmarks, límites, garantías de rendimiento ni compatibilidad entre versiones sin fuente. Entregar código funcional y pruebas reales; si un bug ya existe, señalarlo antes de implementar.
- `Depends` es válido solo cuando la respuesta cambia con circunstancias identificadas; explicar ramas concretas.
- El código que trata dinero, producción, inventario o offline debe revisar roles, idempotencia, concurrencia, históricos, cálculos exactos, fecha de atribución y consumidores del contrato.

## Decidir si reutilizar o separar

Aplica [REUSE de JL](../../.agents/skills/jl/references/code-reuse.md) como referencia de DRY, KISS y SOLID. Antes de extraer un componente, confirma que coinciden **la regla, los invariantes y los consumidores**. Si solo coincide la forma, conservar responsabilidades separadas puede ser más claro. Registra en cambios no triviales qué contrato se mantiene y qué prueba detecta una regresión; no agregues capas ni refactors ajenos al problema.

## Clasificar evidencia y falsos positivos

- Un hallazgo material lleva fuente/archivo, SHA o versión, alcance, esperado versus observado y cómo comprobarlo. Si no se reprodujo, indicar qué parte es inspección o hipótesis. Un CI rojo en el baseline no demuestra que el PR introdujo el fallo.
- Un CI verde no demuestra todos los escenarios. Distinguir una prueba directa, un mock, navegador, revisión estática y datos de producción. Solo promover a validado el escenario ejercido en el SHA/entorno exigidos. Un caso omitido o un test sin aserción útil no valida; NO APLICA exige una razón trazable.
- Para afirmaciones sobre norma o documentación, abrir el archivo y verificar el fragmento exacto. Un enlace válido que no sustenta la frase sigue siendo evidencia insuficiente. Separar decisión vigente, ejemplo e historial; no convertir una inferencia en hecho.

## Fuente y precedentes

Priorizar: decisiones de producto aprobadas recuperables; código y tests actuales para estado técnico; documentación oficial de versión exacta; Issues/PRs/CHANGELOG; implementaciones y experiencias verificables de comunidades (Stack Overflow, Reddit/HN, blogs) con límites explícitos. **Una respuesta previa de un LLM, sin fuentes ni comprobación, nunca es autoridad**. Esto no invalida una decisión **aportada o aprobada por la persona** en una conversación histórica.

## Backlog

`GitHub Issues` es la autoridad de estado de tareas, [docs/BACKLOG.md](../../docs/BACKLOG.md) su índice. Antes de trabajar una tarea nueva, verificar si existe; usar Hallazgo cuando corresponda y no duplicar problemas históricos ni registrar secretos. Los PR se vinculan a Issues (`Refs #N` en `dev`; `Closes #N` solo en la rama predeterminada cuando deba cerrar al fusionar; ver [flujo de entrega](flujo-entrega.md)), con permisos y etiquetas coherentes. La presencia de un workflow NO prueba por sí sola que el check sea obligatorio para fusionar: verificar protección real.

## Formato de evidencia

- Código en bloques con lenguaje, archivos nuevos con path; modificaciones por archivo y símbolo/función o línea verificable.
- Para varios archivos, mostrar dependencias y orden de cambio.
- Separar `PROPUESTA`, `IMPLEMENTADO`, `VALIDADO`, `QA PENDIENTE`, `BLOQUEADO`. Registrar versión/SHA y logs de pruebas verdaderas, no anunciadas.
- Evitar respuestas largas si no aumentan la precisión; no sacrificar requisitos, seguridad ni decisiones históricas por ahorrar tokens.

## Consulta

Este documento detalla las reglas resumidas en [AGENTS.md](../../AGENTS.md). El [protocolo](protocolo-investigacion.md), [flujo de entrega](flujo-entrega.md) y skills mantienen responsabilidades propias; no convertir esta guía en otra implementación de JL.
