# #1144 · Auditoría de solapamiento histórico

> **INVESTIGACIÓN. Cero cambios de código, contratos o cierres.** Base: `main@b5a268de`.
> Fuentes: 16 issues con sus 100 comentarios, PRs asociados y verificación directa del código.
> Método: cada afirmación de estado se comprobó con `git merge-base --is-ancestor`, lectura de `main` o ejecución de las funciones reales. Nada por memoria.

---

## 0. El hallazgo que reordena todo

**#885 ya resolvió esto.** Existe el diseño completo, con aprobación del PO, en el **PR #886**: 21 commits, +1.755/−95 en 39 ficheros, abierto desde el 19-nov.

- Estado: **abierto, en borrador, con conflictos** (`mergeable: false, dirty`).
- Alcance aprobado por el PO: autoridad compartida de ventas entregadas, NC de anulación informativa, NC de remanente no entregado no disminuye ventas, reversa de ventas anteriores por hecho reconocido, **cierre provisional** (`ventasEstado: PROVISIONAL`, `ventasTotalCertificado: null`), conciliación por pedido con `Historial` append-only.
- **No está en `main`**: `ConciliacionVentaCierre`, `ventasEstado`, `ventasTotalCertificado` → **0 archivos**.

**Consecuencia:** #1144 no debe rediseñar el modelo económico. Debe **retomar #886**. Cualquier propuesta mía que reinvente esa arquitectura es trabajo duplicado.

---

## 1. Matriz de solapamiento

### D · DECIDIDO E IMPLEMENTADO (verificado en `main`)

| # | Requisito de #1144 | Fuente | Decisión aprobada | Plan | PR / commit | Estado en `main` | Pruebas |
|---|---|---|---|---|---|---|---|
| 1 | El Dashboard reconoce ventas por **fecha de entrega** | **#650** | «vendido» va por el día en que se entregó, no por creación | #1029 HU-01 | **#884** merge 2026-11-20 | ✅ **EN MAIN** | `ventas-entregadas.repository.test.ts` |
| 2 | Unidades vendidas por **día de entrega real** | **#650** fase 2b | repartir unidades por `Historial`, no por acumulado | #1029 HU-01 | **#654** → `b91cd319` | ✅ `b91cd319` | suite cierre |
| 3 | Venta anulada **el mismo día** no suma ni resta | **#511** | no descontar dos veces; la NC del día es informativa | #1029 HU-01 | #511 cerrado | ✅ `notasCreditoSinAjusteVentas` | `cierre-adversarial-511-513` |
| 4 | NC de venta anterior **resta en el día de emisión** | **#511** | sí ajusta el día en que se emite, sin reescribir cierres | #1029 HU-01 | #511 cerrado | ✅ `notasCreditoVentasAnteriores` | `cierre-adversarial-511-513:80` |
| 5 | Reducción comercial **no es devolución física** | **#660** | no aumenta stock, no altera entregas ni cobros | — | **#659** → `5250975b` | ✅ | `reduccion-cumplimiento-stock-660` |
| 6 | Fiado de parcial exigible | **#656** | deuda = entregado − pagado, nunca negativa | #1029 HU-01 | **#659** | ✅ `leerExigibles` (`entregas-exigibles-db:35`) | `entregas-exigibles` |
| 7 | Balance operativo de hoy con arrastres y **puente por cohorte** | **#853** | tres grupos excluyentes + «entregado = pagado + por cobrar + por conciliar» | #1029 HU-04 | **#984** `c2f3af8`, **#994** `2a03ac7` | ✅ ambos en main | `pedidos-economia-hoy-853` |
| 8 | Fiado definitivo en el **corte operativo** (cierre o 00:00 Bogotá) | **#796** | no computa como fiado definitivo con jornada abierta | #1029 HU-01 | rama fusionada | ✅ `fiados-corte-operativo.ts` | `fiados-vigentes-reversion-796` |
| 9 | Digitales REPORTADO **no son dinero recibido** | **#1142** | `DISCREPANTE` tampoco cuenta | #1029 HU-01 | **#1149** → `17b1e978` | ✅ | `cierre-kpi-cobros` E2E |
| 10 | Cobro de pedido anterior **no es «venta de hoy»** | **#1143** | partir el bloque por fecha de entrega | #1029 HU-04 | **#1151** → `ab498070` | ✅ | `cobro-clasificacion` |
| 11 | Clasificador de cobros por **naturaleza y medio** | **#749** | dos ejes independientes + fechas | #1029 HU-01 | #796/#1143 | ✅ `cobro-clasificacion.ts` | `cobro-clasificacion.test` |

