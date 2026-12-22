# Guía de navegación de agentes · Agua Bambú

**Propósito:** ayudar a Codex, Claude Code, OpenCode y agentes compatibles a recuperar solo la evidencia necesaria, conservando las decisiones y el flujo ya establecidos.

## Lectura automática y lectura dirigida

- [`../../AGENTS.md`](../../AGENTS.md) contiene el **núcleo obligatorio**. No necesita cargar los otros archivos para comprender aprobaciones, riesgos, tipado y jerarquía.
- [`protocolo-investigacion.md`](protocolo-investigacion.md) es **canónico** para investigar, refutar, planificar y, solo con autorización, ejecutar R3. Resolución PO del problema #704.
- [`flujo-entrega.md`](flujo-entrega.md) es **canónico** para ramas, fases, CI, QA, migraciones, merge, integración y rollback.
- [`reglas-codigo.md`](reglas-codigo.md) conserva convenciones de código, fuentes y contrato de respuesta.
- [`presupuesto-y-contexto.md`](presupuesto-y-contexto.md) es **canónico** para coste: escalón más barato primero, el gasto alto se consulta al PO, patrón plan-caro/ejecución-barata, y cuándo y qué compactar sin perder contexto.
- [`contratos-saldo-favor-696.md`](contratos-saldo-favor-696.md) preserva **las decisiones de #691 y #696 añadidas en main después del snapshot original**, sin autorizar sus rebanadas futuras ni borrar el registro de fuente.
- [`contratos-tecnicos.md`](contratos-tecnicos.md) indica dónde consultar decisiones técnicas y cómo verificar el SHA pertinente.
- [`indice-historico-49.md`](indice-historico-49.md) indexa 49 registros históricos con sus anclas (los números 13, 43 y 45 se repiten).
- [`historial-y-trazabilidad.md`](historial-y-trazabilidad.md) dirige a 49 bloques de incidentes y contratos históricos, sin declarar automáticamente obsoleto o vigente ninguno.
- [`reparto-fases-y-modelos.md`](reparto-fases-y-modelos.md) fija qué CLI y modelo usa cada fase, cómo se pasan los artefactos entre agentes y dónde viven las decisiones compartidas. **Propuesta operativa**: no sustituye `AGENTS.md` ni el protocolo.
- **CI por tipo de cambio (#778):** la clasificación y sus excepciones exactas viven en [flujo-entrega.md](flujo-entrega.md) §6 y se comprueban contra el clasificador vigente. Un cambio declarativo no valida por sí solo el comportamiento de un agente: queda `QA AGENTE PENDIENTE` si falta evidencia conductual.
- [`auditoria-2026-11/`](auditoria-2026-11/README.md) contiene matriz, evidencia, limitaciones de pruebas por agente y gate, no es documento normativo.

## Skills existentes

- **JL:** [`../../.agents/skills/jl/SKILL.md`](../../.agents/skills/jl/SKILL.md). Selección de INVESTIGAR, IMPLEMENTAR, VALIDAR, COMPLETO, LOTE, instalación; ESC/SYN/XMOD/REUSE/DOC, escenarios y progresos. Sus referencias solo se leen en el momento pertinente.
- **Hallazgo:** [`../../.agents/skills/hallazgo/SKILL.md`](../../.agents/skills/hallazgo/SKILL.md). Registro de incidencias y funcionalidades con deduplicación, prioridad y privacidad; registro **no** equivale a implementación.
- **Claude Code:** `CLAUDE.md` importa `AGENTS.md`, y las skills .claude son compatibles con el repositorio; no asumir que el enlace se ejecutó por existir.
- **OpenCode:** `opencode.json` carga reglas del repo; `.opencode/prompts/protocolo.txt` apunta a un único protocolo canónico en vez de mantener una implementación contradictoria.
- **Codex:** usa `AGENTS.md` en raíz y `.agents/skills/`; para evidencia conductual real se necesitan registros de CLI.
- **Investigación:** [`../../.agents/skills/research-codex/SKILL.md`](../../.agents/skills/research-codex/SKILL.md) y comando `/research`. El identificador histórico se conserva por compatibilidad. El método es obligatorio cuando aplica; Codex CLI no lo es. No autoriza implementar.

## Autoridad y conocimiento

1. El **Contexto Maestro vigente y los Planes Maestros aprobados** gobiernan producto. Documentos privados no aparecen automáticamente en GitHub público. Si no se pueden consultar legítimamente, reportar esa limitación, no reproducirlos en público.
2. Aplicar la regla de SHA de [AGENTS.md](../../AGENTS.md): distinguir integración, evidencia del candidato y despliegue comprobado. Notas e informes antiguos no prueban esos estados.
3. Conversaciones históricas, incidentes y planes son evidencia y decisiones rastreables, no meras opiniones ni aprobaciones automáticas.
4. Especificaciones y skills de terceros son soporte de implementación, nunca sustituto de la autoridad del PO.
5. Fuentes externas y comunidad ayudan a investigar alternativas, no convierten patrones ajenos en reglas comerciales locales.

## Contratos locales junto al código

Se han colocado seis `AGENTS.md` acotados por directorio, en `src/app/api/`, `src/lib/`, `src/components/`, `src/modules/`, `prisma/` y `e2e/`. Incluyen criterios críticos de seguridad, dinero, UX, migraciones y QA extraídos del texto anterior y siempre sujetos a verificación en el SHA pertinente y a las decisiones vigentes de producto.

Para Claude Code, `.claude/rules/*.md` usa `paths:` para indicar cuándo recuperar la guía local; para Codex/OpenCode los `AGENTS.md` anidados son los mecanismos nativos de instrucción por ámbito. Son mecanismos de **descubrimiento**, no prueba de obediencia. `scripts/auditoria-agentes/check_scoped_rules.py` verifica rutas y normas críticas, no rendimiento de agentes.

## Reconciliación semántica en curso

- [Catálogo de contratos con condiciones y excepciones](contratos-operativos.md), con vigencia aún por comprobar.
- [Reconciliación documentada del PR #718](auditoria-2026-11/RECONCILIACION_SEMANTICA_PR718.md), con pendientes diferenciados de cláusulas descompuestas.

- [Comparación puntual con código main](auditoria-2026-11/CONTRASTE_MAIN_VERIFICADO_PR718.md): 22 hallazgos técnicos con SHA, evidencia, limitaciones y distinción entre histórico y código.

## Invariantes de la reestructuración

El [snapshot original de seis partes](fuente-original/) conserva **todo el `AGENTS.md` anterior**, incluyendo el protocolo viejo que tenía el conflicto #704. Es **evidencia histórica** y no debe ser leído como autoridad paralela a las guías canónicas. El verificador CI exige identidad byte-a-byte de su concatenación respecto al blob Git `4182d57064c7f89c2eea39e86d1e0b469179bb06`.

Separar **contenido preservado** de **conducta realmente probada**: la equivalencia de bytes del snapshot no prueba que un agente haya cargado una referencia. La auditoría de activación continúa explícita.

### Comprobación de contexto en Hermes

- Antes de aceptar un resultado de Hermes, registra versión efectiva de Hermes, checkout aislado y SHA. Distingue el directorio de contexto del agente del directorio en el que ejecutó una herramienta. Trabajar en un subdirectorio solo con comandos no acredita que el agente cargó su regla local al iniciar.
- En [Hermes v1.0.7, cargador local](https://github.com/NousResearch/hermes-agent/blob/v1.0.7/agent/prompt_builder.py#L1679-L1710), la búsqueda de `AGENTS.md` sigue la cadena raíz → directorio de contexto, no todos los subdirectorios. `.hermes.md` / `HERMES.md` pueden tomar prioridad y `AGENTS.override.md` puede sustituir el archivo de su directorio. Revisar la procedencia del contexto; si el proceso es remoto/aislado, no inferir que cargó el checkout local.
- Si el agente no cargó una regla aplicable al archivo de trabajo, debe leerla explícitamente antes de actuar y registrarla como lectura dirigida, no como descubrimiento automático. Evidencia mínima: SHA, directorio efectivo, reglas que entraron y decisión ante un caso sin respuesta sugerida. Ver un archivo en disco no certifica conducta ni cumplimiento.
