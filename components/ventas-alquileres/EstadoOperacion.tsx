"use client";

// Estado de una operación (evento en B2, venta en B3): finalizar, reabrir y anular, con las
// reglas de la base. Finalizar NO exige saldo cero: «finalizado» = terminó y sus costos reales
// están completos; el pendiente se sigue viendo y cobrando sin reabrir. Anular exige no tener
// cobros ni costos vigentes y un motivo. Cada acción lleva la versión: si otra pestaña cambió
// algo antes, la base responde «versión desactualizada» y se ofrece recargar.

import { useEffect, useState } from "react";
import { Aviso, Boton, Dialogo } from "@/app/admin/(panel)/interacciones/ui";
import type { TipoOperacion } from "@/lib/ventasAlquileres";
import { diaDeInstante, pesos } from "@/lib/ventasAlquileresB1";
import { mensajeOperacion, type AccionOperacion, type OperacionDto, type Permisos } from "@/lib/ventasAlquileresOperaciones";
import { enviar } from "./api";
import { CampoTexto, Seccion } from "./ui";

type Mensaje = { tipo: "error" | "exito" | "alerta"; texto: string; recargar?: boolean } | null;
const PALABRAS: Record<TipoOperacion, { el: string; lo: string; o: string }> = {
  alquiler: { el: "el evento", lo: "lo", o: "o" },
  venta: { el: "la venta", lo: "la", o: "a" },
};

