"use client";

// Editor de un presupuesto (nuevo o existente). El cálculo en vivo usa lib/ventasAlquileres.ts,
// la misma definición que guarda la base (prueba de contrato). Las líneas del catálogo se COPIAN
// al agregarlas (moneda, importe base e IVA): lo que cambie después en el catálogo no toca este
// presupuesto, y cada línea se puede ajustar acá.
// Dólares: todas las líneas en dólares usan UNA cotización, la del presupuesto. Un presupuesto
// sin cotización toma, al guardarlo, la vigente (DolarHoy, blue venta); si la fuente no responde,
// la última válida solo con confirmación explícita, y sin ninguna no hay líneas en dólares (las
// de pesos siguen). Después, el dólar de hoy no lo cambia solo: «Actualizar dólar del
// presupuesto» muestra el efecto y se aplica a todas las líneas en dólares a la vez.
// IVA de venta: «Agregar IVA a la venta (+21 %)» va aparte del precio de venta SIN IVA (base de la
// ganancia y del margen), una sola vez sobre todo el precio.
// Editable en borrador y enviado; vendido y descartado, solo lectura. Registrar la venta (B3), en
// borrador y enviado, abre RegistrarVenta; vendido, enlaza a su venta (y a las anuladas, si hubo).

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import { Aviso, Boton, Cargando, Dialogo, Etiqueta, Panel, cx } from "@/app/admin/(panel)/interacciones/ui";
import { hoyEnSim } from "@/lib/agenda";
import {
  IMPORTE_MAXIMO, LINEAS_MAXIMAS, ROTULOS, TEXTO_AVISO, aPesos, calcularPresupuesto, conIvaCompra, datosCalculoParaRpc, esFechaValida, formatoMargen,
  formatoMoneda, formatoPesos, leerCantidad, leerImporte, leerPorcentaje, lineasEnPesos, textoImporte,
  type CalculoPresupuesto, type EntradaPresupuesto, type LineaEnPesos, type Moneda,
} from "@/lib/ventasAlquileres";
import {
  MARGEN_INICIAL_TEXTO, TEXTO_ACCION, accionesPermitidas, diaDeInstante, fechaDia, lineasDesdeCatalogo, margenEditable, mensajeError, pesos, puedeVender,
  textoEditable, textoEstado, tonoEstado, type AccionEstado, type CatalogoDto, type PresupuestoDto,
} from "@/lib/ventasAlquileresB1";
import type { CotizacionDto } from "@/lib/ventasAlquileresCotizacion";
import { enviar, nuevaClave, pedir } from "./api";
import { ReferenciaCotizacion, TextoCotizacion, useCotizacion, type EstadoReferencia } from "./cotizacion";
import { CampoImporte, CampoTexto, Casilla, Cifra, INPUT, NotaImportes, Seccion, SelectorMoneda } from "./ui";
import { RegistrarVenta } from "./RegistrarVenta";

// ── Formulario (texto tal como se escribe) ─────────────────────────────────
type Linea = { key: string; categoria: string | null; opcionId: string | null; descripcion: string; cantidad: string; moneda: Moneda; base: string; iva: boolean };
type ServicioForm = { costo: string; fijo: boolean; cobro: string };
type Form = {
  referencia: string; cliente: string; fecha: string; margen: string; ivaVenta: boolean;
  traslado: ServicioForm; instalacion: ServicioForm; precioFinal: string; notas: string; lineas: Linea[];
};
let contador = 0;
const clave = () => `l${++contador}`;

const formVacio = (): Form => ({
  referencia: "", cliente: "", fecha: hoyEnSim(), margen: MARGEN_INICIAL_TEXTO, ivaVenta: false,
  traslado: { costo: "", fijo: false, cobro: "" }, instalacion: { costo: "", fijo: false, cobro: "" }, precioFinal: "", notas: "", lineas: [],
});
const servicioDe = (s: { costo: number; cobro: number | null }): ServicioForm =>
  ({ costo: s.costo ? textoEditable(s.costo) : "", fijo: s.cobro !== null, cobro: s.cobro === null ? "" : textoEditable(s.cobro) });
const formDe = (p: PresupuestoDto): Form => ({
  referencia: p.referencia, cliente: p.cliente ?? "", fecha: p.fecha, margen: margenEditable(p.margenBp), ivaVenta: p.ivaVenta,
  traslado: servicioDe(p.traslado), instalacion: servicioDe(p.instalacion),
  precioFinal: p.precioFinal === null ? "" : textoEditable(p.precioFinal), notas: p.notas ?? "",
  lineas: p.items.map((i) => ({
    key: clave(), categoria: i.categoria, opcionId: i.opcionId, descripcion: i.descripcion, cantidad: String(i.cantidad),
    moneda: i.moneda, base: textoEditable(i.importeBase), iva: i.ivaCompra,
  })),
});
/** Comparable para saber si hay cambios sin guardar (sin las claves internas de las líneas). */
const huella = (f: Form, cambioCotizacion: string | null) => JSON.stringify({
  ...f, lineas: f.lineas.map((l) => [l.categoria, l.opcionId, l.descripcion, l.cantidad, l.moneda, l.base, l.iva]), cambioCotizacion,
});

