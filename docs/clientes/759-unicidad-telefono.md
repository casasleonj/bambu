# #759 · Un teléfono principal, una ficha

**DECISIÓN:** [#759](https://github.com/casasleonj/bambu/issues/759), corregida por el PO: no permitir otra ficha con el mismo teléfono, sin excepción ADMIN. Los duplicados anteriores se deben unificar conservando sus operaciones. La propuesta anterior de permitir teléfonos compartidos quedó descartada.

**ESTADO:** implementación y validación en rama. No equivale a limpieza productiva ni cierre del issue. Base técnica de investigación: `main` `d294984ea8b52ef9ce844a77a904eb9c12a3ee84`.

## Contrato

- La identidad comparable elimina formato y reconoce el indicativo colombiano y `0057`. No se decide identidad por nombre. Homónimos con teléfonos distintos siguen permitidos.
- Alta normal, quick, clienteNuevo de Pedidos, preview, cotización e importación deben rechazar una nueva ficha si el teléfono ya pertenece a otra. Incluye inactivos y conserva la comprobación existente contra contactos alternativos. No introduce una prohibición general sobre contactos compartidos.
- Un mismo `offlineId` reintenta la operación original; un teléfono coincidente no es una clave de reintento ni permiso para sobrescribir nombre, dirección o precios.
- El servidor devuelve `409 CLIENTE_TELEFONO_DUPLICADO`. El detalle de la ficha solo se entrega a roles que pueden consultarla. Una ficha inactiva no se reactiva automáticamente.
- La edición compara la revisión enviada, si existe, y no persiste `updatedAt` recibido como dato del perfil.
- Un conflicto offline conserva cuerpo, referencia, dueño y borrador en los mecanismos IndexedDB existentes. No se anuncia como sincronización exitosa. Una sesión distinta no puede enviar el alta pendiente de otra persona. Las solicitudes antiguas sin dueño requieren revisión; no se les inventa un autor.
- En importación, la coincidencia propone candidatos; no aprueba automáticamente la atribución de pedidos o cobros. Un conflicto de identidad revierte el lote financiero completo.

Ejemplo hipotético: escribir el número con espacios o con `+57` no crea dos personas. Si un alta se guardó y se perdió la respuesta, reintentarla con su misma referencia devuelve esa ficha.

## Despliegue compatible

1. **Expandir:** aplicar `20261218_cliente_telefono_unico_759` con la autorización productiva requerida por AGENTS. Es aditiva: no cambia perfiles ni operaciones históricas. Crea una reserva única por teléfono normalizado, equivalencias privadas y guardas de escritura. Las reservas de grupos legados tienen titular ambiguo y bloquean nuevas altas. No seleccionar arbitrariamente un titular.
2. Verificar permisos de `app_write`, RLS, funciones, triggers y aplicación repetida. Una restricción lanzada desde trigger usa SQLSTATE propio porque Prisma 6.19.3 pierde su nombre al traducir un `23505` a `P2002 target=null`.
3. Desplegar lectores compatibles y rechazos explícitos de comandos con IDs retirados. Comprobar con datos sintéticos antes del merge. Esta fase todavía permite que existan los grupos históricos.
4. **Migrar:** simular y revisar un manifiesto privado actualizado; ejecutar solamente los pares y decisiones autorizados. Nunca incluir datos reales, respaldos, capturas o manifiestos en GitHub.
5. **Contract:** cuando no quede ningún grupo duplicado, ejecutar explícitamente `finalizarTelefonoUnicoAdmin`. Comprueba ADMIN activo y cero grupos; crea y verifica el índice UNIQUE normalizado directo. No declarar finalizada #759 antes de completar esta limpieza y sus verificaciones.

La lista SQL de desarrollo/CI y `reset-clean` incluyen estas estructuras. `prisma db push` por sí solo no crea las funciones ni los triggers. La migración debe estar aplicada y comprobada en producción **antes** del merge, según el procedimiento vigente; la aprobación de código no autoriza ese DDL.

## Unión administrativa sin borrar movimientos

No hay endpoint nuevo ni unión automática. `scripts/clientes/unificar-759.ts` recibe archivos externos, simula por defecto y escribe un resultado privado. La base, las credenciales y el manifiesto deben corresponder al entorno autorizado.

```sh
npx tsx scripts/clientes/unificar-759.ts /ruta/privada/manifiesto.json /ruta/privada/simulacion.json
# Solo después de revisar/aprobar el corte y cada decisión del manifiesto:
npx tsx scripts/clientes/unificar-759.ts /ruta/privada/manifiesto-aprobado.json /ruta/privada/resultado-nuevo.json --aplicar
```

El manifiesto identifica operación UUID, ADMIN activo, motivo, pares origen/destino, huella de cada corte y campos divergentes cuyo valor vigente se conservará del destino. La simulación no decide esos valores. Cada grupo se revisa de forma explícita; no se elige al más antiguo por defecto. No se admiten ciclos, cadenas, orígenes repetidos ni Consumidor Final.

La operación verifica el catálogo de relaciones conocido, perfiles, referencias y hechos financieros. Adquiere locks administrativos breves, incluidos Pago y PedidoItem: bloquear solamente Cliente no impide que llegue un pago a un pedido existente. Si hay contención, corte distinto, nueva relación o conflicto no resuelto, revierte todo.

- Transfiere relaciones sin cambiar números, IDs ni importes de pedidos, facturas, pagos o abonos. Conserva los grupos por negocio.
- Preserva el destino efectivo que se podía resolver justo antes de unir; esto no se presenta como prueba de una dirección histórica de entrega. Un destino incompleto o conflicto no representable bloquea la operación.
- Consolida el saldo a favor usando Decimal; no registra ingresos ni egresos ficticios. La deuda sigue siendo la exigible del trabajo entregado, no el valor comercial completo de un pedido parcial.
- Conserva el perfil original y las referencias en una evidencia privada inmutable. Retira el origen (`activo=false`, sin teléfono operativo), conservando su ID y clave original. No ejecuta `DELETE CASCADE` ni desactiva triggers.
- Las lecturas por ID anterior resuelven la ficha vigente; los comandos pendientes exigen revisión. Un replay financiero compara primero la huella y el resultado originales, antes de validar el estado actual del grupo. No se reescribe el cuerpo original para hacerlo coincidir.
- Mantiene históricos JSON y recibos con sus identificadores originales. No reescribe cierres ni reconstruye fuentes faltantes.

Dos plantillas recurrentes, contactos en conflicto o precios heredados distintos no se descartan ni se sustituyen por overrides para completar una unión: provocan aborto y requieren conciliación específica. El manifiesto propuesto antes de esta implementación no es autorización para ejecutar sus destinos reales.

## Recuperación

Una falla dentro de la transacción deja perfiles y movimientos anteriores. Un reintento de la misma operación reconoce la evidencia original y no vuelve a consolidar crédito. Cambiar destino, actor o motivo de esa referencia se rechaza.

Antes de cualquier ejecución real se requiere respaldo verificable y ensayo de recuperación. Después del commit y de operaciones nuevas, no restaurar perfiles/saldos a ciegas ni borrar la evidencia: preparar una corrección administrativa trazable. El script no implementa una reversión productiva automática. Si la respuesta se pierde, consultar primero el registro de unificación con la operación original.

## Matriz de comprobación

| Requisito | Cambio | Evidencia automatizada |
|---|---|---|
| Formatos, inactivos, altas y cambios simultáneos | Reserva y trigger PostgreSQL; preconsulta común | `clientes-telefono-759.test.ts`, incluye RC, RR, Serializable y rollback |
| Alta, consulta, revisión y replay real | API normal/quick/PUT con respuestas diferenciadas | `clientes-api-759.test.ts` con PostgreSQL |
| Simulación, revisión, vínculos y crédito | Herramienta administrativa con corte y operación | `clientes-unificar-759.test.ts` con PostgreSQL y legado sembrado antes de migrar |
| Duplicados históricos impiden contract | Finalizador verifica grupos antes del índice | Dos suites PostgreSQL anteriores |
| No ocultar conflictos o enviar como otro usuario | DLQ existente y dueño de alta | `sync-offline.test.ts` |
| Preview no hereda crédito/precio ajeno | Cliente nuevo ocupado se rechaza | `PreviewPedidoUseCase.test.ts`, cotización HTTP |
| Importación requiere decisión | Análisis sin autoatribución por teléfono | `import-historico.test.ts` y matcher |
| Cachés no repueblan una revisión invalidada | Generaciones e invalidación Cliente | Suites de panel y detalle; ampliar con carreras durante QA |
| Flujo visible y persistencia | Formulario vigente y borrador recuperable | QA autenticado de escritorio/móvil; registrar el resultado real en `.qa/` |

Las pruebas nuevas preparan bases PostgreSQL locales exclusivas de #759. Se niegan a ejecutarse contra hosts remotos y no resetean la base de la aplicación. Las pruebas de código no sustituyen la validación de datos reales, el QA ni el CI del SHA que se vaya a fusionar.

## Pendientes de liberación

Registrar pruebas finales, QA y CI por SHA en el PR. Mantener `Refs #759` hasta que estén autorizadas y verificadas la limpieza histórica y la garantía final. No publicar datos privados para justificar estos pendientes.
