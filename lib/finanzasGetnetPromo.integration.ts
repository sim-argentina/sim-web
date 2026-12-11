// GUARDIÁN: esta suite escribe en la base. Si el destino no es una base de pruebas aislada,
// el proceso aborta acá, antes de la primera escritura. Ver lib/guardiaPruebas.ts.
import "@/lib/guardiaPruebas.activar";
import { strict as assert } from "node:assert";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { getComisionesStandMes } from "@/lib/finanzas";
import { consumoPromoDelMes, contextoComisiones, promosActivas, resumenPromos } from "@/lib/comisionesCobroServidor";
import { limpiarPagosTurnero, registrarComisionesPagos, type ComisionRegistrada } from "@/lib/finanzasComisiones";

// Getnet "Pago Inmediato" bonificado contra la base de PRUEBAS (loopback).
//   node scripts/pruebas/correr-mutantes.mjs lib/finanzasGetnetPromo.integration.ts
//
// Mismo camino que la API del Turnero: limpiarPagosTurnero → contextoComisiones
// (tasas + bonificación + cupo reconstruido de turnos_stand) → registrarComisionesPagos.
// Fixtures ZZTEST_GETNET_PROMO en 2099-06/07. Para que la bonificación rija en
// esos meses, la vigencia de la fila local se estira a 2099-12-31 durante la
// prueba y se restaura al final (solo base de pruebas).

const NOMBRE = "ZZTEST_GETNET_PROMO";
type Pago = { metodo_pago: string; monto: number; posnet_pago?: string | null };
type Guardado = { metodo_pago: string; monto: number; posnet_pago: string | null; comision?: ComisionRegistrada };

async function limpiar() {
  const { error } = await supabaseAdmin.from("turnos_stand").delete().eq("nombre", NOMBRE);
  if (error) throw error;
}

async function fijarPromo(cambios: Record<string, unknown>) {
  const { error } = await supabaseAdmin.from("fin_promos_procesador").update(cambios).eq("procesador", "getnet");
  if (error) throw error;
}

// Como la API (POST / PATCH).
async function registrar(navegador: Pago[], fecha: string, anteriores: unknown = null, turnoId: number | null = null) {
  const pagos = limpiarPagosTurnero(navegador);
  const ctx = await contextoComisiones(pagos, fecha, turnoId);
  return registrarComisionesPagos(pagos, anteriores, ctx.config, new Date().toISOString(), ctx.opciones) as Guardado[];
}

async function insertar(pagos: Guardado[], fecha: string): Promise<number> {
  const total = pagos.reduce((a, p) => a + p.monto, 0);
  const { data, error } = await supabaseAdmin.from("turnos_stand").insert({
    nombre: NOMBRE, fecha, hora: "15:00", total,
    metodo_pago: pagos.length > 1 ? "mixto" : pagos[0].metodo_pago,
    posnet_pago: pagos.map((p) => p.posnet_pago).filter(Boolean).join(" + ") || null,
    pagos_detalle: pagos, estado: "activo", simuladores: [], cantidad_simuladores: 0,
    cantidad_personas: 1, cantidad_minutos: 20, cantidad_turnos: 1,
  }).select("id").single();
  if (error) throw error;
  return data.id as number;
}

async function guardados(id: number): Promise<Guardado[]> {
  const { data, error } = await supabaseAdmin.from("turnos_stand").select("pagos_detalle").eq("id", id).single();
  if (error) throw error;
  return data.pagos_detalle as Guardado[];
}

const c = (p: Guardado) => { assert.ok(p.comision, "con foto"); return p.comision!; };
const M = (pesos: number) => Math.round(pesos * 100);

