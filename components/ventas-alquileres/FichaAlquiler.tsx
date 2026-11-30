"use client";

// Ficha de un evento de alquiler (B2): alta, datos, cifras, cobros y costos, ajustes del importe
// y estado. Las cifras salen del servidor con la definición única (cifrasOperacion). El costo
// estimado es opcional: «Sin estimación» (null) no es lo mismo que estimarlo en $ 0.
// Los datos se editan solo en curso; bajar el importe acordado exige un motivo (descuento o
// ajuste real). La edición lleva la versión: si otra pestaña guardó antes, se ofrece recargar.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Aviso, Boton, Cargando, Dialogo, Etiqueta, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import { ROTULOS, SIMULADORES_MAXIMOS, esFechaValida, formatoPesos, leerImporte, textoImporte } from "@/lib/ventasAlquileres";
import { diaDeInstante, fechaDia, pesos, textoEditable } from "@/lib/ventasAlquileresB1";
import {
  PERIODO_COMPLETO, estadoVisible, mensajeOperacion, permisosOperacion, textoEstadoOperacion, tonoEstadoOperacion, type OperacionDto,
} from "@/lib/ventasAlquileresOperaciones";
import { enviar, nuevaClave, pedir } from "./api";
import { AjustesImporte, CifrasOperacion } from "./CifrasOperacion";
import { EstadoOperacion } from "./EstadoOperacion";
import { MovimientosOperacion } from "./MovimientosOperacion";
import { CampoImporte, CampoTexto, INPUT, NotaImportes, Seccion } from "./ui";

// ── Formulario (texto tal como se escribe) ─────────────────────────────────
type Form = {
  nombre: string; cliente: string; fecha: string; lugar: string; simuladores: string; importe: string;
  conEstimacion: boolean; estimado: string; notas: string; motivoAjuste: string;
};
const formVacio = (hoy: string): Form => ({
  nombre: "", cliente: "", fecha: hoy, lugar: "", simuladores: "1", importe: "", conEstimacion: false, estimado: "", notas: "", motivoAjuste: "",
});
const formDe = (op: OperacionDto): Form => ({
  nombre: op.nombre, cliente: op.cliente ?? "", fecha: op.fecha, lugar: op.lugar ?? "", simuladores: String(op.simuladores ?? 1),
  importe: textoEditable(op.importeAcordado), conEstimacion: op.costoEstimado !== null, estimado: op.costoEstimado === null ? "" : textoEditable(op.costoEstimado),
  notas: op.notas ?? "", motivoAjuste: "",
});
/** Comparable para saber si hay cambios sin guardar. El motivo no cuenta: solo acompaña un cambio de importe. */
const huella = (f: Form) => JSON.stringify([f.nombre.trim(), f.cliente.trim(), f.fecha, f.lugar.trim(), f.simuladores, leerImporte(f.importe) ?? f.importe,
  f.conEstimacion, f.conEstimacion ? leerImporte(f.estimado) ?? f.estimado : null, f.notas.trim()]);

type Errores = Partial<Record<keyof Form, string>>;
function analizar(f: Form, op: OperacionDto | null): { errores: Errores; datos: Record<string, unknown> | null; importe: number | null } {
  const e: Errores = {};
  if (!f.nombre.trim()) e.nombre = "Falta el nombre del evento.";
  if (!esFechaValida(f.fecha) || f.fecha < PERIODO_COMPLETO.desde || f.fecha > PERIODO_COMPLETO.hasta) e.fecha = "Elegí una fecha válida (puede ser futura).";
  const sim = /^\d{1,2}$/.test(f.simuladores) ? Number(f.simuladores) : NaN;
  if (!(sim >= 1 && sim <= SIMULADORES_MAXIMOS)) e.simuladores = `De 1 a ${SIMULADORES_MAXIMOS}.`;
  const importe = leerImporte(f.importe);
  if (importe === null || importe <= 0) e.importe = f.importe.trim() ? "Escribí un importe mayor que $ 0, por ejemplo 450.000." : "Falta el importe acordado.";
  let estimado: number | null = null;
  if (f.conEstimacion) {
    estimado = leerImporte(f.estimado);
    if (estimado === null) e.estimado = f.estimado.trim() ? "Importe inválido." : "Escribí el costo estimado (puede ser 0) o elegí «Sin estimación».";
  }
  const cambiaImporte = op !== null && importe !== null && importe !== op.importeAcordado;
  if (op && importe !== null && importe > 0) {
    if (importe < op.cifras.cobrado) e.importe = `No puede quedar por debajo de lo ya cobrado (${formatoPesos(op.cifras.cobrado)}). Anulá o corregí antes algún cobro.`;
    else if (importe < op.importeAcordado && !f.motivoAjuste.trim()) e.motivoAjuste = "Para bajar el importe acordado escribí el motivo: el descuento o ajuste real.";
  }
  if (Object.keys(e).length || importe === null) return { errores: e, datos: null, importe };
  return {
    errores: e, importe,
    datos: {
      nombre: f.nombre.trim(), cliente: f.cliente.trim() || null, fecha: f.fecha, lugar: f.lugar.trim() || null, simuladores: sim,
      importe_acordado: textoImporte(importe), costo_estimado: estimado === null ? null : textoImporte(estimado), notas: f.notas.trim() || null,
      ...(cambiaImporte ? { motivo_ajuste: f.motivoAjuste.trim() || null } : {}),
    },
  };
}

