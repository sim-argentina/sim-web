import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  PROCESADORES,
  PROCESADOR_LABEL,
  POSNETS_TURNERO,
  calcularComisionPago,
  calcularComisionesPagos,
  claveComision,
  comisionRegistradaValida,
  configPorClave,
  limpiarPagosTurnero,
  mapProcesador,
  porcentajeTotalComision,
  registrarComisionesPagos,
  type ComisionConfig,
  type PagoInput,
} from "@/lib/finanzasComisiones";

// Getnet como posnet del Turnero y cálculo de comisiones por pago (sin base).
// Ejecutar: npx tsx lib/finanzasGetnet.test.ts
//
// Fórmula: comisión base = bruto × % base · IVA = comisión base × 21 % · total =
// base + IVA · neto = bruto − total. El IVA es sobre la COMISIÓN, no sobre la venta.

const leer = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const cfg = (procesador: string, metodo: string, base: number, iva = 21): ComisionConfig => ({
  procesador, metodo_pago: metodo, porcentaje_base: base, aplica_iva: true, iva_porcentaje: iva, activa: true,
});
// Tasas tal como están hoy en Producción (MP y Payway) + las iniciales de Getnet.
const TASAS: Record<string, ComisionConfig> = Object.fromEntries([
  cfg("mercado_pago", "qr", 0.8), cfg("mercado_pago", "debito", 3.25), cfg("mercado_pago", "credito", 6.29),
  cfg("payway", "qr", 0.8), cfg("payway", "debito", 1.0), cfg("payway", "credito", 1.8),
  cfg("getnet", "qr", 0.8), cfg("getnet", "debito", 1.53), cfg("getnet", "credito", 7.28),
].map((c) => [claveComision(c.procesador, c.metodo_pago), c]));
const pesos = (c: number) => c / 100;
const comision = (monto: number, procesador: string, metodo: string) => {
  const c = calcularComisionPago(monto, TASAS[claveComision(procesador, metodo)]);
  return { base: pesos(c.comision_base_centavos), iva: pesos(c.iva_comision_centavos), total: pesos(c.comision_total_centavos), neto: pesos(c.neto_centavos) };
};
const AHORA = "2026-12-10T15:00:00.000Z";

// ── 0) Getnet es un procesador y un posnet seleccionable ────────────────────
assert.deepEqual([...PROCESADORES], ["mercado_pago", "payway", "getnet"]);
assert.equal(PROCESADOR_LABEL.getnet, "Getnet");
assert.deepEqual([...POSNETS_TURNERO], ["MP", "PayWay", "Getnet"], "Getnet aparece en el Turnero junto a MP y PayWay");
for (const s of ["Getnet", "getnet", " GETNET "]) assert.equal(mapProcesador(s), "getnet");
assert.equal(mapProcesador("MP"), "mercado_pago");
assert.equal(mapProcesador("PayWay"), "payway");
for (const s of ["GetNet ", "get-net", "GET_NET", "", null, "visa"]) {
  if (String(s ?? "").trim().toLowerCase() !== "getnet") assert.equal(mapProcesador(s as string | null), null, `"${s}" no es un procesador`);
}

// ── 1–6) Débito y crédito de cada procesador, $100.000 ──────────────────────
assert.deepEqual(comision(100000, "mercado_pago", "debito"), { base: 3250, iva: 682.5, total: 3932.5, neto: 96067.5 });   // 1. MP débito (3,25 %)
assert.deepEqual(comision(100000, "mercado_pago", "credito"), { base: 6290, iva: 1320.9, total: 7610.9, neto: 92389.1 }); // 2. MP crédito (6,29 %)
assert.deepEqual(comision(100000, "payway", "debito"), { base: 1000, iva: 210, total: 1210, neto: 98790 });              // 3. Payway débito
assert.deepEqual(comision(100000, "payway", "credito"), { base: 1800, iva: 378, total: 2178, neto: 97822 });             // 4. Payway crédito
assert.deepEqual(comision(100000, "getnet", "debito"), { base: 1530, iva: 321.3, total: 1851.3, neto: 98148.7 });        // 5. Getnet débito
assert.deepEqual(comision(100000, "getnet", "credito"), { base: 7280, iva: 1528.8, total: 8808.8, neto: 91191.2 });      // 6. Getnet crédito 1 pago

