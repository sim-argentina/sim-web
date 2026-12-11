// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { calcularMes, getComisionesStandMes } from "@/lib/finanzas";
import { tasasComisionActivas } from "@/lib/comisionesCobroServidor";
import { limpiarPagosTurnero, registrarComisionesPagos } from "@/lib/finanzasComisiones";

// Getnet de punta a punta contra la base de PRUEBAS (loopback), con fixtures
// ZZTEST_GETNET en un mes aislado (2099-05) que se borran al final.
//   node scripts/pruebas/correr-mutantes.mjs lib/finanzasGetnet.integration.ts
//
// Usa el MISMO camino que la API del Turnero: limpiarPagosTurnero →
// registrarComisionesPagos con las tasas activas de fin_comisiones_cobro
// (tasasComisionActivas). Después Finanzas lee el mes con getComisionesStandMes y
// calcularMes (lo que usan el resumen y el cierre mensual).

const NOMBRE = "ZZTEST_GETNET";
const MES = "2099-05";
const DIA = "2099-05-12";

type Pago = { metodo_pago: string; monto: number; posnet_pago?: string | null; [k: string]: unknown };

async function limpiar() {
  const { error } = await supabaseAdmin.from("turnos_stand").delete().eq("nombre", NOMBRE);
  if (error) throw error;
}

async function fijarTasa(procesador: string, metodo: string, base: number) {
  const { error } = await supabaseAdmin.from("fin_comisiones_cobro").update({ porcentaje_base: base })
    .eq("procesador", procesador).eq("metodo_pago", metodo);
  if (error) throw error;
}

// Como la API: el servidor descarta lo que no sea medio/monto/posnet y registra la comisión.
async function pagosDeAlta(navegador: Pago[]) {
  return registrarComisionesPagos(limpiarPagosTurnero(navegador), null, await tasasComisionActivas(), new Date().toISOString());
}

async function insertarTurno(pagos: unknown[], hora: string): Promise<number> {
  const lista = pagos as Array<{ metodo_pago: string; monto: number; posnet_pago: string | null }>;
  const total = lista.reduce((a, p) => a + p.monto, 0);
  const { data, error } = await supabaseAdmin.from("turnos_stand").insert({
    nombre: NOMBRE, fecha: DIA, hora, total,
    metodo_pago: lista.length > 1 ? "mixto" : lista[0].metodo_pago,
    posnet_pago: lista.map((p) => p.posnet_pago).filter(Boolean).join(" + ") || null,
    pagos_detalle: pagos, estado: "activo", simuladores: [], cantidad_simuladores: 0,
    cantidad_personas: 1, cantidad_minutos: 20, cantidad_turnos: 1,
  }).select("id").single();
  if (error) throw error;
  return data.id as number;
}