type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; conflicto?: boolean; incierto?: boolean } | null;
const API = "/api/admin/ventas-alquileres";

export default function FichaAlquiler({ id }: { id: string | null }) {
  const router = useRouter();
  const [op, setOp] = useState<OperacionDto | null>(null);
  const [form, setForm] = useState<Form | null>(() => (id ? null : formVacio(hoyEnSim())));
  const [inicial] = useState<string | null>(() => (id ? null : huella(formVacio(hoyEnSim()))));
  // Versión y huella de lo que muestra el formulario: el guardado va con ESA versión.
  const [base, setBase] = useState<{ huella: string; version: number } | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState(false);
  const [mostrarErrores, setMostrarErrores] = useState(false);
  const [confirmarRecarga, setConfirmarRecarga] = useState(false);
  const claveAlta = useRef<string>(nuevaClave());

  const aplicar = useCallback((o: OperacionDto) => {
    const f = formDe(o);
    setOp(o);
    setForm(f);
    setBase({ huella: huella(f), version: o.version });
  }, []);

  const [intento, setIntento] = useState(0);
  useEffect(() => {
    if (!id) return;
    let vigente = true;
    void pedir<{ operacion: OperacionDto; hoy: string }>(`${API}/operaciones/${id}`).then((r) => {
      if (!vigente) return;
      if (!r.ok) return setErrorCarga(r.codigo ? mensajeOperacion(r.codigo, "alquiler") : r.error);
      if (r.data.operacion.tipo !== "alquiler") return setErrorCarga("Esto no es un evento de alquiler.");
      aplicar(r.data.operacion);
      setErrorCarga(null);
    });
    return () => {
      vigente = false;
    };
  }, [id, aplicar, intento]);

  const sucio = form !== null && huella(form) !== (base?.huella ?? inicial);
  useEffect(() => {
    if (!sucio) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sucio]);

  // Los avisos de éxito se van solos; los de error y los conflictos quedan.
  useEffect(() => {
    if (mensaje?.tipo !== "exito") return;
    const t = setTimeout(() => setMensaje(null), 6000);
    return () => clearTimeout(t);
  }, [mensaje]);

  const analisis = useMemo(() => (form ? analizar(form, op) : null), [form, op]);

  if (errorCarga) {
    return <Aviso tipo="error" titulo="No se pudo abrir el evento" acciones={<Boton onClick={() => setIntento((x) => x + 1)}>Reintentar</Boton>}>{errorCarga}</Aviso>;
  }
  if (!form || !analisis || (id && !op)) return <Cargando texto="Cargando el evento…" />;

  const permisos = op ? permisosOperacion(op, op.movimientos.filter((m) => !m.anuladoEn).length) : null;
  const editable = !op || permisos!.editar;
  const set = (cambio: Partial<Form>) => setForm({ ...form, ...cambio });
  const err = (k: keyof Form) => (mostrarErrores ? analisis.errores[k] ?? null : null);

  const recargar = () => {
    setConfirmarRecarga(false);
    setMensaje(null);
    setMostrarErrores(false);
    setIntento((x) => x + 1);
  };
  const pedirRecarga = () => (sucio ? setConfirmarRecarga(true) : recargar());

  // Lo que devuelven cobros, costos y estado. Si los datos tienen cambios sin guardar, se
  // conservan (con su versión de origen): al guardar, la base dirá si alguien cambió algo antes.
  const actualizar = (o: OperacionDto) => {
    if (sucio) setOp(o);
    else aplicar(o);
  };

  const guardar = async () => {
    setMostrarErrores(true);
    if (!analisis.datos) {
      setMensaje({ tipo: "error", texto: "Revisá los campos marcados antes de guardar." });
      return;
    }
    setOcupado(true);
    setMensaje(null);
    if (!op) {
      const r = await enviar<{ operacion: OperacionDto }>(`${API}/alquileres`, "POST", { clave: claveAlta.current, datos: analisis.datos });
      setOcupado(false);
      if (r.ok) {
        setBase({ huella: huella(form), version: r.data.operacion.version });
        router.replace(`/admin/ventas-alquileres/alquileres/${r.data.operacion.id}`);
        return;
      }
      setMensaje(r.incierto
        ? { tipo: "alerta", incierto: true, texto: `${r.error} No se sabe si llegó a crearse: reintentá, no se va a duplicar.` }
        : { tipo: "error", texto: r.codigo ? mensajeOperacion(r.codigo, "alquiler") : r.error });
      return;
    }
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
      texto: r.incierto ? `${r.error} Recargá para ver si se guardó.` : r.codigo ? mensajeOperacion(r.codigo, "alquiler") : r.error,
      conflicto: r.codigo === "version_desactualizada" || r.codigo === "operacion_finalizada" || r.codigo === "operacion_anulada", incierto: r.incierto,
    });
  };

  const estado = op ? estadoVisible(op) : null;
  const importeNuevo = analisis.importe;
  const baja = op && importeNuevo !== null && importeNuevo > 0 && importeNuevo < op.importeAcordado;
  const sube = op && importeNuevo !== null && importeNuevo > op.importeAcordado;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 id="titulo-pagina" tabIndex={-1} className="break-words text-2xl font-black uppercase tracking-wide md:text-3xl">{op ? op.nombre : "Nuevo evento"}</h1>
          <p className="mt-1 text-sm text-white/60">
            {op
              ? [fechaDia(op.fecha), op.lugar, op.simuladores === 1 ? "1 simulador" : `${op.simuladores} simuladores`, op.cliente ?? "Sin cliente"].filter(Boolean).join(" · ")
              : "Evento de alquiler. La fecha puede ser futura; los cobros y costos se cargan después, en la ficha."}
          </p>
        </div>
        {op && estado ? <Etiqueta tono={tonoEstadoOperacion(estado)}>{textoEstadoOperacion("alquiler", estado)}</Etiqueta> : <Etiqueta tono="gris">Sin guardar</Etiqueta>}
      </div>

      {mensaje ? (
        <Aviso tipo={mensaje.tipo} acciones={mensaje.conflicto || (mensaje.incierto && op) ? <Boton onClick={pedirRecarga}>Recargar la última versión</Boton>
          : mensaje.incierto && !op ? <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado}>Reintentar</Boton> : undefined}>
          {mensaje.texto}
        </Aviso>
      ) : null}
      <NotaImportes />

      {op && permisos ? (
        <>
          <CifrasOperacion op={op} />
          <MovimientosOperacion op={op} permisos={permisos} onCambio={actualizar} onRecargar={pedirRecarga} />
        </>
      ) : null}

      <Seccion titulo="Datos del evento" id="titulo-datos">
        {op && !editable && !op.anuladaEn ? <p className="mb-3 text-sm text-white/60">Finalizado: para cambiar los datos, reabrilo (sección Estado).</p> : null}
        <fieldset disabled={!editable || ocupado} className="grid gap-3 md:grid-cols-2">
          <div className="md:col-span-2">
            <CampoTexto etiqueta="Nombre del evento" obligatorio valor={form.nombre} onCambio={(v) => set({ nombre: v })} max={120} error={err("nombre")}
              placeholder="Ej.: Expo Autos Córdoba" />
          </div>
          <CampoTexto etiqueta="Cliente (opcional)" valor={form.cliente} onCambio={(v) => set({ cliente: v })} max={120} />
          <CampoTexto etiqueta="Fecha del evento" obligatorio tipo="date" valor={form.fecha} onCambio={(v) => set({ fecha: v })} error={err("fecha")}
            desde={PERIODO_COMPLETO.desde} hasta={PERIODO_COMPLETO.hasta}
            ayuda="Elige en qué período cuenta el evento." />
          <CampoTexto etiqueta="Lugar (opcional)" valor={form.lugar} onCambio={(v) => set({ lugar: v })} max={160} />
          <CampoTexto etiqueta="Cantidad de simuladores" obligatorio modo="numeric" valor={form.simuladores}
            onCambio={(v) => set({ simuladores: v.replace(/\D/g, "").slice(0, 2) })} error={err("simuladores") ?? (form.simuladores && analisis.errores.simuladores ? analisis.errores.simuladores : null)} />
          <div className="space-y-3 md:col-span-2 md:grid md:grid-cols-2 md:gap-3 md:space-y-0">
            <CampoImporte etiqueta={`${ROTULOS.importeAcordado} ($)`} obligatorio valor={form.importe} onCambio={(v) => set({ importe: v })}
              error={err("importe") ?? (op && form.importe.trim() ? analisis.errores.importe ?? null : null)}
              ayuda={op && op.cifras.cobrado > 0 ? `Ya cobrado: ${pesos(op.cifras.cobrado)}.` : undefined} />
            <div className="space-y-2">
              <p className="text-sm font-semibold text-white/80">Costo estimado</p>
              <div role="radiogroup" aria-label="Costo estimado del evento" className="flex flex-wrap gap-2">
                {[{ con: false, texto: "Sin estimación" }, { con: true, texto: "Con costo estimado" }].map((o) => (
                  <button key={String(o.con)} type="button" role="radio" aria-checked={form.conEstimacion === o.con} onClick={() => set({ conEstimacion: o.con })}
                    className={cx("min-h-11 rounded-xl border px-3.5 py-2 text-sm font-semibold disabled:opacity-50",
                      form.conEstimacion === o.con ? "border-red-500 bg-red-600 text-white" : "border-white/15 bg-black/40 text-white/80 hover:border-white/40")}>
                    {o.texto}
                  </button>
                ))}
              </div>
              {form.conEstimacion ? (
                <CampoImporte etiqueta="Costo estimado ($)" valor={form.estimado} onCambio={(v) => set({ estimado: v })} error={err("estimado")}
                  ayuda="Puede ser 0: es una estimación de $ 0, distinta de no haber estimado." />
              ) : <p className="text-xs text-white/50">Sin estimación, el evento no se compara con lo esperado.</p>}
            </div>
          </div>
          {baja || sube ? (
            <div className="md:col-span-2">
              <CampoTexto etiqueta={baja ? "Motivo de la baja del importe" : "Motivo de la suba (opcional)"} obligatorio={!!baja} valor={form.motivoAjuste}
                onCambio={(v) => set({ motivoAjuste: v })} max={300} error={err("motivoAjuste")}
                ayuda={`${pesos(op!.importeAcordado)} → ${pesos(importeNuevo)}. ${baja ? "Una baja representa un descuento o ajuste real; queda registrada con el motivo." : "Queda registrada en los cambios del importe."}`} />
            </div>
          ) : null}
          <div className="space-y-1.5 md:col-span-2">
            <label htmlFor="notas-evento" className="block text-sm font-semibold text-white/80">Notas (opcional)</label>
            <textarea id="notas-evento" value={form.notas} onChange={(e) => set({ notas: e.target.value })} maxLength={2000} rows={3} className={cx(INPUT, "min-h-24")} />
          </div>
        </fieldset>
      </Seccion>

      {op ? <AjustesImporte ajustes={op.ajustes} /> : null}
      {op && permisos ? <EstadoOperacion op={op} permisos={permisos} sucio={sucio} onCambio={actualizar} onRecargar={pedirRecarga} /> : null}
      {op ? <p className="text-xs text-white/45">Creado el {diaDeInstante(op.creadoEn)} · actualizado el {diaDeInstante(op.actualizadoEn)}.</p> : null}

      {editable && (!op || sucio) ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-zinc-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-2 md:px-4">
            <p className="text-sm text-white/60">{op ? "Hay cambios sin guardar en los datos." : "Se crea en curso; después cargás cobros y costos."}</p>
            <div className="flex gap-2">
              {op ? <Boton onClick={() => { aplicar(op); setMensaje(null); setMostrarErrores(false); }} disabled={ocupado}>Descartar cambios</Boton> : null}
              <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado}>{op ? "Guardar cambios" : "Crear evento"}</Boton>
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
