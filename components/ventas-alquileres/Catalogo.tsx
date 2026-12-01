"use client";

// Catálogo para presupuestar: categorías ordenables y opciones con su precio. Cada opción tiene
// moneda (pesos o dólares), un importe base en esa moneda y «Agregar IVA (+21 %)»: marcado, el
// importe cargado NO incluye ese IVA y el costo es base × 1,21; desmarcado, el costo es la base.
// La base nunca cambia sola. Las de dólares muestran su equivalente en pesos con el dólar de
// referencia (DolarHoy, blue venta), que se actualiza solo mientras se usa la pantalla.
// Nada se borra: se desactiva. Cambiar o desactivar algo nunca toca los presupuestos guardados.

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Aviso, Boton, Cargando, Etiqueta } from "@/app/admin/(panel)/interacciones/ui";
import { IMPORTE_MAXIMO, aPesos, conIvaCompra, formatoMoneda, formatoPesos, leerImporte, textoImporte, type Moneda } from "@/lib/ventasAlquileres";
import { diaDeInstante, textoEditable, type CatalogoDto, type CategoriaDto, type OpcionDto } from "@/lib/ventasAlquileresB1";
import { enviar, pedir } from "./api";
import { ReferenciaCotizacion, TextoCotizacion, useCotizacion, type EstadoReferencia } from "./cotizacion";
import { CampoImporte, CampoTexto, Casilla, NotaImportes, SelectorMoneda } from "./ui";

const URL_API = "/api/admin/ventas-alquileres/catalogo";
type Mensaje = { tipo: "error" | "exito"; texto: string; recargar?: boolean } | null;
type Accion = (clave: string, cuerpo: Record<string, unknown>, exito: string) => Promise<boolean>;

/** La cotización de referencia que se puede usar para mostrar pesos (vigente o la última válida, dicha como tal). */
const cotizacionDe = (r: EstadoReferencia) => r.respuesta?.cotizacion ?? null;

