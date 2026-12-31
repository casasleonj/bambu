import type { Prisma } from "@prisma/client";
import { CAPTURA_ENTREGA_PEDIDO, leerMetadata } from "./entrega-fisica-viva";
import {
  esVentaEntregadaAlCrear,
  esVentaMostradorEntregadaAlVender,
} from "./venta-mostrador";

export { esVentaEntregadaAlCrear, esVentaMostradorEntregadaAlVender };

export interface EntregaConsulta {
  id: string;
  pedidoId: string;
  fecha: Date;
  /** Fecha de registro del hecho canónico; solo para lectores internos que
   * necesitan excluir una misión creada posteriormente (#1375). */
  registradoAt?: Date;
  repartidorId: string | null;
  cantidades: Array<{ producto: string; cantidad: number; cantidadRegalo?: number }> | null;
  /** Solo se conserva cuando la captura declaró expresamente la misión. */
  embarqueId?: string;
  /** Origen físico del delta: null es retiro/venta directa, ausente es desconocido. */
  embarqueSalidaId?: string | null;
  /** Módulo de gestión, distinto de la custodia física. */
  origenGestion?: "PEDIDOS" | "EMBARQUES";
  /** Auditoría atómica que declara que no había embarque al registrar esta entrega. */
  sinEmbarqueAlRegistrar?: true;
  regalosPedido?: boolean;
  fuente: "AUDITORIA" | "MOVIMIENTO" | "EXIGIBLE_CIERRE" | "HISTORICO";
  precisionDia?: boolean;
  incompleto?: boolean;
  /** #989: auditoría anterior a #516 que declara una entrega COMPLETA (`parcial:false`, ENTREGADO).
   * Solo la usa este lector para inferir cantidades cuando es la única evidencia del pedido. */
  legadoCompleto?: boolean;
}
/** Una fuente HISTORICO no es incierta por sí sola: el mostrador puede aportar
 * cantidades y fecha verificables sin una segunda auditoría de entrega (#959).
 * Si solo se conoce el DÍA y la consulta cubre ese día completo, las cantidades
 * sí son válidas. En filtros por HORA, limitarRango anula el desglose cuando
 * no puede atribuirlo a esa franja; entonces se conserva Por conciliar (#516).
 * No tratar precisionDia como defecto físico por sí mismo. */
export function requiereConciliacionEntrega(
  hecho: Pick<EntregaConsulta, "cantidades" | "incompleto" | "precisionDia">,
): boolean {
  return hecho.incompleto === true || !hecho.cantidades?.length;
}

type Tx = Pick<
  Prisma.TransactionClient,
  "historial" | "embarqueMovimiento" | "pedido"
>;
type Rango = { desde: Date; hasta: Date };
const objeto = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
const texto = (v: unknown) =>
  typeof v === "string" && v.length > 0 ? v : null;
const fechaValida = (v: unknown): Date | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isFinite(+d) ? d : null;
};
const enRango = (d: Date, r?: Rango) => !r || (d >= r.desde && d < r.hasta);
function diaBogota(d: Date) {
  return new Date(
    `${d.toLocaleDateString("en-CA", { timeZone: "America/Bogota" })}T00:00:00-05:00`,
  );
}
/** #1241/#1335: hecho físico que el propio cierre ya guardó por pedido.
 * La clave es del servidor y carece de huella de comando (una entrega normal
 * conserva su huella incluso si el cliente escoge un offlineId con ese prefijo).
 * No interpretar un exigible comercial, un movimiento agregado ni el vínculo
 * mutable del pedido como evidencia de origen físico.
 */
