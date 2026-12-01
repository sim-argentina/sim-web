"use client";

// Resumen de un listado de operaciones (eventos en B2, ventas en B3). Suma EXACTAMENTE las filas
// listadas (resumenListado), así tarjetas y listado cuadran. Las anuladas no suman. El resultado
// final (finalizadas) y el provisional (en curso) van siempre separados. Lo esperado y lo real se
// comparan sobre el MISMO conjunto: las finalizadas con costo estimado (esperado.finalizadas). Las
// en curso no se comparan: su resultado depende de los costos registrados hasta el momento.
// Ventas: venta sin IVA (la base de los resultados), IVA de venta y total al cliente por separado;
// lo cobrado y el pendiente van contra el total. Todo en pesos (los dólares ya se pasaron a pesos
// con la cotización de cada presupuesto).

import type { ReactNode } from "react";
import { ROTULOS, formatoMargen, formatoPesos, type Resumen, type TipoOperacion } from "@/lib/ventasAlquileres";
import { pesos } from "@/lib/ventasAlquileresB1";
import { cx } from "@/app/admin/(panel)/interacciones/ui";

const NOMBRES: Record<TipoOperacion, { uno: string; varios: string; fin: string; finVarios: string; un: string; ningun: string; los: string }> = {
  alquiler: { uno: "evento", varios: "eventos", fin: "finalizado", finVarios: "finalizados", un: "un", ningun: "Ningún", los: "Los" },
  venta: { uno: "venta", varios: "ventas", fin: "finalizada", finVarios: "finalizadas", un: "una", ningun: "Ninguna", los: "Las" },
};

function Tarjeta({ titulo, valor, detalle, tono, ancho }: { titulo: string; valor: ReactNode; detalle?: ReactNode; tono?: "ambar" | "rojo" | "verde"; ancho?: boolean }) {
  return (
    <div className={cx("rounded-2xl border border-white/10 bg-black/30 p-3", ancho && "col-span-2 md:col-span-4")}>
      <dt className="text-xs font-bold uppercase tracking-wide text-white/50">{titulo}</dt>
      <dd className={cx("mt-1 text-lg font-black tabular-nums", tono === "ambar" && "text-amber-200", tono === "rojo" && "text-red-300", tono === "verde" && "text-green-300")}>{valor}</dd>
      {detalle ? <dd className="mt-0.5 text-xs text-white/55">{detalle}</dd> : null}
    </div>
  );
}