export default function Catalogo() {
  const [cat, setCat] = useState<CatalogoDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [verDesactivadas, setVerDesactivadas] = useState(false);
  const [nuevaCategoria, setNuevaCategoria] = useState("");
  const referencia = useCotizacion();

  const [intento, setIntento] = useState(0);
  const cargar = useCallback(() => setIntento((x) => x + 1), []);
  useEffect(() => {
    let vigente = true;
    void pedir<CatalogoDto>(URL_API).then((r) => {
      if (!vigente) return;
      if (r.ok) {
        setCat(r.data);
        setError(null);
      } else setError(r.error);
    });
    return () => {
      vigente = false;
    };
  }, [intento]);

  /** Una acción sobre el catálogo; devuelve true si salió bien. */
  const accion: Accion = async (clave, cuerpo, exito) => {
    setOcupado(clave);
    setMensaje(null);
    const r = await enviar<{ catalogo: CatalogoDto }>(URL_API, "POST", cuerpo);
    setOcupado(null);
    if (r.ok) {
      setCat(r.data.catalogo);
      setMensaje({ tipo: "exito", texto: exito });
      return true;
    }
    setMensaje({ tipo: "error", texto: r.error, recargar: r.codigo === "version_desactualizada" || r.incierto });
    return false;
  };

  const crearCategoria = async (e: FormEvent) => {
    e.preventDefault();
    const nombre = nuevaCategoria.trim();
    if (!nombre) return setMensaje({ tipo: "error", texto: "Escribí el nombre de la categoría." });
    if (await accion("nueva-categoria", { accion: "crear_categoria", datos: { nombre } }, `Categoría «${nombre}» agregada.`)) setNuevaCategoria("");
  };

  if (error) return <Aviso tipo="error" titulo="No se pudo cargar el catálogo" acciones={<Boton onClick={cargar}>Reintentar</Boton>}>{error}</Aviso>;
  if (!cat) return <Cargando texto="Cargando el catálogo…" />;

  const categorias = cat.categorias.filter((c) => verDesactivadas || c.activa);
  const activasCat = cat.categorias.filter((c) => c.activa);
  const desactivadas = cat.categorias.filter((c) => !c.activa).length + cat.opciones.filter((o) => !o.activa).length;
  const hayDolares = cat.opciones.some((o) => o.moneda === "USD");

  return (
    <div className="space-y-4">
      <div>
        <h1 id="titulo-pagina" tabIndex={-1} className="text-2xl font-black uppercase tracking-wide md:text-3xl">Catálogo</h1>
        <p className="mt-1 text-sm text-white/60">Categorías y opciones con su precio, en pesos o en dólares, para armar presupuestos.</p>
      </div>
      <NotaImportes />
      <ReferenciaCotizacion r={referencia} titulo={hayDolares ? "Dólar para ver en pesos los productos en dólares" : "Dólar de referencia"} />
      <Aviso tipo="info">
        Cambiar o desactivar algo del catálogo no modifica los presupuestos ya guardados: cada presupuesto conserva su copia de nombres, monedas, importes e IVA, y su propia cotización del dólar.
      </Aviso>
      {mensaje ? (
        <Aviso tipo={mensaje.tipo} acciones={mensaje.recargar ? <Boton onClick={() => { setMensaje(null); cargar(); }}>Recargar el catálogo</Boton> : undefined}>
          {mensaje.texto}
        </Aviso>
      ) : null}

      <form onSubmit={crearCategoria} className="flex flex-col gap-2 rounded-3xl border border-white/10 bg-white/[0.02] p-4 sm:flex-row sm:items-end">
        <div className="flex-1">
          <CampoTexto etiqueta="Nueva categoría" valor={nuevaCategoria} onCambio={setNuevaCategoria} max={60} placeholder="Ej.: Estructura, Butaca, PC…" />
        </div>
        <Boton type="submit" variante="primario" cargando={ocupado === "nueva-categoria"}>Agregar categoría</Boton>
      </form>

      {desactivadas > 0 ? (
        <label className="flex min-h-11 items-center gap-2 text-sm text-white/70">
          <input type="checkbox" checked={verDesactivadas} onChange={(e) => setVerDesactivadas(e.target.checked)} className="h-4 w-4 accent-red-600" />
          Mostrar lo desactivado ({desactivadas})
        </label>
      ) : null}

      {categorias.length === 0 ? <Aviso tipo="info">Todavía no hay categorías. Empezá por agregar una (por ejemplo «Estructura»).</Aviso> : null}

      {categorias.map((c) => {
        const k = activasCat.findIndex((x) => x.id === c.id);
        return (
          <TarjetaCategoria key={c.id} c={c} primera={!c.activa || k === 0} ultima={!c.activa || k === activasCat.length - 1}
            opciones={cat.opciones.filter((o) => o.categoriaId === c.id && (verDesactivadas || o.activa))} ocupado={ocupado} accion={accion} referencia={referencia} />
        );
      })}
    </div>
  );
}

// ── Precio de una opción (moneda, base e IVA) ──────────────────────────────
type Precio = { moneda: Moneda; base: string; iva: boolean };
const precioDe = (o: OpcionDto): Precio => ({ moneda: o.moneda, base: textoEditable(o.importeBase), iva: o.ivaCompra });
/** El importe base leído y, con él, el costo; null si falta o no es válido. */
function leerPrecio(p: Precio): { base: number; costo: number } | null {
  const base = leerImporte(p.base);
  if (base === null) return null;
  const costo = conIvaCompra(base, p.iva);
  return costo > IMPORTE_MAXIMO ? null : { base, costo };
}

