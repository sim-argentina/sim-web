import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  calcularComisionesPagos,
  claveComision,
  consumoPromoMes,
  esPagoElegiblePromo,
  promoDesdeFila,
  promoVigenteEn,
  registrarComisionesPagos,
  type ComisionConfig,
  type ComisionRegistrada,
  type PagoInput,
  type PagoTurnero,
  type PromoProcesador,
} from "@/lib/finanzasComisiones";
import { hoyEnSim } from "@/lib/agenda";

// Getnet "Pago Inmediato" bonificado con cupo mensual (sin base de datos).
// Ejecutar: npx tsx lib/finanzasGetnetPromo.test.ts
//
// Condición: hasta el 28/02/2027 inclusive, dentro de $2.000.000 brutos por mes
// calendario de débito + crédito Getnet se paga solo el arancel base (débito
// 1,00 %, crédito 2,00 %, QR 0,80 %, + IVA 21 % sobre la comisión). Superado el
// cupo o desde el 01/03/2027: tasa normal inmediata (1,53 % / 7,28 % / 0,80 %).
// El QR no consume cupo. Fechas = fecha comercial de Argentina.

const leer = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const cfg = (procesador: string, metodo: string, base: number, promo: number | null = null): ComisionConfig => ({
  procesador, metodo_pago: metodo, porcentaje_base: base, aplica_iva: true, iva_porcentaje: 21, activa: true, porcentaje_base_promo: promo,
});
// Tasas de Producción (MP y Payway sin cambios) + Getnet con su arancel promocional.
const TASAS: Record<string, ComisionConfig> = Object.fromEntries([
  cfg("mercado_pago", "qr", 0.8), cfg("mercado_pago", "debito", 3.25), cfg("mercado_pago", "credito", 6.29),
  cfg("payway", "qr", 0.8), cfg("payway", "debito", 1.0), cfg("payway", "credito", 1.8),
  cfg("getnet", "qr", 0.8), cfg("getnet", "debito", 1.53, 1.0), cfg("getnet", "credito", 7.28, 2.0),
].map((c) => [claveComision(c.procesador, c.metodo_pago), c]));

const PROMO: PromoProcesador = {
  procesador: "getnet", desde: null, hasta: "2027-02-28", tope_mensual_centavos: 200_000_000, regla_frontera: "pendiente", activa: true,
};
const AHORA = "2026-12-11T15:00:00.000Z";
const pago = (metodo: string, monto: number, posnet: string | null = "Getnet"): PagoTurnero => ({ metodo_pago: metodo, monto, posnet_pago: posnet });
const registrar = (pagos: PagoTurnero[], fecha: string, consumido = 0, promo: PromoProcesador | null = PROMO, anteriores: unknown = null) =>
  registrarComisionesPagos(pagos, anteriores, TASAS, AHORA, { fechaComercial: fecha, promo, consumidoPrevioCentavos: consumido });
const foto = (p: { comision?: ComisionRegistrada }) => {
  assert.ok(p.comision, "el pago tiene foto de comisión");
  return p.comision!;
};
const pesos = (c: number) => c / 100;
const M = (pesos: number) => Math.round(pesos * 100); // pesos → centavos

// ── Ejemplos pedidos (exactos) ──────────────────────────────────────────────
{
  const d = foto(registrar([pago("debito", 100000)], "2026-12-15")[0]);
  assert.deepEqual([pesos(d.comision_base_centavos), pesos(d.iva_comision_centavos), pesos(d.comision_total_centavos), pesos(d.neto_centavos)], [1000, 210, 1210, 98790]);
  const c = foto(registrar([pago("credito", 100000)], "2026-12-15")[0]);
  assert.deepEqual([pesos(c.comision_base_centavos), pesos(c.iva_comision_centavos), pesos(c.comision_total_centavos), pesos(c.neto_centavos)], [2000, 420, 2420, 97580]);
  const dn = foto(registrar([pago("debito", 100000)], "2027-03-01")[0]);
  assert.deepEqual([pesos(dn.comision_total_centavos), pesos(dn.neto_centavos)], [1851.3, 98148.7]);
  const cn = foto(registrar([pago("credito", 100000)], "2027-03-01")[0]);
  assert.deepEqual([pesos(cn.comision_total_centavos), pesos(cn.neto_centavos)], [8808.8, 91191.2]);
}

