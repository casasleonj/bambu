---
description: Investigación de solo lectura antes de decidir (ideas, funcionalidades, adversariales, comparaciones)
argument-hint: "[pregunta o issue a investigar]"
---

Investiga `$ARGUMENTS` siguiendo `.agents/skills/research-codex/SKILL.md` y el protocolo #704.

1. Recupera primero las decisiones, el issue, el código y las pruebas del SHA acordado. No reinvestigues lo ya resuelto sin evidencia nueva.
2. Usa cualquier agente autorizado con acceso de solo lectura. Codex CLI es opcional: si falla o está limitado, usa otra vía autorizada sin relajar el sandbox. Si no puedes verificar el código o una fuente, regístralo como NO VERIFICADO.
3. Para cambios potenciales de producto o migraciones, aplica las tres rondas R1+R2 sin escribir código; compara alternativas, fuentes oficiales de la versión instalada y escenarios adversariales. Registra el aporte de cada ronda, herramienta/modelo efectivos, evidencia, limitaciones y siguiente paso.
4. Contrasta con el SHA de la rama pertinente: `dev` para integración, `main`/SHA activo para producción. No trates la respuesta de un modelo como prueba.

No implementes nada aquí. R3 va después de las rondas y la aprobación aplicable.