// Getnet débito 1,53 % + IVA (costo efectivo 1,8513 %)
assert.deepEqual(comision(10000, "getnet", "debito"), { base: 153, iva: 32.13, total: 185.13, neto: 9814.87 });
assert.deepEqual(comision(17000, "getnet", "debito"), { base: 260.1, iva: 54.62, total: 314.72, neto: 16685.28 });
assert.deepEqual(comision(23000, "getnet", "debito"), { base: 351.9, iva: 73.9, total: 425.8, neto: 22574.2 });
// Getnet crédito 7,28 % + IVA (costo efectivo 8,8088 %)
assert.deepEqual(comision(10000, "getnet", "credito"), { base: 728, iva: 152.88, total: 880.88, neto: 9119.12 });
assert.deepEqual(comision(17000, "getnet", "credito"), { base: 1237.6, iva: 259.9, total: 1497.5, neto: 15502.5 });
assert.deepEqual(comision(23000, "getnet", "credito"), { base: 1674.4, iva: 351.62, total: 2026.02, neto: 20973.98 });
// Costo efectivo = base × 1,21 (nunca base + 21 puntos).
assert.equal(Math.round(porcentajeTotalComision(TASAS["getnet:debito"]) * 10000) / 10000, 1.8513);
assert.equal(Math.round(porcentajeTotalComision(TASAS["getnet:credito"]) * 10000) / 10000, 8.8088);
assert.notEqual(comision(100000, "getnet", "debito").total, 100000 * (1.53 + 21) / 100, "el IVA no se suma a la tasa");

// Comparación de control con las tasas OFICIALES de referencia de MP Point (no las de Producción).
{
  const mpOficial = (base: number, monto: number) => pesos(calcularComisionPago(monto, cfg("mercado_pago", "x", base)).comision_total_centavos);
  assert.equal(mpOficial(2.99, 100000), 3617.9);
  assert.equal(mpOficial(5.99, 100000), 7247.9);
  assert.equal(Math.round((mpOficial(2.99, 100000) - comision(100000, "getnet", "debito").total) * 100) / 100, 1766.6, "Getnet deja $1.766,60 más por cada $100.000 de débito");
  assert.equal(Math.round((comision(100000, "getnet", "credito").total - mpOficial(5.99, 100000)) * 100) / 100, 1560.9, "MP deja $1.560,90 más por cada $100.000 de crédito");
}

// ── 7–8) Efectivo y transferencia: 0 % y neto = bruto ───────────────────────
for (const metodo of ["efectivo", "transferencia"]) {
  const r = calcularComisionesPagos([{ metodo_pago: metodo, monto: 17000, posnet_pago: "Getnet" }], TASAS);
  assert.equal(r.comision, 0);
  assert.equal(r.neto, 17000);
  assert.equal(r.detalle[0].procesador, null, `${metodo} no tiene procesador aunque llegue uno`);
  const guardado = registrarComisionesPagos([{ metodo_pago: metodo, monto: 17000, posnet_pago: null }], null, TASAS, AHORA);
  assert.equal(guardado[0].comision, undefined, `${metodo}: sin comisión registrada`);
}

// ── 9) Pago mixto: la comisión va SOLO sobre la parte con posnet ────────────
{
  const pagos = registrarComisionesPagos(
    [{ metodo_pago: "efectivo", monto: 10000, posnet_pago: null }, { metodo_pago: "debito", monto: 13000, posnet_pago: "Getnet" }],
    null, TASAS, AHORA,
  );
  const r = calcularComisionesPagos(pagos, TASAS);
  assert.equal(r.bruto, 23000);
  assert.equal(r.comision, 240.67, "13.000 × 1,53 % = 198,90 + IVA 41,77 = 240,67 (no sobre los 23.000)");
  assert.equal(r.neto, 22759.33);
  assert.equal(r.detalle[0].comision, 0);
}