export function EstadoOperacion({ op, permisos, sucio, onCambio, onRecargar }: {
  op: OperacionDto; permisos: Permisos; sucio: boolean; onCambio: (op: OperacionDto) => void; onRecargar: () => void;
}) {
  const [confirmar, setConfirmar] = useState<AccionOperacion | null>(null);
  const [motivo, setMotivo] = useState("");
  const [errorMotivo, setErrorMotivo] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState<Mensaje>(null);
  // Los avisos de éxito se van solos (lo que queda, como el saldo pendiente, se ve en las cifras).
  useEffect(() => {
    if (mensaje?.tipo !== "exito") return;
    const t = setTimeout(() => setMensaje(null), 8000);
    return () => clearTimeout(t);
  }, [mensaje]);
  const p = PALABRAS[op.tipo];
  const El = p.el[0].toUpperCase() + p.el.slice(1);
  const c = op.cifras;
  const vigentes = op.movimientos.filter((m) => !m.anuladoEn).length;

  if (op.anuladaEn) {
    return (
      <Aviso tipo="info" titulo={`${El} está anulad${p.o}`}>
        Anulad{p.o} el {diaDeInstante(op.anuladaEn)}. Motivo: {op.anuladaMotivo}. Ya no admite cambios ni suma en los resúmenes.
      </Aviso>
    );
  }

  const ejecutar = async (accion: AccionOperacion) => {
    if (accion === "anular" && !motivo.trim()) {
      setErrorMotivo("Escribí el motivo.");
      return;
    }
    setOcupado(true);
    setMensaje(null);
    const r = await enviar<{ operacion: OperacionDto }>(`/api/admin/ventas-alquileres/operaciones/${op.id}/estado`, "POST",
      accion === "anular" ? { accion, version: op.version, motivo: motivo.trim() } : { accion, version: op.version });
    setOcupado(false);
    setConfirmar(null);
    if (r.ok) {
      onCambio(r.data.operacion);
      const textos: Record<AccionOperacion, string> = {
        finalizar: r.data.operacion.cifras.pendiente > 0
          ? `Finalizad${p.o}. Queda un saldo pendiente de ${pesos(r.data.operacion.cifras.pendiente)}: los cobros se registran sin reabrir.`
          : `Finalizad${p.o}. El resultado ya es final.`,
        reabrir: `Reabiert${p.o}: se pueden cambiar los datos y los costos. El resultado vuelve a ser provisional.`,
        anular: op.tipo === "venta"
          ? "Venta anulada. Ya no suma en los resúmenes; su presupuesto volvió a quedar disponible para venderse."
          : `Anulad${p.o}. Ya no suma en los resúmenes.`,
      };
      setMensaje({ tipo: "exito", texto: textos[accion] });
      return;
    }
    // Las acciones de estado llevan la versión: ante un resultado incierto no se reintenta a ciegas, se recarga.
    setMensaje(r.incierto
      ? { tipo: "alerta", texto: `${r.error} No se sabe si se aplicó: recargá para ver el estado actual.`, recargar: true }
      : { tipo: "error", texto: r.codigo ? mensajeOperacion(r.codigo, op.tipo) : r.error,
        recargar: ["version_desactualizada", "transicion_invalida", "operacion_anulada", "operacion_con_movimientos"].includes(r.codigo ?? "") });
  };

  const abrir = (a: AccionOperacion) => {
    setMensaje(null);
    setMotivo("");
    setErrorMotivo(null);
    setConfirmar(a);
  };

  return (
    <Seccion titulo="Estado" id="titulo-estado">
      <div className="space-y-3">
        {mensaje ? <Aviso tipo={mensaje.tipo} acciones={mensaje.recargar ? <Boton onClick={onRecargar}>Recargar</Boton> : undefined}>{mensaje.texto}</Aviso> : null}
        {sucio ? <Aviso tipo="alerta">Hay cambios sin guardar en los datos: guardalos o descartalos antes de cambiar el estado.</Aviso> : null}
        <p className="text-sm text-white/70">
          {op.estado === "en_curso"
            ? `En curso: el resultado es provisional. Finalizá cuando ${p.el} haya terminado y sus costos reales estén completos (no hace falta haber cobrado todo).`
            : `Finalizad${p.o} el ${diaDeInstante(op.finalizadaEn)}: los cobros se siguen registrando; para cambiar datos o costos, reabri${p.lo}.`}
        </p>
        <div className="flex flex-wrap gap-2">
          {permisos.finalizar ? <Boton variante="primario" onClick={() => abrir("finalizar")} disabled={sucio || ocupado}>Finalizar</Boton> : null}
          {permisos.reabrir ? <Boton onClick={() => abrir("reabrir")} disabled={sucio || ocupado}>Reabrir</Boton> : null}
          <Boton variante="peligro" onClick={() => abrir("anular")} disabled={sucio || ocupado || !permisos.anular}>Anular {p.el.split(" ")[1]}</Boton>
        </div>
        {!permisos.anular ? (
          <p className="text-xs text-white/50">Para anular {p.el}, primero anulá sus {vigentes === 1 ? "movimiento vigente" : `${vigentes} cobros y costos vigentes`}.</p>
        ) : null}
      </div>

      {confirmar ? (
        <Dialogo titulo={confirmar === "finalizar" ? `¿Finalizar ${p.el}?` : confirmar === "reabrir" ? `¿Reabrir ${p.el}?` : `¿Anular ${p.el}?`}
          onCerrar={() => !ocupado && setConfirmar(null)} acciones={
            <>
              <Boton onClick={() => setConfirmar(null)} disabled={ocupado}>Cancelar</Boton>
              <Boton variante={confirmar === "anular" ? "peligro" : "primario"} onClick={() => void ejecutar(confirmar)} cargando={ocupado}>
                {confirmar === "finalizar" ? "Finalizar" : confirmar === "reabrir" ? "Reabrir" : "Anular"}
              </Boton>
            </>
          }>
          {confirmar === "finalizar" ? (
            <div className="space-y-2">
              <p>Finalizar significa que {p.el} terminó y que sus costos reales están completos: el resultado pasa a ser final ({pesos(c.resultado)}).</p>
              {c.pendiente > 0
                ? <p className="font-semibold text-amber-200">Queda un saldo pendiente de {pesos(c.pendiente)}. Se puede finalizar igual: los cobros se registran después, sin reabrir.</p>
                : <p>No queda saldo pendiente.</p>}
              <p>Después, para cambiar datos o costos hay que reabrir{p.lo}.</p>
            </div>
          ) : confirmar === "reabrir" ? (
            <p>Vuelve a «en curso»: se pueden cambiar los datos y los costos, y el resultado vuelve a ser provisional hasta finalizar de nuevo.</p>
          ) : (
            <div className="space-y-3">
              <p>Deja de sumar en los resúmenes y ya no admite cambios. No se puede deshacer; sus registros quedan a la vista.</p>
              {op.tipo === "venta" ? (
                <p>Su presupuesto vuelve a «enviado» (o a «borrador» si nunca se envió) y se puede volver a vender. Esta venta conserva las referencias que copió al vender.</p>
              ) : null}
              <CampoTexto etiqueta="Motivo" obligatorio valor={motivo} onCambio={(v) => { setMotivo(v); setErrorMotivo(null); }} max={300} error={errorMotivo}
                placeholder="Ej.: el cliente canceló" />
            </div>
          )}
        </Dialogo>
      ) : null}
    </Seccion>
  );
}
