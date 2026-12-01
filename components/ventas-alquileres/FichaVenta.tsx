"use client";

// Ficha de una venta de simuladores (B3). Reutiliza las piezas de B2: cifras (con las referencias
// del presupuesto copiadas al vender), cobros y costos (registrar, anular, corregir), cambios del
// importe y estado (finalizar con saldo, reabrir antes de tocar costos, anular). Los datos que se
// editan son los de la venta (nombre, cliente, fecha de venta, importe acordado SIN IVA, «Agregar IVA a
// la venta» y notas); las referencias del presupuesto (y su cotización del dólar) no se editan. La venta se registra desde su presupuesto.
// Con cobros vigentes, «Agregar IVA a la venta» queda fijo (iva_con_cobros en la base); el importe se sigue ajustando.
// Anular la venta conserva todo su historial; su presupuesto vuelve a enviado (o a borrador) y se
// puede volver a vender, sin tocar lo que guardó esta venta.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Aviso, Boton, Cargando, Dialogo, Etiqueta, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { IMPORTE_MAXIMO, ROTULOS, esFechaValida, formatoPesos, ivaDeVenta, leerImporte, textoImporte } from "@/lib/ventasAlquileres";
import { diaDeInstante, fechaDia, pesos, textoEditable } from "@/lib/ventasAlquileresB1";
import {
  estadoVisible, mensajeOperacion, permisosOperacion, textoEstadoOperacion, tonoEstadoOperacion, type OperacionDto,
} from "@/lib/ventasAlquileresOperaciones";
import { enviar, pedir } from "./api";
import { AjustesImporte, CifrasOperacion } from "./CifrasOperacion";
import { EstadoOperacion } from "./EstadoOperacion";
import { MovimientosOperacion } from "./MovimientosOperacion";
import { CampoImporte, CampoTexto, Casilla, Cifra, INPUT, NotaImportes, Seccion } from "./ui";

type Form = { nombre: string; cliente: string; fecha: string; importe: string; conIva: boolean; notas: string; motivoAjuste: string };
const formDe = (op: OperacionDto): Form => ({
  nombre: op.nombre, cliente: op.cliente ?? "", fecha: op.fecha, importe: textoEditable(op.importeAcordado), conIva: op.ivaVenta, notas: op.notas ?? "", motivoAjuste: "",
});
/** Comparable para saber si hay cambios sin guardar. El motivo no cuenta: solo acompaña un cambio de importe. */
const huella = (f: Form) => JSON.stringify([f.nombre.trim(), f.cliente.trim(), f.fecha, leerImporte(f.importe) ?? f.importe, f.conIva, f.notas.trim()]);

/** Cobros vigentes: con alguno, el IVA de venta queda fijo (la base lo rechaza con iva_con_cobros). */
const cobrosVigentes = (op: OperacionDto) => op.movimientos.filter((m) => m.tipo === "ingreso" && !m.anuladoEn).length;
const IVA_FIJO = "La venta ya tiene cobros: el IVA no se puede agregar ni quitar, porque los cobros se registraron contra este total. Si está mal, anulá los cobros (quedan en el historial), cambiá el IVA y volvé a registrarlos.";

