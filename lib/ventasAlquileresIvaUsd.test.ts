import { strict as assert } from "node:assert";
import * as V from "@/lib/ventasAlquileres";
import * as C from "@/lib/ventasAlquileresCotizacion";
import { lineasDesdeCatalogo, mensajeError, type OpcionDto } from "@/lib/ventasAlquileresB1";

// Ventas y alquileres · IVA, dólares y cotización — pruebas puras (sin base ni red).
//   npx tsx lib/ventasAlquileresIvaUsd.test.ts
// El contrato con el SQL (las mismas cuentas en la base) está en lib/ventasAlquileresIvaUsd.integration.ts.

const P = (pesos: number) => Math.round(pesos * 100);
const ok = <T,>(r: V.Resultado<T>): T => {
  if (!r.ok) throw new Error(`se esperaba ok: ${r.error}`);
  return r.valor;
};
const err = <T,>(r: V.Resultado<T>): string => {
  assert.equal(r.ok, false, "se esperaba un error");
  return (r as { error: string }).error;
};

function main() {
  // ── 1) IVA de compra en pesos ─────────────────────────────────────────
  {
    assert.equal(V.conIvaCompra(P(1000), true), P(1210));
    assert.equal(V.conIvaCompra(P(1000), false), P(1000), "desmarcado: el costo es la base");
    assert.equal(V.conIvaCompra(P(850000), true), P(1028500));
    assert.equal(V.conIvaCompra(5, true), 6, "0,05 × 1,21 = 0,0605 → 0,06");
    assert.equal(V.conIvaCompra(4, true), 5, "0,04 × 1,21 = 0,0484 → 0,05");
    assert.equal(V.conIvaCompra(50, true), 61, "0,50 × 1,21 = 0,605 → 0,61 (mitad hacia arriba)");
    assert.equal(V.conIvaCompra(0, true), 0);
    // Marcar y desmarcar no toca la base: el costo siempre se recalcula desde ella.
    const base = P(123456.78);
    assert.equal(V.conIvaCompra(base, false), base);
    assert.equal(V.conIvaCompra(base, true), P(149382.70), "123.456,78 × 1,21 = 149.382,7038 → 149.382,70");
    assert.equal(V.conIvaCompra(V.IMPORTE_MAXIMO, false), V.IMPORTE_MAXIMO);
    assert.ok(V.conIvaCompra(V.IMPORTE_MAXIMO, true) > V.IMPORTE_MAXIMO, "con IVA puede pasar el máximo: la línea lo rechaza");
  }
  console.log("OK — (1) IVA de compra en pesos: base × 1,21 al centavo, desmarcar vuelve a la base.");

  // ── 2) Dólares a pesos ────────────────────────────────────────────────
  {
    const cot = P(1665);
    assert.equal(V.aPesos(P(1000), cot), P(1665000), "USD 1.000 sin IVA a $ 1.665");
    assert.equal(V.aPesos(V.conIvaCompra(P(1000), true), cot), P(2014650), "USD 1.000 + IVA = USD 1.210 → $ 2.014.650");
    assert.equal(V.aPesos(1, P(1665.5)), 1666, "USD 0,01 a $ 1.665,50 = $ 16,655 → $ 16,66");
    assert.equal(V.aPesos(1, P(1665.49)), 1665);
    assert.equal(V.aPesos(0, cot), 0);
    assert.throws(() => V.aPesos(P(1), 0));
    // Cada unidad al centavo y después la cantidad (como la base): 3 × USD 333,33 + IVA.
    const l = ok(V.lineasEnPesos([{ cantidad: 3, moneda: "USD", importeBase: P(333.33), ivaCompra: true }], cot));
    assert.equal(l.lineas[0].costoMoneda, P(403.33), "333,33 × 1,21 = 403,3293 → 403,33");
    assert.equal(l.lineas[0].costoUnitario, P(671544.45), "403,33 × 1.665 = 671.544,45");
    assert.equal(l.lineas[0].basePesos, P(554994.45), "333,33 × 1.665 = 554.994,45");
    assert.equal(l.ivaCompra, 3 * (P(671544.45) - P(554994.45)), "IVA de compra en pesos de las 3 unidades");
    assert.equal(l.costoDolares, 3 * P(403.33));
    assert.equal(V.formatoDolares(P(1210)), "US$ 1.210");
    assert.equal(V.formatoDolares(P(1210.5)), "US$ 1.210,50");
    assert.equal(V.leerImporte("US$ 1.210,50"), P(1210.5));
    assert.equal(V.leerImporte("u$s 99"), P(99));
  }
  console.log("OK — (2) dólares a pesos con la cotización, cada unidad al centavo; cantidades e IVA en dólares.");

  // ── 3) Líneas mezcladas, cotización requerida y errores en el orden de la base ──
  {
    const lineas: V.LineaPresupuesto[] = [
      { cantidad: 2, moneda: "ARS", importeBase: P(400000), ivaCompra: false },
      { cantidad: 1, moneda: "ARS", importeBase: P(100000), ivaCompra: true },
      { cantidad: 1, moneda: "USD", importeBase: P(500), ivaCompra: false },
    ];
    assert.equal(err(V.lineasEnPesos(lineas, null)), "cotizacion_requerida", "con dólares y sin cotización no se calcula");
    const soloPesos = ok(V.lineasEnPesos(lineas.slice(0, 2), null));
    assert.deepEqual(soloPesos.lineas.map((x) => x.costoUnitario), [P(400000), P(121000)], "solo pesos: funciona sin cotización");
    assert.equal(soloPesos.ivaCompra, P(21000));
    assert.equal(soloPesos.hayDolares, false);
    const todo = ok(V.lineasEnPesos(lineas, P(1500)));
    assert.deepEqual(todo.lineas.map((x) => x.costoUnitario), [P(400000), P(121000), P(750000)]);
    assert.equal(todo.ivaCompra, P(21000));
    // Errores: la línea primero (cantidad, moneda, base, IVA), después la cotización, después el rango en pesos.
    assert.equal(err(V.lineasEnPesos([{ cantidad: 0, moneda: "USD", importeBase: 1, ivaCompra: false }], null)), "datos_invalidos:items[1].cantidad");
    assert.equal(err(V.lineasEnPesos([{ cantidad: 1, moneda: "EUR" as V.Moneda, importeBase: 1, ivaCompra: false }], null)), "datos_invalidos:items[1].moneda");
    assert.equal(err(V.lineasEnPesos([{ cantidad: 1, moneda: "USD", importeBase: -1, ivaCompra: false }], null)), "datos_invalidos:items[1].importe_base");
    assert.equal(err(V.lineasEnPesos([{ cantidad: 1, moneda: "ARS", importeBase: 1, ivaCompra: "si" as unknown as boolean }], null)), "datos_invalidos:items[1].iva_compra");
    assert.equal(err(V.lineasEnPesos([{ cantidad: 1, moneda: "ARS", importeBase: V.IMPORTE_MAXIMO, ivaCompra: true }], null)), "datos_invalidos:items[1].importe_base",
      "el costo con IVA no puede pasar el máximo");
    assert.equal(err(V.lineasEnPesos([{ cantidad: 1, moneda: "USD", importeBase: P(10_000_000), ivaCompra: false }], P(1665))), "datos_invalidos:items[1].importe_base",
      "ni el costo en pesos de una línea en dólares");
  }
  console.log("OK — (3) líneas en pesos y en dólares, cotización requerida solo con dólares y errores en el orden de la base.");

  // ── 4) IVA de venta: el ejemplo obligatorio y distintos márgenes ──────
  const servicios0 = { traslado: { costo: 0, cobro: null }, instalacion: { costo: 0, cobro: null } };
  {
    const conIva = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(850000) }], ...servicios0, margenBp: 1500, precioFinal: null, ivaVenta: true }));
    assert.deepEqual([conIva.costoTotal, conIva.precioTotal, conIva.ivaVenta, conIva.totalCliente, conIva.ganancia, conIva.margenDecimas],
      [P(850000), P(1000000), P(210000), P(1210000), P(150000), 150], "costos 850.000 · 15 % → sin IVA 1.000.000, IVA 210.000, total 1.210.000, ganancia 150.000");
    const sinIva = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(850000) }], ...servicios0, margenBp: 1500, precioFinal: null }));
    assert.deepEqual([sinIva.precioTotal, sinIva.ivaVenta, sinIva.totalCliente, sinIva.ganancia], [P(1000000), 0, P(1000000), P(150000)], "sin IVA: total = precio sin IVA");
    // El IVA no cambia la ganancia ni el margen, con cualquier margen.
    for (const bp of [0, 1, 1500, 3333, 5000, 9000]) {
      const a = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 7, costoUnitario: P(123456.78) }], ...servicios0, margenBp: bp, precioFinal: null, ivaVenta: true }));
      const b = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 7, costoUnitario: P(123456.78) }], ...servicios0, margenBp: bp, precioFinal: null, ivaVenta: false }));
      assert.deepEqual([a.precioObjetivo, a.ganancia, a.margenDecimas], [b.precioObjetivo, b.ganancia, b.margenDecimas], `margen ${bp}: el IVA no suma ganancia`);
      assert.equal(a.ivaVenta, V.ivaDeVenta(a.precioTotal));
      assert.equal(a.totalCliente, a.precioTotal + a.ivaVenta);
    }
    // Negociación: el precio final es SIN IVA; el IVA se calcula sobre él.
    const negociado = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(850000) }], ...servicios0, margenBp: 1500, precioFinal: P(1100000), ivaVenta: true }));
    assert.deepEqual([negociado.precioTotal, negociado.ivaVenta, negociado.totalCliente, negociado.ganancia, negociado.precioObjetivo],
      [P(1100000), P(231000), P(1331000), P(250000), P(1000000)]);
    // Traslado e instalación fijos: dentro del precio sin IVA; el IVA va una sola vez sobre el conjunto.
    const fijos = ok(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(2450000) }], traslado: { costo: P(60000), cobro: P(80000) },
      instalacion: { costo: P(40000), cobro: P(70000) }, margenBp: 1500, precioFinal: null, ivaVenta: true }));
    assert.deepEqual([fijos.precioTotal, fijos.precioEquipos, fijos.cobroServiciosFijos, fijos.ivaVenta, fijos.totalCliente],
      [P(3000000), P(2850000), P(150000), P(630000), P(3630000)]);
    // Redondeo del IVA de venta al centavo.
    assert.equal(V.ivaDeVenta(1), 0, "0,01 × 21 % = 0,0021 → 0");
    assert.equal(V.ivaDeVenta(50), 11, "0,50 × 21 % = 0,105 → 0,11");
    assert.equal(V.ivaDeVenta(P(1452432)), P(305010.72));
    // Errores: el mismo código que la base.
    assert.equal(err(V.calcularPresupuesto({ lineas: [], ...servicios0, margenBp: 0, precioFinal: null, ivaVenta: "sí" as unknown as boolean })), "datos_invalidos:iva_venta");
    assert.equal(err(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(9_000_000_000) }], ...servicios0, margenBp: 0, precioFinal: null, ivaVenta: true })),
      "fuera_de_rango:total_cliente", "el total con IVA (9.000 millones + 21 %) no puede pasar el máximo");
    assert.equal(ok(V.calcularPresupuesto({ lineas: [{ cantidad: 1, costoUnitario: P(9_000_000_000) }], ...servicios0, margenBp: 0, precioFinal: null })).totalCliente,
      P(9_000_000_000), "sin IVA, el mismo presupuesto entra");
    assert.deepEqual(V.datosCalculoParaRpc({ lineas: [], ...servicios0, margenBp: 1500, precioFinal: null, ivaVenta: true }).iva_venta, true);
    assert.equal("iva_venta" in V.datosCalculoParaRpc({ lineas: [], ...servicios0, margenBp: 1500, precioFinal: null }), false, "sin el dato, la forma anterior");
  }
  console.log("OK — (4) IVA de venta: 850.000 al 15 % → 1.000.000 + 210.000 = 1.210.000 y ganancia 150.000; márgenes, negociación, fijos y redondeo.");

  // ── 5) Cobros: total con IVA, anticipo, desglose acumulado y cierre exacto ──
  {
    const venta = (movs: V.MovimientoCifra[], estado: V.EstadoOperacion = "en_curso") =>
      V.cifrasOperacion({ importeAcordado: P(1000000), ivaVenta: true, costoEstimado: P(850000), precioObjetivo: P(1000000), estado, movimientos: movs });
    const anticipo = venta([{ tipo: "ingreso", importe: P(605000), anulado: false }]);
    assert.deepEqual([anticipo.acordado, anticipo.ivaVenta, anticipo.totalCliente, anticipo.cobrado, anticipo.pendiente],
      [P(1000000), P(210000), P(1210000), P(605000), P(605000)], "anticipo de 605.000: pendiente 605.000");
    assert.deepEqual([anticipo.cobradoIva, anticipo.cobradoSinIva], [P(105000), P(500000)], "el anticipo lleva 105.000 de IVA y 500.000 de venta");
    assert.deepEqual([anticipo.esperado!.ganancia, anticipo.esperado!.margenDecimas], [P(150000), 150], "la ganancia esperada usa la venta sin IVA");
    const completo = venta([{ tipo: "ingreso", importe: P(605000), anulado: false }, { tipo: "ingreso", importe: P(605000), anulado: false },
      { tipo: "costo", importe: P(860000), anulado: false }], "finalizada");
    assert.deepEqual([completo.pendiente, completo.cobradoIva, completo.cobradoSinIva, completo.resultado, completo.conSaldoPendiente],
      [0, P(210000), P(1000000), P(140000), false], "todo cobrado: el IVA cierra exacto; el resultado es venta sin IVA − costos");
    // Al azar: cualquier secuencia de cobros parciales (con anulaciones) cierra exacto al completar.
    let semilla = 20261201;
    const azar = (n: number) => {
      semilla = (semilla * 1103515245 + 12345) % 2147483648;
      return semilla % n;
    };
    for (let k = 0; k < 400; k++) {
      const acordado = 1 + azar(5_000_000_000);
      const iva = V.ivaDeVenta(acordado);
      const total = acordado + iva;
      const cobros: Array<{ importe: number }> = [];
      let resto = total;
      while (resto > 0) {
        const parte = Math.min(resto, 1 + azar(Math.max(1, Math.floor(total / 3))));
        cobros.push({ importe: parte });
        resto -= parte;
      }
      const desglose = V.desgloseCobros(cobros, total, iva);
      assert.equal(desglose.reduce((s, c) => s + c.iva, 0), iva, `caso ${k}: la suma del IVA de los cobros es exactamente el IVA`);
      assert.equal(desglose.reduce((s, c) => s + c.base, 0), acordado, `caso ${k}: la suma de las bases es la venta sin IVA`);
      assert.ok(desglose.every((c) => c.iva >= 0 && c.base >= 0 && c.iva + c.base === c.importe), `caso ${k}: cada cobro se parte sin negativos`);
      // Anular uno (deja de contar) mantiene la coherencia: lo acumulado sin él.
      const quitado = cobros.filter((_, i) => i !== azar(cobros.length));
      const cobradoQ = quitado.reduce((s, c) => s + c.importe, 0);
      assert.equal(V.desgloseCobros(quitado, total, iva).reduce((s, c) => s + c.iva, 0), V.cobroIva(cobradoQ, total, iva));
    }
    // Sin IVA (alquiler o venta sin IVA): nada de IVA en los cobros, igual que antes.
    const alquiler = V.cifrasOperacion({ importeAcordado: P(900000), costoEstimado: null, precioObjetivo: null, estado: "en_curso",
      movimientos: [{ tipo: "ingreso", importe: P(300000), anulado: false }] });
    assert.deepEqual([alquiler.ivaVenta, alquiler.totalCliente, alquiler.cobradoIva, alquiler.cobradoSinIva, alquiler.pendiente],
      [0, P(900000), 0, P(300000), P(600000)]);
    // Ajustar el importe acordado con el MISMO IVA: los cobros no cambian; IVA, total y pendiente
    // siguen la regla. El reparto de los cobros se CALCULA con el total actual (no se guarda): cada
    // cobro lleva 21/121 de IVA, así que en pesos enteros da lo mismo y, con centavos, el redondeo
    // del IVA lo mueve a lo sumo un centavo en lo acumulado.
    const cobros = [{ importe: P(300000.34) }, { importe: P(200000) }, { importe: P(104999.66) }];
    const movs = cobros.map((c) => ({ tipo: "ingreso" as const, importe: c.importe, anulado: false }));
    const cobrado = P(605000);
    const acumulados = (r: ReadonlyArray<{ iva: number }>) => r.reduce<number[]>((a, x) => [...a, (a.at(-1) ?? 0) + x.iva], []);
    const reparto = (acordado: number) => V.desgloseCobros(cobros, acordado + V.ivaDeVenta(acordado), V.ivaDeVenta(acordado));
    const ref = reparto(P(1000000));
    assert.deepEqual(ref.map((x) => x.iva), [P(52066.17), P(34710.75), P(18223.08)]);
    for (const acordado of [P(1000000), P(1100000), P(1050000), P(1149689.61), P(500000.01), P(999999.99)]) {
      const c = V.cifrasOperacion({ importeAcordado: acordado, ivaVenta: true, costoEstimado: null, precioObjetivo: null, estado: "en_curso", movimientos: movs });
      const iva = V.ivaDeVenta(acordado);
      assert.deepEqual([c.cobrado, c.ivaVenta, c.totalCliente, c.pendiente], [cobrado, iva, acordado + iva, acordado + iva - cobrado], `acordado ${acordado}`);
      assert.equal(c.cobradoIva + c.cobradoSinIva, cobrado, "lo cobrado se parte sin perder centavos");
      const r = reparto(acordado);
      assert.equal(r.reduce((s, x) => s + x.iva, 0), c.cobradoIva, "la suma del reparto es el IVA cobrado");
      assert.ok(r.every((x, i) => x.importe === cobros[i].importe && x.base + x.iva === x.importe), "cada cobro conserva su importe");
      if (acordado % 100 === 0) assert.deepEqual(r.map((x) => x.iva), ref.map((x) => x.iva), `${acordado}: en pesos enteros, el mismo reparto`);
    }
    assert.deepEqual(reparto(P(1149689.61)).map((x) => x.iva), [P(52066.18), P(34710.74), P(18223.08)], "con centavos se recalcula: un centavo pasa de un cobro a otro");
    // Al azar: el IVA acumulado nunca se aparta más de un centavo de 21/121 de lo cobrado.
    let s2 = 4242;
    for (let k = 0; k < 3000; k++) {
      s2 = (s2 * 1103515245 + 12345) % 2147483648;
      const acordado = P(500000) + 1 + (s2 % 900_000_000);
      const a = acumulados(reparto(acordado));
      const b = acumulados(ref);
      assert.ok(a.every((x, i) => Math.abs(x - b[i]) <= 1), `acordado ${acordado}: a lo sumo un centavo`);
    }
    assert.match(mensajeError("iva_con_cobros"), /ya tiene cobros.*no se puede agregar ni quitar/);
  }
  console.log("OK — (5) cobros contra el total con IVA: anticipo 605.000 → pendiente 605.000 (IVA 105.000); 400 secuencias al azar cierran exacto; ajustar el acordado con el mismo IVA no toca los cobros y su reparto calculado se mueve a lo sumo un centavo.");

  // ── 6) Resúmenes con y sin IVA ───────────────────────────────────────
  {
    const periodo = { desde: "2026-01-01", hasta: "2026-12-31" };
    const ops: V.OperacionDeResumen[] = [
      { fecha: "2026-05-01", anulada: false, cifras: V.cifrasOperacion({ importeAcordado: P(1000000), ivaVenta: true, costoEstimado: P(850000), precioObjetivo: P(1000000), estado: "finalizada",
        movimientos: [{ tipo: "ingreso", importe: P(605000), anulado: false }, { tipo: "costo", importe: P(800000), anulado: false }] }) },
      { fecha: "2026-06-01", anulada: false, cifras: V.cifrasOperacion({ importeAcordado: P(500000), costoEstimado: P(400000), precioObjetivo: P(470589), estado: "en_curso",
        movimientos: [{ tipo: "ingreso", importe: P(100000), anulado: false }] }) },
      { fecha: "2026-06-02", anulada: true, cifras: V.cifrasOperacion({ importeAcordado: P(999), ivaVenta: true, costoEstimado: 0, precioObjetivo: P(999), estado: "en_curso", movimientos: [] }) },
    ];
    const r = V.resumir(ops, periodo);
    assert.deepEqual([r.cantidad, r.acordado, r.ivaVenta, r.totalCliente, r.conIva], [2, P(1500000), P(210000), P(1710000), 1], "la anulada no suma");
    assert.deepEqual([r.cobrado, r.cobradoIva, r.cobradoSinIva, r.pendiente], [P(705000), P(105000), P(600000), P(1005000)], "pendiente contra el total con IVA");
    assert.deepEqual([r.resultadoFinal, r.resultadoProvisional], [P(200000), P(500000)], "resultados con la venta sin IVA");
  }
  console.log("OK — (6) resúmenes: venta sin IVA, IVA, total al cliente, cobrado con y sin IVA y pendiente, sin sumar las anuladas.");

  // ── 7) Lectura de DolarHoy ────────────────────────────────────────────
  {
    const pagina = (o: { titulo?: string; h1?: string; nombre?: string; valores?: string; actualizado?: string } = {}) =>
      `<!doctype html><html><head><title>${o.titulo ?? "D&oacute;lar Blue, Cotizaci&oacute;n del d&oacute;lar Blue | Dolarhoy.com"}</title></head><body>` +
      `<div class="cotizacion_moneda"><div class="bloque_titulo"><div class="titulo_divider"><h1>${o.h1 ?? "Dólar Blue, Cotización del dólar Blue."}</h1></div></div>` +
      `<div class="tile is-ancestor is-vertical"><div class="tile cotizacion_value"><div class="tile is-parent is-4"><div class="tile is-child title">${o.nombre ?? "Dólar Libre"}</div></div>` +
      `<div class="tile is-parent is-8">${o.valores ?? '<div class="tile is-child"><div class="topic">Compra</div><div class="value">$1.645,00</div></div><div class="tile is-child"><div class="topic">Venta</div><div class="value">$1.665,00</div></div>'}</div></div>` +
      `<div class="tile update"><div class="tile is-parent"><div class="tile is-child"><span>${o.actualizado ?? "Actualizado por última vez: 01/12/26 02:47 PM"}</span></div></div></div></div></div></body></html>`;
    const bien = C.leerDolarHoy(pagina());
    assert.ok(bien.ok, JSON.stringify(bien));
    assert.deepEqual(bien.ok && bien.valor, { venta: P(1665), compra: P(1645), publicadaTexto: "01/12/26 02:47 PM", publicadaEn: "2026-12-01T14:47:00-03:00" },
      "se toma la VENTA, no la compra, y la fecha publicada");
    const am = C.leerDolarHoy(pagina({ actualizado: "Actualizado por última vez: 05/01/27 12:05 AM" }));
    assert.equal(am.ok && am.valor.publicadaEn, "2027-01-05T00:05:00-03:00", "12 AM es la medianoche");
    const sinFecha = C.leerDolarHoy(pagina({ actualizado: "" }));
    assert.deepEqual(sinFecha.ok && [sinFecha.valor.publicadaTexto, sinFecha.valor.publicadaEn], [null, null], "sin fecha publicada: igual sirve, la fecha es la de consulta");
    const falla = (html: string) => {
      const r = C.leerDolarHoy(html);
      assert.equal(r.ok, false, `debía fallar: ${html.slice(0, 80)}`);
      return (r as { error: string }).error;
    };
    assert.match(falla(pagina({ titulo: "Dólar Oficial | Dolarhoy.com" })), /no es la del dólar blue/, "otra página (otro dólar)");
    assert.match(falla(pagina({ h1: "Dólar Oficial" })), /no es la del dólar blue/, "otro bloque");
    assert.match(falla(pagina({ nombre: "Dólar MEP" })), /no es la del dólar blue/, "otro dólar en el bloque");
    assert.match(falla(pagina({ valores: '<div class="tile is-child"><div class="topic">Compra</div><div class="value">$1.645,00</div></div>' })), /único valor de compra y de venta/, "sin venta");
    assert.match(falla(pagina({ valores: '<div class="topic">Venta</div><div class="value">$1.665,00</div><div class="topic">Venta</div><div class="value">$1.700,00</div>' })),
      /único valor/, "dos ventas: ambiguo");
    assert.match(falla(pagina({ valores: '<div class="topic">Compra</div><div class="value">$1.700,00</div><div class="topic">Venta</div><div class="value">$1.665,00</div>' })),
      /compra que muestra DolarHoy supera/, "compra > venta: lectura no confiable");
    for (const v of ["$0,00", "$1,00", "$99,99", "$100.000,01"]) {
      assert.match(falla(pagina({ valores: `<div class="topic">Compra</div><div class="value">$0,50</div><div class="topic">Venta</div><div class="value">${v}</div>` })), /fuera de rango/, `venta ${v}`);
    }
    assert.match(falla(pagina({ valores: '<div class="topic">Compra</div><div class="value">$1.645,00</div><div class="topic">Venta</div><div class="value">consultar</div>' })), /no se entiende/);
    assert.match(falla("<html><head><title>Mantenimiento</title></head><body>Volvemos pronto … … … … … … … … … … … … … … … … … … … … … … …</body></html>"), /no es la del dólar blue/);
    assert.match(falla(""), /no es la del dólar blue/);
    // Vigencia: 15 minutos.
    const ahora = new Date("2026-12-01T15:00:00-03:00");
    assert.equal(C.estadoDe({ consultadaEn: "2026-12-01T14:45:00-03:00" }, ahora), "vigente");
    assert.equal(C.estadoDe({ consultadaEn: "2026-12-01T14:44:59-03:00" }, ahora), "anterior");
    assert.equal(C.estadoDe(null, ahora), "sin_cotizacion");
  }
  console.log("OK — (7) DolarHoy: blue VENTA y fecha publicada; otro dólar, compra, ambiguos, fuera de rango, ilegibles y caídas se rechazan; vigencia de 15 minutos.");

  // ── 8) Selección múltiple del catálogo ───────────────────────────────
  {
    const opcion = (id: string, categoriaId: string, nombre: string, moneda: V.Moneda, base: number, iva: boolean): OpcionDto => ({
      id, categoriaId, nombre, moneda, importeBase: P(base), ivaCompra: iva, costo: V.conIvaCompra(P(base), iva), orden: 0, activa: true,
      costoActualizadoEn: "2026-12-01T12:00:00Z", version: 1,
    });
    const opciones = [opcion("a", "c1", "Cockpit", "ARS", 400000, false), opcion("b", "c2", "PC", "USD", 1000, true), opcion("c", "c1", "Butaca", "ARS", 120000, true)];
    const categorias = [{ id: "c1", nombre: "Estructura", orden: 0, activa: true, version: 1 }, { id: "c2", nombre: "PC", orden: 1, activa: true, version: 1 }];
    // Elegidas en cualquier orden y de distintas categorías; el doble toque no duplica.
    const lineas = lineasDesdeCatalogo({ categorias, opciones }, ["b", "a", "b", "c", "zz"]);
    assert.deepEqual(lineas.map((l) => [l.opcionId, l.categoria, l.descripcion, l.cantidad, l.moneda, l.importeBase, l.ivaCompra]),
      [["a", "Estructura", "Cockpit", 1, "ARS", P(400000), false], ["c", "Estructura", "Butaca", 1, "ARS", P(120000), true], ["b", "PC", "PC", 1, "USD", P(1000), true]],
      "en el orden del catálogo, cantidad 1, copiando moneda, base e IVA; una sola vez cada una; lo que no existe se ignora");
  }
  console.log("OK — (8) selección múltiple: varias categorías, orden del catálogo, cantidad 1, sin duplicar.");

  console.log("OK — IVA, dólares y cotización: cálculo puro coherente.");
}

try {
  main();
} catch (e) {
  console.error(e);
  process.exit(1);
}