// ── 10) Dos procesadores en la misma venta: cada pago con su tasa ───────────
{
  const pagos = registrarComisionesPagos(
    [{ metodo_pago: "debito", monto: 8000, posnet_pago: "Getnet" }, { metodo_pago: "credito", monto: 9000, posnet_pago: "MP" }],
    null, TASAS, AHORA,
  );
  const r = calcularComisionesPagos(pagos, TASAS);
  assert.deepEqual(r.detalle.map((d) => [d.procesador, d.comision_base, d.iva_comision, d.comision, d.neto]), [
    ["getnet", 122.4, 25.7, 148.1, 7851.9],
    ["mercado_pago", 566.1, 118.88, 684.98, 8315.02],
  ]);
  assert.equal(r.comision, 833.08);
  assert.equal(r.neto, 17000 - 833.08);
}

// ── 11) Redondeo: centavos enteros, mitad hacia arriba, base + IVA = total ───
{
  const c = calcularComisionPago(0.5, cfg("x", "y", 1, 0)); // 0,5 centavos → 1
  assert.equal(c.comision_base_centavos, 1);
  const s = calcularComisionPago(17000, { porcentaje_base: "1.53" as unknown as number, aplica_iva: true, iva_porcentaje: "21" as unknown as number });
  assert.equal(s.comision_total_centavos, 31472, "la tasa como texto de la base da lo mismo");
  for (let monto = 1000; monto <= 60000; monto += 1370) {
    for (const k of Object.keys(TASAS)) {
      const r = calcularComisionPago(monto, TASAS[k]);
      assert.ok(Number.isInteger(r.comision_total_centavos) && r.comision_base_centavos + r.iva_comision_centavos === r.comision_total_centavos);
      assert.equal(r.monto_centavos - r.comision_total_centavos, r.neto_centavos);
    }
  }
}

// ── 12) Edición: conserva lo registrado; recalcula solo lo nuevo o cambiado ─
{
  const alta = registrarComisionesPagos(
    [{ metodo_pago: "debito", monto: 17000, posnet_pago: "Getnet" }, { metodo_pago: "efectivo", monto: 6000, posnet_pago: null }],
    null, TASAS, "2026-12-01T12:00:00.000Z",
  );
  const otraTasa = { ...TASAS, "getnet:debito": cfg("getnet", "debito", 1.2) };
  // Se edita el turno (p. ej., el nombre) sin tocar los pagos: la comisión no cambia aunque la tasa sí.
  const igual = registrarComisionesPagos(limpiarPagosTurnero(alta), alta, otraTasa, AHORA);
  assert.deepEqual(igual[0].comision, alta[0].comision, "pago sin cambios: misma comisión registrada");
  assert.equal(calcularComisionesPagos(igual, otraTasa).comision, 314.72);
  // Cambia el monto: ese pago se recalcula con la tasa vigente.
  const cambiado = registrarComisionesPagos([{ metodo_pago: "debito", monto: 18000, posnet_pago: "Getnet" }], alta, otraTasa, AHORA);
  assert.equal(cambiado[0].comision?.porcentaje_base, 1.2);
  assert.equal(cambiado[0].comision?.comision_total_centavos, 26136, "18.000 × 1,2 % = 216 + IVA 45,36");
  // Dos pagos idénticos: cada uno se empareja una sola vez (no se duplica nada).
  const dobles = registrarComisionesPagos(
    [{ metodo_pago: "debito", monto: 5000, posnet_pago: "Getnet" }, { metodo_pago: "debito", monto: 5000, posnet_pago: "Getnet" }],
    null, TASAS, AHORA,
  );
  const reeditado = registrarComisionesPagos(limpiarPagosTurnero(dobles), dobles, otraTasa, AHORA);
  assert.equal(reeditado.length, 2);
  assert.ok(reeditado.every((p) => p.comision?.porcentaje_base === 1.53));
  // Se quita un pago: desaparece con su comisión (pagos_detalle se reemplaza entero).
  const quitado = registrarComisionesPagos([{ metodo_pago: "debito", monto: 5000, posnet_pago: "Getnet" }], dobles, otraTasa, AHORA);
  assert.equal(calcularComisionesPagos(quitado, otraTasa).comision, calcularComisionesPagos([dobles[0]], TASAS).comision);
  // Un pago anterior a Getnet (sin foto) que no cambia sigue sin foto: no hay backfill.
  const legacy = [{ metodo_pago: "credito", monto: 9000, posnet_pago: "MP" }];
  const legacyEditado = registrarComisionesPagos(limpiarPagosTurnero(legacy), legacy, TASAS, AHORA);
  assert.equal(legacyEditado[0].comision, undefined);
  // Cambia el posnet: es otro cobro, se calcula de nuevo.
  const otroPosnet = registrarComisionesPagos([{ metodo_pago: "debito", monto: 17000, posnet_pago: "MP" }], alta, TASAS, AHORA);
  assert.equal(otroPosnet[0].comision?.procesador, "mercado_pago");
}

