# QA local — #1183 · Reporte Jefes completo (24-12-2026)

**Estado: PASÓ localmente; CI y merge a dev pendientes.** No se desplegó ni se consultó producción. PO aprobó la maqueta a las 12:30 y la ratificó a las 13:35 COT el 24-12-2026.

- Responsable: Tulop; revisión independiente Claude Pro Opus, solo lectura. Base de código dev: `8b68276bdbb4c87568ed48790ff15aebce9a4a2a`.
- Candidato de código (excluye este documento): SHA256 de diff binario completo, incluyendo nuevos archivos, `19099bac8e9baa3fc40364d39ecc43402c114ba9f855e926b8820e00ee1364a2`. La versión R2 auditada APTO fue `c82040763f260712bf3af4d0cd17af388f32828d46ca1b1dbc56e6194d5357cd`; R3 solo conserva visible la sección 04 y añade su regresión, con dictamen APTO independiente también para ese delta.
- Entornos aislados: PostgreSQL local con datos sintéticos, esquema Prisma y 47 SQL crudos según CI; build de producción local. Agent Browser 0.45.1 en escritorio 1280×900 y móvil 390×844.
- Pruebas: 56/56 unitarias/UI en 8 suites (R3); 112/112 PostgreSQL en 17 suites (R2, backend idéntico a R3); ESLint sin errores; `npm run build` R3 exit 0. Sin marcar CI remoto como ejecutado.

## Recorridos comprobados

| Recorrido | Esperado | Observado |
|---|---|---|
| Cerrar día de prueba como administrador | Se conserva corte y se abre el reporte, no se cambia el formulario | 6 tarjetas, 2 gráficos, 3 detalles; base $50.000, contado $53.000, caja cuadra $0, efectivo sin base $3.000. |
| Composición del valor entregado | Partes suman exactamente, sin duplicar cobros | $17.500 = $5.000 confirmados de lo entregado + $7.500 por verificar + $5.000 fiados; $10.000 pagos confirmados totales (incluye $5.000 de cartera), $10.000 digitales sin verificar. |
| Gastos y existencias | Diferenciar gastos totales/de caja y cantidades del corte | Gastos $3.000 ($2.000 efectivo + $1.000 digital); agua 143, hielo 25, botellones 5. Conteos de tubulares y reempaques guardados. |
| PDF desde UI | Mismo modelo y cifras | PDF A4 de 4 páginas antes del cobro posterior, tabla de composición y Discrepante correctas; PDF A4 5 páginas al incluir sección 04. |
| Móvil | Sin corte horizontal, detalle legible | Ancho documento 390/390; tarjetas y tablas responsivas; errores de navegador sin entradas. |
| Seguridad del repartidor | No puede ver datos de caja ni PDF | Página redirecciona a Repartidor; GET directo de cierre HTTP 403 sin datos, PDF 403. |
| Pago posterior al cierre | Visible sin clic adicional y separado del corte | $5.000 efectivo posterior, $0 entregados, $5.000 por entregar (Oficina); mismo cierre original y tarjetas. Sección 04 visible en PC/móvil/PDF. Hash del snapshot antes/después idéntico `a769ba7445f98ccdedc75d1767430dc58a0facfaee7818f436752241b60d42c8`. |
| Cierre histórico sin medio/gasto separado, BONO, evidencia incompleta | No inventa valores ni medios; BONO no es dinero nuevo | Pruebas de regresión unitarias/PostgreSQL verificadas; detalle ausente = Sin registrar, metodología histórica explícita; correcciones con medio original. |

## Evidencia preservada localmente

Capturas sintéticas: `final-r2-reporte-pc.png`, `final-r2-reporte-movil.png`, `final-r2-pdf-2.png`, `final-r2-pdf-3.png`, `final-r3-postcierre-pc.png`, `final-r3-postcierre-movil.png`, `final-r3-pdf-5.png`; PDF descargado `Reporte-Jefes-QA-1183-r3.pdf`. Se inspeccionaron visualmente. Logs `final-unit-r3.log`, `final-pg-r2.log`, `final-lint-r2.log`, `final-build-r3.log`, `claude-pro-r2.jsonl` y `claude-pro-r3.jsonl` preservados en el laboratorio. No se compartió por WhatsApp.

## Límites
- CI remoto y validación posterior a merge no ejecutados. Sin datos reales ni despliegue.
- Claude señaló comportamientos preexistentes a investigar de forma independiente: corrección directa de un pago BONO y confirmados de BONO en la antigua pantalla de cierre. No se certifican como hallazgos reproducidos y no se cambió ninguna regla contable en este PR.
- Los cierres anteriores que no contienen evidencia detallada no se reconstruyen ni reescriben.

### Actualización CI del candidato 5b94be77 (24-dic)
Run [51654056992](https://github.com/casasleonj/bambu/actions/runs/51654056992): 13 de 15 jobs exitosos (incluye los ocho E2E, Hub V2, PostgreSQL, preparación de build y lint). TypeScript pasó; dos pruebas de la suite unitaria `src/app/api/cierre/__tests__/p1.test.ts` fallaron porque el fixture anterior omitía `Pago.createdAt`, campo obligatorio con default en Prisma y ya seleccionado por la consulta. El resumen final falló por esas dos pruebas: no se fusionó. Se actualizó únicamente ese fixture con fecha de registro distinta de la fecha del pedido, identidad comercial y confirmación; se mantiene el contrato exacto de la consulta y se verifica el nuevo detalle monetario sin BONO. Resultado enfocado 9/9 (p1 y reporte-jefes-cobros); implementación, cálculos y UI idénticos al candidato auditado y probado. Se exige CI completo del nuevo SHA y posmerge antes de certificar dev.
