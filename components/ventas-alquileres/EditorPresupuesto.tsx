"use client";

// Editor de un presupuesto (nuevo o existente). El cálculo en vivo usa lib/ventasAlquileres.ts,
// la misma definición que guarda la base (prueba de contrato). Las líneas del catálogo se COPIAN
// al agregarlas: lo que cambie después en el catálogo no toca este presupuesto.
// Editable en borrador y enviado; vendido y descartado, solo lectura. Registrar la venta (B3), en
// borrador y enviado, abre RegistrarVenta; vendido, enlaza a su venta (y a las anuladas, si hubo).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, Trash2 } from "lucide-react";
import { Aviso, Boton, Cargando, Dialogo, Etiqueta, Panel, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import {
  LINEAS_MAXIMAS, ROTULOS, TEXTO_AVISO, calcularPresupuesto, datosCalculoParaRpc, esFechaValida, formatoMargen, formatoPesos,
  leerCantidad, leerImporte, leerPorcentaje, type CalculoPresupuesto, type EntradaPresupuesto,
} from "@/lib/ventasAlquileres";
import {
  MARGEN_INICIAL_TEXTO, TEXTO_ACCION, accionesPermitidas, diaDeInstante, fechaDia, margenEditable, mensajeError, pesos, puedeVender, textoEditable, textoEstado, tonoEstado,
  type AccionEstado, type CatalogoDto, type PresupuestoDto,
} from "@/lib/ventasAlquileresB1";
import { enviar, nuevaClave, pedir } from "./api";
import { CampoImporte, CampoTexto, Cifra, INPUT, NotaImportes, Seccion } from "./ui";
import { RegistrarVenta } from "./RegistrarVenta";

// ── Formulario (texto tal como se escribe) ─────────────────────────────────
type Linea = { key: string; categoria: string | null; opcionId: string | null; descripcion: string; cantidad: string; costo: string };
type ServicioForm = { costo: string; fijo: boolean; cobro: string };
type Form = {
  referencia: string; cliente: string; fecha: string; margen: string;
  traslado: ServicioForm; instalacion: ServicioForm; precioFinal: string; notas: string; lineas: Linea[];
};
let contador = 0;
const clave = () => `l${++contador}`;

const formVacio = (): Form => ({
  referencia: "", cliente: "", fecha: hoyEnSim(), margen: MARGEN_INICIAL_TEXTO,
  traslado: { costo: "", fijo: false, cobro: "" }, instalacion: { costo: "", fijo: false, cobro: "" }, precioFinal: "", notas: "", lineas: [],
});
const servicioDe = (s: { costo: number; cobro: number | null }): ServicioForm =>
  ({ costo: s.costo ? textoEditable(s.costo) : "", fijo: s.cobro !== null, cobro: s.cobro === null ? "" : textoEditable(s.cobro) });
const formDe = (p: PresupuestoDto): Form => ({
  referencia: p.referencia, cliente: p.cliente ?? "", fecha: p.fecha, margen: margenEditable(p.margenBp),
  traslado: servicioDe(p.traslado), instalacion: servicioDe(p.instalacion),
  precioFinal: p.precioFinal === null ? "" : textoEditable(p.precioFinal), notas: p.notas ?? "",
  lineas: p.items.map((i) => ({ key: clave(), categoria: i.categoria, opcionId: i.opcionId, descripcion: i.descripcion, cantidad: String(i.cantidad), costo: textoEditable(i.costoUnitario) })),
});
/** Comparable para saber si hay cambios sin guardar (sin las claves internas de las líneas). */
const huella = (f: Form) => JSON.stringify({
  ...f, lineas: f.lineas.map((l) => [l.categoria, l.opcionId, l.descripcion, l.cantidad, l.costo]),
});

type Errores = Record<string, string>;
type Analisis = { entrada: EntradaPresupuesto | null; calculo: CalculoPresupuesto | null; errores: Errores; errorCalculo: string | null };

function analizar(f: Form): Analisis {
  const errores: Errores = {};
  if (!f.referencia.trim()) errores.referencia = "Falta la referencia.";
  if (!esFechaValida(f.fecha)) errores.fecha = "Elegí una fecha válida.";
  const margenBp = leerPorcentaje(f.margen);
  if (margenBp === null) errores.margen = "El margen va de 0 a 90 %, con hasta dos decimales (por ejemplo 15 o 12,5).";
  const lineas = f.lineas.map((l, i) => {
    const cantidad = leerCantidad(l.cantidad);
    const costo = leerImporte(l.costo);
    if (!l.descripcion.trim()) errores[`l${i}.descripcion`] = "Falta la descripción.";
    if (cantidad === null) errores[`l${i}.cantidad`] = "De 1 a 999.";
    if (costo === null) errores[`l${i}.costo`] = l.costo.trim() ? "Importe inválido." : "Falta el costo.";
    return { cantidad: cantidad ?? 0, costoUnitario: costo ?? 0 };
  });
  if (f.lineas.length > LINEAS_MAXIMAS) errores.lineas = `Hasta ${LINEAS_MAXIMAS} líneas por presupuesto.`;
  const servicio = (s: ServicioForm, k: "traslado" | "instalacion") => {
    const costo = s.costo.trim() ? leerImporte(s.costo) : 0;
    if (costo === null) errores[`${k}.costo`] = "Importe inválido.";
    let cobro: number | null = null;
    if (s.fijo) {
      cobro = leerImporte(s.cobro);
      if (cobro === null) errores[`${k}.cobro`] = s.cobro.trim() ? "Importe inválido." : "Escribí el importe que se cobra (0 = sin cargo).";
    }
    return { costo: costo ?? 0, cobro };
  };
  const traslado = servicio(f.traslado, "traslado");
  const instalacion = servicio(f.instalacion, "instalacion");
  let precioFinal: number | null = null;
  if (f.precioFinal.trim()) {
    precioFinal = leerImporte(f.precioFinal);
    if (precioFinal === null || precioFinal <= 0) errores.precioFinal = "Tiene que ser un importe mayor que $ 0, o quedar vacío.";
  }
  if (Object.keys(errores).some((k) => k !== "referencia" && k !== "fecha") || margenBp === null) {
    return { entrada: null, calculo: null, errores, errorCalculo: null };
  }
  const entrada: EntradaPresupuesto = { lineas, traslado, instalacion, margenBp, precioFinal };
  const r = calcularPresupuesto(entrada);
  if (!r.ok) return { entrada, calculo: null, errores, errorCalculo: mensajeError(r.error) };
  return { entrada, calculo: r.valor, errores, errorCalculo: null };
}

function datosParaGuardar(f: Form, entrada: EntradaPresupuesto) {
  const calculo = datosCalculoParaRpc(entrada);
  const numericos = calculo.items as Array<{ cantidad: number; costo_unitario: string }>;
  return {
    referencia: f.referencia.trim(), cliente: f.cliente.trim() || null, fecha: f.fecha, notas: f.notas.trim() || null,
    ...calculo,
    items: f.lineas.map((l, i) => ({ categoria: l.categoria, opcion_id: l.opcionId, descripcion: l.descripcion.trim(), ...numericos[i] })),
  };
}

type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; conflicto?: boolean; incierto?: boolean } | null;
const API = "/api/admin/ventas-alquileres/presupuestos";

