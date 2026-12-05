# #1144 · C5: utilidad real, consumidores y alternativas de interfaz

> **INVESTIGACIÓN. Ninguna fórmula se modifica.** Retira la propuesta de llamar «Ventas netas del día» a C5.
> Base: `main@6f602343`. Maqueta: `c5-alternativas.png`.

---

## 0. La objeción, aceptada

Llamar «Ventas netas del día» a C5 es el mismo error que veníamos a corregir. El ejemplo lo prueba:

| Pedido 20 pacas · 10 lunes, 10 martes | Lunes | Martes |
|---|---|---|
| C1 Entregado en la fecha | $23.000 | **$23.000** |
| **C5 «Ventas del día» hoy** | $23.000 | **$0** |

El martes **salió mercancía por $23.000 y C5 da $0**. Y el lunes C5 tampoco es «neta»: resta $10.000 de devoluciones de días anteriores, que no pertenecen a la venta del lunes.

**C5 no es «lo vendido este día», en ninguna de las dos direcciones.**

---

## 1. ¿Qué utilidad operativa tiene C5? (verificado en código)

| Pregunta | Respuesta | Evidencia |
|---|---|---|
| ¿Entra en el arqueo de efectivo? | **No** | `calcularEfectivoEsperado` usa `baseDia + efectivoPagos + cobroCarteraEfectivo − gastos − comisiones − salarios` (`cierre-totales.ts:20-26`) |
| ¿Entra en el neto de caja? | **No** | `calcularNetoCierre` usa `baseDia + cobroVentasHoy + cobroCartera − gastos − comisiones − salarios` (`cierre-totales.ts:5-11`) |
| ¿Entra en el arqueo de stock? | **No** | Usa `aguaVendida` (unidades por fecha de entrega), `cierre-client/index.tsx:84` |
| ¿Alimenta alguna validación o control? | **No** | No hay comparación de C5 contra ninguna otra cifra |
| ¿Es una cifra de conciliación? | **No** | No se cruza con cobros, ni con facturas, ni con caja |

### Conclusión

**C5 no participa en ninguna conciliación.** No cierra el arqueo, no valida el stock, no se compara con los cobros. Es **una cifra de presentación** que se guarda en el snapshot y se muestra.

Y sin embargo es **la cifra más grande del cierre**, la que va en el mensaje de notificación y la primera del reporte impreso.

> **Peso visual máximo, función operativa nula.**

Esto responde a la advertencia: conservar la fórmula histórica no la justifica. **No la justifica nada de lo que hace hoy**, porque no hace nada verificable.

---

## 2. Consumidores reales (verificados)

| Consumidor | Archivo | Qué hace con ella |
|---|---|---|
| KPI «Ventas del día» | `cierre-kpi-grid.tsx:40-43` | la muestra en grande, con tooltip |
| Desglose «De dónde salen las ventas» | `cierre-kpi-grid.tsx:147-160` | la muestra como total de la explicación |
| Reporte impreso | `reporte/page.tsx:81` | línea «Ventas del día *» |
| Snapshot del cierre | `CierreDia.totalVentas` (`route.ts:300`) | se persiste; no se recalcula |
| Notificación al cerrar | `route.ts:355` | «Total ventas: $X» en el push |
| **`CierreHeader`** | `cierre-header.tsx:7` | **recibe `totalVentas` como prop y NO lo usa** |
| `cierre-client/index.tsx:405,688` | pasa la cifra al header | — |

**Nadie la consume para decidir nada.** Todos los consumidores son de presentación o de persistencia.

El caso del `CierreHeader` es elocuente: se pasa la cifra y se descarta. Un dato muerto en el camino.

---

## 3. ¿Indicador principal, secundario o de conciliación?

**Ninguno de los tres. Es una vista por fecha de pedido, y debe presentarse como tal.**

| Rol | ¿Le corresponde? | Por qué |
|---|---|---|
| **Principal** | **No** | No es lo que salió hoy: excluye entregas de pedidos anteriores y resta devoluciones ajenas |
| **Secundario** | **No basta** | Ser secundaria sugiere que es una versión menor de la principal. No es eso: mide **otra cosa** (el día comercial) |
| **De conciliación** | **No** | No concilia nada. Si se presentara como tal, sería una promesa falsa |
| **Vista por fecha de pedido** | **Sí** | Es exactamente lo que mide: lo comprometido y entregado de los pedidos creados ese día, con los ajustes que se le atribuyen |

**Propuesta: C5 sale del bloque de «ventas» y pasa a una vista llamada «Pedidos del día».** Conserva su fórmula íntegra, su snapshot y su historia. Cambia de sitio y de nombre, no de cálculo.

---

## 4. La venta neta real del día (propuesta conceptual, sin aplicar)

```
Venta neta real = C1 (entregado en la fecha)
                − devoluciones de pedidos que SÍ tuvieron entrega en la fecha
```

**Regla de oro: se resta si y solo si la venta que se devuelve entró en C1.**

| Caso | ¿Resta de C1? | Por qué |
|---|---|---|
| Nota de pedido **anterior**, entregado ayer | **Sí** | Esa entrega no está en el C1 de hoy, pero la devolución es de hoy: es un ajuste del día |
| Nota de pedido **entregado hoy** y anulado hoy | **Sí** | Sus unidades **sí** entraron en C1. Hoy `notasCreditoVentasAnteriores` **no la resta** (`pedido.fecha < inicio`) → **hueco real, ya descrito en #885** |
| Nota de pedido **nunca entregado** | **No** | No aportó a C1; restarla lo descontaría dos veces |
| Nota de pedido del mismo día, nunca entregado, anulado | **No** | Nunca contó como venta |