// ── 14) Histórico: lo registrado no se recalcula; lo viejo se calcula como siempre ─
{
  const registrados = registrarComisionesPagos([{ metodo_pago: "credito", monto: 23000, posnet_pago: "Getnet" }], null, TASAS, AHORA);
  const subeTasa = { ...TASAS, "getnet:credito": cfg("getnet", "credito", 9.99) };
  const r = calcularComisionesPagos(registrados, subeTasa);
  assert.equal(r.comision, 2026.02, "la comisión registrada no cambia con la tasa nueva");
  assert.equal(r.detalle[0].origen, "registrada");
  const sinTasa = { ...TASAS }; delete sinTasa["getnet:credito"];
  assert.equal(calcularComisionesPagos(registrados, sinTasa).comision, 2026.02, "ni aunque la tasa se desactive");

  // Pagos viejos sin foto: mismo resultado EXACTO que el cálculo anterior a Getnet.
  const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
  const viejo = (monto: number, c: ComisionConfig) => {
    const total = porcentajeTotalComision(c);
    const com = round2((monto * total) / 100);
    return { com, neto: round2(monto - com) };
  };
  for (let monto = 500; monto <= 90000; monto += 2311) {
    for (const [posnet, proc] of [["MP", "mercado_pago"], ["PayWay", "payway"]] as const) {
      for (const metodo of ["qr", "debito", "credito"]) {
        const d = calcularComisionesPagos([{ metodo_pago: metodo, monto, posnet_pago: posnet }], TASAS).detalle[0];
        const v = viejo(monto, TASAS[claveComision(proc, metodo)]);
        assert.equal(d.comision, v.com, `${posnet} ${metodo} ${monto}: misma comisión que antes`);
        assert.equal(d.neto, v.neto);
        assert.equal(d.origen, "configuracion_actual");
        assert.equal(Math.round((d.comision_base + d.iva_comision) * 100), Math.round(d.comision * 100), "base + IVA = total en el detalle");
      }
    }
  }

  // Una foto que no corresponde al pago (monto, medio o cuentas) se ignora.
  const foto = registrados[0].comision!;
  assert.ok(comisionRegistradaValida(foto, "credito", "getnet", 2300000));
  for (const malo of [
    { ...foto, monto_centavos: 1 },
    { ...foto, comision_total_centavos: 0, neto_centavos: 2300000 },
    { ...foto, procesador: "mercado_pago" },
    { ...foto, v: 2 },
  ]) {
    const p: PagoInput = { metodo_pago: "credito", monto: 23000, posnet_pago: "Getnet", comision: malo };
    assert.equal(calcularComisionesPagos([p], TASAS).detalle[0].origen, "configuracion_actual", "foto inválida → cálculo con la tasa");
  }
}

// ── Seguridad: el navegador no decide la comisión ───────────────────────────
{
  const trucho = [{ metodo_pago: "debito", monto: 17000, posnet_pago: "Getnet", comision: { v: 1, comision_total_centavos: 0 }, porcentaje_base: 0, tasa: 0, neto: 17000 }];
  const limpios = limpiarPagosTurnero(trucho);
  assert.deepEqual(limpios, [{ metodo_pago: "debito", monto: 17000, posnet_pago: "Getnet" }], "solo medio, monto y posnet");
  const guardados = registrarComisionesPagos(limpios, null, TASAS, AHORA);
  assert.equal(guardados[0].comision?.comision_total_centavos, 31472, "la comisión la calcula el servidor");
  // Sin configuración legible: se guarda sin foto y Finanzas la calcula con la tasa (la venta no se bloquea).
  const sinConfig = registrarComisionesPagos(limpios, null, null, AHORA);
  assert.equal(sinConfig[0].comision, undefined);
}

