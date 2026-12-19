---
name: research-codex
description: "Investiga en solo lectura con cualquier agente autorizado. Contrasta código, fuentes, alternativas y adversariales. No implementa."
metadata:
  display_name: "Investigación en solo lectura"
  version: "1.1.0"
---

# Investigación en solo lectura

El nombre `research-codex` sigue por compatibilidad. El método del [protocolo #704](../../../docs/agentes/protocolo-investigacion.md) aplica sin obligar a una herramienta: Hermes, Codex CLI, Claude Code u OpenCode pueden investigar si están autorizados, verifican las fuentes y no escriben código. El PO decide producto y negocio. Para implementación o QA se conservan los roles y aprobaciones del repositorio.

## Cómo se ejecuta

1. Usar [JL en modo INVESTIGAR](../jl/SKILL.md): identificar issue, SHA y alcance, recuperar la ficha vigente, decisiones, código y pruebas. Cargar solo referencias pertinentes; no duplicar el flujo de JL.
2. Elegir un agente con acceso de solo lectura y fuentes primarias. Si Codex CLI no está disponible, usar otro agente autorizado; no saltarse el sandbox ni sustituir trazas por afirmaciones.
3. Cuando el trabajo puede terminar en código de producto o migraciones, ejecutar las tres iteraciones R1 + R2 del protocolo #704. Cada vuelta registra fuentes, refutación, cambios materiales y lo no verificado. R3 requiere la aprobación aplicable.
4. Registrar herramienta y modelo reales, evidencia de cada ronda y el siguiente paso. Si algo no se pudo comprobar, marcarlo `NO VERIFICADO`. Una opinión del modelo no cuenta como fuente.

Ejemplo **opcional** con Codex CLI dentro de un repositorio:

```sh
codex exec --sandbox read-only "<pregunta>"
```

Con otro agente, aplicar la restricción equivalente de solo lectura. No enviar credenciales ni datos de clientes a herramientas externas.

## Qué es investigar aquí (no es inventar)

Casi nada es nuevo. Antes de proponer, averiguar **cómo se resolvió ya el mismo
problema**:

1. **Precedente de la comunidad** — cómo lo hacen proyectos mantenidos, issues
   cerrados, foros y blogs técnicos con datos.
2. **Precedente de empresas grandes y de industria** — el patrón que sobrevivió a
   escala, no el tutorial.
3. **Comparación explícita**: similitudes con nuestro caso, diferencias que
   importan, y qué parte es transferible.
4. **Adaptar, no copiar**: tomar la idea y ajustarla a nuestras invariantes
   (dinero, multi-rol, offline, auditoría). Copiar sin adaptar es un riesgo
   sistémico, no una solución.

El objetivo es reforzar la idea con evidencia ajena o descartarla antes de escribir
código, no producir una propuesta original.

## Fuentes: verificables y confirmadas

- Toda afirmación de una investigación lleva **fuente con URL y fecha de consulta**.
- Distinguir siempre: **documentación oficial** de la versión instalada vs.
  **consenso de comunidad** vs. **opinión de un blog** vs. **lo que no se pudo
  confirmar**. Una respuesta de otro LLM no es prueba (`AGENTS.md` §1.4).
- Si una fuente no se pudo abrir o no existe la versión citada, decirlo: eso es
  `NO VERIFICADO`, no una fuente.
- Prohibido inventar benchmarks, porcentajes de ahorro, versiones o límites.

## Modelo y esfuerzo: no se quema presupuesto

**Regla dura: nunca se arranca en un modelo caro.** Todo empieza en el escalón más
barato que pueda hacer el trabajo, y se sube solo cuando hay una señal concreta.

| Trabajo | Escalón | Motivo |
|---|---|---|
| Extraer, ordenar, resumir fuentes, clasificar | más barato disponible, effort alto | volumen alto, juicio bajo |
| Comparar alternativas, refutar, redactar conclusión | modelo autorizado con capacidad suficiente, esfuerzo medio | menor coste que preserve el criterio |
| Fuentes contradictorias, adversariales finos, diseño entrelazado | modelo autorizado, esfuerzo alto cuando haga falta | subir solo con señal |
| `xhigh` / `max` / modelo tope de gama | **requiere preguntar al PO** | coste alto, retorno decreciente |

**Señales que justifican subir** (una basta, y se dice cuál):

1. Dos intentos en el escalón actual no convergen o se contradicen.
2. La respuesta ignora una restricción que ya estaba en el prompt.
3. Hay que razonar sobre varias invariantes entrelazadas (dinero, roles, offline).
4. El fallo es sutil y no se reproduce con la evidencia disponible.

**Antes de gastar en el escalón caro, se pregunta al PO con opciones y coste:**

```
Esto no converge en <modelo/effort actual>. Opciones:
 A) Seguir barato, más iteraciones — coste bajo, puede no resolver.
 B) Subir a <modelo>+<effort> solo para esta pregunta — coste alto, una vez.
 C) Partir el problema en preguntas más pequeñas en el modelo barato — coste bajo,
    más tiempo.
Recomiendo C; si falla, B.
```

Esperar la respuesta. No decidir por cuenta propia un gasto alto, y no usar el
modelo caro «por si acaso» ni para todo el flujo.

- Registrar el modelo y el esfuerzo efectivos con la evidencia que ofrezca la herramienta; no inferirlos del texto de la respuesta.
- Cachear el contexto y no repetir la misma investigación ahorra más que bajar un
  nivel: el coste real depende del contexto y las herramientas, no solo del effort.
- El ahorro se mide, no se promete: si no hay medición, se dice `sin medir`.

## Documentación al día cuando se toca código

Investigar sin mirar la versión instalada produce APIs inventadas. Antes de
proponer cualquier llamada a librería, framework, SDK o API externa:

- **Context7** si está disponible (`DOC-1` al proponer, `DOC-2` al implementar),
  según `jl/references/engineering.md` §Context7.
- **Documentación primaria de la versión instalada**, y el `package.json` /
  `node_modules/<pkg>` real. En este repo, además, `node_modules/next/dist/docs/`:
  el Next.js instalado no es el del entrenamiento (`AGENTS.md` §5).
- Si Context7 y la documentación primaria discrepan, manda la primaria de la
  versión instalada y se registra la discrepancia.

## Sin ambigüedad, sin sesgo, sin duplicar lo que ya existe

- **Cero ambigüedad**: cada propuesta dice qué cambia, qué no, para qué rol, con
  qué datos, y qué NO se puede afirmar. Si queda una decisión abierta, se nombra
  como decisión, no se esconde en el texto.
- **Sesgos a declarar**: el que escribe, el de la fuente, el de la muestra. Una
  recomendación basada en un blog no pesa como la documentación oficial.
- **Adversariales y convergencia**: el bucle de refutación, los estados
  `CONVERGENCIA DE DISEÑO / CONDICIONADA / BLOQUEADA` y el criterio de parada **no
  se redefinen aquí**: están en `jl/references/convergence.md`. Esta skill los usa,
  no los duplica.

## No duplicar skills existentes (ahorro de tokens)

Antes de escribir un procedimiento nuevo, comprobar si ya existe:

| Necesidad | Dónde está ya |
|---|---|
| Registrar un hallazgo, bug o funcionalidad | `.agents/skills/hallazgo/` |
| Investigar → plan → implementar → validar | `.agents/skills/jl/` (`workflow.md`) |
| Adversariales, convergencia, criterio de parada | `jl/references/convergence.md` |
| Documentación de API de terceros | `jl/references/engineering.md` (Context7) |
| QA en navegador | `.agents/skills/qa-navegador/` |
| Comunicación con el PO, ejemplos cotidianos | `jl/references/comunicacion-usuario.md` |

Esta skill **solo** añade el enrutamiento independiente de proveedor, la exigencia de fuentes y la elección de modelo/esfuerzo. Si algo ya está resuelto arriba, se enlaza y no se
reescribe: duplicar reglas las desincroniza y gasta contexto en cada lectura.

## Qué debe devolver una investigación

1. **Pregunta reformulada** y supuestos que se están asumiendo.
2. **Opciones con trade-offs**, no una sola respuesta cómoda.
3. **Casos adversariales**: qué la rompe, qué no se contempló.
4. **Evidencia y fuentes** con versión cuando aplique (documentación oficial de la
   versión instalada, no de la de entrenamiento).
5. **Qué NO se puede afirmar** con la información disponible.
6. **Siguiente paso propuesto**, explícitamente marcado como propuesta.

## Límites que no se relajan

- Investigar **no autoriza** escribir código ni ejecutar R3 (`AGENTS.md` §3).
- Una respuesta de otro LLM **no es prueba** por sí misma (`AGENTS.md` §1.4): las
  afirmaciones sobre el repo se verifican contra el SHA acordado (`dev` para integración, `main`/SHA activo para producción), y las de terceros
  contra documentación oficial.
- Ningún agente decide producto ni negocio; si la pregunta es de negocio, se escala al
  PO en vez de resolverla.
- No se registran secretos, datos de clientes ni credenciales en el prompt ni en
  el Issue resultante.

## Cuándo NO usarlo

- Consulta trivial que se responde leyendo el repo (`grep`, `gh issue view`).
- Bug con reproducción clara: es `/hallazgo` + `/jl`, no research.
- Decisión ya tomada y documentada: se aplica, no se reabre sin evidencia nueva.

## Registro

Si la investigación produce una decisión o un cambio de alcance, se registra como
Issue con `/hallazgo` (o se comenta en el existente) citando el modelo que la
produjo y las fuentes. La conversación no es el registro.
