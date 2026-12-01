"use client";

// Cotización del dólar blue VENTA (DolarHoy) en las pantallas: la referencia vigente, que se
// actualiza sola cada 5 minutos mientras la pantalla está a la vista (el servidor responde de su
// caché de 5 minutos) y con «Actualizar cotización». Si DolarHoy no responde, se dice y se muestra
// la última válida COMO TAL; sin ninguna, los productos en dólares no se pueden pasar a pesos.
// La fecha de la cotización (publicada y consultada) es distinta de la del precio de cada producto.

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import { Aviso, Boton } from "@/app/admin/(panel)/interacciones/ui";
import { formatoPesos } from "@/lib/ventasAlquileres";
import { fechaHora } from "@/lib/ventasAlquileresB1";
import { TEXTO_FUENTE, type CotizacionDto, type RespuestaCotizacion } from "@/lib/ventasAlquileresCotizacion";
import { enviar, pedir } from "./api";

const URL_API = "/api/admin/ventas-alquileres/cotizacion";
const CADA_MS = 5 * 60_000;

export type EstadoReferencia = {
  respuesta: RespuestaCotizacion | null;
  cargando: boolean;
  /** Error de conexión con nuestro servidor (no de DolarHoy). */
  errorRed: string | null;
  actualizar: () => Promise<void>;
};

/** La referencia del dólar para esta pantalla. */
export function useCotizacion(): EstadoReferencia {
  const [respuesta, setRespuesta] = useState<RespuestaCotizacion | null>(null);
  const [cargando, setCargando] = useState(true);
  const [errorRed, setErrorRed] = useState<string | null>(null);
  const ultima = useRef(0);
  const enCurso = useRef(false);

  const recibir = useCallback((r: Awaited<ReturnType<typeof pedir<RespuestaCotizacion>>>) => {
    enCurso.current = false;
    ultima.current = Date.now();
    setCargando(false);
    if (r.ok) {
      setRespuesta(r.data);
      setErrorRed(null);
    } else setErrorRed(r.error);
  }, []);

  const traer = useCallback(async (forzar: boolean) => {
    if (enCurso.current) return;
    enCurso.current = true;
    setCargando(true);
    recibir(forzar ? await enviar<RespuestaCotizacion>(URL_API, "POST", { accion: "actualizar" }) : await pedir<RespuestaCotizacion>(URL_API));
  }, [recibir]);

  useEffect(() => {
    // La primera consulta, al abrir la pantalla (el estado inicial ya dice «cargando»).
    enCurso.current = true;
    void pedir<RespuestaCotizacion>(URL_API).then(recibir);
    const t = setInterval(() => {
      if (document.visibilityState === "visible") void traer(false);
    }, CADA_MS);
    const alVolver = () => {
      if (document.visibilityState === "visible" && Date.now() - ultima.current >= CADA_MS) void traer(false);
    };
    document.addEventListener("visibilitychange", alVolver);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", alVolver);
    };
  }, [traer, recibir]);

  return { respuesta, cargando, errorRed, actualizar: () => traer(true) };
}

/** «$ 1.665 por dólar · DolarHoy · publicada … · consultada …». */
export function TextoCotizacion({ c, corto }: { c: CotizacionDto; corto?: boolean }) {
  const publicada = c.publicadaEn ? fechaHora(c.publicadaEn) : c.publicadaTexto;
  return (
    <span>
      <strong className="tabular-nums text-white">{formatoPesos(c.venta)}</strong> por dólar
      {corto ? null : <> · {TEXTO_FUENTE}</>}
      {publicada ? <> · publicada {publicada}</> : null}
      {" · "}consultada {fechaHora(c.consultadaEn)}
    </span>
  );
}

/** El recuadro de la referencia, con su estado y «Actualizar cotización». */
export function ReferenciaCotizacion({ r, titulo = "Dólar de referencia" }: { r: EstadoReferencia; titulo?: string }) {
  const { respuesta, cargando, errorRed } = r;
  const boton = (
    <Boton onClick={() => void r.actualizar()} cargando={cargando} disabled={cargando}>
      <RefreshCw className="h-4 w-4" aria-hidden />Actualizar cotización
    </Boton>
  );
  if (!respuesta) {
    return errorRed
      ? <Aviso tipo="error" titulo={titulo} acciones={boton}>No se pudo consultar la cotización: {errorRed}</Aviso>
      : <p className="text-sm text-white/55" aria-live="polite">Consultando la cotización del dólar blue…</p>;
  }
  const c = respuesta.cotizacion;
  if (respuesta.estado === "sin_cotizacion" || !c) {
    return (
      <Aviso tipo="error" titulo={`${titulo}: sin cotización disponible`} acciones={boton}>
        {respuesta.error ?? "No hay ninguna cotización válida guardada."} No se puede pasar a pesos ningún producto en dólares; los presupuestos solo en pesos funcionan igual.
      </Aviso>
    );
  }
  if (respuesta.estado === "anterior") {
    return (
      <Aviso tipo="alerta" titulo={`${titulo}: última cotización válida, no actualizada`} acciones={boton}>
        {respuesta.error ? <>No se pudo actualizar: {respuesta.error} </> : null}
        Se muestra la última válida: <TextoCotizacion c={c} />. Para usarla en un presupuesto nuevo hay que confirmarlo.
      </Aviso>
    );
  }
  return (
    <div className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-black/30 p-3 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-white/70" aria-live="polite">
        <span className="block text-xs font-bold uppercase tracking-wide text-white/50">{titulo} · dólar blue, venta</span>
        <TextoCotizacion c={c} />
        {respuesta.error ? <span className="block text-xs text-amber-200">No se pudo actualizar recién ({respuesta.error}); esta sigue vigente.</span> : null}
        {errorRed ? <span className="block text-xs text-amber-200">{errorRed}</span> : null}
      </p>
      <div className="shrink-0">{boton}</div>
    </div>
  );
}