export function ResumenOperaciones({ tipo, resumen: r }: { tipo: TipoOperacion; resumen: Resumen }) {
  const n = NOMBRES[tipo];
  const cuantas = (k: number, fin = false) => `${k} ${k === 1 ? (fin ? n.fin : n.uno) : fin ? n.finVarios : n.varios}`;
  const e = r.esperado;
  const f = e.finalizadas;
  const conEstimacionFin = f.operaciones === 1 ? `${n.un} ${n.uno} ${n.fin}` : `${f.operaciones} ${n.varios} ${n.finVarios}`;
  const enCursoConEstimacion = e.operaciones - f.operaciones;
  const signo = (c: number) => (c > 0 ? `+${formatoPesos(c)}` : formatoPesos(c));
  return (
    <section aria-label="Resumen de lo listado" className="space-y-2">
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Tarjeta titulo={n.varios[0].toUpperCase() + n.varios.slice(1)} valor={r.cantidad} detalle={`${r.finalizadas} ${r.finalizadas === 1 ? n.fin : n.finVarios} · ${r.enCurso} en curso`} />
        {tipo === "venta" ? (
          <>
            <Tarjeta titulo={ROTULOS.ventaSinIva} valor={pesos(r.acordado)} detalle="Base de los resultados" />
            <Tarjeta titulo={ROTULOS.ivaVenta} valor={pesos(r.ivaVenta)} detalle={r.conIva ? `${r.conIva === 1 ? "1 venta" : `${r.conIva} ventas`} con IVA, separado` : "Ninguna con IVA"} />
            <Tarjeta titulo="Total al cliente" valor={pesos(r.totalCliente)} />
            <Tarjeta titulo={r.ivaVenta > 0 ? ROTULOS.totalCobrado : "Cobrado"} valor={pesos(r.cobrado)}
              detalle={r.ivaVenta > 0 ? `${ROTULOS.cobradoSinIva}: ${pesos(r.cobradoSinIva)}` : undefined} />
          </>
        ) : (
          <>
            <Tarjeta titulo="Importe acordado" valor={pesos(r.acordado)} />
            <Tarjeta titulo="Cobrado" valor={pesos(r.cobrado)} />
          </>
        )}
        <Tarjeta titulo="Pendiente de cobro" valor={pesos(r.pendiente)} tono={r.pendiente > 0 ? "ambar" : undefined}
          detalle={r.pendienteEnFinalizadas > 0 ? `${pesos(r.pendienteEnFinalizadas)} de ${r.finalizadas === 1 ? `${n.un} ${n.uno} ${n.fin}` : `${n.varios} ${n.finVarios}`}` : undefined} />
        <Tarjeta titulo="Costos reales" valor={pesos(r.costosReales)} />
        <Tarjeta titulo="Resultado final" valor={pesos(r.resultadoFinal)} tono={r.resultadoFinal < 0 ? "rojo" : undefined}
          detalle={r.finalizadas ? `${cuantas(r.finalizadas, true)} · margen ${formatoMargen(r.margenFinalDecimas)}` : `${n.ningun} ${n.uno} ${n.fin}`} />
        <Tarjeta titulo="Resultado provisional" valor={pesos(r.resultadoProvisional)} tono={r.resultadoProvisional < 0 ? "rojo" : undefined}
          detalle={r.enCurso ? `${cuantas(r.enCurso)} en curso, con los costos registrados hasta ahora` : `${n.ningun} ${n.uno} en curso`} />
        <Tarjeta titulo="Contra lo esperado" valor={f.operaciones ? signo(f.diferencia) : "—"}
          tono={f.operaciones ? (f.diferencia < 0 ? "rojo" : f.diferencia > 0 ? "verde" : undefined) : undefined}
          detalle={f.operaciones ? `Resultado final − ganancia esperada, en ${conEstimacionFin}` : `${n.ningun} ${n.uno} ${n.fin} con estimación`} />
      </dl>
      <p className="rounded-2xl border border-white/10 bg-white/[0.02] px-3 py-2 text-sm text-white/70">
        <span className="font-bold text-white/85">Contra lo esperado: </span>
        {f.operaciones
          ? <>en {conEstimacionFin} con estimación (el mismo conjunto para los dos números), la ganancia esperada era {pesos(f.ganancia)} y el resultado final fue {pesos(f.resultado)} (<strong className={f.diferencia < 0 ? "text-red-300" : f.diferencia > 0 ? "text-green-300" : ""}>{signo(f.diferencia)}</strong>).</>
          : <>todavía no hay {n.varios} {n.finVarios} con estimación; la comparación se hace cuando el resultado es final.</>}
        {" "}{n.los} {n.varios} en curso no se comparan: su resultado depende de los costos registrados hasta el momento
        {enCursoConEstimacion > 0 ? ` (${enCursoConEstimacion} con estimación se ${enCursoConEstimacion === 1 ? "compara" : "comparan"} al finalizar)` : ""}.
        {e.operaciones < r.cantidad ? ` ${r.cantidad - e.operaciones === 1 ? `${n.un.replace(/^u/, "U")} ${n.uno} no tiene` : `${r.cantidad - e.operaciones} ${n.varios} no tienen`} estimación y no se ${r.cantidad - e.operaciones === 1 ? "compara" : "comparan"}.` : ""}
      </p>
      {tipo === "venta" && r.cantidad > 0 ? <ContraObjetivo r={r} signo={signo} /> : null}
    </section>
  );
}

/**
 * Solo ventas: contra el presupuesto, con cada comparación sobre su propio conjunto equivalente.
 * - Diferencia respecto del precio objetivo: Σ acordado − Σ precio objetivo de TODAS las ventas
 *   listadas (se conoce al vender: puede ser negociación, redondeo o un ajuste previo al envío).
 * - Contra el margen objetivo: resultado final − ganancia al margen objetivo, solo de las finalizadas.
 */
function ContraObjetivo({ r, signo }: { r: Resumen; signo: (c: number) => string }) {
  const o = r.objetivo;
  const tono = (c: number) => (c < 0 ? "rojo" : c > 0 ? "verde" : undefined);
  return (
    <dl className="grid grid-cols-1 gap-2 md:grid-cols-2">
      <Tarjeta titulo={ROTULOS.diferenciaObjetivo} valor={signo(o.diferenciaPrecio)} tono={tono(o.diferenciaPrecio)}
        detalle={`Acordado ${pesos(o.acordado)} − precio objetivo ${pesos(o.precio)}, en ${o.operaciones === 1 ? "la venta listada" : `las ${o.operaciones} ventas listadas`}.`} />
      <Tarjeta titulo="Contra el margen objetivo" valor={o.finalizadas.operaciones ? signo(o.finalizadas.diferencia) : "—"}
        tono={o.finalizadas.operaciones ? tono(o.finalizadas.diferencia) : undefined}
        detalle={o.finalizadas.operaciones
          ? `Resultado final ${pesos(o.finalizadas.resultado)} − ${ROTULOS.gananciaObjetivo.toLowerCase()} ${pesos(o.finalizadas.ganancia)}, en ${o.finalizadas.operaciones === 1 ? "la venta finalizada" : `las ${o.finalizadas.operaciones} ventas finalizadas`}.`
          : "Ninguna venta finalizada: las en curso se comparan al finalizar."} />
    </dl>
  );
}
