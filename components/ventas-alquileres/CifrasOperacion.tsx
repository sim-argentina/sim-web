"use client";

// Cifras de una operación (evento de alquiler en B2; venta en B3), con la definición única de
// lib/ventasAlquileres.ts: importe acordado, cobrado y pendiente por un lado; costos reales y
// resultado por otro. El resultado es PROVISIONAL mientras está en curso: depende de los costos
// registrados hasta el momento. En curso se muestran la ganancia esperada y el resultado por
// separado; «Contra lo esperado» (la comparación) queda para las finalizadas con estimación
// (vistaEsperado). Sin costo estimado no hay comparación; $ 0 es una estimación.
// Venta (B3): además, las referencias del presupuesto AL VENDER (precio objetivo y su margen,
// ganancia al margen objetivo, precio final del presupuesto) y la «Diferencia respecto del precio
// objetivo» (acordado − precio objetivo), que se conoce al vender; contra el margen objetivo, al
// finalizar. Todo sale de las copias guardadas en la venta, no del presupuesto actual.
// IVA de venta (solo ventas): la venta sin IVA es la base del resultado y del margen; el IVA va
// aparte y el total al cliente es lo que se cobra (cobrado y pendiente van contra el total).

import { ROTULOS, formatoMargen, formatoPesos, formatoPuntos, type TipoOperacion } from "@/lib/ventasAlquileres";
import { diaDeInstante, margenEditable, pesos } from "@/lib/ventasAlquileresB1";
import { TextoCotizacion } from "./cotizacion";
import { vistaEsperado, type AjusteDto, type OperacionDto } from "@/lib/ventasAlquileresOperaciones";
import { Cifra, Seccion } from "./ui";

const tonoSigno = (c: number) => (c < 0 ? "rojo" : c > 0 ? "verde" : undefined);
const conSigno = (c: number) => (c > 0 ? `+${formatoPesos(c)}` : formatoPesos(c));
const SUJETO: Record<TipoOperacion, { este: string; final: string }> = {
  alquiler: { este: "este evento", final: "finalizado" },
  venta: { este: "esta venta", final: "finalizada" },
};

export function CifrasOperacion({ op }: { op: OperacionDto }) {
  const c = op.cifras;
  const s = SUJETO[op.tipo];
  const anulada = op.anuladaEn !== null;
  const vista = vistaEsperado(c);
  return (
    <Seccion titulo="Cifras" id="titulo-cifras">
      {anulada ? <p className="mb-2 text-sm text-white/55">Anulad{op.tipo === "venta" ? "a" : "o"}: no suma en los resúmenes.</p> : null}
      <div className="grid gap-x-8 md:grid-cols-2">
        <dl aria-label="Cobro" className="divide-y divide-white/5">
          {op.tipo === "venta" ? (
            <>
              <Cifra etiqueta={ROTULOS.ventaSinIva} valor={pesos(c.acordado)} ayuda="Importe acordado sin IVA: la base del resultado." />
              <Cifra etiqueta={`${ROTULOS.ivaVenta} (21 %)`} valor={c.ivaVenta > 0 ? pesos(c.ivaVenta) : "No se agrega"}
                ayuda={c.ivaVenta > 0 ? "Separado como referencia: no es una liquidación de impuestos." : undefined} />
              <Cifra etiqueta={ROTULOS.totalCliente} valor={pesos(c.totalCliente)} fuerte />
              <Cifra etiqueta={c.ivaVenta > 0 ? ROTULOS.totalCobrado : "Cobrado"} valor={pesos(c.cobrado)} />
              {c.ivaVenta > 0 ? <Cifra etiqueta={ROTULOS.cobradoSinIva} valor={pesos(c.cobradoSinIva)} ayuda={`IVA cobrado: ${pesos(c.cobradoIva)}. Calculado con el total actual (21/121 de lo cobrado), no guardado.`} /> : null}
            </>
          ) : (
            <>
              <Cifra etiqueta={ROTULOS.importeAcordado} valor={pesos(c.acordado)} fuerte />
              <Cifra etiqueta="Cobrado" valor={pesos(c.cobrado)} />
            </>
          )}
          <Cifra etiqueta="Pendiente de cobro" valor={pesos(c.pendiente)} tono={c.pendiente > 0 ? "ambar" : undefined}
            ayuda={c.pendiente > 0 && !c.provisional ? `${s.final[0].toUpperCase()}${s.final.slice(1)} con saldo: los cobros se registran sin reabrir.` : op.tipo === "venta" && c.ivaVenta > 0 ? "Sobre el total con IVA." : undefined} />
        </dl>
        <dl aria-label="Resultado" className="divide-y divide-white/5">
          <Cifra etiqueta="Costos reales" valor={pesos(c.costosReales)} />
          <Cifra etiqueta={c.provisional ? "Resultado provisional" : "Resultado final"} valor={pesos(c.resultado)} fuerte tono={c.resultado < 0 ? "rojo" : undefined}
            ayuda={c.provisional
              ? `${op.tipo === "venta" ? "Venta sin IVA" : "Acordado"} − costos registrados hasta el momento. Puede cambiar: los costos pueden no estar completos hasta finalizar.`
              : `${op.tipo === "venta" ? "Venta sin IVA" : "Acordado"} − costos reales. No depende de lo cobrado.`} />
          <Cifra etiqueta={c.provisional ? "Margen provisional" : "Margen real"} valor={formatoMargen(c.margenRealDecimas)} />
        </dl>
      </div>

      <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 p-3">
        <p className="text-xs font-bold uppercase tracking-wide text-white/50">{vista === "comparacion" ? "Contra lo esperado" : "Lo esperado"}</p>
        {c.esperado ? (
          <dl className="mt-1 divide-y divide-white/5">
            <Cifra etiqueta="Costo estimado" valor={pesos(c.esperado.costoEstimado)} ayuda={c.esperado.costoEstimado === 0 ? "Estimado en $ 0." : undefined} />
            <Cifra etiqueta={ROTULOS.gananciaEsperada} valor={pesos(c.esperado.ganancia)} ayuda={`${op.tipo === "venta" ? "Venta sin IVA" : "Acordado"} − costo estimado · margen ${formatoMargen(c.esperado.margenDecimas)}`} />
            {vista === "comparacion" ? (
              <>
                <Cifra etiqueta="Diferencia contra lo esperado" valor={conSigno(c.esperado.diferencia)} tono={tonoSigno(c.esperado.diferencia)}
                  ayuda={`Resultado final − ganancia esperada · ${formatoPuntos(c.esperado.diferenciaMargenDecimas)}`} />
                <Cifra etiqueta="Por costos" valor={conSigno(c.esperado.diferenciaCostos)} tono={tonoSigno(c.esperado.diferenciaCostos)}
                  ayuda="Costo estimado − costos reales (negativo = se gastó más)." />
              </>
            ) : null}
          </dl>
        ) : (
          <p className="mt-1 text-sm text-white/60">Sin estimación: {s.este} no se compara con lo esperado.</p>
        )}
        {vista === "solo_esperado" ? (
          <p className="mt-2 text-xs text-white/55">
            En curso: la ganancia esperada y el resultado provisional van por separado. La comparación se hace al finalizar, cuando los costos reales estén completos.
          </p>
        ) : null}
      </div>
      {op.tipo === "venta" && c.objetivo ? <ReferenciasVenta op={op} /> : null}
    </Seccion>
  );
}