// ── Editor ─────────────────────────────────────────────────────────────────
export default function EditorPresupuesto({ id }: { id: string | null }) {
  const router = useRouter();
  const [dto, setDto] = useState<PresupuestoDto | null>(null);
  const [form, setForm] = useState<Form | null>(() => (id ? null : formVacio()));
  // Huella del formulario nuevo sin tocar: con ella se sabe si hay cambios sin guardar.
  const [inicial] = useState<string | null>(() => (id ? null : huella(formVacio())));
  const [base, setBase] = useState<string | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [mostrarErrores, setMostrarErrores] = useState(false);
  const [catalogoAbierto, setCatalogoAbierto] = useState(false);
  const [confirmar, setConfirmar] = useState<"descartar" | "recargar" | null>(null);
  const [vender, setVender] = useState(false);
  // Sus ventas (la vigente y las anuladas): vienen solo en la lectura (GET); las respuestas de guardar no las traen.
  const [ventas, setVentas] = useState<NonNullable<PresupuestoDto["ventas"]>>([]);
  const claveAlta = useRef<string>(nuevaClave());
  const claveDuplicar = useRef<string>(nuevaClave());

  const aplicar = useCallback((p: PresupuestoDto) => {
    const f = formDe(p);
    if (p.ventas) setVentas(p.ventas);
    setDto(p);
    setForm(f);
    setBase(huella(f));
  }, []);

  const [intento, setIntento] = useState(0);
  useEffect(() => {
    if (!id) return;
    let vigente = true;
    void pedir<{ presupuesto: PresupuestoDto }>(`${API}/${id}`).then((r) => {
      if (!vigente) return;
      if (r.ok) {
        aplicar(r.data.presupuesto);
        setErrorCarga(null);
      } else setErrorCarga(r.error);
    });
    return () => {
      vigente = false;
    };
  }, [id, aplicar, intento]);
  const cargar = () => setIntento((x) => x + 1);

  const sucio = form !== null && huella(form) !== (base ?? inicial);
  useEffect(() => {
    if (!sucio) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sucio]);

  const analisis = useMemo(() => (form ? analizar(form) : null), [form]);

  if (errorCarga) {
    return <Aviso tipo="error" titulo="No se pudo abrir el presupuesto" acciones={<Boton onClick={cargar}>Reintentar</Boton>}>{errorCarga}</Aviso>;
  }
  if (!form || !analisis || (id && !dto)) return <Cargando texto="Cargando el presupuesto…" />;

  const permisos = dto ? accionesPermitidas(dto.estado) : { editar: true, acciones: [] as AccionEstado[] };
  const editable = permisos.editar;
  const valido = Object.keys(analisis.errores).length === 0 && !!analisis.calculo;
  const set = (cambio: Partial<Form>) => setForm({ ...form, ...cambio });
  const setLinea = (i: number, cambio: Partial<Linea>) => set({ lineas: form.lineas.map((l, k) => (k === i ? { ...l, ...cambio } : l)) });
  // Lo vacío se marca al intentar guardar; un formato inválido (importe, margen) se marca mientras se escribe.
  const err = (k: string) => (mostrarErrores ? analisis.errores[k] ?? null : null);
  const errEscrito = (k: string, texto: string) => (mostrarErrores || texto.trim() ? analisis.errores[k] ?? null : null);

  const guardar = async () => {
    setMostrarErrores(true);
    if (!valido || !analisis.entrada) {
      setMensaje({ tipo: "error", texto: analisis.errorCalculo ?? "Revisá los campos marcados antes de guardar." });
      return;
    }
    setOcupado("guardar");
    setMensaje(null);
    const datos = datosParaGuardar(form, analisis.entrada);
    if (!id) {
      const r = await enviar<{ presupuesto: PresupuestoDto }>(API, "POST", { clave: claveAlta.current, datos });
      setOcupado(null);
      if (r.ok) {
        setBase(huella(form));
        router.replace(`/admin/ventas-alquileres/presupuestos/${r.data.presupuesto.id}`);
        return;
      }
      setMensaje(r.incierto
        ? { tipo: "alerta", incierto: true, texto: `${r.error} No se sabe si llegó a guardarse: reintentá, no se va a duplicar.` }
        : { tipo: "error", texto: r.error });
      return;
    }
    const r = await enviar<{ presupuesto: PresupuestoDto }>(`${API}/${id}`, "PUT", { version: dto!.version, datos });
    setOcupado(null);
    if (r.ok) {
      aplicar(r.data.presupuesto);
      setMostrarErrores(false);
      setMensaje({ tipo: "exito", texto: "Presupuesto guardado." });
    } else {
      setMensaje({ tipo: r.incierto ? "alerta" : "error", texto: r.incierto ? `${r.error} Recargá para ver si se guardó.` : r.error,
        conflicto: r.codigo === "version_desactualizada", incierto: r.incierto });
    }
  };

  const cambiarEstado = async (accion: AccionEstado) => {
    if (!dto) return;
    setOcupado(accion);
    setMensaje(null);
    if (accion === "duplicar") {
      const r = await enviar<{ presupuesto: PresupuestoDto }>(`${API}/${dto.id}/estado`, "POST", { accion, clave: claveDuplicar.current });
      setOcupado(null);
      if (r.ok) {
        claveDuplicar.current = nuevaClave();
        router.push(`/admin/ventas-alquileres/presupuestos/${r.data.presupuesto.id}`);
        return;
      }
      setMensaje({ tipo: r.incierto ? "alerta" : "error", texto: r.incierto ? `${r.error} Reintentá: no se va a duplicar dos veces.` : r.error });
      return;
    }
    const r = await enviar<{ presupuesto: PresupuestoDto }>(`${API}/${dto.id}/estado`, "POST", { accion, version: dto.version });
    setOcupado(null);
    if (r.ok) {
      aplicar(r.data.presupuesto);
      const textos: Record<string, string> = {
        enviar: "Marcado como enviado. Se puede seguir editando (por ejemplo, el precio final de una negociación).",
        volver_borrador: "Volvió a borrador.",
        descartar: "Presupuesto descartado. Podés reabrirlo cuando quieras.",
        reabrir: "Presupuesto reabierto como borrador.",
      };
      setMensaje({ tipo: "exito", texto: textos[accion] });
    } else {
      setMensaje({ tipo: "error", texto: r.error, conflicto: r.codigo === "version_desactualizada" });
    }
  };

  const recargar = () => {
    setConfirmar(null);
    setMensaje(null);
    setMostrarErrores(false);
    cargar();
  };

  const agregarDelCatalogo = (l: Omit<Linea, "key">) => {
    set({ lineas: [...form.lineas, { key: clave(), ...l }] });
    setCatalogoAbierto(false);
  };
  const c = analisis.calculo;
  const hayFijos = form.traslado.fijo || form.instalacion.fijo;

  return (
    <div className="space-y-4">
      {/* Encabezado */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 id="titulo-pagina" tabIndex={-1} className="break-words text-2xl font-black uppercase tracking-wide md:text-3xl">
            {dto ? dto.referencia : "Nuevo presupuesto"}
          </h1>
          {dto ? (
            <p className="mt-1 text-sm text-white/60">
              Actualizado el {diaDeInstante(dto.actualizadoEn)}
              {dto.duplicadoDe ? <> · <Link href={`/admin/ventas-alquileres/presupuestos/${dto.duplicadoDe}`} className="underline hover:text-white">copia de otro presupuesto</Link></> : null}
            </p>
          ) : <p className="mt-1 text-sm text-white/60">Se guarda como borrador.</p>}
        </div>
        {dto ? <Etiqueta tono={tonoEstado(dto.estado)}>{textoEstado(dto.estado)}</Etiqueta> : <Etiqueta tono="gris">Sin guardar</Etiqueta>}
      </div>

      {!editable && dto ? (
        <Aviso tipo="info" titulo={`Presupuesto ${textoEstado(dto.estado).toLowerCase()}: solo lectura`}>
          {dto.estado === "descartado" ? "Podés reabrirlo para seguir editándolo, o duplicarlo."
            : "Su venta guardó una copia de los costos estimados, el precio objetivo y el precio final. Podés duplicarlo para armar uno nuevo con los mismos conceptos."}
        </Aviso>
      ) : null}
      {mensaje ? (
        <Aviso tipo={mensaje.tipo} acciones={mensaje.conflicto || (mensaje.incierto && id) ? (
          <Boton onClick={() => (sucio ? setConfirmar("recargar") : recargar())}>Recargar la última versión</Boton>
        ) : mensaje.incierto && !id ? <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado === "guardar"}>Reintentar</Boton> : undefined}>
          {mensaje.texto}
        </Aviso>
      ) : null}
      <NotaImportes />

      <fieldset disabled={!editable || !!ocupado} className="space-y-4">
        {/* Datos */}
        <Seccion titulo="Datos">
          <div className="grid gap-3 md:grid-cols-2">
            <div className="md:col-span-2">
              <CampoTexto etiqueta="Nombre o referencia" obligatorio valor={form.referencia} onCambio={(v) => set({ referencia: v })} max={120}
                error={mostrarErrores ? analisis.errores.referencia : null} placeholder="Ej.: Simulador GT para Juan P." />
            </div>
            <CampoTexto etiqueta="Cliente (opcional)" valor={form.cliente} onCambio={(v) => set({ cliente: v })} max={120} />
            <CampoTexto etiqueta="Fecha" obligatorio tipo="date" valor={form.fecha} onCambio={(v) => set({ fecha: v })} error={mostrarErrores ? analisis.errores.fecha : null} />
          </div>
        </Seccion>

        {/* Componentes y conceptos */}
        <Seccion titulo="Componentes y conceptos" acciones={editable ? (
          <>
            <Boton onClick={() => setCatalogoAbierto(true)} disabled={form.lineas.length >= LINEAS_MAXIMAS}><Plus className="h-4 w-4" aria-hidden />Del catálogo</Boton>
            <Boton onClick={() => set({ lineas: [...form.lineas, { key: clave(), categoria: null, opcionId: null, descripcion: "", cantidad: "1", costo: "" }] })}
              disabled={form.lineas.length >= LINEAS_MAXIMAS}>
              <Plus className="h-4 w-4" aria-hidden />Concepto manual
            </Boton>
          </>
        ) : undefined}>
          {form.lineas.length === 0 ? <p className="text-sm text-white/55">Todavía no hay componentes. Agregalos del catálogo o como concepto manual.</p> : null}
          <ul className="space-y-3">
            {form.lineas.map((l, i) => {
              const cant = leerCantidad(l.cantidad);
              const costo = leerImporte(l.costo);
              return (
                <li key={l.key} className="rounded-2xl border border-white/10 bg-black/30 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="text-xs font-bold uppercase tracking-wide text-white/50">{i + 1}. {l.categoria ?? "Concepto manual"}</p>
                    {editable ? (
                      <Boton variante="fantasma" aria-label={`Quitar la línea ${i + 1}`} onClick={() => set({ lineas: form.lineas.filter((_, k) => k !== i) })}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Boton>
                    ) : null}
                  </div>
                  <div className="grid grid-cols-[6rem_1fr] gap-2 sm:grid-cols-[1fr_6rem_10rem]">
                    <div className="col-span-2 sm:col-span-1">
                      <CampoTexto etiqueta="Descripción" valor={l.descripcion} onCambio={(v) => setLinea(i, { descripcion: v })} max={120} error={err(`l${i}.descripcion`)} />
                    </div>
                    <CampoTexto etiqueta="Cantidad" modo="numeric" valor={l.cantidad} onCambio={(v) => setLinea(i, { cantidad: v.replace(/\D/g, "").slice(0, 3) })} error={err(`l${i}.cantidad`)} />
                    <CampoImporte etiqueta="Costo unitario ($)" valor={l.costo} onCambio={(v) => setLinea(i, { costo: v })} error={err(`l${i}.costo`)} />
                  </div>
                  <p className="mt-2 text-right text-sm text-white/60">Subtotal: <span className="font-bold tabular-nums text-white">{cant !== null && costo !== null ? formatoPesos(cant * costo) : "—"}</span></p>
                </li>
              );
            })}
          </ul>
        </Seccion>

        {/* Traslado e instalación */}
        <Seccion titulo="Traslado e instalación">
          <p className="mb-3 text-xs text-white/55">El costo estimado siempre suma a los costos. Lo que se cobra al cliente puede ir incluido en el precio o como importe fijo: el fijo es parte del precio total, no se suma encima.</p>
          <div className="grid gap-4 md:grid-cols-2">
            {(["traslado", "instalacion"] as const).map((k) => {
              const s = form[k];
              const nombre = k === "traslado" ? "Traslado" : "Instalación";
              return (
                <div key={k} className="space-y-3 rounded-2xl border border-white/10 bg-black/30 p-3">
                  <p className="font-bold">{nombre}</p>
                  <CampoImporte etiqueta="Costo estimado ($)" valor={s.costo} onCambio={(v) => set({ [k]: { ...s, costo: v } } as Partial<Form>)} error={err(`${k}.costo`)} ayuda="Vacío = sin costo." />
                  <div role="radiogroup" aria-label={`Cobro del ${nombre.toLowerCase()} al cliente`} className="flex flex-wrap gap-2">
                    {[{ fijo: false, texto: "Incluido en el precio" }, { fijo: true, texto: "Importe fijo" }].map((o) => (
                      <button key={String(o.fijo)} type="button" role="radio" aria-checked={s.fijo === o.fijo}
                        onClick={() => set({ [k]: { ...s, fijo: o.fijo } } as Partial<Form>)}
                        className={cx("min-h-11 rounded-xl border px-3.5 py-2 text-sm font-semibold disabled:opacity-50",
                          s.fijo === o.fijo ? "border-red-500 bg-red-600 text-white" : "border-white/15 bg-black/40 text-white/80 hover:border-white/40")}>
                        {o.texto}
                      </button>
                    ))}
                  </div>
                  {s.fijo ? <CampoImporte etiqueta="Importe cobrado al cliente ($)" valor={s.cobro} onCambio={(v) => set({ [k]: { ...s, cobro: v } } as Partial<Form>)}
                    error={err(`${k}.cobro`)} ayuda="0 = sin cargo para el cliente." /> : null}
                </div>
              );
            })}
          </div>
        </Seccion>

        {/* Precio */}
        <Seccion titulo="Precio">
          <div className="grid gap-4 md:grid-cols-2">
            <div className="space-y-3">
              <CampoTexto etiqueta="Margen objetivo (%)" modo="decimal" valor={form.margen} onCambio={(v) => set({ margen: v })} max={6} error={errEscrito("margen", form.margen)}
                ayuda="Ganancia sobre el precio TOTAL de venta (no recargo sobre el costo). De 0 a 90 %." />
              <CampoImporte etiqueta={`${ROTULOS.precioFinal} ($, opcional)`} valor={form.precioFinal} onCambio={(v) => set({ precioFinal: v })} error={errEscrito("precioFinal", form.precioFinal)}
                ayuda="Negociación, redondeo o ajuste. Vacío = se usa el precio objetivo." />
              {form.precioFinal && editable ? <Boton variante="fantasma" onClick={() => set({ precioFinal: "" })}>Usar el precio objetivo</Boton> : null}
            </div>
            <div>
              {analisis.errorCalculo ? <Aviso tipo="error">{analisis.errorCalculo}</Aviso> : null}
              {c ? (
                <dl className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/30 px-4 py-2">
                  <Cifra etiqueta="Costos totales estimados" valor={pesos(c.costoTotal)} ayuda={`Componentes ${pesos(c.costoLineas)} · traslado e instalación ${pesos(c.costoServicios)}`} />
                  <Cifra etiqueta={ROTULOS.precioObjetivo} valor={pesos(c.precioObjetivo)} ayuda={`${ROTULOS.gananciaObjetivo}: ${pesos(c.precioObjetivo - c.costoTotal)}`} />
                  {c.conPrecioFinal ? (
                    <Cifra etiqueta={ROTULOS.precioFinal} valor={pesos(c.precioTotal)}
                      ayuda={`${ROTULOS.diferenciaObjetivo}: ${c.precioTotal - c.precioObjetivo > 0 ? "+" : ""}${pesos(c.precioTotal - c.precioObjetivo)}`} />
                  ) : null}
                  <Cifra etiqueta={ROTULOS.gananciaEsperada} valor={pesos(c.ganancia)} tono={c.ganancia < 0 ? "rojo" : undefined} />
                  <Cifra etiqueta={ROTULOS.margenResultante} valor={formatoMargen(c.margenDecimas)} fuerte tono={c.avisos.includes("perdida") ? "rojo" : c.avisos.includes("bajo_objetivo") ? "ambar" : undefined} />
                </dl>
              ) : !analisis.errorCalculo ? (
                <div className="space-y-2 rounded-2xl border border-white/10 bg-black/30 p-4 text-sm text-white/60">
                  <p>Faltan datos o hay importes inválidos en las líneas, el margen o los servicios: completalos para ver el cálculo.</p>
                  {!mostrarErrores ? <Boton variante="fantasma" onClick={() => setMostrarErrores(true)}>Mostrar qué falta</Boton> : null}
                </div>
              ) : null}
              {c && c.avisos.length ? (
                <ul className="mt-3 space-y-2">
                  {c.avisos.map((a) => <li key={a}><Aviso tipo={a === "perdida" ? "error" : a === "sin_costos" ? "info" : "alerta"}>{TEXTO_AVISO[a]}</Aviso></li>)}
                </ul>
              ) : null}
              {c && hayFijos ? (
                <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 px-4 py-2">
                  <p className="pt-1 text-xs font-bold uppercase tracking-wide text-white/50">Composición para el cliente</p>
                  <dl className="divide-y divide-white/10">
                    <Cifra etiqueta="Equipos y otros conceptos" valor={pesos(c.precioEquipos)} />
                    {form.traslado.fijo ? <Cifra etiqueta="Traslado" valor={pesos(leerImporte(form.traslado.cobro) ?? 0)} /> : null}
                    {form.instalacion.fijo ? <Cifra etiqueta="Instalación" valor={pesos(leerImporte(form.instalacion.cobro) ?? 0)} /> : null}
                    <Cifra etiqueta="Total" valor={pesos(c.precioTotal)} fuerte />
                  </dl>
                </div>
              ) : null}
            </div>
          </div>
        </Seccion>

        {/* Notas */}
        <Seccion titulo="Notas">
          <label htmlFor="notas-presupuesto" className="sr-only">Notas</label>
          <textarea id="notas-presupuesto" value={form.notas} onChange={(e) => set({ notas: e.target.value })} maxLength={2000} rows={3}
            placeholder="Condiciones, plazos, detalles para el cliente…" className={`${INPUT} min-h-24`} />
        </Seccion>
      </fieldset>

      {/* Estado y acciones */}
      {dto ? (
        <Seccion titulo="Estado">
          {sucio && editable ? <p className="mb-3 text-sm text-amber-200">Guardá los cambios antes de cambiar el estado o duplicar.</p> : null}
          <div className="flex flex-wrap gap-2">
            {permisos.acciones.map((a) => (
              <Boton key={a} variante={a === "descartar" ? "peligro" : a === "enviar" ? "primario" : "secundario"} cargando={ocupado === a}
                disabled={(sucio && editable) || !!ocupado}
                onClick={() => (a === "descartar" ? setConfirmar("descartar") : void cambiarEstado(a))}>
                {TEXTO_ACCION[a]}
              </Boton>
            ))}
            {puedeVender(dto.estado) ? (
              <Boton variante="primario" onClick={() => { setMensaje(null); setVender(true); }}
                disabled={(sucio && editable) || !!ocupado || dto.costoTotal <= 0} title={dto.costoTotal <= 0 ? "Cargá al menos un costo" : undefined}>
                Registrar venta
              </Boton>
            ) : null}
          </div>
          {puedeVender(dto.estado) && dto.costoTotal <= 0 ? <p className="mt-3 text-xs text-white/50">Para registrar la venta hace falta cargar al menos un costo.</p> : null}
          {ventas.length ? (
            <ul className="mt-3 space-y-1 text-sm">
              {ventas.map((v) => (
                <li key={v.id}>
                  <Link href={`/admin/ventas-alquileres/ventas/${v.id}`} className="font-semibold underline hover:text-white">
                    {v.anulada ? "Venta anulada" : "Ver la venta"}
                  </Link>
                  <span className="text-white/55"> · {fechaDia(v.fecha)} · {pesos(v.importeAcordado)}{v.anulada ? " · conserva las referencias de cuando se vendió" : ""}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {dto.estado === "enviado" && dto.enviadoEn ? <p className="mt-3 text-xs text-white/50">Enviado el {diaDeInstante(dto.enviadoEn)}.</p> : null}
        </Seccion>
      ) : null}

      {/* Barra fija: total y guardar */}
      {editable ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t border-white/10 bg-zinc-950/95 px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur">
          <div className="mx-auto flex w-full max-w-5xl items-center justify-between gap-3 md:px-4">
            <div className="min-w-0 text-sm">
              <p className="text-white/55">{c?.conPrecioFinal ? ROTULOS.precioFinal : ROTULOS.precioObjetivo}</p>
              <p className="truncate font-black tabular-nums text-white">{c ? `${pesos(c.precioTotal)} · ${formatoMargen(c.margenDecimas)}` : "—"}</p>
            </div>
            <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado === "guardar"} disabled={!!ocupado || (!!id && !sucio)}>
              {id ? (sucio ? "Guardar cambios" : "Guardado") : "Guardar borrador"}
            </Boton>
          </div>
        </div>
      ) : null}

      {catalogoAbierto ? <SelectorCatalogo onCerrar={() => setCatalogoAbierto(false)} onElegir={agregarDelCatalogo} /> : null}
      {vender && dto ? (
        <RegistrarVenta presupuesto={dto} onCerrar={() => setVender(false)}
          onVendida={(venta) => router.push(`/admin/ventas-alquileres/ventas/${venta.id}`)}
          onRecargar={() => { setVender(false); recargar(); }} />
      ) : null}

      {confirmar === "descartar" ? (
        <Dialogo titulo="¿Descartar el presupuesto?" onCerrar={() => setConfirmar(null)} acciones={(
          <>
            <Boton onClick={() => setConfirmar(null)}>Cancelar</Boton>
            <Boton variante="peligro" onClick={() => { setConfirmar(null); void cambiarEstado("descartar"); }}>Descartar</Boton>
          </>
        )}>
          Queda descartado y en solo lectura. Podés reabrirlo después.
        </Dialogo>
      ) : null}
      {confirmar === "recargar" ? (
        <Dialogo titulo="¿Recargar la última versión?" onCerrar={() => setConfirmar(null)} acciones={(
          <>
            <Boton onClick={() => setConfirmar(null)}>Cancelar</Boton>
            <Boton variante="peligro" onClick={recargar}>Recargar y perder mis cambios</Boton>
          </>
        )}>
          Tus cambios sin guardar se pierden. Si los necesitás, anotalos antes de recargar.
        </Dialogo>
      ) : null}
    </div>
  );
}

// ── Selector del catálogo (copia nombre, categoría y costo a la línea) ─────
function SelectorCatalogo({ onCerrar, onElegir }: { onCerrar: () => void; onElegir: (l: Omit<Linea, "key">) => void }) {
  const [cat, setCat] = useState<CatalogoDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void pedir<CatalogoDto>("/api/admin/ventas-alquileres/catalogo").then((r) => (r.ok ? setCat(r.data) : setError(r.error)));
  }, []);
  const categorias = cat?.categorias.filter((c) => c.activa) ?? [];
  return (
    <Panel titulo="Agregar del catálogo" onCerrar={onCerrar}>
      {error ? <Aviso tipo="error">{error}</Aviso> : null}
      {!cat && !error ? <Cargando texto="Cargando el catálogo…" /> : null}
      {cat && categorias.length === 0 ? (
        <Aviso tipo="info">El catálogo está vacío. <Link href="/admin/ventas-alquileres/catalogo" className="underline">Cargá categorías y opciones</Link> o agregá un concepto manual.</Aviso>
      ) : null}
      <p className="mb-3 text-xs text-white/55">Se copia el nombre y el costo de hoy: después lo podés ajustar en el presupuesto, y los cambios del catálogo no lo modifican.</p>
      <div className="space-y-4">
        {categorias.map((c) => {
          const opciones = cat!.opciones.filter((o) => o.categoriaId === c.id && o.activa);
          return (
            <section key={c.id} aria-label={c.nombre}>
              <h3 className="mb-2 text-sm font-black uppercase tracking-wide text-white/70">{c.nombre}</h3>
              {opciones.length === 0 ? <p className="text-sm text-white/45">Sin opciones activas.</p> : null}
              <ul className="space-y-2">
                {opciones.map((o) => (
                  <li key={o.id}>
                    <button type="button" onClick={() => onElegir({ categoria: c.nombre, opcionId: o.id, descripcion: o.nombre, cantidad: "1", costo: textoEditable(o.costo) })}
                      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-left hover:border-white/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-red-400">
                      <span className="min-w-0">
                        <span className="block font-semibold">{o.nombre}</span>
                        <span className="block text-xs text-white/50">Costo actualizado el {diaDeInstante(o.costoActualizadoEn)}</span>
                      </span>
                      <span className="shrink-0 font-bold tabular-nums">{pesos(o.costo)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
