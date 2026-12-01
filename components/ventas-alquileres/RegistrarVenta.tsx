"use client";

// Registrar la venta de un presupuesto (B3). Propone el precio final del presupuesto o, si no
// tiene, el precio objetivo (siempre SIN IVA). Fecha de venta (hasta hoy en Argentina), importe
// acordado SIN IVA, «Agregar IVA a la venta» (la del presupuesto, se puede cambiar), notas y,
// opcionales, los cobros (contra el total con IVA) y costos que ya hubo. La base guarda la venta, sus movimientos iniciales y
// el presupuesto en «vendido» en UNA transacción: si algo falla, no queda nada.
// Doble toque y reintentos: el botón se bloquea mientras espera y la clave es la misma en cada
// reintento (la base devuelve la misma venta). Dos pestañas a la vez: la base deja pasar una.

import { useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Aviso, Boton, Panel } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { IMPORTE_MAXIMO, MOVIMIENTOS_POR_CARGA, ROTULOS, esFechaValida, formatoMargen, formatoPesos, ivaDeVenta, leerImporte, textoImporte } from "@/lib/ventasAlquileres";
import { margenEditable, mensajeError, pesos, textoEditable, type PresupuestoDto } from "@/lib/ventasAlquileresB1";
import { previaVenta, type OperacionDto } from "@/lib/ventasAlquileresOperaciones";
import { enviar, nuevaClave } from "./api";
import { TextoCotizacion } from "./cotizacion";
import { CampoImporte, CampoTexto, Casilla, Cifra, INPUT, NotaImportes } from "./ui";

type Linea = { key: string; fecha: string; concepto: string; importe: string };
type Tipo = "ingresos" | "costos";
let n = 0;
const clave = () => `m${++n}`;
const TEXTO: Record<Tipo, { titulo: string; uno: string; ejemplo: string }> = {
  ingresos: { titulo: "Cobros ya recibidos (opcional, con su IVA)", uno: "Cobro", ejemplo: "Ej.: Anticipo" },
  costos: { titulo: "Costos ya pagados (opcional)", uno: "Costo", ejemplo: "Ej.: Compra de la PC" },
};
type Mensaje = { tipo: "error" | "alerta"; texto: string; recargar?: boolean; reintentar?: boolean } | null;

