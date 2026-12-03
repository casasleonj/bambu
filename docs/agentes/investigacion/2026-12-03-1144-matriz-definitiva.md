# #1144 · Matriz definitiva de conceptos, fuentes y consumidores

> **INVESTIGACIÓN. Ninguna fórmula se modifica.** Estado: esperando aprobación.
> Base: `main@6f602343`. Maqueta de interfaz: `nombres-1144.png`.
> Sustituye al documento `2026-12-03-1144-alternativa-c.md` en su parte de propuesta; lo conserva como historial del diagnóstico.

---

## 0. La directriz del PO, en una frase

> «El test #853 debe proteger la relación matemática entre métricas diferentes, pero **no justificar que dos métricas diferentes aparezcan bajo el mismo nombre**.»

Eso resuelve el falso dilema: **no hay que elegir**. El criterio 2 (una fuente canónica por fecha de entrega) y el criterio 3 (mismo nombre = mismo número) no compiten: **cooperan**. El test #853 sigue siendo válido porque protege una relación matemática real entre métricas distintas; lo que se corrige es que hoy **se llaman igual**.

---

## 1. Matriz de conceptos (verificada contra el código)

Cada fila está comprobada en `main@6f602343`. La columna «fórmula actual» es literal.

| # | Concepto | Fuente real | Reconoce por | Fórmula exacta hoy | Campo |
|---|---|---|---|---|---|
| C1 | **Ventas entregadas del día** | `leerVentasEntregadasDia` | fecha de **entrega** (`Entrega.fecha`) | Σ cantidad entregada × precio aplicado a esa entrega | Dashboard `ventas.total` |
| C2 | **Comprometido del día** | `Pedido` de esa fecha | fecha del **pedido** | Σ `Pedido.total` | `valorComercialPedidosDelDia` |
| C3 | **Entregado de pedidos del día** | `Pedido` de esa fecha | fecha del **pedido** | Σ `valorEntregadoPedidoCentavos(p)` | `ventasDePedidosDelDia` |
| C4 | **Devoluciones de pedidos anteriores** | `NotaCredito` con `pedido.fecha < inicio` | fecha de **emisión** de la nota | Σ `NotaCredito.monto` | `notasCreditoVentasAnteriores` |
| C5 | **Ventas netas del día** (hoy llamado «Ventas del día») | — | — | **C3 − C4** | `totalVentas` |
| C6 | **Cobrado hoy** (verificado) | `Pago` + `Abono` | fecha de **captura** (`createdAt`) | efectivo+transferencia+nequi+daviplata, solo `CONFIRMADO` | `cobroVentasHoy` + `cobroCartera` |
| C7 | **Fiado al corte** | `leerExigibles` | al **consultar** | Σ exigible de pedidos de esa fecha | `fiado` |
| C8 | **Pagado acumulado (cohorte)** | `Pedido` de esa fecha | fecha del **pedido** | Σ `Pedido.totalPagado` | `cobrado` |

**Verificado en `cierre-totales.ts:35-44`:**

```ts
valorComercialPedidosDelDia   // C2: Σ Pedido.total
ventasDePedidosDelDia         // C3: Σ valorEntregadoPedidoCentavos
notasCreditoVentasAnteriores  // C4: notas de pedidos con fecha < inicio
totalVentas = ventasDePedidosDelDia − notasCreditoVentasAnteriores   // C5
```

**Verificado en `cierre-resumen.ts:189-191`:** `cobrado` = Σ `Pedido.totalPagado` (C8) — **cohorte por fecha de pedido, no caja**. No es lo mismo que `cobroVentasHoy` (C6).

---

## 2. El defecto, reducido a su forma mínima

| | Cifra 2-dic | Campo | Se llama |
|---|---|---|---|
| Dashboard | **$962.700** | C1 | «Ventas del Día» |
| Cierre | **$764.100** | C5 | «Ventas del día» |