type Errores = Partial<Record<keyof Form, string>>;
function analizar(f: Form, op: OperacionDto, hoy: string): { errores: Errores; datos: Record<string, unknown> | null; importe: number | null } {
  const e: Errores = {};
  if (f.conIva !== op.ivaVenta && cobrosVigentes(op) > 0) e.conIva = IVA_FIJO;
  if (!f.nombre.trim()) e.nombre = "Falta el nombre de la venta.";
  if (!esFechaValida(f.fecha) || f.fecha > hoy || f.fecha < "2000-01-01") e.fecha = "Elegí una fecha de hoy o anterior.";
  const importe = leerImporte(f.importe);
  const total = importe !== null && importe > 0 ? importe + (f.conIva ? ivaDeVenta(importe) : 0) : null;
  if (importe === null || importe <= 0) e.importe = f.importe.trim() ? "Escribí un importe mayor que $ 0." : "Falta el importe acordado.";
  else if (total !== null && total > IMPORTE_MAXIMO) e.importe = "Con el IVA, el total supera el máximo admitido.";
  else if (total !== null && total < op.cifras.cobrado) {
    e.importe = `El total a cobrar (${formatoPesos(total)}) no puede quedar por debajo de lo ya cobrado (${formatoPesos(op.cifras.cobrado)}). Anulá o corregí antes algún cobro.`;
  } else if (importe < op.importeAcordado && !f.motivoAjuste.trim()) e.motivoAjuste = "Para bajar el importe acordado escribí el motivo: el descuento o ajuste real.";
  if (Object.keys(e).length || importe === null) return { errores: e, datos: null, importe };
  return {
    errores: e, importe,
    datos: {
      nombre: f.nombre.trim(), cliente: f.cliente.trim() || null, fecha: f.fecha, importe_acordado: textoImporte(importe), iva_venta: f.conIva, notas: f.notas.trim() || null,
      ...(importe !== op.importeAcordado ? { motivo_ajuste: f.motivoAjuste.trim() || null } : {}),
    },
  };
}

type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; conflicto?: boolean } | null;
const API = "/api/admin/ventas-alquileres";