async function pagosGuardados(id: number): Promise<unknown[]> {
  const { data, error } = await supabaseAdmin.from("turnos_stand").select("pagos_detalle").eq("id", id).single();
  if (error) throw error;
  return data.pagos_detalle as unknown[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

async function main() {
  await limpiar();
  // Tasas de partida conocidas (las de la migración y los fixtures).
  await fijarTasa("getnet", "debito", 1.53);
  await fijarTasa("getnet", "credito", 7.28);
  await fijarTasa("mercado_pago", "debito", 3.25);
  try {
    // La migración dejó a Getnet en la configuración admin.
    const { data: filas, error } = await supabaseAdmin.from("fin_comisiones_cobro")
      .select("procesador, metodo_pago, porcentaje_base, iva_porcentaje, aplica_iva, acreditacion, activa")
      .eq("procesador", "getnet").order("metodo_pago");
    if (error) throw error;
    assert.deepEqual(filas?.map((f) => [f.metodo_pago, Number(f.porcentaje_base), Number(f.iva_porcentaje), f.aplica_iva, f.acreditacion, f.activa]), [
      ["credito", 7.28, 21, true, "inmediata", true],
      ["debito", 1.53, 21, true, "inmediata", true],
      ["qr", 0.8, 21, true, "inmediata", true],
    ]);

    // Ventas del día (el navegador intenta mandar comisión 0: se ignora).
    const t1 = await insertarTurno(await pagosDeAlta([{ metodo_pago: "debito", monto: 17000, posnet_pago: "Getnet", comision: { comision_total_centavos: 0 }, porcentaje_base: 0 }]), "15:00");
    const t2 = await insertarTurno(await pagosDeAlta([{ metodo_pago: "efectivo", monto: 10000 }, { metodo_pago: "debito", monto: 13000, posnet_pago: "Getnet" }]), "15:20");
    const t3 = await insertarTurno(await pagosDeAlta([{ metodo_pago: "debito", monto: 8000, posnet_pago: "Getnet" }, { metodo_pago: "credito", monto: 9000, posnet_pago: "MP" }]), "15:40");
    // Un cobro ANTERIOR a Getnet (sin comisión registrada), como los que ya hay en Producción.
    const t4 = await insertarTurno([{ metodo_pago: "debito", monto: 10000, posnet_pago: "MP" }], "16:00");
    const t5 = await insertarTurno(await pagosDeAlta([{ metodo_pago: "credito", monto: 23000, posnet_pago: "Getnet" }]), "16:20");
    const t6 = await insertarTurno(await pagosDeAlta([{ metodo_pago: "transferencia", monto: 5000 }]), "16:40");
    const ids = new Set([t1, t2, t3, t4, t5, t6]);

    const g1 = (await pagosGuardados(t1))[0] as { comision?: { comision_total_centavos: number; procesador: string } };
    assert.equal(g1.comision?.comision_total_centavos, 31472, "la comisión la registró el servidor, no la mandada");
    assert.equal(g1.comision?.procesador, "getnet");

    // ── Finanzas del mes: por pago, por procesador, bruto y neto ───────────
    const mes1 = await getComisionesStandMes(MES);
    const propias = (c: typeof mes1) => c.detalle.filter((d) => ids.has(Number(d.turno_id)));
    const det1 = propias(mes1);
    assert.equal(r2(det1.reduce((a, d) => a + d.comision, 0)), 3807.74, "314,72 + 240,67 + 833,08 + 393,25 + 2.026,02");
    assert.deepEqual(
      det1.filter((d) => d.metodo_pago !== "efectivo" && d.metodo_pago !== "transferencia").map((d) => [d.turno_id, d.procesador, d.monto, d.comision_base, d.iva_comision, d.comision, d.neto, d.origen]),
      [
        [t1, "getnet", 17000, 260.1, 54.62, 314.72, 16685.28, "registrada"],
        [t2, "getnet", 13000, 198.9, 41.77, 240.67, 12759.33, "registrada"],
        [t3, "getnet", 8000, 122.4, 25.7, 148.1, 7851.9, "registrada"],
        [t3, "mercado_pago", 9000, 566.1, 118.88, 684.98, 8315.02, "registrada"],
        [t4, "mercado_pago", 10000, 325, 68.25, 393.25, 9606.75, "configuracion_actual"],
        [t5, "getnet", 23000, 1674.4, 351.62, 2026.02, 20973.98, "registrada"],
      ],
    );
    for (const d of det1.filter((x) => x.metodo_pago === "efectivo" || x.metodo_pago === "transferencia")) {
      assert.equal(d.comision, 0, `${d.metodo_pago}: 0 %`);
      assert.equal(d.neto, d.monto);
    }
    assert.equal(r2(mes1.porProcesador.getnet.bruto), 61000);
    assert.equal(r2(mes1.porProcesador.getnet.comision), 2729.51, "Getnet no se agrupa como MP");
    assert.equal(r2(mes1.porProcesador.mercado_pago.comision), 1078.23);

    // Resumen/cierre del mes: métricas en BRUTO, Finanzas en NETO.
    const { resumen: res1 } = await calcularMes(MES);
    assert.equal(r2(res1.comisionesCobro), 3807.74, "la comisión del stand entra al resumen del mes");
    assert.equal(r2(res1.ingresosBruto - res1.reembolsosReservas - res1.comisionesTotales), r2(res1.ingresos), "neto = bruto − comisiones");
    const brutoAntes = res1.ingresosBruto;

    // ── Anulación: un turno cancelado no deja comisión ni bruto ────────────
    const { error: eCancel } = await supabaseAdmin.from("turnos_stand").update({ estado: "cancelado" }).eq("id", t5);
    if (eCancel) throw eCancel;
    const mes2 = await getComisionesStandMes(MES);
    assert.equal(r2(propias(mes2).reduce((a, d) => a + d.comision, 0)), 1781.72, "sin la comisión del turno cancelado");
    const { resumen: res2 } = await calcularMes(MES);
    assert.equal(r2(res2.comisionesCobro), 1781.72);
    assert.equal(r2(brutoAntes - res2.ingresosBruto), 23000, "el bruto del cancelado también sale");

    // ── Histórico: cambia la tasa de Getnet; lo registrado no se mueve ──────
    await fijarTasa("getnet", "debito", 1.2);
    const mes3 = await getComisionesStandMes(MES);
    assert.equal(r2(propias(mes3).reduce((a, d) => a + d.comision, 0)), 1781.72, "los cobros con Getnet ya registrados conservan su comisión");

    // ── Edición: mismos pagos → misma comisión; pago cambiado → tasa vigente ─
    const antesT1 = await pagosGuardados(t1);
    const sinCambios = registrarComisionesPagos(limpiarPagosTurnero(antesT1), antesT1, await tasasComisionActivas(), new Date().toISOString());
    await supabaseAdmin.from("turnos_stand").update({ pagos_detalle: sinCambios }).eq("id", t1);
    assert.deepEqual(await pagosGuardados(t1), antesT1, "editar sin tocar los pagos no recalcula ni duplica");
    const cambiado = registrarComisionesPagos([{ metodo_pago: "debito", monto: 18000, posnet_pago: "Getnet" }], antesT1, await tasasComisionActivas(), new Date().toISOString());
    await supabaseAdmin.from("turnos_stand").update({ pagos_detalle: cambiado, total: 18000 }).eq("id", t1);
    const det4 = propias(await getComisionesStandMes(MES)).filter((d) => Number(d.turno_id) === t1);
    assert.equal(det4.length, 1, "un solo pago, sin duplicados");
    assert.equal(det4[0].comision, 261.36, "18.000 × 1,2 % = 216 + IVA 45,36 (tasa vigente al editar)");

    // Los cobros ANTERIORES a Getnet (sin registro) siguen como siempre: tasa activa.
    await fijarTasa("mercado_pago", "debito", 2.99);
    const det5 = propias(await getComisionesStandMes(MES)).find((d) => Number(d.turno_id) === t4)!;
    assert.equal(det5.comision, 361.79, "pago sin registro: comportamiento de siempre (sin backfill)");
    const t3mp = propias(await getComisionesStandMes(MES)).find((d) => Number(d.turno_id) === t3 && d.procesador === "mercado_pago")!;
    assert.equal(t3mp.comision, 684.98, "MP registrado: no cambia");

    console.log("OK — Getnet contra la base de pruebas: tasas en la configuración admin; comisión registrada por el servidor (ignora la del navegador); mixtos, dos procesadores, 0 % en efectivo/transferencia; por procesador sin mezclar con MP; resumen/cierre bruto→neto; anulación sin comisión fantasma; histórico y edición sin recalcular ni duplicar; pagos viejos como siempre.");
  } finally {
    await limpiar();
    await fijarTasa("getnet", "debito", 1.53);
    await fijarTasa("getnet", "credito", 7.28);
    await fijarTasa("mercado_pago", "debito", 3.25);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