**C1 ≠ C5. Se llaman igual.** Eso es todo. No hay ningún cálculo mal.

`dashboard-client/index.tsx:285` y `cierre-kpi-grid.tsx:40` — dos rótulos casi idénticos, dos fórmulas distintas, cero indicación visible al usuario salvo un tooltip.

---

## 3. Matriz de nombres propuestos

| Concepto | Nombre actual | **Nombre propuesto** | ¿Cambia la fórmula? |
|---|---|---|---|
| C1 | «Ventas del Día» (Dashboard) | **Ventas entregadas** | No |
| C2 | «Valor comercial de los pedidos» | **Comprometido** | No |
| C3 | «Ya entregado de esos pedidos» | **Entregado de pedidos del día** | No |
| C4 | «− Notas de crédito de pedidos anteriores» | **Devoluciones de días anteriores** | No |
| C5 | **«Ventas del día»** (Cierre) | **Ventas netas del día** | No |
| C6 | «Cobrado hoy» | **Cobrado hoy** (sin cambio) | No |
| C7 | «Quedó fiado» | **Fiado al corte** | No |
| C8 | «Cobrado» (interno) | **Pagado acumulado (cohorte)** | No |

**Solo cambian etiquetas. Ni una fórmula, ni una consulta, ni un test de cálculo.**

---

## 4. Fechas de reconocimiento (la raíz del problema)

| Fecha | Qué reconoce | Conceptos |
|---|---|---|
| **Entrega** (`Entrega.fecha`) | lo que salió físicamente | C1 |
| **Pedido** (`Pedido.fecha`) | lo que se comprometió | C2, C3, C5, C8 |
| **Emisión de nota** | la devolución | C4 |
| **Captura de pago** (`Pago.createdAt`) | el dinero que entró | C6 |
| **Al consultar** | la deuda vigente | C7 |

**Regla: dos conceptos con fechas de reconocimiento distintas no pueden compartir nombre.** C1 (entrega) y C5 (pedido) lo hacían.

---

## 5. Ajustes: cómo se presentan

```
Ventas brutas (C1, entregado)
  − Devoluciones de días anteriores (C4)     ← línea propia, con pedido de origen
  = Ventas netas (C5)
```

- La nota **nunca** se resta de forma opaca dentro de un total.
- Cada devolución conserva `NotaCredito.pedidoId` → se puede abrir el pedido original.
- C4 hoy **solo** recoge notas de pedidos con `fecha < inicio`. Las del mismo día **ya están fuera** de C3 (el pedido está anulado y no entra) — por eso `notasCreditoSinAjusteVentas` existe: para decir «de estas notas, estas ya estaban descontadas». **Ese mecanismo ya evita el doble descuento (invariante I1).**

---

## 6. Consumidores de cada campo

| Campo | Consumidor | Riesgo de renombrar |
|---|---|---|
| `totalVentas` | `cierre-kpi-grid.tsx:43,153,159` · `cierre-header.tsx` · `reporte/page.tsx:81` · snapshot `CierreDia.reporte` | **Alto**: el nombre cambia, el campo no. Ver aviso A11 abajo |
| `valorComercialPedidosDelDia` | `cierre-kpi-grid.tsx:155` · `reporte/page.tsx:82` | Bajo |
| `ventasDePedidosDelDia` | `cierre-kpi-grid.tsx:156` | Bajo |
| `notasCreditoVentasAnteriores` | `cierre-kpi-grid.tsx:158` · `reporte/page.tsx:89` | Bajo |
| `cobrado` (C8) | interno + reporte | Medio: es cohorte, no caja |
| Dashboard `ventas.total` (C1) | `dashboard-client/index.tsx:285,407` | **Alto**: es el rótulo principal |

**Regla de compatibilidad:** el nombre nuevo se aplica al **rótulo visible**. El campo y el snapshot se conservan tal cual.