export default function FichaVenta({ id }: { id: string }) {
  const [op, setOp] = useState<OperacionDto | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [base, setBase] = useState<{ huella: string; version: number } | null>(null);
  const [hoy] = useState(() => hoyEnSim());
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const [mostrarErrores, setMostrarErrores] = useState(false);
  const [confirmarRecarga, setConfirmarRecarga] = useState(false);

  const aplicar = useCallback((o: OperacionDto) => {
    const f = formDe(o);
    setOp(o);
    setForm(f);
    setBase({ huella: huella(f), version: o.version });
  }, []);

  const [intento, setIntento] = useState(0);
  useEffect(() => {
    let vigente = true;
    void pedir<{ operacion: OperacionDto }>(`${API}/operaciones/${id}`).then((r) => {
      if (!vigente) return;
      if (!r.ok) return setErrorCarga(r.codigo ? mensajeOperacion(r.codigo, "venta") : r.error);
      if (r.data.operacion.tipo !== "venta") return setErrorCarga("Esto no es una venta.");
      aplicar(r.data.operacion);
      setErrorCarga(null);
    });
    return () => {
      vigente = false;
    };
  }, [id, aplicar, intento]);

  const sucio = form !== null && base !== null && huella(form) !== base.huella;
  useEffect(() => {
    if (!sucio) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sucio]);
  useEffect(() => {
    if (mensaje?.tipo !== "exito") return;
    const t = setTimeout(() => setMensaje(null), 6000);
    return () => clearTimeout(t);
  }, [mensaje]);

  const analisis = useMemo(() => (form && op ? analizar(form, op, hoy) : null), [form, op, hoy]);

  if (errorCarga) {
    return <Aviso tipo="error" titulo="No se pudo abrir la venta" acciones={<Boton onClick={() => setIntento((x) => x + 1)}>Reintentar</Boton>}>{errorCarga}</Aviso>;
  }
  if (!form || !op || !analisis) return <Cargando texto="Cargando la venta…" />;

  const permisos = permisosOperacion(op, op.movimientos.filter((m) => !m.anuladoEn).length);
  const editable = permisos.editar;
  const set = (cambio: Partial<Form>) => setForm({ ...form, ...cambio });
  const err = (k: keyof Form) => (mostrarErrores ? analisis.errores[k] ?? null : null);
  const recargar = () => {
    setConfirmarRecarga(false);
    setMensaje(null);
    setMostrarErrores(false);
    setIntento((x) => x + 1);
  };
  const pedirRecarga = () => (sucio ? setConfirmarRecarga(true) : recargar());
  const actualizar = (o: OperacionDto) => (sucio ? setOp(o) : aplicar(o));

  const guardar = async () => {
    setMostrarErrores(true);
    if (!analisis.datos) {
      setMensaje({ tipo: "error", texto: "Revisá los campos marcados antes de guardar." });
      return;
    }
    setOcupado(true);
    setMensaje(null);
    const r = await enviar<{ operacion: OperacionDto }>(`${API}/operaciones/${op.id}`, "PUT", { version: base!.version, datos: analisis.datos });
    setOcupado(false);
    if (r.ok) {
      aplicar(r.data.operacion);
      setMostrarErrores(false);
      setMensaje({ tipo: "exito", texto: "Datos guardados." });
      return;
    }
    setMensaje({
      tipo: r.incierto ? "alerta" : "error",
      texto: r.incierto ? `${r.error} Recargá para ver si se guardó.` : r.codigo ? mensajeOperacion(r.codigo, "venta") : r.error,
      conflicto: r.incierto || ["version_desactualizada", "operacion_finalizada", "operacion_anulada"].includes(r.codigo ?? ""),
    });
  };

  const estado = estadoVisible(op);
  const importeNuevo = analisis.importe;
  const baja = importeNuevo !== null && importeNuevo > 0 && importeNuevo < op.importeAcordado;
  const sube = importeNuevo !== null && importeNuevo > op.importeAcordado;
  const conCobros = cobrosVigentes(op) > 0;
  // Fija con cobros; si el formulario ya traía otro valor (un cobro llegó con cambios sin guardar), se deja volver atrás.
  const ivaFijo = conCobros && form.conIva === op.ivaVenta;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 id="titulo-pagina" tabIndex={-1} className="break-words text-2xl font-black uppercase tracking-wide md:text-3xl">{op.nombre}</h1>
          <p className="mt-1 text-sm text-white/60">
            Vendida el {fechaDia(op.fecha)} · {op.cliente ?? "Sin cliente"}
            {op.presupuestoId ? <> · <Link href={`/admin/ventas-alquileres/presupuestos/${op.presupuestoId}`} className="font-semibold underline hover:text-white">Presupuesto original</Link></> : null}
          </p>
        </div>
        <Etiqueta tono={tonoEstadoOperacion(estado)}>{textoEstadoOperacion("venta", estado)}</Etiqueta>
      </div>

      {op.anuladaEn ? (
        <Aviso tipo="info" titulo="Venta anulada">
          Conserva su historial (cobros y costos anulados, cambios del importe) y las referencias que copió de su presupuesto al vender. El presupuesto volvió a quedar disponible y se puede volver a vender: eso no cambia lo guardado acá.
        </Aviso>
      ) : null}
      {mensaje ? (
        <Aviso tipo={mensaje.tipo} acciones={mensaje.conflicto ? <Boton onClick={pedirRecarga}>Recargar la última versión</Boton> : undefined}>{mensaje.texto}</Aviso>
      ) : null}
      <NotaImportes />

      <CifrasOperacion op={op} />
      <MovimientosOperacion op={op} permisos={permisos} onCambio={actualizar} onRecargar={pedirRecarga} />

      <Seccion titulo="Datos de la venta" id="titulo-datos">
        {!editable && !op.anuladaEn ? <p className="mb-3 text-sm text-white/60">Finalizada: para cambiar los datos, reabrila (sección Estado).</p> : null}
        <fieldset disabled={!editable || ocupado} className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <CampoTexto etiqueta="Nombre de la venta" obligatorio valor={form.nombre} onCambio={(v) => set({ nombre: v })} max={120} error={err("nombre")}
              ayuda="Al vender se copia la referencia del presupuesto; se puede cambiar." />
          </div>
          <CampoTexto etiqueta="Cliente (opcional)" valor={form.cliente} onCambio={(v) => set({ cliente: v })} max={120} />
          <CampoTexto etiqueta="Fecha de venta" obligatorio tipo="date" valor={form.fecha} onCambio={(v) => set({ fecha: v })} error={err("fecha")}
            desde="2000-01-01" hasta={hoy} ayuda="Hoy o antes. Elige en qué período cuenta la venta." />
          <CampoImporte etiqueta={`${ROTULOS.importeAcordado} SIN IVA ($)`} obligatorio valor={form.importe} onCambio={(v) => set({ importe: v })}
            error={err("importe") ?? (form.importe.trim() ? analisis.errores.importe ?? null : null)}
            ayuda={op.cifras.cobrado > 0
              ? `Ya cobrado${op.ivaVenta ? " (con IVA)" : ""}: ${pesos(op.cifras.cobrado)}. Si cambiás el importe, los cobros no cambian: cambian ${op.ivaVenta ? "el IVA, el total y el pendiente" : "el total y el pendiente"}.`
              : "La base de la ganancia. El precio objetivo y el precio final del presupuesto no cambian."} />
          <div className="rounded-2xl border border-white/10 bg-black/30 p-3">
            <Casilla etiqueta={ROTULOS.agregarIvaVenta} marcada={form.conIva} onCambio={(v) => set({ conIva: v })} deshabilitada={ivaFijo}
              ayuda={ivaFijo ? `${op.ivaVenta ? "Con IVA" : "Sin IVA"}, fijo. ${IVA_FIJO}` : "Agregarlo o quitarlo cambia el total a cobrar, no la venta sin IVA ni la ganancia. Con el primer cobro queda fijo."} />
            {analisis.errores.conIva ? <p role="alert" className="mt-1 text-xs font-semibold text-red-300">{analisis.errores.conIva}</p> : null}
            {analisis.importe !== null && analisis.importe > 0 ? (
              <dl className="divide-y divide-white/5">
                <Cifra etiqueta={`${ROTULOS.ivaVenta} (21 %)`} valor={form.conIva ? pesos(ivaDeVenta(analisis.importe)) : "No se agrega"} />
                <Cifra etiqueta={ROTULOS.totalCliente} valor={pesos(analisis.importe + (form.conIva ? ivaDeVenta(analisis.importe) : 0))} fuerte />
              </dl>
            ) : null}
          </div>
          {baja || sube ? (
            <CampoTexto etiqueta={baja ? "Motivo de la baja del importe" : "Motivo de la suba (opcional)"} obligatorio={!!baja} valor={form.motivoAjuste}
              onCambio={(v) => set({ motivoAjuste: v })} max={300} error={err("motivoAjuste")}
              ayuda={`${pesos(op.importeAcordado)} → ${pesos(importeNuevo)}. ${baja ? "Una baja representa un descuento o ajuste real; queda registrada con el motivo." : "Queda registrada en los cambios del importe."}`} />
          ) : null}
          <div className="space-y-1.5 md:col-span-2">
            <label htmlFor="notas-venta-ficha" className="block text-sm font-semibold text-white/80">Notas (opcional)</label>
            <textarea id="notas-venta-ficha" value={form.notas} onChange={(e) => set({ notas: e.target.value })} maxLength={2000} rows={3} className={cx(INPUT, "min-h-24")} />
          </div>
        </fieldset>
      </Seccion>

      <AjustesImporte ajustes={op.ajustes} />
      <EstadoOperacion op={op} permisos={permisos} sucio={sucio} onCambio={actualizar} onRecargar={pedirRecarga} />
      <p className="text-xs text-white/45">Registrada el {diaDeInstante(op.creadoEn)} · actualizada el {diaDeInstante(op.actualizadoEn)}.</p>

      {editable && sucio ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-zinc-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 md:px-4">
            <p className="text-sm text-white/60">Hay cambios sin guardar en los datos.</p>
            <div className="flex gap-2">
              <Boton onClick={() => { aplicar(op); setMensaje(null); setMostrarErrores(false); }} disabled={ocupado}>Descartar cambios</Boton>
              <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado}>Guardar cambios</Boton>
            </div>
          </div>
        </div>
      ) : null}

      {confirmarRecarga ? (
        <Dialogo titulo="¿Recargar la última versión?" onCerrar={() => setConfirmarRecarga(false)} acciones={
          <>
            <Boton onClick={() => setConfirmarRecarga(false)}>Cancelar</Boton>
            <Boton variante="peligro" onClick={recargar}>Recargar y perder los cambios</Boton>
          </>
        }>
          Los datos tienen cambios sin guardar. Al recargar se muestran los datos guardados y esos cambios se pierden.
        </Dialogo>
      ) : null}
    </div>
  );
}