function leerHechoCierre(pedidoId: string, fila: {
  id: string; eventoId: string | null; huella: string | null;
  entregadoAt: Date; createdAt: Date; lineas: unknown;
}, incluirRegistro: boolean): EntregaConsulta | null {
  if (fila.huella !== null || typeof fila.eventoId !== "string" ||
      !Number.isFinite(+fila.entregadoAt) || !Array.isArray(fila.lineas) || !fila.lineas.length) return null;
  const [clase, mision, pedido, ...resto] = fila.eventoId.split(":");
  if (clase !== "cierre" || !mision || pedido !== pedidoId || resto.length) return null;
  const productos = new Set(["PACA_AGUA", "PACA_HIELO", "BOTELLON", "BOLSA_AGUA", "BOLSA_HIELO"]);
  const cantidades: NonNullable<EntregaConsulta["cantidades"]> = [];
  for (const raw of fila.lineas) {
    const l = objeto(raw);
    if (!l || typeof l.producto !== "string" || !productos.has(l.producto) ||
        !Number.isSafeInteger(l.cantidad) || Number(l.cantidad) <= 0 ||
        !Number.isSafeInteger(l.cantidadPrevia) || Number(l.cantidadPrevia) < 0) return null;
    // Cerrador legado no admite un nuevo delta con regalos en esa línea.
    cantidades.push({ producto: l.producto, cantidad: Number(l.cantidad), cantidadRegalo: 0 });
  }
  return {
    id: fila.id, pedidoId, fecha: fila.entregadoAt, cantidades,
    ...(incluirRegistro ? { registradoAt: fila.createdAt } : {}),
    // El hecho acredita misión, no quién hizo físicamente la entrega.
    repartidorId: null, embarqueId: mision, embarqueSalidaId: mision,
    fuente: "EXIGIBLE_CIERRE", origenGestion: "EMBARQUES",
  };
}
function limitarRango(hechos: EntregaConsulta[], r?: Rango) {
  if (!r) return hechos;
  return hechos.flatMap((e) => {
    if (!e.precisionDia) return enRango(e.fecha, r) ? [e] : [];
    const ini = diaBogota(e.fecha),
      fin = new Date(+ini + 86400000);
    if (ini >= r.hasta || fin <= r.desde) return [];
    return [
      {
        ...e,
        cantidades: r.desde <= ini && r.hasta >= fin ? e.cantidades : null,
      },
    ];
  });
}