/** Base, IVA y costo total, y en dólares su equivalente en pesos con la cotización que se usa. */
export function DesglosePrecio({ moneda, base, iva, referencia, compacto }: {
  moneda: Moneda; base: number; iva: boolean; referencia: EstadoReferencia; compacto?: boolean;
}) {
  const costo = conIvaCompra(base, iva);
  const c = cotizacionDe(referencia);
  const enPesos = moneda === "USD" && c ? aPesos(costo, c.venta) : null;
  const anterior = referencia.respuesta?.estado === "anterior";
  if (compacto) {
    return (
      <span>
        <span className="font-bold tabular-nums text-white">{formatoMoneda(costo, moneda)}</span>
        {iva ? <> ({formatoMoneda(base, moneda)} + IVA {formatoMoneda(costo - base, moneda)})</> : <> (sin IVA agregado)</>}
        {moneda === "USD" ? (enPesos !== null ? <> · ≈ {formatoPesos(enPesos)}{anterior ? " con la última cotización válida" : ""}</> : <> · sin cotización para verlo en pesos</>) : null}
      </span>
    );
  }
  return (
    <dl className="grid grid-cols-3 gap-2 rounded-xl border border-white/10 bg-black/30 p-2.5 text-sm">
      <div><dt className="text-xs text-white/50">Importe base</dt><dd className="font-semibold tabular-nums">{formatoMoneda(base, moneda)}</dd></div>
      <div><dt className="text-xs text-white/50">IVA (21 %)</dt><dd className="font-semibold tabular-nums">{iva ? formatoMoneda(costo - base, moneda) : "No se agrega"}</dd></div>
      <div><dt className="text-xs text-white/50">Costo total</dt><dd className="font-black tabular-nums">{formatoMoneda(costo, moneda)}</dd></div>
      {moneda === "USD" ? (
        <div className="col-span-3 border-t border-white/10 pt-2 text-xs text-white/60">
          {c && enPesos !== null
            ? <>≈ <strong className="tabular-nums text-white">{formatoPesos(enPesos)}</strong> en pesos con {anterior ? "la última cotización válida" : "el dólar de referencia"}: <TextoCotizacion c={c} corto /></>
            : "Sin cotización disponible: no se puede mostrar en pesos. Al presupuestar, se usa la cotización del presupuesto."}
        </div>
      ) : null}
    </dl>
  );
}

function FormPrecio({ p, onCambio, referencia, error }: { p: Precio; onCambio: (p: Precio) => void; referencia: EstadoReferencia; error?: string | null }) {
  const leido = leerPrecio(p);
  return (
    <div className="space-y-2">
      <div className="grid gap-2 sm:grid-cols-2">
        <SelectorMoneda valor={p.moneda} onCambio={(moneda) => onCambio({ ...p, moneda })} />
        <CampoImporte etiqueta={`Importe base (${p.moneda === "USD" ? "US$" : "$"})`} valor={p.base} onCambio={(base) => onCambio({ ...p, base })}
          error={error ?? (leerImporte(p.base) !== null && !leido ? "Con su IVA supera el máximo admitido." : null)} />
      </div>
      <Casilla etiqueta="Agregar IVA (+21 %)" marcada={p.iva} onCambio={(iva) => onCambio({ ...p, iva })}
        ayuda="Marcalo si el importe que cargaste NO incluye el IVA: el costo pasa a ser base × 1,21. Desmarcalo y vuelve a la base, que no cambia." />
      {leido ? <DesglosePrecio moneda={p.moneda} base={leido.base} iva={p.iva} referencia={referencia} /> : null}
    </div>
  );
}