/** Cada cambio del importe acordado, con su motivo (obligatorio cuando baja). */
export function AjustesImporte({ ajustes }: { ajustes: ReadonlyArray<AjusteDto> }) {
  if (!ajustes.length) return null;
  return (
    <Seccion titulo="Cambios del importe acordado" id="titulo-ajustes">
      <ul className="divide-y divide-white/5 text-sm">
        {ajustes.map((a) => (
          <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="tabular-nums">{pesos(a.anterior)} → <strong>{pesos(a.nuevo)}</strong></span>
              <span className="block text-xs text-white/55">{diaDeInstante(a.creadoEn)} · {a.nuevo < a.anterior ? "baja" : "suba"}{a.motivo ? ` · ${a.motivo}` : ""}</span>
            </span>
            <span className={`shrink-0 tabular-nums font-semibold ${a.nuevo < a.anterior ? "text-red-300" : "text-green-300"}`}>{conSigno(a.nuevo - a.anterior)}</span>
          </li>
        ))}
      </ul>
    </Seccion>
  );
}

/** Venta: las referencias del presupuesto guardadas al vender, y contra el margen objetivo al finalizar. */
function ReferenciasVenta({ op }: { op: OperacionDto }) {
  const c = op.cifras;
  const o = c.objetivo!;
  return (
    <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 p-3">
      <p className="text-xs font-bold uppercase tracking-wide text-white/50">Contra el presupuesto (copiado al vender)</p>
      <dl className="mt-1 divide-y divide-white/5">
        {op.ivaCompraEstimado > 0 ? (
          <Cifra etiqueta="IVA de compra en los costos estimados" valor={pesos(op.ivaCompraEstimado)} ayuda="Integra el costo considerado: no se descuenta como crédito fiscal." />
        ) : null}
        {op.cotizacionUsd !== null ? (
          <Cifra etiqueta="Dólar de la venta" valor={pesos(op.cotizacionUsd)}
            ayuda={op.cotizacion ? <>Copiado del presupuesto: <TextoCotizacion c={op.cotizacion} corto /></> : "Copiado del presupuesto al vender."} />
        ) : null}
        <Cifra etiqueta={`${ROTULOS.precioObjetivo} (sin IVA)`} valor={pesos(o.precio)}
          ayuda={op.margenObjetivoBp !== null ? `Con el margen objetivo del ${margenEditable(op.margenObjetivoBp)} % sobre los costos estimados.` : undefined} />
        <Cifra etiqueta={ROTULOS.gananciaObjetivo} valor={pesos(o.ganancia)} ayuda={`Precio objetivo − costos estimados · margen ${formatoMargen(o.margenDecimas)}`} />
        <Cifra etiqueta={`${ROTULOS.precioFinal} del presupuesto (sin IVA)`} valor={op.precioFinal === null ? "—" : pesos(op.precioFinal)}
          ayuda={op.precioFinal === null ? "El presupuesto no tenía precio final: proponía el precio objetivo." : undefined} />
        <Cifra etiqueta={`${ROTULOS.importeAcordado} (sin IVA)`} valor={pesos(c.acordado)} />
        <Cifra etiqueta={ROTULOS.diferenciaObjetivo} valor={conSigno(o.diferenciaPrecio)} tono={tonoSigno(o.diferenciaPrecio)}
          ayuda="Importe acordado − precio objetivo. Puede venir de una negociación, pero también de un redondeo o de un ajuste anterior al envío." />
        {c.provisional ? null : (
          <Cifra etiqueta="Contra el margen objetivo" valor={conSigno(o.diferencia)} tono={tonoSigno(o.diferencia)}
            ayuda={`Resultado final − ganancia al margen objetivo · ${formatoPuntos(o.diferenciaMargenDecimas)}`} />
        )}
      </dl>
      {c.provisional ? <p className="mt-2 text-xs text-white/55">El resultado se compara con el margen objetivo al finalizar.</p> : null}
    </div>
  );
}