**Aviso A11 — hay rótulos condicionales y rótulos fijos:**

| Sitio | ¿El rótulo distingue cierre histórico? |
|---|---|
| `cierre-kpi-grid.tsx:44` (subtítulo) | **Sí**: `valorComercialPedidosDelDia === undefined` → «Pedidos de esta fecha, sin anulados» |
| `cierre-kpi-grid.tsx:152` (ayuda) | **Sí** |
| `cierre-kpi-grid.tsx:156,158` (líneas del desglose) | **Sí** |
| `reporte/page.tsx:100` (pie `*`) | **Sí** |
| **`reporte/page.tsx:81`** | **No**: `«Ventas del día *»` está fijo, sin condicional |
| **`dashboard-client/index.tsx:285,407`** | **No aplica**: el Dashboard no lee snapshots |

Conclusión: al renombrar, el **rótulo del reporte impreso y el del KPI** necesitan la guarda `valorComercialPedidosDelDia === undefined` que hoy les falta a dos de ellos. Si no se añade, un cierre histórico de 2025 saldría impreso diciendo «Ventas netas del día» con la definición vieja. **Ese es el riesgo real de A11, y está localizado.**

---

## 7. Ejemplos con los datos del corte

Caso del issue: pedido de 20 pacas a $2.300 = **$46.000**, creado lunes 8, entregadas 10 el lunes y 10 el martes.

| Concepto | Lunes 8 | Martes 9 | Por qué |
|---|---|---|---|
| C1 Ventas entregadas | **$23.000** | **$23.000** | 10 y 10 pacas salieron |
| C2 Comprometido | $46.000 | $0 | el pedido es del lunes |
| C3 Entregado de pedidos del día | $23.000 | $0 | del pedido del lunes solo salieron 10 |
| C5 Ventas netas | $23.000 | $0 | sin devoluciones |
| Dashboard (C1) | $23.000 | $23.000 | — |
| Cierre (C5) | $23.000 | $0 | — |

**Los dos coinciden el lunes.** La diferencia aparece el martes: el Dashboard reconoce la entrega, el Cierre no (el pedido no es de ese día). **Con nombres distintos, el usuario entiende por qué.**

### El caso real de los $198.600

| | Importe | Concepto |
|---|---|---|
| Cierre «Ventas del día» | $764.100 | C5 |
| + Devoluciones de días anteriores | + $10.000 | C4 |
| = Entregado de pedidos de esa fecha | $774.100 | C3 |
| + **Saldo por atribuir** | **+ $188.600** | **sin atribuir** |
| = Dashboard «Ventas del Día» | $962.700 | C1 |

**El 95% de la brecha no está atribuido**, y el issue prohíbe suponer que son los 9 pedidos anteriores. Se publica como hueco hasta tener el corte real.

---

## 8. Revisión adversarial de la propuesta

Casos que **deben** fallar o pasar; ninguno ejecutado aún.

| # | Caso | Esperado | ¿La propuesta lo cumple? |
|---|---|---|---|
| A1 | Pedido de 20, 10 hoy y 10 mañana | C1 reconoce 10 y 10; suma = total | ✔ por construcción |
| A2 | Pedido de ayer entregado hoy | C1 lo cuenta **hoy**; C3/C5 no | ✔ nombres distintos lo hacen visible |
| A3 | Anulado el mismo día con nota | no se descuenta dos veces | ✔ `notasCreditoSinAjusteVentas` (ya probado, T1) |
| A4 | Nota de pedido de otro día | C4 la reconoce como línea propia | ✔ |
| A5 | **Nota + reducción sobre el mismo pedido** | una sola nota, un descuento | ⚠ **sin cobertura hoy** — hay que añadirla |
| A6 | `ENTREGADO` sin `cantEntrega` | valora por importe comercial, marcado | ✘ **hoy se pierde** (§9) |
| A7 | Cierre cerrado + anulación posterior | snapshot intacto | ✔ `route.ts:48` |
| A8 | Entrega de ayer reducida hoy | unidades de ayer quietas | ✔ (T4, ya probado) |
| A9 | Regalos | cuentan como entregados, no ingreso | ✔ código existente |
| A10 | Dos rótulos iguales, cifras distintas | **no puede ocurrir** | ✔ objetivo de esta propuesta |
| **A11** | **Cierre histórico sin `valorComercialPedidosDelDia`** | mantiene su rótulo y cifra originales | ⚠ hay que verificar que el rótulo nuevo no se aplique a snapshots viejos |
| **A12** | **Un usuario compara C1 y C5 el mismo día sin entregas cruzadas** | coinciden; no hay confusión | ✔ |
| **A13** | **C1 sin notas vs C5 con notas** | C1 > C5 legítimamente; el desglose lo explica | ✔ |