// ── 1. Débito dentro del cupo ───────────────────────────────────────────────
{
  const f = foto(registrar([pago("debito", 50000)], "2026-12-11", M(300000))[0]);
  assert.equal(f.procesador, "getnet");
  assert.equal(f.metodo_pago, "debito");
  assert.equal(f.monto_centavos, M(50000));
  assert.equal(f.tarifa, "promo_pago_inmediato");
  assert.equal(f.porcentaje_base, 1.0);
  assert.equal(f.iva_porcentaje, 21);
  assert.equal(f.promo_aplicada, true);
  assert.equal(f.promo_cupo_consumido_centavos, M(300000), "foto: cupo consumido ANTES del pago");
  assert.equal(f.promo_bonificado_centavos, M(50000));
  assert.equal(f.promo_tope_centavos, M(2000000));
  assert.equal(f.fecha_comercial, "2026-12-11");
  assert.equal(f.comision_total_centavos, M(605)); // 50.000 × 1 % = 500 + IVA 105
  assert.equal(f.registrada_at, AHORA);
}

// ── 2. Crédito dentro del cupo ──────────────────────────────────────────────
{
  const f = foto(registrar([pago("credito", 250000)], "2026-12-11", M(1000000))[0]);
  assert.equal(f.tarifa, "promo_pago_inmediato");
  assert.equal(f.porcentaje_base, 2.0);
  assert.equal(f.comision_base_centavos, M(5000));
  assert.equal(f.iva_comision_centavos, M(1050));
  assert.equal(f.neto_centavos, M(250000 - 6050));
}

// ── 3. El QR no consume cupo ────────────────────────────────────────────────
{
  assert.equal(esPagoElegiblePromo(pago("qr", 1000), "getnet"), false);
  const r = registrar([pago("qr", 1_900_000), pago("debito", 100000)], "2026-12-11", M(1_000_000));
  const qr = foto(r[0]);
  assert.equal(qr.porcentaje_base, 0.8, "QR: 0,80 % en promo y fuera de ella");
  assert.equal(qr.comision_total_centavos, M(18392)); // 1.900.000 × 0,968 %
  assert.equal(qr.promo_bonificado_centavos, 0, "el QR no consume cupo");
  const deb = foto(r[1]);
  assert.equal(deb.promo_cupo_consumido_centavos, M(1_000_000), "el QR anterior no sumó al cupo");
  assert.equal(deb.tarifa, "promo_pago_inmediato");
  const mes = consumoPromoMes([{ id: 1, fecha: "2026-12-05", estado: null, pagos_detalle: [pago("qr", 5_000_000)] }], "2026-12", "getnet");
  assert.equal(mes, 0, "el QR del mes no cuenta");
}

// ── 4. Acumulación mensual correcta (reconstruida de los pagos guardados) ───
{
  const filas = [
    { id: 1, fecha: "2026-12-01", estado: null, pagos_detalle: [pago("debito", 300000)] },
    { id: 2, fecha: "2026-12-10", estado: "completado", pagos_detalle: [pago("credito", 450000.5), pago("efectivo", 99999, null)] },
    { id: 3, fecha: "2026-12-31", estado: null, pagos_detalle: [pago("debito", 100000), pago("credito", 20000, "MP"), pago("debito", 1, "PayWay")] },
    { id: 4, fecha: "2026-11-30", estado: null, pagos_detalle: [pago("debito", 777777)] }, // otro mes
    { id: 5, fecha: "2027-01-01", estado: null, pagos_detalle: [pago("debito", 888888)] }, // otro mes
    { id: 6, fecha: "2026-12-20", estado: null, pagos_detalle: [pago("transferencia", 500000, null)] },
  ];
  assert.equal(consumoPromoMes(filas, "2026-12", "getnet"), M(850000.5), "solo débito y crédito Getnet del mes calendario");
  // Dentro de un mismo turno, en orden: el segundo pago ve el cupo que consumió el primero.
  const r = registrar([pago("debito", 1_200_000), pago("credito", 700_000)], "2026-12-20");
  assert.equal(foto(r[0]).promo_cupo_consumido_centavos, 0);
  assert.equal(foto(r[1]).promo_cupo_consumido_centavos, M(1_200_000));
  assert.equal(foto(r[1]).tarifa, "promo_pago_inmediato", "1.200.000 + 700.000 = 1.900.000 ≤ 2.000.000");
  // Exactamente en el tope: sigue bonificado.
  assert.equal(foto(registrar([pago("debito", 100000)], "2026-12-20", M(1_900_000))[0]).tarifa, "promo_pago_inmediato");
}