// ── 16–18) Detalle de Finanzas y bruto/neto ─────────────────────────────────
{
  const pagos = registrarComisionesPagos([{ metodo_pago: "debito", monto: 100000, posnet_pago: "Getnet" }], null, TASAS, AHORA);
  const r = calcularComisionesPagos(pagos, TASAS);
  const d = r.detalle[0];
  assert.deepEqual(
    { bruto: d.monto, procesador: PROCESADOR_LABEL[d.procesador!], medio: d.metodo_pago, base: d.porcentaje_base, comBase: d.comision_base, iva: d.iva_comision, total: d.comision, neto: d.neto },
    { bruto: 100000, procesador: "Getnet", medio: "debito", base: 1.53, comBase: 1530, iva: 321.3, total: 1851.3, neto: 98148.7 },
  );
  assert.equal(r.bruto, 100000, "métricas comerciales: BRUTO");
  assert.equal(r.neto, 98148.7, "Finanzas/caja: NETO después de comisión");
  assert.equal(r.bruto - r.comision, r.neto);
}

// ── Config desde filas de fin_comisiones_cobro (como llegan de la base) ─────
{
  const m = configPorClave([{ procesador: "getnet", metodo_pago: "debito", porcentaje_base: "1.53", aplica_iva: true, iva_porcentaje: "21", activa: true }]);
  assert.deepEqual(m["getnet:debito"], { ...cfg("getnet", "debito", 1.53), porcentaje_base_promo: null });
}

// ── Cableado: Turnero, API, Finanzas, migración ─────────────────────────────
{
  const turnero = leer("app/admin/(panel)/turnero/page.tsx");
  assert.ok(turnero.includes("const POSNETS: readonly string[] = POSNETS_TURNERO;"), "el Turnero ofrece los posnets de Finanzas");
  for (const ruta of ["app/api/turnos-stand/route.ts", "app/api/turnos-stand/[id]/route.ts"]) {
    const s = leer(ruta);
    assert.ok(s.includes("registrarComisionesPagos(") && s.includes("limpiarPagosTurnero(") && s.includes("await contextoComisiones("), `${ruta}: comisión decidida en el servidor`);
    assert.ok(!/body\.pagos_detalle[^)]*\.comision|porcentaje_base:\s*body/.test(s), `${ruta}: nada de la comisión llega del navegador`);
  }
  assert.ok(leer("app/api/turnos-stand/[id]/route.ts").includes('select("modalidad, pagos_detalle")'), "la edición lee los pagos guardados para conservar su comisión");
  const finanzas = leer("lib/finanzas.ts");
  assert.ok(finanzas.includes('.or("estado.is.null,estado.neq.cancelado")'), "13. un turno cancelado no deja comisión");
  const sql = leer("db/getnet-comisiones.sql");
  assert.ok(sql.includes("array['mercado_pago'::text, 'payway'::text, 'getnet'::text]"), "el check amplía, no quita");
  for (const fila of ["('getnet', 'debito',  1.53, true, 21, 'inmediata', true)", "('getnet', 'credito', 7.28, true, 21, 'inmediata', true)", "('getnet', 'qr',      0.80, true, 21, 'inmediata', true)"]) {
    assert.ok(sql.includes(fila), `tasa inicial: ${fila}`);
  }
  const sinComentarios = sql.replace(/--.*$/gm, "");
  assert.ok(sinComentarios.includes("on conflict (procesador, metodo_pago) do nothing"));
  assert.ok(!/\bupdate\b|\bdelete\b|turnos_stand|truncate/i.test(sinComentarios), "sin backfill ni cambios a MP/Payway");
  const orden = leer("db/orden.txt");
  assert.ok(orden.indexOf("getnet-comisiones.sql") > orden.indexOf("ventas-alquileres-iva-usd.sql") && orden.indexOf("getnet-comisiones.sql") < orden.indexOf("fixtures-pruebas.sql"));
}

console.log("OK — Getnet: posnet del Turnero; débito 1,53 % y crédito 7,28 % + IVA 21 % sobre la comisión, por pago, en centavos exactos; mixtos y dos procesadores; efectivo/transferencia 0 %; comisión registrada al cobrar (no se recalcula), pagos viejos idénticos al cálculo anterior; edición sin duplicar; el navegador no decide la tasa.");
