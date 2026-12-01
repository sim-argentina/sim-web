"use client";

// Cobros y costos de una operación (evento en B2, venta en B3). Los movimientos no se editan:
// se ANULAN con motivo, o se CORRIGEN (la base anula el original y carga el reemplazo en una
// sola transacción). Los cobros se registran, anulan y corrigen también con la operación
// finalizada; los costos, solo en curso (para eso se reabre). Las altas y las correcciones
// llevan una clave: si el resultado es incierto se reintenta con la MISMA y no se duplica.
// Venta con IVA: los cobros van contra el total con IVA y cada cobro vigente muestra su parte de
// venta y de IVA (proporcional, redondeada sobre lo acumulado: con todo cobrado cierra exacto).
// Ese reparto NO se guarda: se calcula con el total actual y cambia si cambia el importe acordado.

import { useEffect, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { Aviso, Boton, Dialogo, Panel, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { esFechaValida, formatoPesos, leerImporte, textoImporte, type TipoMovimiento, type TipoOperacion } from "@/lib/ventasAlquileres";
import { fechaDia, pesos, textoEditable } from "@/lib/ventasAlquileresB1";
import { desgloseDeCobros, mensajeOperacion, type MovimientoDto, type OperacionDto, type Permisos } from "@/lib/ventasAlquileresOperaciones";
import { enviar, nuevaClave } from "./api";
import { CampoImporte, CampoTexto, NotaImportes, Seccion } from "./ui";

type Form = { fecha: string; concepto: string; importe: string; motivo: string };
type Abierto = { modo: "alta"; tipo: TipoMovimiento } | { modo: "corregir"; mov: MovimientoDto };
type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; recargar?: boolean } | null;
type RespuestaOp = { operacion: OperacionDto; repetida?: boolean };

const TEXTO: Record<TipoMovimiento, { uno: string; varios: string; registrar: string; concepto: string }> = {
  ingreso: { uno: "cobro", varios: "Cobros", registrar: "Registrar cobro", concepto: "Ej.: Anticipo, saldo, transferencia" },
  costo: { uno: "costo", varios: "Costos", registrar: "Registrar costo", concepto: "Ej.: Flete, personal, viáticos" },
};
const REABRIR: Record<TipoOperacion, string> = {
  alquiler: "El evento está finalizado: para agregar, anular o corregir costos, primero reabrilo. Los cobros se siguen registrando.",
  venta: "La venta está finalizada: para agregar, anular o corregir costos, primero reabrila. Los cobros se siguen registrando.",
};

export function MovimientosOperacion({ op, permisos, onCambio, onRecargar }: {
  op: OperacionDto; permisos: Permisos; onCambio: (op: OperacionDto) => void; onRecargar: () => void;
}) {
  const [abierto, setAbierto] = useState<Abierto | null>(null);
  // «Hoy» es el día de negocio en Argentina (hoyEnSim), tomado al abrir el formulario: limita el
  // calendario y la validación. La base vuelve a validar con va_hoy() (la misma zona).
  const [hoy, setHoy] = useState(() => hoyEnSim());
  const [form, setForm] = useState<Form>({ fecha: hoy, concepto: "", importe: "", motivo: "" });
  const [errores, setErrores] = useState<Partial<Record<keyof Form, string>>>({});
  const [anulando, setAnulando] = useState<MovimientoDto | null>(null);
  const [motivoAnular, setMotivoAnular] = useState("");
  const [errorAnular, setErrorAnular] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [mensajeForm, setMensajeForm] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const [verAnulados, setVerAnulados] = useState(false);
  const clave = useRef<string>(nuevaClave());
  // Los avisos de éxito se van solos; los de error quedan hasta la próxima acción.
  useEffect(() => {
    if (mensaje?.tipo !== "exito") return;
    const t = setTimeout(() => setMensaje(null), 6000);
    return () => clearTimeout(t);
  }, [mensaje]);

  const puede =(t: TipoMovimiento) => (t === "ingreso" ? permisos.cobros : permisos.costos);
  const c = op.cifras;

  const abrir = (a: Abierto) => {
    const hoy = hoyEnSim();
    setHoy(hoy);
    clave.current = nuevaClave();
    setForm(a.modo === "alta"
      ? { fecha: hoy, concepto: "", importe: "", motivo: "" }
      : { fecha: a.mov.fecha, concepto: a.mov.concepto, importe: textoEditable(a.mov.importe), motivo: "" });
    setErrores({});
    setMensajeForm(null);
    setMensaje(null);
    setAbierto(a);
  };

  const fallo = (r: { error: string; codigo?: string; incierto: boolean }, reintentable: boolean): Mensaje => {
    if (r.incierto) {
      return reintentable
        ? { tipo: "alerta", texto: `${r.error} No se sabe si llegó a guardarse: reintentá, no se va a duplicar.` }
        : { tipo: "alerta", texto: `${r.error} Recargá para ver si se aplicó.`, recargar: true };
    }
    const recargar = ["operacion_finalizada", "operacion_anulada", "movimiento_anulado", "movimiento_no_encontrado", "cobro_supera_pendiente"].includes(r.codigo ?? "");
    return { tipo: "error", texto: r.codigo ? mensajeOperacion(r.codigo, op.tipo) : r.error, recargar };
  };

  const guardar = async () => {
    if (!abierto) return;
    const tipo = abierto.modo === "alta" ? abierto.tipo : abierto.mov.tipo;
    const e: Partial<Record<keyof Form, string>> = {};
    if (!esFechaValida(form.fecha) || form.fecha > hoy) e.fecha = "Elegí una fecha de hoy o anterior.";
    if (!form.concepto.trim()) e.concepto = "Falta el concepto.";
    const importe = leerImporte(form.importe);
    if (importe === null || importe <= 0) e.importe = "Escribí un importe mayor que $ 0, por ejemplo 150.000 o 150.000,50.";
    else if (tipo === "ingreso") {
      const disponible = c.pendiente + (abierto.modo === "corregir" ? abierto.mov.importe : 0);
      if (importe > disponible) e.importe = `Supera el pendiente de cobro (${formatoPesos(disponible)}).`;
    }
    if (abierto.modo === "corregir" && !form.motivo.trim()) e.motivo = "Escribí por qué se corrige (queda en el movimiento anulado).";
    setErrores(e);
    if (Object.keys(e).length || importe === null) return;
    const datos = { fecha: form.fecha, concepto: form.concepto.trim(), importe: textoImporte(importe) };
    setOcupado(true);
    setMensajeForm(null);
    const r = abierto.modo === "alta"
      ? await enviar<RespuestaOp>(`/api/admin/ventas-alquileres/operaciones/${op.id}/movimientos`, "POST", { clave: clave.current, datos: { tipo, ...datos } })
      : await enviar<RespuestaOp>(`/api/admin/ventas-alquileres/movimientos/${abierto.mov.id}`, "POST",
        { accion: "corregir", clave: clave.current, datos: { motivo: form.motivo.trim(), ...datos } });
    setOcupado(false);
    if (r.ok) {
      onCambio(r.data.operacion);
      setAbierto(null);
      setMensaje({ tipo: "exito", texto: abierto.modo === "alta" ? `${TEXTO[tipo].uno[0].toUpperCase()}${TEXTO[tipo].uno.slice(1)} registrado.` : `Corregido: el ${TEXTO[tipo].uno} anterior quedó anulado con el motivo.` });
      return;
    }
    setMensajeForm(fallo(r, true));
  };

  const anular = async () => {
    if (!anulando) return;
    if (!motivoAnular.trim()) {
      setErrorAnular("Escribí el motivo.");
      return;
    }
    setOcupado(true);
    const r = await enviar<RespuestaOp>(`/api/admin/ventas-alquileres/movimientos/${anulando.id}`, "POST", { accion: "anular", motivo: motivoAnular.trim() });
    setOcupado(false);
    if (r.ok) {
      onCambio(r.data.operacion);
      setMensaje({ tipo: "exito", texto: `${TEXTO[anulando.tipo].uno[0].toUpperCase()}${TEXTO[anulando.tipo].uno.slice(1)} anulado.` });
      setAnulando(null);
      return;
    }
    // Anular es idempotente: ante un resultado incierto se puede repetir sin riesgo.
    setErrorAnular(r.incierto ? `${r.error} Reintentá: anular dos veces no hace nada distinto.` : r.codigo ? mensajeOperacion(r.codigo, op.tipo) : r.error);
  };

  const lista = (tipo: TipoMovimiento) => {
    const todos = op.movimientos.filter((m) => m.tipo === tipo);
    const vigentes = todos.filter((m) => !m.anuladoEn);
    const anulados = todos.length - vigentes.length;
    const visibles = verAnulados ? todos : vigentes;
    const total = tipo === "ingreso" ? c.cobrado : c.costosReales;
    const porId = new Map(todos.map((m) => [m.id, m]));
    const partes = tipo === "ingreso" && c.ivaVenta > 0 ? new Map(desgloseDeCobros(op).map((d) => [d.id, d])) : null;
    return (
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-black uppercase tracking-wide text-white/85">
            {TEXTO[tipo].varios} <span className="ml-1 font-semibold normal-case tracking-normal text-white/60 tabular-nums">{pesos(total)}</span>
            {tipo === "ingreso" ? <span className="ml-2 text-xs font-semibold normal-case tracking-normal text-amber-200/90">pendiente {pesos(c.pendiente)}{c.ivaVenta > 0 ? " (sobre el total con IVA)" : ""}</span> : null}
          </h3>
          {puede(tipo) ? (
            <Boton onClick={() => abrir({ modo: "alta", tipo })} disabled={ocupado || (tipo === "ingreso" && c.pendiente === 0)}
              title={tipo === "ingreso" && c.pendiente === 0 ? "No hay saldo pendiente" : undefined}>
              <Plus className="h-4 w-4" aria-hidden />{TEXTO[tipo].registrar}
            </Boton>
          ) : null}
        </div>
        {tipo === "costo" && !permisos.costos && !op.anuladaEn ? <Aviso tipo="info">{REABRIR[op.tipo]}</Aviso> : null}
        {tipo === "ingreso" && permisos.cobros && c.pendiente === 0 ? <p className="text-xs text-white/50">Sin saldo pendiente: para cargar otro cobro, primero anulá o corregí uno.</p> : null}
        {visibles.length === 0 ? <p className="text-sm text-white/55">{vigentes.length === 0 && anulados === 0 ? `Todavía no hay ${TEXTO[tipo].varios.toLowerCase()}.` : `No hay ${TEXTO[tipo].varios.toLowerCase()} vigentes.`}</p> : (
          <ul className="divide-y divide-white/5 rounded-2xl border border-white/10 bg-black/30">
            {visibles.map((m) => {
              const original = m.reemplazaId ? porId.get(m.reemplazaId) : undefined;
              return (
                <li key={m.id} className={cx("flex flex-wrap items-start justify-between gap-x-2 gap-y-1 px-3 py-2.5", m.anuladoEn && "opacity-60")}>
                  {/* Con poco ancho (celular), importe y acciones bajan a otra línea en vez de aplastar el concepto. */}
                  <div className="min-w-0 flex-1 basis-40">
                    <p className={cx("break-words text-sm font-semibold", m.anuladoEn && "line-through")}>{m.concepto}</p>
                    <p className="text-xs text-white/55">
                      {fechaDia(m.fecha)}
                      {original ? ` · corrige ${original.concepto} (${pesos(original.importe)})` : ""}
                      {m.anuladoEn ? ` · anulado: ${m.anuladoMotivo}` : ""}
                    </p>
                    {partes?.get(m.id) ? <p className="text-xs text-white/45">reparto actual: venta {pesos(partes.get(m.id)!.base)} + IVA {pesos(partes.get(m.id)!.iva)}</p> : null}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-1">
                    <span className={cx("px-1 text-sm font-bold tabular-nums", m.anuladoEn && "line-through")}>{pesos(m.importe)}</span>
                    {!m.anuladoEn && puede(tipo) ? (
                      <>
                        <Boton variante="fantasma" onClick={() => abrir({ modo: "corregir", mov: m })} disabled={ocupado} aria-label={`Corregir ${TEXTO[tipo].uno}: ${m.concepto}`}>Corregir</Boton>
                        <Boton variante="fantasma" onClick={() => { setAnulando(m); setMotivoAnular(""); setErrorAnular(null); setMensaje(null); }} disabled={ocupado}
                          aria-label={`Anular ${TEXTO[tipo].uno}: ${m.concepto}`}>Anular</Boton>
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {partes && partes.size ? (
          <p className="text-xs text-white/50">
            El reparto entre venta e IVA de cada cobro no se guarda: se calcula con el total actual (21/121 de cada cobro, redondeado sobre lo acumulado). Si cambia el importe acordado se recalcula y, por el redondeo, puede moverse un centavo; lo cobrado no cambia.
          </p>
        ) : null}
      </div>
    );
  };

  const anuladosTotal = op.movimientos.filter((m) => m.anuladoEn).length;
  const tipoAbierto = abierto ? (abierto.modo === "alta" ? abierto.tipo : abierto.mov.tipo) : null;

  return (
    <Seccion titulo="Cobros y costos" id="titulo-movimientos" acciones={anuladosTotal ? (
      <Boton variante="fantasma" aria-pressed={verAnulados} onClick={() => setVerAnulados((v) => !v)}>
        {verAnulados ? "Ocultar anulados" : `Ver anulados (${anuladosTotal})`}
      </Boton>
    ) : undefined}>
      <div className="space-y-4">
        {mensaje ? (
          <Aviso tipo={mensaje.tipo} acciones={mensaje.recargar ? <Boton onClick={onRecargar}>Recargar</Boton> : undefined}>{mensaje.texto}</Aviso>
        ) : null}
        <p className="text-xs text-white/50">No se editan: se anulan con motivo o se corrigen (el anterior queda anulado y a la vista con «Ver anulados»).</p>
        {lista("ingreso")}
        {lista("costo")}
      </div>

      {abierto && tipoAbierto ? (
        <Panel titulo={abierto.modo === "alta" ? TEXTO[tipoAbierto].registrar : `Corregir ${TEXTO[tipoAbierto].uno}`} onCerrar={() => !ocupado && setAbierto(null)} ancho="max-w-lg"
          pie={
            <div className="flex flex-wrap justify-end gap-2">
              <Boton onClick={() => setAbierto(null)} disabled={ocupado}>Cancelar</Boton>
              <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado}>{abierto.modo === "alta" ? "Registrar" : "Guardar corrección"}</Boton>
            </div>
          }>
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void guardar(); }}>
            {abierto.modo === "corregir" ? (
              <Aviso tipo="info">
                Se anula «{abierto.mov.concepto}» ({pesos(abierto.mov.importe)}, {fechaDia(abierto.mov.fecha)}) con el motivo y se carga este en su lugar. Todo o nada.
              </Aviso>
            ) : null}
            {mensajeForm ? (
              <Aviso tipo={mensajeForm.tipo} acciones={mensajeForm.recargar ? <Boton onClick={() => { setAbierto(null); onRecargar(); }}>Recargar</Boton> : undefined}>{mensajeForm.texto}</Aviso>
            ) : null}
            <CampoTexto etiqueta="Fecha" obligatorio tipo="date" valor={form.fecha} onCambio={(v) => setForm({ ...form, fecha: v })} error={errores.fecha}
              desde="2000-01-01" hasta={hoy}
              ayuda="Hoy o antes: un cobro o un costo se carga cuando ocurrió." />
            <CampoTexto etiqueta="Concepto" obligatorio valor={form.concepto} onCambio={(v) => setForm({ ...form, concepto: v })} max={120} error={errores.concepto}
              placeholder={TEXTO[tipoAbierto].concepto} />
            <CampoImporte etiqueta="Importe ($)" obligatorio valor={form.importe} onCambio={(v) => setForm({ ...form, importe: v })} error={errores.importe}
              ayuda={tipoAbierto === "ingreso" ? `Pendiente de cobro${c.ivaVenta > 0 ? " (con IVA)" : ""}: ${pesos(c.pendiente + (abierto.modo === "corregir" ? abierto.mov.importe : 0))}${abierto.modo === "corregir" ? " (contando el que se corrige)" : ""}.${c.ivaVenta > 0 ? " Cargá lo que pagó el cliente, con su IVA." : ""}` : undefined} />
            {abierto.modo === "corregir" ? (
              <CampoTexto etiqueta="Motivo de la corrección" obligatorio valor={form.motivo} onCambio={(v) => setForm({ ...form, motivo: v })} max={300} error={errores.motivo}
                placeholder="Ej.: el importe era otro" />
            ) : null}
            <NotaImportes />
            <button type="submit" hidden aria-hidden tabIndex={-1} />
          </form>
        </Panel>
      ) : null}

      {anulando ? (
        <Dialogo titulo={`Anular ${TEXTO[anulando.tipo].uno}`} onCerrar={() => !ocupado && setAnulando(null)} acciones={
          <>
            <Boton onClick={() => setAnulando(null)} disabled={ocupado}>Cancelar</Boton>
            <Boton variante="peligro" onClick={() => void anular()} cargando={ocupado}>Anular</Boton>
          </>
        }>
          <p className="mb-3">«{anulando.concepto}», {pesos(anulando.importe)} del {fechaDia(anulando.fecha)}. Deja de sumar, pero queda a la vista con su motivo.</p>
          <CampoTexto etiqueta="Motivo" obligatorio valor={motivoAnular} onCambio={(v) => { setMotivoAnular(v); setErrorAnular(null); }} max={300} error={errorAnular}
            placeholder="Ej.: cargado dos veces" />
        </Dialogo>
      ) : null}
    </Seccion>
  );
}