// ── 5. Reinicio en enero  ·  6. Reinicio en febrero ─────────────────────────
{
  const filas = [
    { id: 1, fecha: "2026-12-30", estado: null, pagos_detalle: [pago("debito", 2_000_000)] },
    { id: 2, fecha: "2027-01-31", estado: null, pagos_detalle: [pago("credito", 2_000_000)] },
    { id: 3, fecha: "2027-02-01", estado: null, pagos_detalle: [pago("debito", 10000)] },
  ];
  assert.equal(consumoPromoMes(filas, "2026-12", "getnet"), M(2_000_000), "diciembre agotado");
  assert.equal(consumoPromoMes(filas, "2027-01", "getnet"), M(2_000_000), "enero no arrastra diciembre");
  assert.equal(consumoPromoMes(filas, "2027-02", "getnet"), M(10000), "febrero no arrastra enero");
  assert.equal(foto(registrar([pago("debito", 1000)], "2026-12-31", consumoPromoMes(filas, "2026-12", "getnet"))[0]).tarifa, "inmediato_normal", "31/12 con el cupo de diciembre agotado");
  // 1 de enero, antes de cualquier venta de enero: el cupo arranca en cero.
  const soloDiciembre = filas.filter((f) => f.fecha < "2027-01-01");
  const ene = foto(registrar([pago("debito", 1000)], "2027-01-01", consumoPromoMes(soloDiciembre, "2027-01", "getnet"))[0]);
  assert.equal(ene.tarifa, "promo_pago_inmediato", "1 de enero: cupo nuevo");
  assert.equal(ene.promo_cupo_consumido_centavos, 0);
  // 1 de febrero, con enero agotado: cupo nuevo.
  const hastaEnero = filas.filter((f) => f.fecha < "2027-02-01");
  const feb = foto(registrar([pago("credito", 1000)], "2027-02-01", consumoPromoMes(hastaEnero, "2027-02", "getnet"))[0]);
  assert.equal(feb.tarifa, "promo_pago_inmediato", "1 de febrero: cupo nuevo");
  assert.equal(feb.promo_cupo_consumido_centavos, 0);
}

// ── 7. Promo activa el 28/02  ·  8. Inactiva el 01/03 ───────────────────────
{
  assert.equal(promoVigenteEn(PROMO, "2027-02-28"), true);
  assert.equal(promoVigenteEn(PROMO, "2027-03-01"), false);
  const f28 = foto(registrar([pago("credito", 100000)], "2027-02-28")[0]);
  assert.equal(f28.tarifa, "promo_pago_inmediato");
  assert.equal(f28.comision_total_centavos, M(2420));
  const f01 = foto(registrar([pago("credito", 100000)], "2027-03-01")[0]);
  assert.equal(f01.tarifa, "inmediato_normal");
  assert.equal(f01.promo_aplicada, false);
  assert.equal(f01.porcentaje_base, 7.28);
  assert.equal(foto(registrar([pago("qr", 1000)], "2027-03-01")[0]).tarifa, "inmediato_normal", "QR fuera de vigencia");
  // promo_desde configurable: antes del alta no hay bonificación.
  const conDesde = { ...PROMO, desde: "2026-12-05" };
  assert.equal(promoVigenteEn(conDesde, "2026-12-04"), false);
  assert.equal(promoVigenteEn(conDesde, "2026-12-05"), true);
  assert.equal(promoVigenteEn({ ...PROMO, activa: false }, "2026-12-15"), false, "desactivada");
  assert.equal(promoVigenteEn(PROMO, "fecha-rota"), false);
}