/** Superset para auditorías retrofechadas/offline; nunca confundir fecha de registro con el hecho. */
function fechasAuditoria(r: Rango): Prisma.HistorialWhereInput | undefined {
  if (+r.hasta - +r.desde > 32 * 86400000) return undefined;
  const dias: string[] = [];
  const d = new Date(r.desde.toISOString().slice(0, 10) + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - 1);
  while (d <= r.hasta) {
    dias.push(d.toISOString().slice(0, 10) + "T");
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return {
    OR: [
      { fecha: { gte: r.desde, lt: r.hasta } },
      ...dias.map((dia) => ({ datos: { contains: dia } })),
    ],
  };
}

/**
 * Lectura de procedencia. Un acumulado sin eventos NO permite repartir las
 * cantidades entre horarios. Un embarque asignado NO demuestra quién entregó.
 */
export async function leerEntregasConsulta(
  tx: Tx,
  opciones: { ids?: string[]; rango?: Rango; incluirRegistroAuditoria?: boolean } = {},
): Promise<EntregaConsulta[]> {
  const { ids, rango, incluirRegistroAuditoria } = opciones;
  if (ids?.length === 0) return [];
  const whereAudit: Prisma.HistorialWhereInput = {
    entidad: "Pedido",
    accion: "UPDATE",
    datos: { contains: "ENTREGA" },
    ...(ids ? { registroId: { in: ids } } : {}),
    ...(!ids && rango ? { AND: [fechasAuditoria(rango) ?? {}] } : {}),
  };
  const [auditoriaInicial, movimientos, historicos] = await Promise.all([
    tx.historial.findMany({
      where: whereAudit,
      select: { id: true, registroId: true, fecha: true, datos: true, usuarioId: true },
    }),
    tx.embarqueMovimiento.findMany({
      where: {
        tipo: { in: ["ENTREGA", "PROMOCION"] },
        metadata: { path: ["captura"], equals: CAPTURA_ENTREGA_PEDIDO },
        sustitucionEntrega: { none: {} },
        ...(ids
          ? {
              OR: ids.map((id) => ({
                metadata: { path: ["pedidoId"], equals: id },
              })),
            }
          : rango
            ? { createdAt: { gte: rango.desde, lt: rango.hasta } }
            : {}),
      },
      select: {
        id: true,
        producto: true,
        cantidad: true,
        metadata: true,
        createdAt: true,
        embarqueId: true,
        embarque: { select: { trabajadorId: true } },
      },
    }),
    tx.pedido.findMany({
      where: {
        ...(ids ? { id: { in: ids } } : {}),
        ...(!ids
          ? {
              OR: [
                { entregadoAt: rango
                  ? {
                      gte: rango.desde.getUTCFullYear() < 1000 ? rango.desde : diaBogota(rango.desde),
                      lt: rango.hasta.getUTCFullYear() > 9000 ? rango.hasta :
                        new Date(+diaBogota(new Date(+rango.hasta - 1)) + 86400000),
                    }
                  : { not: null } },
                // Puede ser una entrega parcial anterior al último entregadoAt.
                { entregasExigibles: { some: { eventoId: { startsWith: "cierre:" }, huella: null,
                  ...(rango ? { entregadoAt: { gte: rango.desde, lt: rango.hasta } } : {}) } } },
              ],
            }
          : {}),
        estadoEntrega: { notIn: ["ANULADO", "CANCELADO"] },
      },
      select: {
        id: true,
        numero: true,
        createdAt: true,
        canal: true,
        estadoEntrega: true,
        fecha: true,
        entregadoAt: true,
        entregadoPorId: true,
        embarqueId: true,
        embarqueOrigenId: true,
        origen: true,
        entregasExigibles: {
          where: { eventoId: { startsWith: "cierre:" }, huella: null },
          select: { id: true, eventoId: true, huella: true, entregadoAt: true, createdAt: true, lineas: true },
        },
        // #989: ajustes y reducciones invalidan cualquier inferencia desde el acumulado.
        _count: { select: { ajustesCantidad: true, reduccionesComerciales: true } },
        items: {
          select: {
            producto: true,
            cantEntrega: true,
            cantRegaloEntrega: true,
            cantPedido: true,
            cantRegaloPedido: true,
          },
        },
        cPacaAguaEnt: true,
        cPacaHieloEnt: true,
        cBotellonFabEnt: true,
        cBotellonDomEnt: true,
        cBolsaAguaEnt: true,
        cBolsaHieloEnt: true,
      },
    }),
  ]);
  // Un evento registrado hoy puede corresponder a una entrega offline de ayer.
  // Recuperar su auditoría vinculada antes de atribuirlo por createdAt.
  const idsMovimiento = [
    ...new Set(
      movimientos
        .map((m) => texto(leerMetadata(m.metadata).pedidoId))
        .filter((id): id is string => !!id),
    ),
  ];
  if (!ids && rango) {
    const candidatos = [
      ...new Set([
        ...idsMovimiento,
        ...auditoriaInicial.map((a) => a.registroId),
        ...historicos.map((p) => p.id),
      ]),
    ];
    return limitarRango(
      await leerEntregasConsulta(tx, { ids: candidatos, incluirRegistroAuditoria }),
      rango,
    );
  }
  // La ruta /entrega guarda el hecho en la transacción y, después, un
  // resumen forense (estado/GPS) sin cantidades. No es una segunda entrega.
  // Las filas anteriores al marcador se reconocen solo con una pareja única,
  // del mismo actor, estado y pedido, registrada inmediatamente después.
  const auditorias = auditoriaInicial.flatMap(a => {
    try {
      const datos = objeto(JSON.parse(a.datos));
      return datos ? [{ ...a, datos }] : [];
    } catch { return []; }
  });
  const clavesResumen = new Set(['accion', 'estadoEntrega', 'estadoPago', 'sinGps', 'gpsJustificacion', 'resumenEntrega']);
  const esResumen = (a: typeof auditorias[number]) => a.datos.accion === 'ENTREGA' &&
    typeof a.datos.estadoEntrega === 'string' && typeof a.datos.estadoPago === 'string' &&
    Object.keys(a.datos).every(k => clavesResumen.has(k));
  const canonicas = auditorias.filter(a => {
    const d = objeto(a.datos.consultaEntrega);
    return a.datos.accion === 'ENTREGA' && typeof a.datos.parcial === 'boolean' &&
      d?.version === 1 && fechaValida(d.fecha) && Array.isArray(d.cantidades) &&
      d.cantidades.some(l => { const x = objeto(l); return x && Number.isSafeInteger(x.cantidad) && Number(x.cantidad) > 0; });
  });
  const canonicasPorPedido = new Map<string, typeof canonicas>();
  for (const c of canonicas) {
    const filas = canonicasPorPedido.get(c.registroId) ?? [];
    filas.push(c);
    canonicasPorPedido.set(c.registroId, filas);
  }
  const parejaPorResumen = new Map<string,string>();
  const cantidadPorCanonica = new Map<string,number>();
  for (const a of auditorias.filter(esResumen)) {
    if (a.datos.resumenEntrega === true || !a.usuarioId) continue;
    const parejas = (canonicasPorPedido.get(a.registroId) ?? []).filter(c => c.usuarioId === a.usuarioId &&
      c.datos.estadoEntrega === a.datos.estadoEntrega && c.datos.estadoPago === a.datos.estadoPago &&
      +a.fecha >= +c.fecha && +a.fecha - +c.fecha <= 1000);
    if (parejas.length !== 1) continue;
    parejaPorResumen.set(a.id, parejas[0].id);
    cantidadPorCanonica.set(parejas[0].id, (cantidadPorCanonica.get(parejas[0].id) ?? 0) + 1);
  }
  const resultado: EntregaConsulta[] = [],
    espejos = new Set<string>();
  for (const a of auditorias) {
    const datos = a.datos;
    const pareja = parejaPorResumen.get(a.id);
    if (esResumen(a) && (datos.resumenEntrega === true || (pareja && cantidadPorCanonica.get(pareja) === 1))) continue;
    if (
      !datos ||
      !["ENTREGA", "ENTREGA_OFICINA"].includes(String(datos.accion))
    )
      continue;
    const detalle = objeto(datos.consultaEntrega);
    if (detalle?.version === 1) {
      const eventoId = texto(detalle.eventoEntregaId);
      if (eventoId) espejos.add(eventoId);
      const fecha = fechaValida(detalle.fecha);
      if (!fecha) continue;
      const lineas = Array.isArray(detalle.cantidades)
        ? detalle.cantidades.map(objeto)
        : [];
      const validas =
        lineas.length > 0 &&
        lineas.every(
          (l) =>
            l &&
            texto(l.producto) &&
            Number.isSafeInteger(l.cantidad) &&
            Number(l.cantidad) >= 0 &&
            (l.cantidadRegalo === undefined || (
              Number.isSafeInteger(l.cantidadRegalo) && Number(l.cantidadRegalo) >= 0 &&
              Number.isSafeInteger(l.cantidadConPrecio) && Number(l.cantidadConPrecio) >= 0 &&
              Number(l.cantidadConPrecio) + Number(l.cantidadRegalo) === Number(l.cantidad)
            )),
        );
      const cantidades = validas
        ? lineas.map((l) => ({
            producto: String(l!.producto),
            cantidad: Number(l!.cantidad),
            ...(Number.isSafeInteger(l!.cantidadRegalo) && Number(l!.cantidadRegalo) >= 0 && Number(l!.cantidadRegalo) <= Number(l!.cantidad)
              ? { cantidadRegalo: Number(l!.cantidadRegalo) } : {}),
          }))
        : null;
      if (cantidades && !cantidades.some((l) => l.cantidad > 0)) continue;
      resultado.push({
        id: a.id,
        pedidoId: a.registroId,
        fecha,
        ...(incluirRegistroAuditoria ? { registradoAt: a.fecha } : {}),
        repartidorId: texto(detalle.repartidorId),
        cantidades,
        fuente: "AUDITORIA",
        ...(datos.accion === "ENTREGA_OFICINA" ? { origenGestion: "PEDIDOS" as const } :
          detalle.origenGestion === "PEDIDOS" ? { origenGestion: "PEDIDOS" as const } :
          texto(detalle.embarqueSalidaId) && eventoId ? { origenGestion: "EMBARQUES" as const } : {}),
        ...((datos.accion === "ENTREGA_OFICINA" && datos.saleDeEmbarqueId === null ||
          datos.accion === "ENTREGA" && detalle.origenGestion === "PEDIDOS" && detalle.sinEmbarqueAlRegistrar === true) &&
          detalle.embarqueSalidaId === undefined && detalle.embarqueId === undefined &&
          detalle.eventoEntregaId === null && detalle.posCierre !== true && validas
          ? { sinEmbarqueAlRegistrar: true as const } : {}),
        ...(detalle.embarqueSalidaId === null ? { embarqueSalidaId: null } :
          texto(detalle.embarqueSalidaId) ? { embarqueSalidaId: texto(detalle.embarqueSalidaId)! } : {}),
        ...(detalle.posCierre === true ? { incompleto: true } : {}),
        ...(detalle.regalosPedido === true ? { regalosPedido: true,
          ...(texto(detalle.embarqueId) ? { embarqueId: texto(detalle.embarqueId)! } : {}),
        } : {}),
        precisionDia: detalle.precisionFecha === "DIA",
      });
    } else {
      resultado.push({
        id: a.id,
        pedidoId: a.registroId,
        fecha: fechaValida(datos.fechaEntrega) ?? a.fecha,
        repartidorId:
          datos.accion === "ENTREGA_OFICINA" ? texto(datos.repartidorId) : null,
        cantidades: null,
        fuente: "HISTORICO",
        precisionDia: datos.accion === "ENTREGA_OFICINA",
        ...(datos.parcial === false && datos.estadoEntrega === "ENTREGADO"
          ? { legadoCompleto: true }
          : {}),
      });
    }
  }
  for (const m of movimientos) {
    const meta = leerMetadata(m.metadata);
    if (
      !meta.pedidoId ||
      (meta.eventoEntregaId && espejos.has(meta.eventoEntregaId))
    )
      continue;
    resultado.push({
      id: m.id,
      pedidoId: meta.pedidoId,
      fecha: m.createdAt,
      repartidorId: m.embarque.trabajadorId,
      cantidades:
        meta.posCierre || !Number.isSafeInteger(m.cantidad) || m.cantidad <= 0
          ? null
          : [{ producto: m.producto, cantidad: m.cantidad }],
      fuente: "MOVIMIENTO", origenGestion: "EMBARQUES",
      ...(m.embarqueId ? { embarqueSalidaId: m.embarqueId } : {}),
    });
  }
  // Reutilizar únicamente los hechos exactos del cerrador. Si una captura
  // de auditoría o ledger ya declara esa identidad, es el espejo del mismo
  // evento y no se añade un segundo delta. Las sumas se validan abajo contra
  // todo el acumulado vigente, incluyendo entregas parciales y regalos.
  const identidadesMovimiento = new Set(movimientos.flatMap(m => {
    const meta = leerMetadata(m.metadata);
    return meta.eventoEntregaId ? [meta.eventoEntregaId] : [];
  }));
  // Una clave antigua también debe tener un vínculo de misión corroborado:
  // la asignación actual, o el snapshot explícito al salir de una misión
  // anterior (#447). El código del cerrador guarda ese snapshot al desasignar
  // un parcial. No deducir origen por cercanía temporal ni por importe.
  const posibles = historicos.flatMap(p => (p.entregasExigibles ?? []).flatMap(fila => {
    if (fila.eventoId && (espejos.has(fila.eventoId) || identidadesMovimiento.has(fila.eventoId))) return [];
    const hecho = leerHechoCierre(p.id, fila, incluirRegistroAuditoria === true);
    return hecho ? [{ pedido: p, hecho, fila }] : [];
  }));
  const idsPrevios = [...new Set(posibles.filter(x => x.hecho.embarqueId !== x.pedido.embarqueId).map(x => x.pedido.id))];
  const salidasPrevias = idsPrevios.length ? await tx.historial.findMany({
    where: { entidad: "Pedido", accion: "ACUMULADO_SALIDA_MISION", registroId: { in: idsPrevios } },
    select: { registroId: true, datos: true },
  }) : [];
  const misionesPrevias = new Map<string,Set<string>>();
  for (const salida of salidasPrevias) {
    try {
      const d = objeto(JSON.parse(salida.datos));
      if (typeof d?.embarqueId !== "string" || !objeto(d.acumulado)) continue;
      const ids = misionesPrevias.get(salida.registroId) ?? new Set<string>();
      ids.add(d.embarqueId);
      misionesPrevias.set(salida.registroId, ids);
    } catch { /* Un snapshot corrupto no demuestra pertenencia previa. */ }
  }
  for (const { pedido, hecho, fila } of posibles.sort((a,b) => +a.hecho.fecha - +b.hecho.fecha || a.hecho.id.localeCompare(b.hecho.id))) {
    if (!hecho.embarqueId || (hecho.embarqueId !== pedido.embarqueId && !misionesPrevias.get(pedido.id)?.has(hecho.embarqueId))) continue;
    // No aceptar un delta de agua/hielo/bolsas cuya cantidad previa
    // contradiga los hechos anteriores. Botellón legado tiene dos columnas
    // de canal independientes: su total se comprueba por SKU abajo.
    for (const raw of fila.lineas as unknown[]) {
      const l = objeto(raw)!;
      if (l.producto === "BOTELLON") continue;
      const antes = resultado.filter(e=>e.pedidoId===pedido.id && +e.fecha < +hecho.fecha);
      const anterior = antes.flatMap(e=>e.cantidades??[]).filter(x=>x.producto===l.producto)
        .reduce((n,x)=>n+x.cantidad-(x.cantidadRegalo??0),0);
      if (anterior !== l.cantidadPrevia) hecho.incompleto = true;
    }
    resultado.push(hecho);
  }
  // #1409: el mostrador que nace entregado tiene prueba temporal y de canal.
  // Corroborar la creación de Pedidos con su auditoría, no la asignación mutable.
  // Solo se consulta CREATE de candidatos sin un hecho de entrega previo.
  const idsConHechos = new Set(resultado.map(e => e.pedidoId));
  const candidatosMostrador = historicos.filter(p => !idsConHechos.has(p.id) &&
    esVentaMostradorEntregadaAlVender(p) && p.embarqueId===null && p.embarqueOrigenId===null &&
    Number.isSafeInteger(p.numero) && Number.isFinite(+p.createdAt) &&
    Math.abs(+p.createdAt - +p.fecha) <= 1000).map(p => p.id);
  const altasMostrador = candidatosMostrador.length ? await tx.historial.findMany({
    where:{entidad:"Pedido",accion:"CREATE",registroId:{in:candidatosMostrador}},
    select:{registroId:true,accion:true,fecha:true,datos:true,usuarioId:true},
  }) : [];
  const pruebasAlta = new Map<string,typeof altasMostrador>();
  for(const a of altasMostrador){
    if(a.accion!=="CREATE")continue;
    const prev=pruebasAlta.get(a.registroId)??[];
    prev.push(a); pruebasAlta.set(a.registroId,prev);
  }
  const pruebaMostrador = (p: typeof historicos[number]) => {
    const altas=pruebasAlta.get(p.id)??[];
    if(altas.length!==1||!altas[0].usuarioId||+altas[0].fecha<+p.createdAt||+altas[0].fecha-+p.createdAt>5000)return false;
    try{
      const d=objeto(JSON.parse(altas[0].datos));
      return d?.canal==="PUNTO"&&d.origen===p.origen&&d.numero===p.numero&&
        (d.origen==="PEDIDO"||d.origen==="VENTA_RAPIDA");
    }catch{return false;}
  };
  for (const p of historicos) {
    const evidencias = resultado.filter((e) => e.pedidoId === p.id);
    const conocido = new Map<string, number>();
    for (const e of evidencias)
      for (const l of e.cantidades ?? [])
        conocido.set(l.producto, (conocido.get(l.producto) ?? 0) + l.cantidad);
    const acumulado = p.items.length
      ? p.items.map((i) => ({ producto: i.producto, cantidad: i.cantEntrega + (i.cantRegaloEntrega ?? 0) }))
      : [
          { producto: "PACA_AGUA", cantidad: p.cPacaAguaEnt },
          { producto: "PACA_HIELO", cantidad: p.cPacaHieloEnt },
          {
            producto: "BOTELLON",
            cantidad: p.cBotellonFabEnt + p.cBotellonDomEnt,
          },
          { producto: "BOLSA_AGUA", cantidad: p.cBolsaAguaEnt },
          { producto: "BOLSA_HIELO", cantidad: p.cBolsaHieloEnt },
        ];
    const porProducto = new Map<string, number>();
    for (const l of acumulado)
      porProducto.set(
        l.producto,
        (porProducto.get(l.producto) ?? 0) + l.cantidad,
      );
    const incompleto =
      [...porProducto].some(
        ([producto, cantidad]) => cantidad !== (conocido.get(producto) ?? 0),
      ) ||
      [...conocido].some(
        ([producto, cantidad]) => cantidad !== (porProducto.get(producto) ?? 0),
      );
    const exceso = [...conocido].some(
      ([producto, cantidad]) => cantidad > (porProducto.get(producto) ?? 0),
    );
    const alVender = [...porProducto]
      .filter(([, cantidad]) => cantidad > 0)
      .map(([producto, cantidad]) => ({ producto, cantidad }));
    // #989: lo entregado coincide con lo pedido en cada línea, sin ajustes ni reducciones.
    // Sin el conteo de relaciones (lector parcial) no hay forma de comprobarlo: no se infiere.
    const conteo = (p as { _count?: { ajustesCantidad: number; reduccionesComerciales: number } })._count;
    const completoSinAjustes =
      !!conteo &&
      conteo.ajustesCantidad === 0 &&
      conteo.reduccionesComerciales === 0 &&
      p.items.length > 0 &&
      p.items.every(
        (i) =>
          i.cantEntrega === i.cantPedido &&
          (i.cantRegaloEntrega ?? 0) === (i.cantRegaloPedido ?? 0),
      ) &&
      alVender.length > 0;
    // #989: un solo registro anterior a #516 que declara entrega completa no deja nada que
    // repartir entre fechas: las cantidades son el acumulado. Con dos o más eventos (p. ej.
    // parcial + completo) sigue siendo incierto.
    if (
      evidencias.length === 1 &&
      evidencias[0].legadoCompleto === true &&
      evidencias[0].cantidades === null &&
      p.estadoEntrega === "ENTREGADO" &&
      completoSinAjustes
    ) {
      evidencias[0].cantidades = alVender;
      continue;
    }
    for (const e of evidencias)
      if (incompleto) {
        e.incompleto = true;
        if (exceso) e.cantidades = null;
      }
    if (
      !evidencias.length &&
      p.entregadoAt &&
      alVender.length &&
      (esVentaMostradorEntregadaAlVender({
        canal: p.canal,
        estadoEntrega: p.estadoEntrega,
        fecha: p.fecha,
        entregadoAt: p.entregadoAt,
      }) ||
        (completoSinAjustes &&
          esVentaEntregadaAlCrear({
            origen: p.origen,
            estadoEntrega: p.estadoEntrega,
            fecha: p.fecha,
            entregadoAt: p.entregadoAt,
          })))
    ) {
      resultado.push({
        id: `historico:${p.id}`,
        pedidoId: p.id,
        fecha: p.entregadoAt,
        repartidorId: p.entregadoPorId,
        cantidades: alVender,
        fuente: "HISTORICO",
        ...(completoSinAjustes && pruebaMostrador(p) ? {origenGestion:"PEDIDOS" as const,sinEmbarqueAlRegistrar:true as const} : {}),
        // Venta libre: la hora es la del registro en el cierre; se declara sin verificar.
        precisionDia: p.origen === "VENTA_LIBRE",
      });
      continue;
    }
    if ((!evidencias.length || incompleto) && p.entregadoAt)
      resultado.push({
        id: `historico:${p.id}`,
        pedidoId: p.id,
        fecha: p.entregadoAt,
        repartidorId: p.entregadoPorId,
        cantidades: null,
        fuente: "HISTORICO",
        precisionDia: true,
        incompleto: true,
      });
  }
  return limitarRango(resultado, rango);
}

/** #795: identidad explícita de misión en capturas nuevas; no se deriva de la asignación actual. */
export async function leerEntregasRegalosDeMisiones(tx: Tx, embarqueIds: string[]): Promise<EntregaConsulta[]> {
  if (!embarqueIds.length) return []
  const ids = new Set(embarqueIds)
  const candidatos = await tx.historial.findMany({
    where: { entidad: 'Pedido', accion: 'UPDATE',
      AND: [{ datos: { contains: '"regalosPedido":true' } },
        { OR: embarqueIds.map(id => ({ datos: { contains: `"embarqueId":${JSON.stringify(id)}` } })) }],
    },
    select: { registroId: true },
  })
  return (await leerEntregasConsulta(tx, { ids: [...new Set(candidatos.map(c => c.registroId))] }))
    .filter(e => e.regalosPedido && e.embarqueId && ids.has(e.embarqueId))
}