function TarjetaCategoria({ c, opciones, primera, ultima, ocupado, accion, referencia }: {
  c: CategoriaDto; opciones: OpcionDto[]; primera: boolean; ultima: boolean; ocupado: string | null; accion: Accion; referencia: EstadoReferencia;
}) {
  const [renombrando, setRenombrando] = useState(false);
  const [nombre, setNombre] = useState(c.nombre);
  const [nueva, setNueva] = useState<{ nombre: string } & Precio>({ nombre: "", moneda: "ARS", base: "", iva: false });

  const renombrar = async (e: FormEvent) => {
    e.preventDefault();
    if (nombre.trim() === c.nombre) return setRenombrando(false);
    if (await accion(`ren-${c.id}`, { accion: "editar_categoria", id: c.id, version: c.version, datos: { nombre: nombre.trim() } }, "Categoría renombrada.")) setRenombrando(false);
  };
  const precioNuevo = leerPrecio(nueva);
  const agregarOpcion = async (e: FormEvent) => {
    e.preventDefault();
    if (!nueva.nombre.trim() || !precioNuevo) return;
    const ok = await accion(`opc-${c.id}`, {
      accion: "crear_opcion",
      datos: { categoria_id: c.id, nombre: nueva.nombre.trim(), moneda: nueva.moneda, importe_base: textoImporte(precioNuevo.base), iva_compra: nueva.iva },
    }, `Opción «${nueva.nombre.trim()}» agregada.`);
    if (ok) setNueva({ nombre: "", moneda: nueva.moneda, base: "", iva: nueva.iva });
  };
  const activas = opciones.filter((o) => o.activa);

  return (
    <section aria-label={`Categoría ${c.nombre}`} className={`rounded-3xl border p-4 md:p-5 ${c.activa ? "border-white/10 bg-white/[0.02]" : "border-dashed border-white/10 opacity-70"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {renombrando ? (
          <form onSubmit={renombrar} className="flex w-full flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1"><CampoTexto etiqueta="Nombre de la categoría" valor={nombre} onCambio={setNombre} max={60} /></div>
            <div className="flex gap-2">
              <Boton type="submit" variante="primario" cargando={ocupado === `ren-${c.id}`}>Guardar</Boton>
              <Boton onClick={() => { setNombre(c.nombre); setRenombrando(false); }}>Cancelar</Boton>
            </div>
          </form>
        ) : (
          <>
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-black">
              {c.nombre}
              {!c.activa ? <Etiqueta tono="gris">Desactivada</Etiqueta> : null}
              <span className="text-xs font-semibold text-white/45">{opciones.length} {opciones.length === 1 ? "opción" : "opciones"}</span>
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {c.activa ? (
                <>
                  <Boton variante="fantasma" aria-label={`Subir ${c.nombre}`} disabled={primera || !!ocupado}
                    onClick={() => void accion(`mov-${c.id}`, { accion: "mover", tipo: "categoria", id: c.id, version: c.version, direccion: "arriba" }, "Orden actualizado.")}>
                    <ArrowUp className="h-4 w-4" aria-hidden />
                  </Boton>
                  <Boton variante="fantasma" aria-label={`Bajar ${c.nombre}`} disabled={ultima || !!ocupado}
                    onClick={() => void accion(`mov-${c.id}`, { accion: "mover", tipo: "categoria", id: c.id, version: c.version, direccion: "abajo" }, "Orden actualizado.")}>
                    <ArrowDown className="h-4 w-4" aria-hidden />
                  </Boton>
                </>
              ) : null}
              <Boton onClick={() => setRenombrando(true)}>Renombrar</Boton>
              <Boton variante={c.activa ? "peligro" : "secundario"} cargando={ocupado === `est-${c.id}`}
                onClick={() => void accion(`est-${c.id}`, { accion: c.activa ? "desactivar_categoria" : "reactivar_categoria", id: c.id, version: c.version },
                  c.activa ? "Categoría desactivada: ya no se ofrece al presupuestar." : "Categoría reactivada.")}>
                {c.activa ? "Desactivar" : "Reactivar"}
              </Boton>
            </div>
          </>
        )}
      </div>

      {opciones.length ? (
        <ul className="mt-3 divide-y divide-white/10 rounded-2xl border border-white/10">
          {opciones.map((o) => {
            const j = activas.findIndex((x) => x.id === o.id);
            return <FilaOpcion key={o.id} o={o} primera={!o.activa || j === 0} ultima={!o.activa || j === activas.length - 1} ocupado={ocupado} accion={accion} referencia={referencia} />;
          })}
        </ul>
      ) : <p className="mt-3 text-sm text-white/50">Sin opciones todavía.</p>}

      {c.activa ? (
        <form onSubmit={agregarOpcion} className="mt-3 space-y-2 rounded-2xl border border-white/10 bg-black/20 p-3">
          <p className="text-sm font-bold text-white/85">Nueva opción</p>
          <CampoTexto etiqueta="Nombre" valor={nueva.nombre} onCambio={(v) => setNueva({ ...nueva, nombre: v })} max={120} placeholder="Ej.: Cockpit de aluminio" />
          <FormPrecio p={nueva} onCambio={(p) => setNueva({ ...nueva, ...p })} referencia={referencia} />
          <div className="flex justify-end">
            <Boton type="submit" variante="primario" cargando={ocupado === `opc-${c.id}`} disabled={!nueva.nombre.trim() || !precioNuevo}>Agregar opción</Boton>
          </div>
        </form>
      ) : null}
    </section>
  );
}

function FilaOpcion({ o, primera, ultima, ocupado, accion, referencia }: {
  o: OpcionDto; primera: boolean; ultima: boolean; ocupado: string | null; accion: Accion; referencia: EstadoReferencia;
}) {
  const [editando, setEditando] = useState(false);
  const [v, setV] = useState<{ nombre: string } & Precio>({ nombre: o.nombre, ...precioDe(o) });
  const abrir = () => {
    setV({ nombre: o.nombre, ...precioDe(o) });
    setEditando(true);
  };
  const leido = leerPrecio(v);
  const guardar = async (e: FormEvent) => {
    e.preventDefault();
    if (!v.nombre.trim() || !leido) return;
    const datos: Record<string, unknown> = {};
    if (v.nombre.trim() !== o.nombre) datos.nombre = v.nombre.trim();
    if (v.moneda !== o.moneda || leido.base !== o.importeBase || v.iva !== o.ivaCompra) {
      Object.assign(datos, { moneda: v.moneda, importe_base: textoImporte(leido.base), iva_compra: v.iva });
    }
    if (!Object.keys(datos).length) return setEditando(false);
    if (await accion(`edo-${o.id}`, { accion: "editar_opcion", id: o.id, version: o.version, datos }, "Opción actualizada.")) setEditando(false);
  };
  if (editando) {
    return (
      <li className="p-3">
        <form onSubmit={guardar} className="space-y-2">
          <CampoTexto etiqueta="Nombre" valor={v.nombre} onCambio={(x) => setV({ ...v, nombre: x })} max={120} />
          <FormPrecio p={v} onCambio={(p) => setV({ ...v, ...p })} referencia={referencia} />
          <div className="flex flex-wrap justify-end gap-2">
            <Boton onClick={() => setEditando(false)}>Cancelar</Boton>
            <Boton type="submit" variante="primario" cargando={ocupado === `edo-${o.id}`} disabled={!v.nombre.trim() || !leido}>Guardar</Boton>
          </div>
        </form>
      </li>
    );
  }
  return (
    <li className={`flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between ${o.activa ? "" : "opacity-60"}`}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-2 font-semibold">
          {o.nombre}
          {o.moneda === "USD" ? <Etiqueta tono="ambar">US$</Etiqueta> : null}
          {o.ivaCompra ? <Etiqueta tono="gris">+ IVA 21 %</Etiqueta> : null}
          {!o.activa ? <Etiqueta tono="gris">Desactivada</Etiqueta> : null}
        </p>
        <p className="text-sm text-white/60"><DesglosePrecio moneda={o.moneda} base={o.importeBase} iva={o.ivaCompra} referencia={referencia} compacto /></p>
        <p className="text-xs text-white/45">Precio del producto actualizado el {diaDeInstante(o.costoActualizadoEn)}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {o.activa ? (
          <>
            <Boton variante="fantasma" aria-label={`Subir ${o.nombre}`} disabled={primera || !!ocupado}
              onClick={() => void accion(`mov-${o.id}`, { accion: "mover", tipo: "opcion", id: o.id, version: o.version, direccion: "arriba" }, "Orden actualizado.")}>
              <ArrowUp className="h-4 w-4" aria-hidden />
            </Boton>
            <Boton variante="fantasma" aria-label={`Bajar ${o.nombre}`} disabled={ultima || !!ocupado}
              onClick={() => void accion(`mov-${o.id}`, { accion: "mover", tipo: "opcion", id: o.id, version: o.version, direccion: "abajo" }, "Orden actualizado.")}>
              <ArrowDown className="h-4 w-4" aria-hidden />
            </Boton>
            <Boton onClick={abrir}>Editar</Boton>
          </>
        ) : null}
        <Boton variante={o.activa ? "peligro" : "secundario"} cargando={ocupado === `esto-${o.id}`}
          onClick={() => void accion(`esto-${o.id}`, { accion: o.activa ? "desactivar_opcion" : "reactivar_opcion", id: o.id, version: o.version },
            o.activa ? "Opción desactivada: ya no se ofrece al presupuestar." : "Opción reactivada.")}>
          {o.activa ? "Desactivar" : "Reactivar"}
        </Boton>
      </div>
    </li>
  );
}