// ── 9. Pago después de superado el cupo ─────────────────────────────────────
{
  const f = foto(registrar([pago("debito", 100000)], "2026-12-20", M(2_000_000))[0]);
  assert.equal(f.tarifa, "inmediato_normal");
  assert.equal(f.promo_aplicada, false);
  assert.equal(f.porcentaje_base, 1.53);
  assert.equal(f.comision_total_centavos, M(1851.3));
  assert.equal(foto(registrar([pago("credito", 100000)], "2026-12-20", M(2_500_000))[0]).comision_total_centavos, M(8808.8));
}

// ── Caso frontera (el pago CRUZA el cupo): pendiente / A / B ────────────────
{
  // Pendiente (configuración actual): tasa normal entera y marcado para revisar.
  const p = foto(registrar([pago("debito", 100000)], "2026-12-20", M(1_950_000))[0]);
  assert.equal(p.tarifa, "frontera_pendiente");
  assert.equal(p.promo_aplicada, false);
  assert.equal(p.comision_total_centavos, M(1851.3), "no subestima el costo");
  // A: el pago que cruza queda bonificado entero; los siguientes, normal.
  const a = foto(registrar([pago("debito", 100000)], "2026-12-20", M(1_950_000), { ...PROMO, regla_frontera: "A" })[0]);
  assert.equal(a.tarifa, "promo_pago_inmediato");
  assert.equal(a.comision_total_centavos, M(1210));
  // B: 50.000 al 1 % + 50.000 al 1,53 % = 500 + 765 = 1.265 + IVA 265,65.
  const b = foto(registrar([pago("debito", 100000)], "2026-12-20", M(1_950_000), { ...PROMO, regla_frontera: "B" })[0]);
  assert.equal(b.comision_base_centavos, M(1265));
  assert.equal(b.iva_comision_centavos, M(265.65));
  assert.equal(b.comision_total_centavos, M(1530.65));
  assert.equal(b.promo_bonificado_centavos, M(50000));
  assert.equal(b.comision_base_centavos + b.iva_comision_centavos, b.comision_total_centavos);
  // Lo que sigue al cruce ya es normal, con cualquier regla.
  const r = registrar([pago("debito", 100000), pago("debito", 10000)], "2026-12-20", M(1_950_000), { ...PROMO, regla_frontera: "A" });
  assert.equal(foto(r[1]).tarifa, "inmediato_normal");
}

// ── 10. Cancelar no deja consumo fantasma ───────────────────────────────────
{
  const filas = [
    { id: 1, fecha: "2026-12-02", estado: null, pagos_detalle: [pago("debito", 1_500_000)] },
    { id: 2, fecha: "2026-12-03", estado: "cancelado", pagos_detalle: [pago("credito", 1_000_000)] },
  ];
  assert.equal(consumoPromoMes(filas, "2026-12", "getnet"), M(1_500_000), "el turno cancelado no consume cupo");
  // Editar un turno: su propio consumo previo no se cuenta dos veces.
  assert.equal(consumoPromoMes(filas, "2026-12", "getnet", 1), 0);
  assert.equal(consumoPromoMes(filas, "2026-12", "getnet", "1"), 0, "el id puede llegar como texto");
  // El servidor filtra cancelados al leer y Finanzas también.
  assert.ok(leer("lib/comisionesCobroServidor.ts").includes('.or("estado.is.null,estado.neq.cancelado")'));
}

// ── 11. Editar conserva la foto ─────────────────────────────────────────────
{
  const original = registrar([pago("debito", 100000), pago("efectivo", 5000, null)], "2026-12-10", 0);
  assert.equal(foto(original[0]).tarifa, "promo_pago_inmediato");
  // Se edita el turno cuando el cupo ya se agotó: el pago sin cambios conserva su promo.
  const editado = registrar([pago("debito", 100000), pago("efectivo", 7000, null)], "2026-12-10", M(5_000_000), PROMO, original);
  assert.deepEqual(editado[0].comision, original[0].comision, "mismo medio, posnet y monto → misma foto");
  // Cambiar el monto sí recalcula, con el cupo de hoy.
  const cambiado = registrar([pago("debito", 120000)], "2026-12-10", M(5_000_000), PROMO, original);
  assert.equal(foto(cambiado[0]).tarifa, "inmediato_normal");
  assert.equal(foto(cambiado[0]).monto_centavos, M(120000));
}