### P · DECIDIDO Y PENDIENTE DE IMPLEMENTAR

| # | Requisito | Fuente | Decisión | Plan | PR | Estado real | Brecha |
|---|---|---|---|---|---|---|---|
| 12 | **La venta del Cierre va por entrega efectiva, con reversas por procedencia** | **#885** | aprobada por PO el 19-nov, con cierre provisional | #1029 HU-01 | **#886** (abierto, borrador, `dirty`) | ❌ **0 archivos en main** | **es LA brecha** |
| 13 | NC de pedido **entregado y anulado el mismo día no resta** | **#885** | informativa | #1029 HU-01 | #886 | ❌ no en main | ver §2 |
| 14 | Reversa de venta anterior por **hecho reconocido**, no por monto | **#885** | no inferir de pagos/NC | #1029 HU-01 | #886 | ❌ no en main | — |
| 15 | **Cierre provisional** + regularización posterior trazable | **#885** | `ventasEstado: PROVISIONAL` | #1029 HU-01 | #886 | ❌ no en main | — |
| 16 | Conciliación por pedido con **Historial append-only**, revocable | **#885** | ADMIN declara con documento, sin certificar automático | #1029 HU-01 | #886 | ❌ no en main | — |
| 17 | Origen real de cada cobro por **medio físico y naturaleza** | **#749** | dos ejes + fechas (hecho, registro, cierre) | #1029 HU-04 | — | ⚠️ **parcial**: clasificador existe, falta desglose por medio de abonos | #749 abierto |
| 18 | Reporte de Ventas: **no atribuir pagos al día del pedido** | **#747** | usar `Pago.createdAt` | #1029 HU-01 | — | ❌ **sigue igual**: `route.ts:84` filtra por `pedido.fecha` | #747 abierto |

### X · NO DECIDIDO (requiere decisión de negocio)

| # | Requisito | Fuente | Qué falta decidir | Quién |
|---|---|---|---|---|
| 19 | **Reembolso** como hecho económico con fecha propia | #1029 HU-05 | el modelo **no tiene entidad de reembolso ni devolución física**; `NotaCredito` solo tiene `monto/motivo/fecha` | **PO** |
| 20 | **Devolución física** como movimiento de inventario con fecha | #1029 HU-05, #660 | idem: no existe entidad. Hoy solo se declara «no debe aumentar stock» | **PO** |
| 21 | Si la NC de una venta **pagada** debe registrar el efectivo a devolver | #511, #303 | hoy la NC de anulación usa `totalPagado`, no el valor comercial | **PO** |
| 22 | Consumidor legítimo de C5 (`totalVentas`) | #1144 | no participa en arqueo, neto de caja ni stock; nadie decide con ella | **PO** |

### O · OBSOLETO / YA NO APLICA

| # | Requisito | Fuente | Por qué |
|---|---|---|---|
| 23 | Mecanismo de reversa para VENTA_RAPIDA pagada y no entregada | **#303** | cerrado 2026-11-01: `Cancelar` emite la REVERSION; los `test.skip` ya no existen |
| 24 | Rediseño de UI para resolver clasificación de cobros | **#796** | **PO decidió NO cambiar UI** (23-nov): resolver en dominio y API |

---