type Errores = Record<string, string>;
type Analisis = {
  entrada: EntradaPresupuesto | null; calculo: CalculoPresupuesto | null; errores: Errores; errorCalculo: string | null;
  /** Cada línea en pesos (con la cotización que se usa), su IVA de compra y si hay dólares. */
  pesos: LineaEnPesos[] | null; ivaCompra: number; hayDolares: boolean; faltaCotizacion: boolean;
};

function analizar(f: Form, cotizacion: number | null): Analisis {
  const errores: Errores = {};
  if (!f.referencia.trim()) errores.referencia = "Falta la referencia.";
  if (!esFechaValida(f.fecha)) errores.fecha = "Elegí una fecha válida.";
  const margenBp = leerPorcentaje(f.margen);
  if (margenBp === null) errores.margen = "El margen va de 0 a 90 %, con hasta dos decimales (por ejemplo 15 o 12,5).";
  const hayDolares = f.lineas.some((l) => l.moneda === "USD");
  const lineas = f.lineas.map((l, i) => {
    const cantidad = leerCantidad(l.cantidad);
    const base = leerImporte(l.base);
    if (!l.descripcion.trim()) errores[`l${i}.descripcion`] = "Falta la descripción.";
    if (cantidad === null) errores[`l${i}.cantidad`] = "De 1 a 999.";
    if (base === null) errores[`l${i}.base`] = l.base.trim() ? "Importe inválido." : "Falta el importe.";
    else if (conIvaCompra(base, l.iva) > IMPORTE_MAXIMO) errores[`l${i}.base`] = "Con su IVA supera el máximo.";
    return { cantidad: cantidad ?? 1, moneda: l.moneda, importeBase: base ?? 0, ivaCompra: l.iva };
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
  const vacio = { pesos: null, ivaCompra: 0, hayDolares, faltaCotizacion: false };
  if (Object.keys(errores).some((k) => k !== "referencia" && k !== "fecha") || margenBp === null) {
    return { entrada: null, calculo: null, errores, errorCalculo: null, ...vacio };
  }
  const enPesos = lineasEnPesos(lineas, cotizacion);
  if (!enPesos.ok) {
    return { entrada: null, calculo: null, errores, errorCalculo: mensajeError(enPesos.error), ...vacio, faltaCotizacion: enPesos.error === "cotizacion_requerida" };
  }
  const entrada: EntradaPresupuesto = {
    lineas: lineas.map((l, i) => ({ cantidad: l.cantidad, costoUnitario: enPesos.valor.lineas[i].costoUnitario })),
    traslado, instalacion, margenBp, precioFinal, ivaVenta: f.ivaVenta,
  };
  const r = calcularPresupuesto(entrada);
  const conPesos = { pesos: enPesos.valor.lineas, ivaCompra: enPesos.valor.ivaCompra, hayDolares, faltaCotizacion: false };
  if (!r.ok) return { entrada, calculo: null, errores, errorCalculo: mensajeError(r.error), ...conPesos };
  return { entrada, calculo: r.valor, errores, errorCalculo: null, ...conPesos };
}

/** La cotización que usa el presupuesto ahora y si va en el guardado (alta o cambio explícito). */
type CotizacionUsada = { cot: CotizacionDto; enviar: boolean; confirmar: boolean; tipo: "fija" | "nueva" | "cambio" };

function datosParaGuardar(f: Form, entrada: EntradaPresupuesto, usada: CotizacionUsada | null) {
  // Las líneas van en su moneda (abajo); del cálculo, solo los demás campos.
  const calculo = datosCalculoParaRpc(entrada);
  delete calculo.items;
  const hayDolares = f.lineas.some((l) => l.moneda === "USD");
  return {
    referencia: f.referencia.trim(), cliente: f.cliente.trim() || null, fecha: f.fecha, notas: f.notas.trim() || null,
    ...calculo,
    iva_venta: f.ivaVenta,
    items: f.lineas.map((l) => ({
      categoria: l.categoria, opcion_id: l.opcionId, descripcion: l.descripcion.trim(), cantidad: leerCantidad(l.cantidad),
      moneda: l.moneda, importe_base: textoImporte(leerImporte(l.base) ?? 0), iva_compra: l.iva,
    })),
    ...(usada?.enviar && hayDolares ? { cotizacion_id: usada.cot.id, ...(usada.confirmar ? { confirmar_cotizacion_anterior: true } : {}) } : {}),
  };
}

type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; conflicto?: boolean; incierto?: boolean; cotizacion?: boolean } | null;
const API = "/api/admin/ventas-alquileres/presupuestos";

// ── Editor ─────────────────────────────────────────────────────────────────
export default function EditorPresupuesto({ id }: { id: string | null }) {
  const router = useRouter();
  const referenciaDolar = useCotizacion();
  const [dto, setDto] = useState<PresupuestoDto | null>(null);
  const [form, setForm] = useState<Form | null>(() => (id ? null : formVacio()));
  // Huella del formulario nuevo sin tocar: con ella se sabe si hay cambios sin guardar.
  const [inicial] = useState<string | null>(() => (id ? null : huella(formVacio(), null)));
  const [base, setBase] = useState<string | null>(null);
  const [errorCarga, setErrorCarga] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [mostrarErrores, setMostrarErrores] = useState(false);
  const [catalogoAbierto, setCatalogoAbierto] = useState(false);
  const [actualizandoDolar, setActualizandoDolar] = useState(false);
  // Cotización elegida explícitamente (la última válida confirmada, o «Actualizar dólar del presupuesto»): va en el próximo guardado.
  const [cambioCot, setCambioCot] = useState<{ cot: CotizacionDto; confirmada: boolean } | null>(null);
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
    setCambioCot(null);
    setBase(huella(f, null));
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

  const sucio = form !== null && huella(form, cambioCot?.cot.id ?? null) !== (base ?? inicial);
  useEffect(() => {
    if (!sucio) return;
    const aviso = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", aviso);
    return () => window.removeEventListener("beforeunload", aviso);
  }, [sucio]);

  // La cotización que usa el presupuesto: la elegida a mano, la fijada o, sin ninguna, la vigente de referencia.
  const ref = referenciaDolar.respuesta;
  const usada: CotizacionUsada | null = cambioCot
    ? { cot: cambioCot.cot, enviar: true, confirmar: cambioCot.confirmada, tipo: "cambio" }
    : dto?.cotizacion ? { cot: dto.cotizacion, enviar: false, confirmar: false, tipo: "fija" }
      : ref?.estado === "vigente" && ref.cotizacion ? { cot: ref.cotizacion, enviar: true, confirmar: false, tipo: "nueva" } : null;
  // Cálculo en vivo (hasta 200 líneas: barato; el compilador de React memoriza lo que haga falta).
  const analisis = form ? analizar(form, usada?.cot.venta ?? null) : null;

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
    const datos = datosParaGuardar(form, analisis.entrada, usada);
    const fallo = (r: { error: string; codigo?: string; incierto: boolean }): NonNullable<Mensaje> => {
      const deCotizacion = ["cotizacion_no_vigente", "cotizacion_requerida", "datos_invalidos:cotizacion_id"].includes(r.codigo ?? "");
      if (deCotizacion) void referenciaDolar.actualizar();
      return { tipo: r.incierto ? "alerta" : "error", texto: r.error, cotizacion: deCotizacion };
    };
    if (!id) {
      const r = await enviar<{ presupuesto: PresupuestoDto }>(API, "POST", { clave: claveAlta.current, datos });
      setOcupado(null);
      if (r.ok) {
        setBase(huella(form, cambioCot?.cot.id ?? null));
        router.replace(`/admin/ventas-alquileres/presupuestos/${r.data.presupuesto.id}`);
        return;
      }
      setMensaje(r.incierto
        ? { tipo: "alerta", incierto: true, texto: `${r.error} No se sabe si llegó a guardarse: reintentá, no se va a duplicar.` }
        : fallo(r));
      return;
    }
    const r = await enviar<{ presupuesto: PresupuestoDto }>(`${API}/${id}`, "PUT", { version: dto!.version, datos });
    setOcupado(null);
    if (r.ok) {
      aplicar(r.data.presupuesto);
      setMostrarErrores(false);
      setMensaje({ tipo: "exito", texto: "Presupuesto guardado." });
    } else if (r.incierto) {
      setMensaje({ tipo: "alerta", texto: `${r.error} Recargá para ver si se guardó.`, incierto: true });
    } else {
      setMensaje({ ...fallo(r), conflicto: r.codigo === "version_desactualizada" });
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

  const agregarDelCatalogo = (nuevas: Omit<Linea, "key">[]) => {
    set({ lineas: [...form.lineas, ...nuevas.map((l) => ({ key: clave(), ...l }))] });
    setCatalogoAbierto(false);
  };
  const c = analisis.calculo;
  const hayFijos = form.traslado.fijo || form.instalacion.fijo;
  const hayDolares = analisis.hayDolares;
  const cot = usada?.cot ?? null;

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
            : "Su venta guardó una copia de los costos estimados, el precio objetivo, el precio final y la cotización del dólar. Podés duplicarlo para armar uno nuevo con los mismos conceptos."}
        </Aviso>
      ) : null}
      {mensaje ? (
        <Aviso tipo={mensaje.tipo} acciones={mensaje.conflicto || (mensaje.incierto && id) ? (
          <Boton onClick={() => (sucio ? setConfirmar("recargar") : recargar())}>Recargar la última versión</Boton>
        ) : mensaje.incierto && !id ? <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado === "guardar"}>Reintentar</Boton> : undefined}>
          {mensaje.texto}
          {mensaje.cotizacion ? " La cotización de referencia se está actualizando: revisá el dólar del presupuesto y volvé a guardar." : null}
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
            <Boton onClick={() => set({ lineas: [...form.lineas, { key: clave(), categoria: null, opcionId: null, descripcion: "", cantidad: "1", moneda: "ARS", base: "", iva: false }] })}
              disabled={form.lineas.length >= LINEAS_MAXIMAS}>
              <Plus className="h-4 w-4" aria-hidden />Concepto manual
            </Boton>
          </>
        ) : undefined}>
          {form.lineas.length === 0 ? <p className="text-sm text-white/55">Todavía no hay componentes. Agregalos del catálogo o como concepto manual.</p> : null}
          <ul className="space-y-3">
            {form.lineas.map((l, i) => {
              const cant = leerCantidad(l.cantidad);
              const baseL = leerImporte(l.base);
              const enPesos = analisis.pesos?.[i] ?? null;
              const costoMoneda = baseL !== null && conIvaCompra(baseL, l.iva) <= IMPORTE_MAXIMO ? conIvaCompra(baseL, l.iva) : null;
              const unitarioPesos = enPesos?.costoUnitario ?? (costoMoneda !== null && (l.moneda === "ARS" || cot) ? (l.moneda === "ARS" ? costoMoneda : aPesos(costoMoneda, cot!.venta)) : null);
              return (
                <li key={l.key} className="rounded-2xl border border-white/10 bg-black/30 p-3">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <p className="flex flex-wrap items-center gap-2 text-xs font-bold uppercase tracking-wide text-white/50">
                      {i + 1}. {l.categoria ?? "Concepto manual"}
                      {l.moneda === "USD" ? <Etiqueta tono="ambar">US$</Etiqueta> : null}
                    </p>
                    {editable ? (
                      <Boton variante="fantasma" aria-label={`Quitar la línea ${i + 1}`} onClick={() => set({ lineas: form.lineas.filter((_, k) => k !== i) })}>
                        <Trash2 className="h-4 w-4" aria-hidden />
                      </Boton>
                    ) : null}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[1fr_6rem]">
                    <CampoTexto etiqueta="Descripción" valor={l.descripcion} onCambio={(v) => setLinea(i, { descripcion: v })} max={120} error={err(`l${i}.descripcion`)} />
                    <CampoTexto etiqueta="Cantidad" modo="numeric" valor={l.cantidad} onCambio={(v) => setLinea(i, { cantidad: v.replace(/\D/g, "").slice(0, 3) })} error={err(`l${i}.cantidad`)} />
                  </div>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    <SelectorMoneda valor={l.moneda} onCambio={(m) => setLinea(i, { moneda: m })} />
                    <CampoImporte etiqueta={`Importe base unitario (${l.moneda === "USD" ? "US$" : "$"})`} valor={l.base} onCambio={(v) => setLinea(i, { base: v })}
                      error={err(`l${i}.base`) ?? (l.base.trim() ? analisis.errores[`l${i}.base`] ?? null : null)} />
                  </div>
                  <Casilla etiqueta={ROTULOS.agregarIvaCompra} marcada={l.iva} onCambio={(v) => setLinea(i, { iva: v })}
                    ayuda="Marcalo si el importe base NO incluye el IVA: el costo de la línea es base × 1,21." />
                  <p className="mt-1 text-xs text-white/60">
                    {baseL === null || costoMoneda === null ? "Completá el importe para ver el costo." : (
                      <>
                        {formatoMoneda(baseL, l.moneda)}{l.iva ? <> + IVA {formatoMoneda(costoMoneda - baseL, l.moneda)} = {formatoMoneda(costoMoneda, l.moneda)}</> : " (sin IVA agregado)"} por unidad
                        {l.moneda === "USD" ? (unitarioPesos !== null && cot ? <> → {formatoPesos(unitarioPesos)} a {formatoPesos(cot.venta)} por dólar</> : <> · sin cotización: no se puede pasar a pesos</>) : null}
                      </>
                    )}
                  </p>
                  <p className="mt-1 text-right text-sm text-white/60">Subtotal: <span className="font-bold tabular-nums text-white">{cant !== null && unitarioPesos !== null ? formatoPesos(cant * unitarioPesos) : "—"}</span></p>
                </li>
              );
            })}
          </ul>
        </Seccion>

        {/* Dólar del presupuesto */}
        {hayDolares || dto?.cotizacion ? (
          <Seccion titulo="Dólar del presupuesto" acciones={editable && hayDolares && dto?.cotizacion && !cambioCot ? (
            <Boton onClick={() => setActualizandoDolar(true)}><RefreshCw className="h-4 w-4" aria-hidden />Actualizar dólar del presupuesto</Boton>
          ) : undefined}>
            <DolarDelPresupuesto usada={usada} dto={dto} referencia={referenciaDolar} hayDolares={hayDolares} editable={editable}
              onUsarAnterior={(c) => setCambioCot({ cot: c, confirmada: true })} onDeshacer={() => setCambioCot(null)} />
          </Seccion>
        ) : null}

        {/* Traslado e instalación */}
        <Seccion titulo="Traslado e instalación">
          <p className="mb-3 text-xs text-white/55">El costo estimado siempre suma a los costos. Lo que se cobra al cliente puede ir incluido en el precio o como importe fijo: el fijo es parte del precio de venta sin IVA, no se suma encima.</p>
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
                  {s.fijo ? <CampoImporte etiqueta="Importe cobrado al cliente, sin IVA ($)" valor={s.cobro} onCambio={(v) => set({ [k]: { ...s, cobro: v } } as Partial<Form>)}
                    error={err(`${k}.cobro`)} ayuda="0 = sin cargo para el cliente. Es parte del precio sin IVA." /> : null}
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
                ayuda="Ganancia sobre el precio de venta SIN IVA (no recargo sobre el costo). De 0 a 90 %." />
              <CampoImporte etiqueta={`${ROTULOS.precioFinal} SIN IVA ($, opcional)`} valor={form.precioFinal} onCambio={(v) => set({ precioFinal: v })} error={errEscrito("precioFinal", form.precioFinal)}
                ayuda="Negociación, redondeo o ajuste, siempre sin IVA: el IVA de venta se calcula aparte. Vacío = se usa el precio objetivo." />
              {form.precioFinal && editable ? <Boton variante="fantasma" onClick={() => set({ precioFinal: "" })}>Usar el precio objetivo</Boton> : null}
              <Casilla etiqueta={ROTULOS.agregarIvaVenta} marcada={form.ivaVenta} onCambio={(v) => set({ ivaVenta: v })}
                ayuda="Se suma aparte, una sola vez sobre todo el precio sin IVA (traslado e instalación incluidos). No cambia la ganancia ni el margen." />
            </div>
            <div>
              {analisis.errorCalculo && !analisis.faltaCotizacion ? <Aviso tipo="error">{analisis.errorCalculo}</Aviso> : null}
              {analisis.faltaCotizacion ? <Aviso tipo="error">Hay productos en dólares y no hay una cotización utilizable: mirá «Dólar del presupuesto».</Aviso> : null}
              {c ? (
                <dl className="divide-y divide-white/10 rounded-2xl border border-white/10 bg-black/30 px-4 py-2">
                  <Cifra etiqueta="Costos totales estimados" valor={pesos(c.costoTotal)}
                    ayuda={`Componentes ${pesos(c.costoLineas)} · traslado e instalación ${pesos(c.costoServicios)}${analisis.ivaCompra > 0 ? ` · incluye IVA de compra ${pesos(analisis.ivaCompra)}` : ""}`} />
                  <Cifra etiqueta={`${ROTULOS.precioObjetivo} (sin IVA)`} valor={pesos(c.precioObjetivo)} ayuda={`${ROTULOS.gananciaObjetivo}: ${pesos(c.precioObjetivo - c.costoTotal)}`} />
                  {c.conPrecioFinal ? (
                    <Cifra etiqueta={`${ROTULOS.precioFinal} (sin IVA)`} valor={pesos(c.precioTotal)}
                      ayuda={`${ROTULOS.diferenciaObjetivo}: ${c.precioTotal - c.precioObjetivo > 0 ? "+" : ""}${pesos(c.precioTotal - c.precioObjetivo)}`} />
                  ) : null}
                  <Cifra etiqueta={ROTULOS.gananciaEsperada} valor={pesos(c.ganancia)} tono={c.ganancia < 0 ? "rojo" : undefined} ayuda="Precio de venta sin IVA − costos." />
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
              {c ? (
                <div className="mt-3 rounded-2xl border border-white/10 bg-black/30 px-4 py-2">
                  <p className="pt-1 text-xs font-bold uppercase tracking-wide text-white/50">Para el cliente</p>
                  <dl className="divide-y divide-white/10">
                    {hayFijos ? (
                      <>
                        <Cifra etiqueta="Equipos y otros conceptos" valor={pesos(c.precioEquipos)} />
                        {form.traslado.fijo ? <Cifra etiqueta="Traslado" valor={pesos(leerImporte(form.traslado.cobro) ?? 0)} /> : null}
                        {form.instalacion.fijo ? <Cifra etiqueta="Instalación" valor={pesos(leerImporte(form.instalacion.cobro) ?? 0)} /> : null}
                      </>
                    ) : null}
                    <Cifra etiqueta={ROTULOS.ventaSinIva} valor={pesos(c.precioTotal)} />
                    <Cifra etiqueta={`${ROTULOS.ivaVenta} (21 %)`} valor={c.ivaVenta > 0 ? pesos(c.ivaVenta) : "No se agrega"} />
                    <Cifra etiqueta={ROTULOS.totalCliente} valor={pesos(c.totalCliente)} fuerte />
                  </dl>
                  {c.ivaVenta > 0 ? <p className="pb-2 text-xs text-white/50">IVA de venta separado, como referencia para cobrar: no es una liquidación de impuestos.</p> : null}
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
                  <span className="text-white/55"> · {fechaDia(v.fecha)} · {pesos(v.importeAcordado)} sin IVA{v.anulada ? " · conserva las referencias de cuando se vendió" : ""}</span>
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
              <p className="text-white/55">{c && c.ivaVenta > 0 ? "Total al cliente (con IVA)" : c?.conPrecioFinal ? `${ROTULOS.precioFinal} (sin IVA)` : `${ROTULOS.precioObjetivo} (sin IVA)`}</p>
              <p className="truncate font-black tabular-nums text-white">{c ? `${pesos(c.totalCliente)} · ${formatoMargen(c.margenDecimas)}` : "—"}</p>
            </div>
            <Boton variante="primario" onClick={() => void guardar()} cargando={ocupado === "guardar"} disabled={!!ocupado || (!!id && !sucio)}>
              {id ? (sucio ? "Guardar cambios" : "Guardado") : "Guardar borrador"}
            </Boton>
          </div>
        </div>
      ) : null}

      {catalogoAbierto ? (
        <SelectorCatalogo libres={LINEAS_MAXIMAS - form.lineas.length} referencia={referenciaDolar}
          onCerrar={() => setCatalogoAbierto(false)} onAgregar={agregarDelCatalogo} />
      ) : null}
      {actualizandoDolar && dto?.cotizacion ? (
        <ActualizarDolar form={form} fija={dto.cotizacion} referencia={referenciaDolar} onCerrar={() => setActualizandoDolar(false)}
          onAplicar={(c, confirmada) => { setCambioCot({ cot: c, confirmada }); setActualizandoDolar(false); }} />
      ) : null}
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

// ── Dólar del presupuesto ──────────────────────────────────────────────────
function DolarDelPresupuesto({ usada, dto, referencia, hayDolares, editable, onUsarAnterior, onDeshacer }: {
  usada: CotizacionUsada | null; dto: PresupuestoDto | null; referencia: EstadoReferencia; hayDolares: boolean; editable: boolean;
  onUsarAnterior: (c: CotizacionDto) => void; onDeshacer: () => void;
}) {
  const ref = referencia.respuesta;
  if (usada?.tipo === "nueva") {
    // Todavía no fijada: la referencia de hoy (con «Actualizar cotización») es la que se fija al guardar.
    return (
      <div className="space-y-2">
        <ReferenciaCotizacion r={referencia} titulo="Dólar que se fija al guardar" />
        <p className="text-xs text-white/55">Al guardar, este dólar queda fijado para todas las líneas en dólares del presupuesto. Después el dólar de hoy no lo cambia solo.</p>
      </div>
    );
  }
  if (usada) {
    const texto = {
      fija: "Fijado en este presupuesto para todas sus líneas en dólares. El dólar de hoy no lo cambia solo.",
      cambio: usada.confirmar && dto?.cotizacion?.id !== usada.cot.id && usada.cot.id === ref?.cotizacion?.id && ref?.estado === "anterior"
        ? "Elegiste usar la última cotización válida (DolarHoy no responde). Se aplica a todas las líneas en dólares al guardar."
        : "Dólar nuevo elegido: se aplica a todas las líneas en dólares al guardar.",
    }[usada.tipo];
    return (
      <div className="space-y-2 text-sm text-white/70">
        <p><TextoCotizacion c={usada.cot} /></p>
        <p className="text-xs text-white/55">{texto}</p>
        {usada.tipo === "fija" && dto?.cotizacionAnterior ? <p className="text-xs text-amber-200">Se usó la última cotización válida, con confirmación (la fuente no respondía).</p> : null}
        {usada.tipo === "cambio" ? (
          <div className="flex flex-wrap items-center gap-2">
            {dto?.cotizacion ? <span className="text-xs text-white/55">Antes: {formatoPesos(dto.cotizacion.venta)} por dólar.</span> : null}
            {editable ? <Boton variante="fantasma" onClick={onDeshacer}>Deshacer</Boton> : null}
          </div>
        ) : null}
        {!hayDolares && usada.tipo === "fija" ? <p className="text-xs text-white/50">Hoy no tiene líneas en dólares: si agregás alguna, usa este dólar.</p> : null}
      </div>
    );
  }
  // Sin cotización utilizable para un presupuesto que todavía no fijó una.
  return (
    <div className="space-y-2">
      <ReferenciaCotizacion r={referencia} />
      {ref?.estado === "anterior" && ref.cotizacion && editable ? (
        <Aviso tipo="alerta" titulo="¿Usar la última cotización válida?" acciones={<Boton variante="primario" onClick={() => onUsarAnterior(ref.cotizacion!)}>Usar la última cotización válida</Boton>}>
          DolarHoy no responde. Podés presupuestar con la última válida ({formatoPesos(ref.cotizacion.venta)} por dólar, consultada antes): queda registrado que no estaba actualizada.
        </Aviso>
      ) : null}
      {hayDolares && ref?.estado !== "anterior" ? (
        <p className="text-sm text-red-300">Sin cotización utilizable, las líneas en dólares no se pueden calcular. Actualizá la cotización o dejá solo productos en pesos.</p>
      ) : null}
    </div>
  );
}

/** «Actualizar dólar del presupuesto»: la cotización nueva, el efecto sobre los totales y aplicarla a todas las líneas en dólares. */
function ActualizarDolar({ form, fija, referencia, onCerrar, onAplicar }: {
  form: Form; fija: CotizacionDto; referencia: EstadoReferencia; onCerrar: () => void; onAplicar: (c: CotizacionDto, confirmada: boolean) => void;
}) {
  const ref = referencia.respuesta;
  const nueva = ref?.cotizacion ?? null;
  const [confirmo, setConfirmo] = useState(false);
  const antes = analizar(form, fija.venta).calculo;
  const despues = nueva ? analizar(form, nueva.venta).calculo : null;
  const misma = !!nueva && nueva.id === fija.id;
  const anterior = ref?.estado === "anterior";
  const puede = !!nueva && !!despues && !misma && (!anterior || confirmo);
  const fila = (t: string, a: number | null | undefined, d: number | null | undefined, fuerte = false) => (
    <tr className={fuerte ? "font-bold" : undefined}>
      <th scope="row" className="py-1.5 pr-2 text-left font-normal text-white/70">{t}</th>
      <td className="py-1.5 text-right tabular-nums">{a === null || a === undefined ? "—" : formatoPesos(a)}</td>
      <td className="py-1.5 pl-2 text-right tabular-nums">{d === null || d === undefined ? "—" : formatoPesos(d)}</td>
    </tr>
  );
  return (
    <Panel titulo="Actualizar dólar del presupuesto" onCerrar={onCerrar} ancho="max-w-lg"
      pie={
        <div className="flex flex-wrap justify-end gap-2">
          <Boton onClick={onCerrar}>Cancelar</Boton>
          <Boton variante="primario" disabled={!puede} onClick={() => nueva && onAplicar(nueva, anterior)}>Aplicar a todas las líneas en dólares</Boton>
        </div>
      }>
      <div className="space-y-3 text-sm">
        <ReferenciaCotizacion r={referencia} titulo="Dólar de hoy" />
        <p className="text-white/70">Dólar del presupuesto: <TextoCotizacion c={fija} /></p>
        {misma ? <Aviso tipo="info">El dólar de hoy es el mismo que ya usa el presupuesto: no hay nada que actualizar.</Aviso> : null}
        {nueva && despues && antes && !misma ? (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs uppercase tracking-wide text-white/50">
                <th className="py-1 text-left font-bold">Efecto</th><th className="py-1 text-right font-bold">Hoy</th><th className="py-1 pl-2 text-right font-bold">Con el nuevo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {fila("Dólar (por US$)", fija.venta, nueva.venta)}
              {fila("Costos totales", antes.costoTotal, despues.costoTotal)}
              {fila(form.precioFinal.trim() ? "Precio final sin IVA" : "Precio objetivo sin IVA", antes.precioTotal, despues.precioTotal)}
              {fila("IVA de venta", antes.ivaVenta, despues.ivaVenta)}
              {fila("Total al cliente", antes.totalCliente, despues.totalCliente, true)}
              {fila("Ganancia esperada", antes.ganancia, despues.ganancia)}
            </tbody>
          </table>
        ) : null}
        {form.precioFinal.trim() && !misma ? <p className="text-xs text-amber-200">El precio final es manual (sin IVA) y no cambia solo: revisalo después de actualizar el dólar.</p> : null}
        {anterior && nueva && !misma ? (
          <Casilla etiqueta="Usar la última cotización válida, aunque no esté actualizada" marcada={confirmo} onCambio={setConfirmo}
            ayuda="DolarHoy no responde ahora: queda registrado en el presupuesto." />
        ) : null}
        {!nueva ? <p className="text-red-300">No hay una cotización disponible para actualizar.</p> : null}
        <p className="text-xs text-white/50">Se aplica a todas las líneas en dólares al guardar el presupuesto. Las líneas en pesos no cambian.</p>
      </div>
    </Panel>
  );
}

// ── Selector del catálogo: varios a la vez, copiando nombre, moneda, base e IVA ─
function SelectorCatalogo({ libres, referencia, onCerrar, onAgregar }: {
  libres: number; referencia: EstadoReferencia; onCerrar: () => void; onAgregar: (l: Omit<Linea, "key">[]) => void;
}) {
  const [cat, setCat] = useState<CatalogoDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elegidas, setElegidas] = useState<ReadonlySet<string>>(new Set());
  const agregando = useRef(false);
  const [listo, setListo] = useState(false);
  useEffect(() => {
    void pedir<CatalogoDto>("/api/admin/ventas-alquileres/catalogo").then((r) => (r.ok ? setCat(r.data) : setError(r.error)));
  }, []);
  const categorias = cat?.categorias.filter((c) => c.activa) ?? [];
  const n = elegidas.size;
  const cot = referencia.respuesta?.cotizacion ?? null;
  const alternar = (id: string) => setElegidas((s) => {
    const x = new Set(s);
    if (x.has(id)) x.delete(id);
    else x.add(id);
    return x;
  });
  const agregar = () => {
    // Doble toque: la primera vez agrega y cierra; las siguientes no hacen nada.
    if (agregando.current || !cat || n === 0 || n > libres) return;
    agregando.current = true;
    setListo(true);
    onAgregar(lineasDesdeCatalogo(cat, elegidas).map((l) => ({
      categoria: l.categoria, opcionId: l.opcionId, descripcion: l.descripcion, cantidad: "1", moneda: l.moneda, base: textoEditable(l.importeBase), iva: l.ivaCompra,
    })));
  };
  return (
    <Panel titulo="Agregar del catálogo" onCerrar={onCerrar}
      pie={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-white/60" aria-live="polite">{n === 0 ? "Elegí uno o varios." : n === 1 ? "1 elegido" : `${n} elegidos`}{n > libres ? ` · entran ${libres} más` : ""}</p>
          <div className="flex gap-2">
            <Boton onClick={onCerrar}>Cancelar</Boton>
            <Boton variante="primario" onClick={agregar} disabled={n === 0 || n > libres || listo} cargando={listo}>Agregar seleccionados ({n})</Boton>
          </div>
        </div>
      }>
      {error ? <Aviso tipo="error">{error}</Aviso> : null}
      {!cat && !error ? <Cargando texto="Cargando el catálogo…" /> : null}
      {cat && categorias.length === 0 ? (
        <Aviso tipo="info">El catálogo está vacío. <Link href="/admin/ventas-alquileres/catalogo" className="underline">Cargá categorías y opciones</Link> o agregá un concepto manual.</Aviso>
      ) : null}
      <p className="mb-3 text-xs text-white/55">
        Marcá los que quieras, de una o varias categorías, y agregalos juntos (cantidad 1, editable después). Se copian nombre, moneda, importe e IVA de hoy: después los podés ajustar en el presupuesto y los cambios del catálogo no lo modifican.
      </p>
      <div className="space-y-4">
        {categorias.map((c) => {
          const opciones = cat!.opciones.filter((o) => o.categoriaId === c.id && o.activa);
          return (
            <section key={c.id} aria-label={c.nombre}>
              <h3 className="mb-2 text-sm font-black uppercase tracking-wide text-white/70">{c.nombre}</h3>
              {opciones.length === 0 ? <p className="text-sm text-white/45">Sin opciones activas.</p> : null}
              <ul className="space-y-2">
                {opciones.map((o) => {
                  const marcada = elegidas.has(o.id);
                  return (
                    <li key={o.id}>
                      <label className={cx("flex min-h-11 w-full cursor-pointer items-center gap-3 rounded-xl border bg-black/40 px-3 py-2 text-left hover:border-white/40",
                        marcada ? "border-red-500" : "border-white/10")}>
                        <input type="checkbox" checked={marcada} onChange={() => alternar(o.id)} className="h-5 w-5 shrink-0 accent-red-600" />
                        <span className="min-w-0 flex-1">
                          <span className="block font-semibold">{o.nombre}</span>
                          <span className="block text-xs text-white/50">
                            {o.ivaCompra ? `${formatoMoneda(o.importeBase, o.moneda)} + IVA 21 %` : "Sin IVA agregado"} · precio actualizado el {diaDeInstante(o.costoActualizadoEn)}
                          </span>
                        </span>
                        <span className="shrink-0 text-right">
                          <span className="block font-bold tabular-nums">{formatoMoneda(o.costo, o.moneda)}</span>
                          {o.moneda === "USD" ? <span className="block text-xs text-white/50 tabular-nums">{cot ? `≈ ${formatoPesos(aPesos(o.costo, cot.venta))}` : "sin cotización"}</span> : null}
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </Panel>
  );
}
