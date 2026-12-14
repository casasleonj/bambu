# #614 F4 · Quién registró la entrega, bajo «Entregado» · INVESTIGACIÓN (JL COMPLETO)

Estado: `INVESTIGADO · ESPERA_APROBACIÓN` (plan + maqueta PC/móvil). Sin código de producto. Base: `main@09976bb`. Todo es **lectura de código**; NO VERIFICADO en navegador ni con datos reales.

## Limitaciones declaradas
- `codex` CLI no existe en este entorno: no se ejecutó R1/R2 externo (#704). Iteración interna sobre código y decisiones del issue.
- Contexto Maestro no accesible; se usan solo las decisiones del PO escritas en #614 (18/11, 25/11, 14/12) y #865.

## Ya resuelto en main (no se rehace)
- #1014: línea de tiempo de Fiados (creó / entregó / pago), desglose por producto, filtro «Entregado por» por ID, totales clientes·pedidos·importe, antes de agrupar. #1020: sin fila «Autorizó el fiado» mientras no se guarde el dato.
- Pendiente de #614 (checklist del 25/11): QA en navegador real, «Convertir» (depende de #865, P0 en curso) y esta fase F4 (decisión PO 14/12).

## Hechos (código de main)
| ID | Hecho | Fuente |
|---|---|---|
| H1 | La tarjeta «Entrega» del detalle sale de `lineaDeTiempo()`; el paso «Entregado» tiene `detalle: null`, «Creado» tiene `por {creadoPor}`. | `pedido-detalle/derive-detalle.ts` (`lineaDeTiempo`) |
| H2 | El pie del detalle muestra «Entregado por {nombreRepartidor}» (quien entregó físicamente, `entregadoPorId`) y «Registrado por {creadoPor}», que es **el creador del pedido** (`createdBy`), no quien registró la entrega. Rótulo ambiguo. | `pedido-detalle.tsx:492-497`, `api/pedidos/[id]/route.ts:292` |
| H3 | Cada entrega escribe auditoría `Historial` (`accion UPDATE`, `datos.accion` `ENTREGA`/`ENTREGA_OFICINA`) con `usuarioId: input.actorId` = quien ejecutó el registro, y `consultaEntrega.repartidorId` = quien entregó. | `EntregarPedidoUseCase.ts:426-466` |
| H4 | `leerEntregasConsulta` ya lee esas filas de `Historial` pero **no selecciona `usuarioId`**; no expone el registrador. Fuentes `MOVIMIENTO` (movimiento de embarque sin espejo de auditoría) e `HISTORICO` (acumulado) pueden no tener registrador. | `entregas-consulta.ts` |
| H5 | `Historial.usuarioId` es `String?` sin relación Prisma: el nombre se resuelve con una consulta por lote a `User`. | `schema.prisma:2895` |
| H6 | `GET /api/pedidos/[id]` no llama hoy a `leerEntregasConsulta`; `entregaResumen` solo trae fecha/GPS/foto. | `api/pedidos/[id]/route.ts:189-196` |
| H7 | Ningún PR abierto toca esta tarjeta ni este lector (revisado 14/12). | `gh api pulls` |

## Diseño propuesto (convergencia: CONDICIONADA)
1. **Lector (aditivo, REUSE):** `EntregaConsulta` gana `registradoPorId?: string | null` desde `Historial.usuarioId` en las fuentes AUDITORIA/HISTORICO; MOVIMIENTO queda `null` (no se inventa). Campo opcional: los consumidores actuales (comisión, dashboard, Hub, Fiados) no cambian.
2. **API de detalle:** para pedidos con entrega, una llamada por lote al lector + una consulta de nombres a `User` por ID (sin exigir activo). Emite `entregasRegistro[]` `{ fecha, registradoPor: {id,nombre} | null }`.
3. **UI:** bajo «Entregado · fecha hora» → `por {nombre}` con el mismo estilo que «Creado». Parcial/múltiple: un renglón por evento. Sin evidencia: «registrador no consta». Detalle general (no solo Fiados).
4. **Sin tocar dinero ni reglas de entrega.** Solo lectura.

## Escenarios (ESC-2)
| ID | Situación | Debe ocurrir / no | Certeza |
|---|---|---|---|
| F1 | Pedido #1963: entregó Germain, registró Jhonnatan, creó Jhonnatan | «Entregado · 07/12 11:12 a. m.» + «por Jhonnatan»; el pie sigue «Entregado por Germain Leon» | PROPUESTO; el nombre esperado depende de H3, **a verificar con el dato real** |
| F2 | Venta en punto: Lilia entrega y otra persona registra | Dos nombres distintos; no se sustituye al que entregó por el que registró | CONFIRMADO (14/12 y 25/11) |
| F3 | Entrega parcial en dos eventos con dos registradores | Un renglón por evento con su fecha y su registrador | CONFIRMADO |
| F4 | Pedido legado sin auditoría v1 / movimiento sin espejo | «Registrador no consta»; nunca se usa el creador ni el repartidor como sustituto | CONFIRMADO |
| F5 | Registrador desactivado o borrado lógico | Aparece por nombre (resolución por ID sin condición de activo) | PROPUESTO |
| F6 | Entrega registrada offline y sincronizada después | `usuarioId` = quien sincroniza; verificar que sea el dueño del evento (AGENTS §5, offline) | A VERIFICAR |
| F7 | Entrega anulada / reversada | No mostrar registrador de un evento anulado como vigente | A VERIFICAR |
| F8 | Rol que hoy no ve actores en Fiados (`puedeVerActoresFiados`) | Mismo criterio de visibilidad en el detalle | PROPUESTO, decisión PO |
| F9 | Pie «Registrado por {creador}» junto a «por {registrador}» | Riesgo de confusión (H2) | PENDIENTE-PO (Q1) |

## Refutación
- *Usar `createdBy` como registrador:* falso; coincide por casualidad en #1963 y se rompe con ventas en punto (F2).
- *Usar `entregadoPorId`:* es quien entregó, no quien registró; el PO lo pidió separado.
- *N+1 en lista:* solo se invoca en el detalle (1 pedido); Hub/Fiados no cambian.
- *Regresión de consumidores del lector:* campo opcional y aditivo; prueba que los existentes no cambian.
- *Datos reales:* hasta ver el pedido #1963 en una base real, F1 es hipótesis (no se accede a producción).

## Preguntas materiales para el PO
- **Q1:** Renombrar el pie «Registrado por X» (hoy = creador) a «Creado por X» para que no se confunda con el nuevo «por X» de la entrega. Recomendado: sí.
- **Q2:** ¿Quién ve el registrador? Recomendado: los mismos roles que ya ven actores en Fiados (ADMIN/ASISTENTE/CONTADOR según `puedeVerActoresFiados`); repartidor no.

## Plan de pruebas
Unitarias del lector (campo nuevo, fuentes sin registrador, regresión de los consumidores), de la composición del paso «Entregado», integración con Postgres real del endpoint, y **QA en navegador** (login ADMIN, pedido entregado con registrador distinto del creador, parcial, legado, recarga, móvil 390 px).

## Cierre del modo
`INVESTIGADO` · `ESPERA_APROBACIÓN` (maqueta: `docs/agentes/maquetas/614-f4-actor-registro-entrega/index.html`). Nada implementado. #865 («Convertir») sigue como dependencia separada.