## 2. Lo que verifiqué ejecutando, no leyendo

Ejecuté `resumirVentasCierre` (la función real de `main`) sobre el escenario exacto de #885:

```
Pedido creado AYER, entregado y anulado HOY, NC de $46.000 emitida hoy
  ventasDePedidosDelDia : 0
  notasCreditoAntes     : 46.000
  C5 totalVentas        : −46.000      ← NEGATIVO
```

**No es un problema de nombre: C5 produce un importe negativo.** El pedido anulado no entra como venta (correcto), pero su NC sí entra en `notasCreditoVentasAnteriores` porque filtra `pedido.fecha < inicio` — que es cierto (se creó ayer) aunque la venta nunca contó hoy.

Y el control, que sí debe restar:

```
Venta de hoy $20.000 + NC de pedido de ayer $10.000
  C5 totalVentas : 10.000              ← correcto
```

**Las dos ramas son indistinguibles para el código actual.** Ese es exactamente el defecto que #885 y el PR #886 resuelven clasificando cada NC por hecho comercial reconocido, no por `Pedido.fecha`.

---

## 3. Estado de los hallazgos propios

| ID | Hallazgo | ¿Vigente en `main`? | Fuente que ya lo cubre |
|---|---|---|---|
| **A5** | Nota + reducción comercial sobre el mismo pedido | ⚠️ sin test dedicado; `reduccion-cumplimiento-stock-660` cubre el adyacente | **#660** (decisión) + #885 (unicidad de NC) |
| **A6** | `ENTREGADO` sin cantidades se descarta | ✅ **vigente**: `unidades-entregadas-dia.ts:112` `if (total(acumulado) === 0) continue` | **ninguno**. #650 fase 2 lo ignoró; es brecha propia |
| **A11** | Cierre histórico + rótulo nuevo | ✅ vigente, localizado en `reporte/page.tsx:81` | ninguno; depende de la decisión de rename |

---

## 4. Veredicto

**#1144 no debe existir como issue independiente de conciliación.**

| Opción | Veredicto |
|---|---|
| Mantener #1144 como issue de conciliación | ❌ duplicaría #885, #1029 HU-01 y #749 |
| **Integrar en #885** | ✅ **recomendado** — es el mismo problema económico, con diseño aprobado y PR abierto |
| Integrar en #1029 | ⚠️ solo la parte de **presentación** (HU-04): qué nombre lleva cada cifra y qué ve el administrador |

**Propuesta concreta:** #1144 se cierra como **duplicado parcial de #885**, dejando vivo únicamente el eje de **nombres y presentación** (HU-04 de #1029), y conservando A6 como defecto independiente que nadie más cubre.

---

## 5. Lo único que queda pendiente de ti

Ninguna de estas cinco se puede recuperar de las fuentes:

1. **¿Reembolso y devolución física existen como hechos del negocio?** Si existen, hay que crear entidad y fecha propias. Si no existen, se documenta que una NC nunca implica salida de efectivo ni de inventario y no hace falta modelo nuevo.
2. **¿La NC de una venta pagada debe registrar el efectivo a devolver?** Hoy mezcla valor comercial con `totalPagado`.
3. **¿C5 tiene algún consumidor operativo?** No participa en arqueo, caja ni stock. Si no lo tiene, su lugar es una vista histórica.
4. **¿Se retoma el PR #886** (resolver conflictos y terminar los gates) o se cierra y se replantea?
5. **¿Los $198.600** se concilian con el export de solo lectura? Es lo único que falta para atribuirlos.

---

## 6. Lo que NO hice

- No modifiqué código, contratos ni cierres históricos.
- No reabrí decisiones tomadas (#511, #660, #796, #853, #1142, #1143).
- No propuse reconstruir lo que ya existe (`leerExigibles`, `cobro-clasificacion`, `fiados-corte-operativo`, `historial`).
- No pedí decisiones ya aprobadas por el PO.
- No atribuí los $198.600.