**Esto es exactamente el punto 5 de la alternativa C del PO: «evitar duplicidades cuando una nota de crédito ya está descontada del valor comercial».** El predicado es verificable por registro y es lo que hoy falta.

⚠ **No se implementa ahora.** Requiere decisión y toca `cierre-totales.ts`. Su lugar es un issue propio, no este PR.

---

## 5. Alternativas de interfaz

### Alternativa A · Dos bloques, ninguna cifra reina

```
Ventas entregadas  $962.700        Pedidos del día  $774.100
Puente: 962.700 − 774.100 = 188.600 por atribuir
```

- ✔ No hay cifra reina; el usuario ve ambas y el puente.
- ✘ Dos números grandes compiten: sigue habiendo dos «ventas» en pantalla.

### Alternativa B · Una cifra reina, el resto en el desglose

```
Venta neta del día  $952.700   (962.700 − 10.000 devoluciones)
Aparte, para conciliar: 188.600 son de pedidos de días anteriores
```

- ✔ Una sola «venta»; coincide con «Cobrado hoy» cuando todo se cobra.
- ✘ **Requiere la fórmula nueva de §4.** No se puede hacer sin decidirla.

### Alternativa C · Un solo nombre para ventas; las vistas por fecha, aparte *(recomendada)*

```
Ventas entregadas del día  $962.700   ·  Cobrado hoy  $952.700  ·  Fiado al corte  $998.300
Puente visible: 962.700 − 774.100 (pedidos de hoy) = 188.600 por atribuir
Pestaña «Pedidos del día»: comprometido 774.100 / entregado 774.100 / pendiente 0
```

- ✔ **Una sola cifra se llama «ventas».**
- ✔ La vista por fecha de pedido existe, con otro nombre y otra pestaña.
- ✔ El puente no esconde nada.
- ✔ **No exige cambiar la fórmula de C5:** C5 pasa a ser la vista «Pedidos»; «ventas» pasa a ser C1.
- ✘ Exige renombrar en 6 sitios de UI (ver §7 del documento de matriz).

**Recomendación: C.** Es la única que cumple «mismo nombre = mismo número» **sin** tocar ninguna fórmula, y la que responde a la objeción: C5 deja de llamarse «ventas» porque no lo es.

---

## 6. Los cinco casos, con la alternativa C

| Caso | Ventas entregadas | Cobrado hoy | Fiado al corte | Lo que ve el usuario |
|---|---|---|---|---|
| **Entrega parcial** (20 pedidas, 10 entregadas) | $23.000 | lo pagado | $23.000 − pagado | Salió 10 y se cobró de eso. Lo pendiente de entrega no asoma como deuda |
| **Pedido de día anterior** entregado hoy | entra completo | 0 si no pagó | lo no pagado | Suma en «entregadas»; el puente dice «de pedidos anteriores» |
| **Devolución** (nota de crédito) | ajuste en línea propia | sin efecto | − ajuste | Línea «devoluciones» con su pedido de origen. Nunca dentro del total |
| **Fiado** (entregado sin pagar) | **sí cuenta** | no | **sí, exigible** | Venta sí, cobro no. Antes se confundían |
| **Abono** (cartera de otro día) | no afecta | **sí suma** | baja | Es cobro, no venta. No infla las ventas del día |

---

## 7. Correcciones a mi entrega anterior

Dos errores míos, detectados al construir la maqueta:

1. **Aritmética.** Escribí `774.100 + 188.600 + 10.000 = 962.700`. Falso: suma 972.700. La relación correcta es `962.700 − 774.100 = 188.600`, y las notas son una línea aparte que ya está descontada dentro de los 774.100.
2. **Atribución prohibida.** Etiqueté los $188.600 como «de pedidos anteriores», que es exactamente lo que el issue prohíbe asumir. Ahora dice **«saldo por atribuir»** en todas las variantes.

---

## 8. Estado de los hallazgos previos

**Se conservan íntegros, con sus criterios de verificación:**

| ID | Hallazgo | Criterio de verificación |
|---|---|---|
| **A5** | Nota de crédito + reducción comercial sobre el mismo pedido | una sola nota, un solo descuento, sin duplicar |
| **A6** | `ENTREGADO` sin cantidades registradas | valorar por importe comercial conocido, marcado como sin desglose; nunca cero silencioso ni cantidad inventada (`unidades-entregadas-dia.ts:112`) |
| **A11** | Cierre histórico + rótulo nuevo | los snapshots (`valorComercialPedidosDelDia === undefined`) conservan su rótulo y cifra; añadir la guarda que falta en `reporte/page.tsx:81` |

**Los $198.600 siguen pendientes de conciliación.** Sin atribuciones inventadas. Se publica el saldo.

---

## 9. Lo que sigue sin autorizarse

- Ninguna fórmula modificada.
- Ningún cierre histórico tocado.
- C5 no se renombra ni se mueve todavía.
- La venta neta real (§4) queda como propuesta a decidir en issue propio.

**#1144 permanece abierto.**
