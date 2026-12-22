# Backlog del proyecto

**Fuente de verdad: [GitHub Issues](https://github.com/casasleonj/bambu/issues).** Este archivo es solo un índice; no copies el detalle aquí.

## Reglas

1. Toda tarea nueva se registra como issue **antes** de empezar a trabajarla (la idea que surge en el chat también).
2. Todo PR de trabajo apunta a `dev` y referencia el issue con `Refs #N`. Solo usar `Closes #N` en el PR de lote hacia `main` (rama predeterminada) si debe cerrarse al fusionar. Si el criterio es estar en producción y verificado, dejar `Refs #N` y cerrar tras verificarlo.
3. Etiquetas: prioridad `P0` (dinero/integridad) · `P1` · `P2`; tipo `dinero`, `bug`, `tech-debt`; `decision-PO` = bloqueada hasta que el negocio decida.
4. Estado de cada issue (sin tablero, con etiquetas; una sola `estado:*` a la vez). **Lo hace cumplir el workflow `.github/workflows/backlog.yml`** (lógica y tests en `.github/scripts/`), no depende de que alguien se acuerde:
   `estado:pendiente` → `estado:en-curso` (al abrir el PR) → integrado en `dev` no significa cerrado ni publicado. El cierre corresponde al criterio del issue.
   `estado:bloqueado` = espera una decisión del PO u otra dependencia; al resolverla pasa a `estado:pendiente`.
5. Una fase = una rama = un PR (ver [Flujo de Entrega](agentes/flujo-entrega.md)).

## Qué automatiza el workflow Backlog

| Evento | Resultado |
|---|---|
| Issue abierto/reabierto sin `estado:*` | recibe `estado:pendiente` |
| Issue con varios `estado:*` | queda uno (`en-curso` > `bloqueado` > `pendiente`) |
| Issue cerrado | se le quitan los `estado:*` |
| PR abierto/editado/actualizado | **el check falla** si no cita un issue (`Closes/Fixes/Resolves/Refs #N`, rangos `#300–#305` válidos) salvo etiqueta `sin-issue`; los issues citados pasan a `estado:en-curso` |
| PR cerrado sin merge | los issues citados vuelven a `estado:pendiente` |
| PR fusionado | Los issues con `Refs` pueden volver a `estado:pendiente` si ya no tienen PR activos. No usar `Closes` hacia `dev`: GitHub no cierra y el script puede no limpiar `estado:en-curso`. |
| Barrido diario (11:37 UTC) | corrige cualquier issue abierto sin estado y lista los que siguen sin prioridad (red de seguridad si se perdió un evento) |
| Issue abierto sin `P0/P1/P2` | recibe `sin-priorizar`; al agregar la prioridad (o si el formulario la trae) se quita |
| PR que añade `TODO`/`FIXME`/`HACK`/`XXX` sin número de issue | **el check falla**, salvo `TODO(#123)` o `TODO-OK: motivo` en la descripción del PR (no aplica a `docs/`, `*.md` ni `.github/scripts/`) |

El workflow Backlog valida referencias. La protección vigente exige `CI gate (resumen)` en `dev` y `main`; verificar el ruleset antes de afirmar que Backlog es un check requerido adicional. Cumplir Backlog aunque no sea un requisito técnico separado.

## Cómo registrar un hallazgo o una funcionalidad nueva

Siempre en el momento en que aparece, aunque no se vaya a hacer ahora. Registrar no es implementar.

- **Desde el agente**: el skill `/hallazgo <descripción>` está disponible en `.agents/skills/hallazgo/` (agentes compatibles con Agent Skills), y `.claude/skills/hallazgo/` es un **symlink** a esa misma carpeta (igual que `jl`), así que hay una sola fuente y no puede desincronizarse. Busca duplicados, protege datos privados y clasifica el pendiente. En bugs de interfaz/UX, **exige intentar navegación real y segura** con Playwright, agent-browser o equivalente antes de declarar `REPRODUCIDO`; si no es posible, registra `NO VERIFICADO` sin inventar pruebas. Crea o vincula el issue sin implementar. Un hallazgo descubierto por el agente también se registra.
- **Desde GitHub**: New issue → formulario *Hallazgo* o *Funcionalidad* (`.github/ISSUE_TEMPLATE/`). La prioridad elegida en el formulario se convierte en etiqueta `P0/P1/P2`.
- **En el código**: un pendiente se escribe `TODO(#123)` con su issue. Sin número, el CI rechaza el PR.
- Prioridades: `P0` dinero, integridad o antifraude · `P1` afecta la operación diaria · `P2` el resto. Sin prioridad = `sin-priorizar` (visible, nunca perdido).

## Vistas útiles
- Sin priorizar: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Asin-priorizar>

- Pendientes: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Aestado%3Apendiente>
- En curso: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Aestado%3Aen-curso>
- Bloqueadas: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Aestado%3Abloqueado>
- Abiertas P0: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3AP0>
- Esperan decisión del PO: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Adecision-PO>
- Deuda técnica: <https://github.com/casasleonj/bambu/issues?q=is%3Aopen+label%3Atech-debt>
- Auditoría 2026-10-10 (28 hallazgos): <https://github.com/casasleonj/bambu/issues?q=label%3Aauditoria-2026-10-10>

## Auditoría 2026-10-10 (antes Known Issue #29 de `AGENTS.md`)

### P0 — dinero / antifraude
- #300 Venta libre sin gate de conciliación para ADMIN/ASISTENTE
- #301 Venta libre: comprador hardcodeado a `CONSUMIDOR_FINAL`
- #302 Detector de alertas ciego a ventas libres
- #303 No se puede anular una `VENTA_RAPIDA` pagada y no entregada
- #304 Venta rápida trunca el pago excedente en silencio
- #305 Cierre: comisiones/salarios restan de `netoCaja` (decisión PO)
- #306 Cierre: `CIERRE_HUECO` bloquea días sin operación (decisión PO)

### P1 — dinero / datos
- #307 `saldoFavor` se aplica automáticamente al crear pedido
- #308 Editar pedido no valida crédito
- #309 Roles inconsistentes pagar-fiado vs corregir abono (decisión PO)
- #310 `devolverStock` sin efecto en anular
- #311 F5 P1-B: disponibilidad no contempla `Sustitucion` (decisión PO)

### P2 — funcionalidad a medio camino
- #312 Pedidos V2: F10b nunca arrancó (decisión PO)
- #313 `impacto-ubicacion` sin UI
- #314 SLA "en ruta" y umbral de precio manual (decisión PO)
- #315 ¿`/repartidor` se fusiona con el Hub? (decisión PO)
- #316 Territorio F6: Zona con el planificador
- #317 4 epics de control operativo de Embarques (decisión PO)
- #318 `/repartidor` sin "marcar entregado" offline
- #319 `movimientos`: origen/destino sin validar

### P2 — deuda técnica y bugs
- #320 `playwright.test.config.ts` huérfano
- #321 4 tests de `prisma/__tests__` no corren en CI
- #322 Causa raíz de los 8 shards E2E rojos
- #323 `requestQueue` sin `userId`
- #324 Shim legacy de `syncQueue`
- #325 `DescuentoRepartidor.motivo` sin validar
- #327 Loop de redirección EMPACADOR/ENTUBADOR
- #328 Entidad `VentaLibre` inerte

### Otros issues abiertos previos
- #297 Rango de día Bogotá: ventana de 1 ms · #130 coordinación embarques · #39 CI E2E · #33 paginación de clientes