// ── 12. Cambios futuros de tasa no tocan pagos anteriores ───────────────────
{
  const guardados = registrar([pago("debito", 100000), pago("credito", 100000)], "2026-12-10") as PagoInput[];
  const otrasTasas: Record<string, ComisionConfig> = {
    ...TASAS,
    [claveComision("getnet", "debito")]: cfg("getnet", "debito", 9.99, 5),
    [claveComision("getnet", "credito")]: cfg("getnet", "credito", 9.99, 5),
  };
  const r = calcularComisionesPagos(guardados, otrasTasas);
  assert.equal(r.comision, 1210 + 2420, "Finanzas usa la foto, no la tasa nueva");
  assert.ok(r.detalle.every((d) => d.origen === "registrada" && d.tarifa === "promo_pago_inmediato"));
  // Cambiar la promo (fin anticipado, otro cupo) tampoco: la foto ya decidió.
  const r2 = calcularComisionesPagos(guardados, TASAS);
  assert.equal(r2.comision, r.comision);
}

// ── 13. Cuenta financiera: Transferencia (todo lo no-efectivo) ──────────────
{
  // La comisión de Getnet se descuenta de la cuenta no-efectivo (la que en el
  // panel se llama "Transferencia" y agrupa MP, Payway y Getnet), nunca de Efectivo.
  // Y una transferencia no tiene comisión ni consume cupo.
  const r = registrar([pago("transferencia", 300000, "Getnet"), pago("efectivo", 1000, "Getnet")], "2026-12-10");
  assert.ok(r.every((p) => !("comision" in p)), "efectivo y transferencia: sin comisión");
  assert.equal(esPagoElegiblePromo(pago("transferencia", 300000), "getnet"), false);
  const fin = leer("lib/finanzas.ts");
  assert.ok(/if \(m === "efectivo" \|\| m === "cash"\) return "efectivo";(\s*\/\/[^\n]*\n)*\s*return "mercado_pago";/.test(fin), "todo lo no-efectivo va a la cuenta Transferencia/MP");
}

// ── 14. Pagos mixtos ────────────────────────────────────────────────────────
{
  const r = registrar([
    pago("debito", 60000),             // Getnet débito: promo
    pago("credito", 40000, "MP"),      // MP: tasa de MP, sin promo
    pago("qr", 10000),                 // Getnet QR: 0,80 %, no consume cupo
    pago("debito", 20000, "PayWay"),   // Payway: sin cambio
    pago("efectivo", 5000, null),      // sin comisión
    pago("credito", 30000),            // Getnet crédito: promo, después del débito
  ], "2026-12-10", 0);
  assert.equal(foto(r[0]).tarifa, "promo_pago_inmediato");
  assert.equal(foto(r[1]).tarifa, undefined, "MP no lleva datos de promo");
  assert.equal(foto(r[1]).porcentaje_base, 6.29, "MP crédito sigue en 6,29 %");
  assert.equal(foto(r[2]).promo_bonificado_centavos, 0);
  assert.equal(foto(r[3]).porcentaje_base, 1.0, "Payway débito sigue en 1,00 %");
  assert.ok(!("comision" in r[4]));
  assert.equal(foto(r[5]).promo_cupo_consumido_centavos, M(60000), "solo el débito Getnet consumió");
  const total = r.reduce((a, p) => a + (p.comision?.comision_total_centavos ?? 0), 0);
  assert.equal(total, M(726 + 3044.36 + 96.8 + 242 + 726));
}