export function RegistrarVenta({ presupuesto: p, onCerrar, onVendida, onRecargar }: {
  presupuesto: PresupuestoDto; onCerrar: () => void; onVendida: (venta: OperacionDto) => void; onRecargar: () => void;
}) {
  const [hoy] = useState(() => hoyEnSim());
  const [fecha, setFecha] = useState(hoy);
  const [importe, setImporte] = useState(() => textoEditable(p.precioTotal));
  const [conIva, setConIva] = useState(p.ivaVenta);
  const [notas, setNotas] = useState("");
  const [lineas, setLineas] = useState<Record<Tipo, Linea[]>>({ ingresos: [], costos: [] });
  const [mostrarErrores, setMostrarErrores] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  // Una clave por intención de vender: la misma en cada reintento y en un doble toque.
  const claveVenta = useRef<string>(nuevaClave());

  const acordado = leerImporte(importe);
  const errores: Record<string, string> = {};
  if (!esFechaValida(fecha) || fecha > hoy || fecha < "2000-01-01") errores.fecha = "Elegí una fecha de hoy o anterior.";
  if (acordado === null || acordado <= 0) errores.importe = importe.trim() ? "Escribí un importe mayor que $ 0." : "Falta el importe acordado.";
  const iva = acordado !== null && acordado > 0 && conIva ? ivaDeVenta(acordado) : 0;
  const total = acordado !== null && acordado > 0 ? acordado + iva : null;
  if (total !== null && total > IMPORTE_MAXIMO) errores.importe = "Con el IVA, el total supera el máximo admitido.";
  let cobros = 0;
  for (const t of ["ingresos", "costos"] as const) {
    lineas[t].forEach((l, i) => {
      if (!esFechaValida(l.fecha) || l.fecha > hoy || l.fecha < "2000-01-01") errores[`${t}${i}.fecha`] = "Hoy o antes.";
      if (!l.concepto.trim()) errores[`${t}${i}.concepto`] = "Falta el concepto.";
      const v = leerImporte(l.importe);
      if (v === null || v <= 0) errores[`${t}${i}.importe`] = "Mayor que $ 0.";
      else if (t === "ingresos") cobros += v;
    });
  }
  if (total !== null && cobros > total) errores.cobros = `Los cobros (${formatoPesos(cobros)}) superan el total a cobrar al cliente (${formatoPesos(total)}).`;
  const valido = Object.keys(errores).length === 0;
  const err = (k: string) => (mostrarErrores ? errores[k] ?? null : null);
  const previa = acordado !== null && acordado > 0 && !errores.importe ? previaVenta(p, acordado, conIva) : null;

  const setLinea = (t: Tipo, i: number, cambio: Partial<Linea>) =>
    setLineas({ ...lineas, [t]: lineas[t].map((l, k) => (k === i ? { ...l, ...cambio } : l)) });

  const registrar = async () => {
    setMostrarErrores(true);
    if (!valido || acordado === null) {
      setMensaje({ tipo: "error", texto: errores.cobros ?? "Revisá los campos marcados." });
      return;
    }
    setOcupado(true);
    setMensaje(null);
    const lista = (t: Tipo) => lineas[t].map((l) => ({ fecha: l.fecha, concepto: l.concepto.trim(), importe: textoImporte(leerImporte(l.importe)!) }));
    const r = await enviar<{ operacion: OperacionDto; repetida?: boolean }>(`/api/admin/ventas-alquileres/presupuestos/${p.id}/venta`, "POST", {
      clave: claveVenta.current, version: p.version,
      datos: { fecha, importe_acordado: textoImporte(acordado), iva_venta: conIva, notas: notas.trim() || null, ingresos: lista("ingresos"), costos: lista("costos") },
    });
    setOcupado(false);
    if (r.ok) {
      onVendida(r.data.operacion);
      return;
    }
    if (r.incierto) {
      setMensaje({ tipo: "alerta", reintentar: true, texto: `${r.error} No se sabe si llegó a registrarse: reintentá, no se va a duplicar.` });
      return;
    }
    const recargar = ["version_desactualizada", "presupuesto_no_vendible", "presupuesto_incompleto", "presupuesto_no_encontrado"].includes(r.codigo ?? "");
    setMensaje({ tipo: "error", texto: r.codigo ? mensajeError(r.codigo) : r.error, recargar });
  };

  const bloqueLineas = (t: Tipo) => (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-bold text-white/85">{TEXTO[t].titulo}</p>
        <Boton onClick={() => setLineas({ ...lineas, [t]: [...lineas[t], { key: clave(), fecha: hoy, concepto: "", importe: "" }] })}
          disabled={ocupado || lineas[t].length >= MOVIMIENTOS_POR_CARGA}>
          <Plus className="h-4 w-4" aria-hidden />Agregar {TEXTO[t].uno.toLowerCase()}
        </Boton>
      </div>
      {lineas[t].length === 0 ? <p className="text-xs text-white/50">Ninguno. También se pueden cargar después, en la ficha de la venta.</p> : null}
      <ul className="space-y-2">
        {lineas[t].map((l, i) => (
          <li key={l.key} className="rounded-2xl border border-white/10 bg-black/30 p-3">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wide text-white/50">{TEXTO[t].uno} {i + 1}</p>
              <Boton variante="fantasma" aria-label={`Quitar ${TEXTO[t].uno.toLowerCase()} ${i + 1}`} disabled={ocupado}
                onClick={() => setLineas({ ...lineas, [t]: lineas[t].filter((_, k) => k !== i) })}>
                <Trash2 className="h-4 w-4" aria-hidden />
              </Boton>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-[10rem_1fr_10rem]">
              <CampoTexto etiqueta="Fecha" tipo="date" valor={l.fecha} onCambio={(v) => setLinea(t, i, { fecha: v })} desde="2000-01-01" hasta={hoy} error={err(`${t}${i}.fecha`)} />
              <div className="col-span-2 row-start-1 sm:col-span-1 sm:row-start-auto">
                <CampoTexto etiqueta="Concepto" valor={l.concepto} onCambio={(v) => setLinea(t, i, { concepto: v })} max={120} placeholder={TEXTO[t].ejemplo} error={err(`${t}${i}.concepto`)} />
              </div>
              <CampoImporte etiqueta="Importe ($)" valor={l.importe} onCambio={(v) => setLinea(t, i, { importe: v })} error={err(`${t}${i}.importe`)} />
            </div>
          </li>
        ))}
      </ul>
    </div>
  );

  return (
    <Panel titulo="Registrar venta" onCerrar={() => !ocupado && onCerrar()} ancho="max-w-2xl"
      pie={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-white/60">{previa ? `${ROTULOS.gananciaEsperada}: ${pesos(previa.esperado!.ganancia)} · ${formatoMargen(previa.esperado!.margenDecimas)}` : "—"}</p>
          <div className="flex gap-2">
            <Boton onClick={onCerrar} disabled={ocupado}>Cancelar</Boton>
            <Boton variante="primario" onClick={() => void registrar()} cargando={ocupado}>Registrar venta</Boton>
          </div>
        </div>
      }>
      <div className="space-y-4">
        <p className="text-sm text-white/70">
          «{p.referencia}». Al registrarla, el presupuesto pasa a <strong>vendido</strong> y queda de solo lectura. La venta guarda una copia de sus costos estimados, su precio objetivo, su precio final y su cotización del dólar: lo que cambie después en el catálogo o en el dólar no la toca.
        </p>
        {mensaje ? (
          <Aviso tipo={mensaje.tipo} acciones={mensaje.recargar ? <Boton onClick={onRecargar}>Recargar el presupuesto</Boton>
            : mensaje.reintentar ? <Boton variante="primario" onClick={() => void registrar()} cargando={ocupado}>Reintentar</Boton> : undefined}>
            {mensaje.texto}
          </Aviso>
        ) : null}

        <dl className="rounded-2xl border border-white/10 bg-black/30 p-3">
          <Cifra etiqueta="Costos estimados" valor={pesos(p.costoTotal)} ayuda={p.ivaCompraTotal > 0 ? `Incluye IVA de compra ${pesos(p.ivaCompraTotal)}.` : undefined} />
          <Cifra etiqueta={`${ROTULOS.precioObjetivo} (sin IVA)`} valor={pesos(p.precioObjetivo)} ayuda={`Margen objetivo del ${margenEditable(p.margenBp)} %.`} />
          <Cifra etiqueta={ROTULOS.gananciaObjetivo} valor={pesos(p.precioObjetivo - p.costoTotal)} />
          <Cifra etiqueta={`${ROTULOS.precioFinal} del presupuesto (sin IVA)`} valor={p.precioFinal === null ? "—" : pesos(p.precioFinal)}
            ayuda={p.precioFinal === null ? "Sin precio final: se propone el precio objetivo." : "Es el que se propone como importe acordado."} />
          {p.cotizacion ? <Cifra etiqueta="Dólar del presupuesto" valor={pesos(p.cotizacion.venta)} ayuda={<>La venta copia esta cotización: <TextoCotizacion c={p.cotizacion} corto /></>} /> : null}
        </dl>

        <div className="grid gap-3 sm:grid-cols-2">
          <CampoTexto etiqueta="Fecha de venta" obligatorio tipo="date" valor={fecha} onCambio={setFecha} desde="2000-01-01" hasta={hoy} error={err("fecha")}
            ayuda="Hoy o antes." />
          <CampoImporte etiqueta={`${ROTULOS.importeAcordado} SIN IVA ($)`} obligatorio valor={importe} onCambio={setImporte} error={err("importe") ?? (importe.trim() && errores.importe ? errores.importe : null)}
            ayuda="Lo que se acordó, sin IVA: es la base de la ganancia. Se guarda aparte del precio final del presupuesto." />
        </div>
        <div className="rounded-2xl border border-white/10 bg-black/30 p-3">
          <Casilla etiqueta={ROTULOS.agregarIvaVenta} marcada={conIva} onCambio={setConIva}
            ayuda={p.ivaVenta ? "El presupuesto lo tenía marcado." : "El presupuesto no lo tenía marcado."} />
          <dl className="mt-1 divide-y divide-white/5">
            <Cifra etiqueta={ROTULOS.ventaSinIva} valor={acordado !== null && acordado > 0 ? pesos(acordado) : "—"} />
            <Cifra etiqueta={`${ROTULOS.ivaVenta} (21 %)`} valor={conIva ? (total !== null ? pesos(iva) : "—") : "No se agrega"} />
            <Cifra etiqueta={ROTULOS.totalCliente} valor={total !== null ? pesos(total) : "—"} fuerte ayuda="Los cobros y el saldo pendiente van contra este total." />
          </dl>
        </div>

        {previa ? (
          <dl className="rounded-2xl border border-white/10 bg-black/30 p-3">
            <Cifra etiqueta={ROTULOS.gananciaEsperada} valor={pesos(previa.esperado!.ganancia)} tono={previa.esperado!.ganancia < 0 ? "rojo" : undefined}
              ayuda={`Venta sin IVA − costos estimados · margen ${formatoMargen(previa.esperado!.margenDecimas)}. El IVA de venta no suma ganancia.`} />
            <Cifra etiqueta={ROTULOS.diferenciaObjetivo} valor={`${previa.objetivo!.diferenciaPrecio > 0 ? "+" : ""}${formatoPesos(previa.objetivo!.diferenciaPrecio)}`}
              tono={previa.objetivo!.diferenciaPrecio < 0 ? "ambar" : undefined}
              ayuda="Importe acordado − precio objetivo, los dos sin IVA: puede ser negociación, un redondeo o un ajuste anterior al envío." />
            {previa.esperado!.ganancia < 0 ? <p className="pt-2 text-sm font-semibold text-red-300">Venta a pérdida: el importe no cubre los costos estimados.</p> : null}
          </dl>
        ) : null}

        {bloqueLineas("ingresos")}
        {err("cobros") ? <p className="text-xs font-semibold text-red-300">{err("cobros")}</p> : null}
        {bloqueLineas("costos")}

        <div className="space-y-1.5">
          <label htmlFor="notas-venta" className="block text-sm font-semibold text-white/80">Notas (opcional)</label>
          <textarea id="notas-venta" value={notas} onChange={(e) => setNotas(e.target.value)} maxLength={2000} rows={2} className={`${INPUT} min-h-20`} />
        </div>
        <NotaImportes />
      </div>
    </Panel>
  );
}