async function main() {
  await limpiar();
  const { data: original, error: eLee } = await supabaseAdmin.from("fin_promos_procesador")
    .select("desde, hasta, tope_mensual, regla_frontera, activa").eq("procesador", "getnet").single();
  if (eLee) throw eLee;
  try {
    // La migración dejó la bonificación y los aranceles promocionales.
    assert.deepEqual([original.desde, original.hasta, Number(original.tope_mensual), original.regla_frontera, original.activa], [null, "2027-02-28", 2000000, "pendiente", true]);
    const { data: tasas } = await supabaseAdmin.from("fin_comisiones_cobro").select("procesador, metodo_pago, porcentaje_base, porcentaje_base_promo").order("procesador").order("metodo_pago");
    assert.deepEqual(tasas?.map((t) => [t.procesador, t.metodo_pago, Number(t.porcentaje_base), t.porcentaje_base_promo === null ? null : Number(t.porcentaje_base_promo)]), [
      ["getnet", "credito", 7.28, 2], ["getnet", "debito", 1.53, 1], ["getnet", "qr", 0.8, null],
      ["mercado_pago", "credito", 6.29, null], ["mercado_pago", "debito", 3.25, null], ["mercado_pago", "qr", 0.8, null],
      ["payway", "credito", 1.8, null], ["payway", "debito", 1, null], ["payway", "qr", 0.8, null],
    ], "MP y Payway sin tarifa promocional y sin cambios");

    await fijarPromo({ hasta: "2099-12-31" });
    const promo = (await promosActivas())!.find((p) => p.procesador === "getnet")!;
    assert.equal(await consumoPromoDelMes(promo, "2099-06-01"), 0, "mes de prueba vacío");

    // A: débito 1.500.000 → bonificado.
    const tA = await insertar(await registrar([{ metodo_pago: "debito", monto: 1_500_000, posnet_pago: "Getnet" }], "2099-06-03"), "2099-06-03");
    const fA = c((await guardados(tA))[0]);
    assert.deepEqual([fA.tarifa, fA.porcentaje_base, fA.promo_cupo_consumido_centavos, fA.comision_total_centavos], ["promo_pago_inmediato", 1, 0, M(18150)]);

    // B: QR 900.000 (no consume) + crédito 400.000 (1.900.000 ≤ 2.000.000) → bonificado.
    const tB = await insertar(await registrar([
      { metodo_pago: "qr", monto: 900_000, posnet_pago: "Getnet" },
      { metodo_pago: "credito", monto: 400_000, posnet_pago: "Getnet" },
    ], "2099-06-10"), "2099-06-10");
    const gB = await guardados(tB);
    assert.equal(c(gB[0]).promo_bonificado_centavos, 0, "el QR no consume cupo");
    assert.equal(c(gB[0]).comision_total_centavos, M(8712));
    assert.deepEqual([c(gB[1]).tarifa, c(gB[1]).promo_cupo_consumido_centavos, c(gB[1]).comision_total_centavos], ["promo_pago_inmediato", M(1_500_000), M(9680)]);

    // C: débito 200.000 cruza el cupo (1.900.000 → 2.100.000): regla pendiente → tasa normal y marcado.
    const tC = await insertar(await registrar([{ metodo_pago: "debito", monto: 200_000, posnet_pago: "Getnet" }], "2099-06-15"), "2099-06-15");
    const fC = c((await guardados(tC))[0]);
    assert.deepEqual([fC.tarifa, fC.porcentaje_base, fC.comision_total_centavos], ["frontera_pendiente", 1.53, M(3702.6)]);

    // D: crédito 50.000 con el cupo agotado → tasa normal.
    const tD = await insertar(await registrar([{ metodo_pago: "credito", monto: 50_000, posnet_pago: "MP" }, { metodo_pago: "credito", monto: 50_000, posnet_pago: "Getnet" }], "2099-06-20"), "2099-06-20");
    const gD = await guardados(tD);
    assert.equal(c(gD[0]).porcentaje_base, 6.29, "MP sin cambios");
    assert.equal(c(gD[0]).tarifa, undefined);
    assert.deepEqual([c(gD[1]).tarifa, c(gD[1]).comision_total_centavos], ["inmediato_normal", M(4404.4)]);

    assert.equal(await consumoPromoDelMes(promo, "2099-06-25"), M(2_150_000), "1.500.000 + 400.000 + 200.000 + 50.000 (sin QR ni MP)");
    const [res] = (await resumenPromos("2099-06-25"))!.filter((r) => r.procesador === "getnet");
    assert.deepEqual([res.vigente_hoy, res.consumido_mes, res.disponible_mes, res.pagos_frontera_pendiente, res.tope_mensual], [true, 2_150_000, 0, 1, 2_000_000]);

    // Finanzas lee las fotos (tarifa incluida).
    const det = (await getComisionesStandMes("2099-06")).detalle.filter((d) => [tA, tB, tC, tD].includes(Number(d.turno_id)));
    assert.deepEqual(det.map((d) => [d.turno_id, d.procesador, d.tarifa ?? null, d.comision]), [
      [tA, "getnet", "promo_pago_inmediato", 18150],
      [tB, "getnet", "promo_pago_inmediato", 8712],
      [tB, "getnet", "promo_pago_inmediato", 9680],
      [tC, "getnet", "frontera_pendiente", 3702.6],
      [tD, "mercado_pago", null, 3805.45],
      [tD, "getnet", "inmediato_normal", 4404.4],
    ]);

    // Cancelar A: sale del cupo (sin consumo fantasma); lo ya registrado no se mueve.
    await supabaseAdmin.from("turnos_stand").update({ estado: "cancelado" }).eq("id", tA);
    assert.equal(await consumoPromoDelMes(promo, "2099-06-25"), M(650_000));
    assert.equal(c((await guardados(tC))[0]).tarifa, "frontera_pendiente", "la foto de C no cambia");
    const tE = await insertar(await registrar([{ metodo_pago: "debito", monto: 100_000, posnet_pago: "Getnet" }], "2099-06-26"), "2099-06-26");
    assert.deepEqual([c((await guardados(tE))[0]).tarifa, c((await guardados(tE))[0]).promo_cupo_consumido_centavos], ["promo_pago_inmediato", M(650_000)]);

    // Editar B sin tocar los pagos (como el PATCH, sin contar su propio consumo): fotos intactas.
    const antesB = await guardados(tB);
    const editadoB = await registrar(antesB, "2099-06-10", antesB, tB);
    assert.deepEqual(editadoB, antesB, "editar no recalcula ni duplica");

    // Julio: cupo nuevo.
    const tF = await insertar(await registrar([{ metodo_pago: "credito", monto: 100_000, posnet_pago: "Getnet" }], "2099-07-01"), "2099-07-01");
    assert.deepEqual([c((await guardados(tF))[0]).tarifa, c((await guardados(tF))[0]).promo_cupo_consumido_centavos], ["promo_pago_inmediato", 0]);

    // Fin de la bonificación (configurable): después de `hasta` → tasa normal; lo anterior no cambia.
    await fijarPromo({ hasta: "2099-07-01" });
    const tG = await insertar(await registrar([{ metodo_pago: "credito", monto: 100_000, posnet_pago: "Getnet" }], "2099-07-02"), "2099-07-02");
    assert.deepEqual([c((await guardados(tG))[0]).tarifa, c((await guardados(tG))[0]).comision_total_centavos], ["inmediato_normal", M(8808.8)]);
    assert.equal(c((await guardados(tF))[0]).comision_total_centavos, M(2420), "el 01/07 conserva la promo");

    // Promo desactivada: tasa normal, sin datos de promo.
    await fijarPromo({ hasta: "2099-12-31", activa: false });
    const tH = await registrar([{ metodo_pago: "debito", monto: 100_000, posnet_pago: "Getnet" }], "2099-07-03");
    assert.deepEqual([c(tH[0]).tarifa, c(tH[0]).comision_total_centavos], [undefined, M(1851.3)]);

    console.log("OK — Getnet Pago Inmediato contra la base de pruebas: aranceles promo solo en Getnet débito/crédito; cupo reconstruido de turnos_stand (QR y MP no consumen); cruce marcado frontera_pendiente con tasa normal; cupo agotado → normal; cancelar libera cupo sin mover fotos; edición intacta; julio reinicia; fin de vigencia y desactivación → normal; Finanzas muestra la tarifa.");
  } finally {
    await limpiar();
    await fijarPromo({ desde: original.desde, hasta: original.hasta, tope_mensual: original.tope_mensual, regla_frontera: original.regla_frontera, activa: original.activa });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