// ── 15. Fecha de Córdoba (no UTC) ───────────────────────────────────────────
{
  // 01/03/2027 02:30 UTC = 28/02/2027 23:30 en Argentina: todavía rige la promo.
  assert.equal(hoyEnSim(new Date("2027-03-01T02:30:00Z")), "2027-02-28");
  assert.equal(promoVigenteEn(PROMO, hoyEnSim(new Date("2027-03-01T02:30:00Z"))), true);
  // 01/03/2027 03:00 UTC = 00:00 en Argentina: ya no.
  assert.equal(promoVigenteEn(PROMO, hoyEnSim(new Date("2027-03-01T03:00:00Z"))), false);
  // 01/01/2027 01:00 UTC = 31/12/2026 22:00: cuenta para el cupo de diciembre.
  assert.equal(hoyEnSim(new Date("2027-01-01T01:00:00Z")).slice(0, 7), "2026-12");
  for (const ruta of ["app/api/turnos-stand/route.ts", "app/api/turnos-stand/[id]/route.ts"]) {
    const s = leer(ruta);
    assert.ok(s.includes("hoyEnSim()") && s.includes("await contextoComisiones("), `${ruta}: fecha comercial de Argentina`);
    assert.ok(!/toISOString\(\)\.slice\(0,\s*10\)/.test(s), `${ruta}: nunca la fecha UTC`);
  }
}

// ── Seguridad y configuración ───────────────────────────────────────────────
{
  // El navegador no decide la tarifa: lo que mande en `comision` se descarta.
  const conTrampa = [{ ...pago("credito", 100000), comision: { tarifa: "promo_pago_inmediato", comision_total_centavos: 0 } }] as unknown as PagoTurnero[];
  for (const ruta of ["app/api/turnos-stand/route.ts", "app/api/turnos-stand/[id]/route.ts"]) {
    assert.ok(leer(ruta).includes("limpiarPagosTurnero(body.pagos_detalle || [])"), `${ruta}: solo medio, monto y posnet`);
  }
  assert.equal(foto(registrar(conTrampa, "2027-03-01")[0]).comision_total_centavos, M(8808.8));
  // Sin promo configurada (o ilegible): tasa normal, sin datos de promo.
  const sin = foto(registrar([pago("debito", 100000)], "2026-12-10", 0, null)[0]);
  assert.equal(sin.porcentaje_base, 1.53);
  assert.equal(sin.tarifa, undefined);
  // Fila de la base → bonificación.
  assert.deepEqual(promoDesdeFila({ procesador: "getnet", desde: null, hasta: "2027-02-28", tope_mensual: "2000000", regla_frontera: "pendiente", activa: true }), PROMO);
  assert.equal(promoDesdeFila({ procesador: "getnet", hasta: "28/02/2027", tope_mensual: 1 }), null, "fecha inválida → sin promo");
  assert.equal(promoDesdeFila({ procesador: "getnet", hasta: "2027-02-28", tope_mensual: 1, regla_frontera: "X" })?.regla_frontera, "pendiente");
  // Migración: aditiva, sin tocar tasas normales ni MP/Payway.
  const sql = leer("db/getnet-promo-pago-inmediato.sql");
  assert.ok(sql.includes("add column if not exists porcentaje_base_promo"));
  assert.ok(sql.includes("'2027-02-28', 2000000, 'pendiente'"));
  assert.ok(!/update public\.fin_comisiones_cobro\s+set porcentaje_base\s*=/.test(sql), "no cambia ninguna tasa normal");
  assert.ok(!/mercado_pago'\s+and|payway'\s+and/.test(sql.replace(/check \(procesador[^)]*\)\)/g, "")), "no toca filas de MP ni Payway");
  assert.ok(!/turnos_stand/.test(sql.replace(/--[^\n]*/g, "")), "no toca pagos");
  assert.ok(leer("db/orden.txt").includes("getnet-promo-pago-inmediato.sql"));
  // La regla de frontera no se cambia desde el panel.
  assert.ok(!leer("app/api/admin/finanzas/comisiones/promos/route.ts").includes("updates.regla_frontera"));
}

console.log("OK — Getnet Pago Inmediato bonificado: débito 1,00 % y crédito 2,00 % + IVA dentro del cupo mensual de $2.000.000 brutos (QR no consume); tasa normal superado el cupo o desde el 01/03/2027; cupo reconstruido de los pagos guardados, por mes calendario y fecha de Argentina; cancelados fuera; foto congelada; frontera pendiente (A/B preparadas).");