**A5, A6 y A11 son los huecos reales.** A5 no tiene test. A6 es defecto confirmado. A11 es riesgo de la propuesta de renombrar.

---

## 9. Defecto independiente (no espera aprobación)

`unidades-entregadas-dia.ts:112`:

```ts
if (total(acumulado) === 0) continue   // descarta el pedido antes de llegar a `ids`
```

Un pedido `ENTREGADO` **sin cantidades registradas** nunca entra a `leerVentasEntregadasDiaPorPedido`, aunque el código ya sepa valorarlo por `totalCompleto` (`ventas-entregadas.repository.ts:140-148`). Evidencia: E2E `cierre-511-513.spec.ts` → «Ventas del día: $0» sobre $20.000 entregados.

**No inventar cantidades ni precios.** Se valora el importe comercial conocido y se marca el pedido como sin desglose.

---

## 10. Lo que la propuesta NO hace

- **No cambia ninguna fórmula.** Verificado: los 8 conceptos se quedan con su cálculo actual.
- **No toca cierres cerrados.** Los snapshots conservan su definición.
- **No borra métricas.** Las 8 se conservan; cuatro cambian de nombre.
- **No atribuye los $198.600.** Se publica el hueco.
- **No debilita tests.** El test #853 sigue verde porque la relación matemática no cambia.

---

## 11. Criterios de aceptación (los once, conservados)

- [ ] **1.** Existe puente por registro que explica los $198.600 **o** identifica el saldo y la evidencia que falta.
- [ ] **2.** Ambas pantallas leen una sola fuente para «entregado en la fecha» (C1).
- [ ] **3.** Una vista por fecha de pedido se nombra distinto y tiene alcance distinto.
- [ ] **4.** Sin ajuste manual para que cuadre; si no cierra, se publica el hueco.
- [ ] **5.** Mismo concepto, mismo nombre, mismo resultado en todo el sistema.
- [ ] **6.** Bruto → ajustes → neto visible; devoluciones como línea con su pedido de origen.
- [ ] **7.** Conservar métricas por fecha de creación cuando tengan utilidad operativa, correctamente identificadas.
- [ ] **8.** Preservar invariantes económicos, físicos y temporales existentes.
- [ ] **9.** No modificar cierres históricos ni duplicar descuentos por notas de crédito.
- [ ] **10.** Corregir el defecto legacy de pedidos entregados sin desglose (§9).
- [ ] **11.** Revisión adversarial completa (§8), incluidos A5, A6 y A11.

---

## 12. Estado y siguiente paso

**Nada se modifica hasta aprobación explícita.** El orden propuesto:

1. Aprobar esta matriz (§1–§3, solo nombres).
2. Corregir §9 (defecto puro, independiente).
3. Añadir A5 y A11 como tests.
4. Aplicar los rótulos en UI (sin tocar cálculos).
5. Puente visible en pantalla con los datos reales (§7 del documento anterior).
6. Solo entonces evaluar si C1 debe alimentar también el Cierre.

#1144 permanece **abierto**.
