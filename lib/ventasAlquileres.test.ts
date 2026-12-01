import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import * as V from "@/lib/ventasAlquileres";

// Ejecutar: npx tsx lib/ventasAlquileres.test.ts
// Ventas y alquileres · B0, puro (sin base):
//   1) importes, porcentajes y cantidades: lo que escribe una persona y lo que viaja a la RPC;
//   2) precio objetivo: los ejemplos aprobados y, sobre 20.000 casos al azar y los bordes,
//      que es el MENOR precio en pesos enteros que alcanza el margen (prueba exacta en BigInt);
//   3) presupuesto: la tabla A de la propuesta, servicios fijos dentro del total, avisos y
//      errores con los códigos de la base;
//   4) rango completo: los máximos de cada campo no desbordan Number.MAX_SAFE_INTEGER;
//   5) operaciones: venta y alquiler de la propuesta, finalizar con saldo pendiente, cobros
//      posteriores, anulados, diferencias contra lo esperado y contra el precio objetivo;
//   6) resúmenes C y D, período, anuladas, margen ponderado y los presets;
//   7) formatos;
//   8) aislamiento estático: el cálculo no importa nada y el SQL solo nombra objetos va_*.

const P = (pesos: number) => Math.round(pesos * 100); // pesos → centavos (solo para escribir los casos)
const ok = <T>(r: V.Resultado<T>): T => {
  if (!r.ok) throw new Error(`se esperaba ok y dio ${r.error}`);
  return r.valor;
};
const servicio = (costo = 0, cobro: number | null = null): V.Servicio => ({ costo: P(costo), cobro: cobro === null ? null : P(cobro) });
const entrada = (lineas: Array<[number, number]>, o: Partial<V.EntradaPresupuesto> = {}): V.EntradaPresupuesto => ({
  lineas: lineas.map(([cantidad, costo]) => ({ cantidad, costoUnitario: P(costo) })),
  traslado: servicio(),
  instalacion: servicio(),
  margenBp: 1500,
  precioFinal: null,
  ...o,
});
// Los componentes del ejemplo de la propuesta: $ 2.450.000.
const COMPONENTES: Array<[number, number]> = [[1, 400_000], [1, 180_000], [1, 950_000], [1, 300_000], [1, 570_000], [1, 50_000]];

// Generador determinista (las corridas se pueden repetir).
function azar(semilla: number) {
  let s = semilla >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function main() {
  // ── 1) Lectura y escritura ────────────────────────────────────────────
  {
    const casos: Array<[string, number | null]> = [
      ["150000", 15_000_000], ["150.000", 15_000_000], ["150.000,50", 15_000_050], ["150000,5", 15_000_050], ["150000.50", 15_000_050],
      ["1.50", 150], ["1.500", 150_000], ["$ 360.000", 36_000_000], ["  40000 ", 4_000_000], ["0,01", 1], ["9999999999,99", 999_999_999_999],
      ["9.999.999.999,99", 999_999_999_999], ["$ 1.000", 100_000],
      ["150,000.5", null], ["1.5.0", null], ["150.0000", null], ["12,345", null], ["abc", null], ["", null], ["-100", null], ["12345678901", null], ["1e5", null],
    ];
    for (const [t, c] of casos) assert.equal(V.leerImporte(t), c, `leerImporte(${JSON.stringify(t)})`);
    assert.equal(V.aCentavos(150000), 15_000_000);
    assert.equal(V.aCentavos("150000.10"), 15_000_010);
    assert.equal(V.aCentavos("150000.1"), 15_000_010);
    assert.equal(V.aCentavos("-35000.00"), -3_500_000);
    assert.equal(V.aCentavos(9999999999.99), 999_999_999_999, "el máximo llega exacto desde la base");
    assert.equal(V.aCentavos(0.1 + 0.2), 30, "sin arrastre de coma flotante");
    assert.equal(V.aCentavos(null), null);
    assert.equal(V.textoImporte(15_000_050), "150000.50");
    assert.equal(V.textoImporte(999_999_999_999), "9999999999.99");
    assert.equal(V.textoImporte(1), "0.01");
    assert.throws(() => V.textoImporte(-1), RangeError);
    assert.throws(() => V.textoImporte(1.5), RangeError);

    const porcentajes: Array<[string, number | null]> = [
      ["15", 1500], ["15 %", 1500], ["15,5", 1550], ["15.25", 1525], ["0", 0], ["90", 9000], ["33,33", 3333], ["7,5%", 750],
      ["90,01", null], ["100", null], ["-1", null], ["15,555", null], ["1.000", null], ["", null], ["abc", null],
    ];
    for (const [t, bp] of porcentajes) assert.equal(V.leerPorcentaje(t), bp, `leerPorcentaje(${JSON.stringify(t)})`);
    assert.equal(V.textoMargen(1500), "15.00");
    assert.equal(V.textoMargen(3333), "33.33");
    assert.throws(() => V.textoMargen(9001), RangeError);
    assert.equal(V.leerCantidad("3"), 3);
    assert.equal(V.leerCantidad("999"), 999);
    for (const t of ["0", "1000", "1,5", "-2", ""]) assert.equal(V.leerCantidad(t), null, `leerCantidad(${t})`);
  }
  console.log("OK — (1) importes, porcentajes y cantidades.");

  // ── 2) Precio objetivo ────────────────────────────────────────────────
  {
    assert.equal(V.precioObjetivo(P(850_000), 1500), BigInt(P(1_000_000)), "850.000 al 15 % → 1.000.000");
    assert.equal(V.precioObjetivo(P(2_550_000), 1500), BigInt(P(3_000_000)));
    assert.equal(V.precioObjetivo(P(1_700_000), 1500), BigInt(P(2_000_000)));
    assert.equal(V.precioObjetivo(P(1_234_567), 1500), BigInt(P(1_452_432)), "1.452.431,76 → hacia arriba al peso");
    assert.equal(V.precioObjetivo(P(850_000), 0), BigInt(P(850_000)), "0 %: precio = costo");
    assert.equal(V.precioObjetivo(P(850_000), 9000), BigInt(P(8_500_000)), "90 %: precio = 10 × costo");
    assert.equal(V.precioObjetivo(0, 9000), 0n);
    assert.equal(V.precioObjetivo(3, 3333), 100n, "0,03 al 33,33 % → 1 peso");
    assert.throws(() => V.precioObjetivo(P(100), 10_000), RangeError, "100 % se rechaza (dividiría por cero)");
    assert.throws(() => V.precioObjetivo(P(100), -1), RangeError);

    // Propiedad: S es múltiplo de 100 centavos, alcanza el margen, y un peso menos ya no.
    const alcanza = (S: bigint, C: bigint, bp: bigint) => S > 0n && (S - C) * 10_000n >= bp * S;
    const revisar = (costo: number, bp: number) => {
      const S = V.precioObjetivo(costo, bp);
      const C = BigInt(costo);
      const b = BigInt(bp);
      assert.equal(S % 100n, 0n, "pesos enteros");
      if (C === 0n) return assert.equal(S, 0n);
      assert.ok(alcanza(S, C, b), `margen alcanzado (${costo}, ${bp})`);
      assert.ok(!alcanza(S - 100n, C, b), `es el menor precio en pesos (${costo}, ${bp})`);
    };
    const r = azar(20261129);
    for (let i = 0; i < 20_000; i++) {
      const escala = [100, 10_000, 1_000_000, 100_000_000, V.IMPORTE_MAXIMO][i % 5];
      revisar(Math.floor(r() * escala), Math.floor(r() * (V.MARGEN_MAXIMO_BP + 1)));
    }
    for (const costo of [1, 99, 100, 101, P(850_000), V.IMPORTE_MAXIMO - 1, V.IMPORTE_MAXIMO]) {
      for (const bp of [0, 1, 1499, 1500, 1501, 3333, 8999, 9000]) revisar(costo, bp);
    }
  }
  console.log("OK — (2) precio objetivo: ejemplos y 20.000 casos al azar con la prueba exacta del mínimo.");

  // ── 3) Presupuesto ────────────────────────────────────────────────────
  {
    const base = ok(V.calcularPresupuesto(entrada([[1, 850_000]])));
    assert.deepEqual([base.costoTotal, base.precioObjetivo, base.precioTotal, base.ganancia, base.margenDecimas], [P(850_000), P(1_000_000), P(1_000_000), P(150_000), 150]);

    const incluidos = ok(V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000), instalacion: servicio(40_000) })));
    assert.equal(incluidos.costoLineas, P(2_450_000));
    assert.equal(incluidos.costoServicios, P(100_000));
    assert.equal(incluidos.costoTotal, P(2_550_000));
    assert.equal(incluidos.precioTotal, P(3_000_000));
    assert.equal(incluidos.precioEquipos, P(3_000_000), "incluidos: todo el total es 'equipos'");
    assert.equal(incluidos.ganancia, P(450_000));
    assert.equal(incluidos.margenDecimas, 150);
    assert.deepEqual(incluidos.avisos, []);

    // Servicios con importe fijo: forman parte del total, NO se suman encima.
    const fijos = ok(V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000, 80_000), instalacion: servicio(40_000, 70_000) })));
    assert.equal(fijos.precioTotal, P(3_000_000), "el total sigue siendo el del margen sobre el total");
    assert.equal(fijos.cobroServiciosFijos, P(150_000));
    assert.equal(fijos.precioEquipos, P(2_850_000));
    assert.equal(fijos.precioEquipos + fijos.cobroServiciosFijos, fijos.precioTotal, "equipos + servicios = total (sin cobro doble)");
    assert.equal(fijos.margenDecimas, 150);
    // La trampa del cobro doble daría 3.150.000 y 19,0 %: no es lo que calcula el módulo.
    assert.equal(V.margenDecimas(P(3_150_000) - P(2_550_000), P(3_150_000)), 190);
    assert.notEqual(fijos.precioTotal, P(3_150_000));

    const negociado = ok(V.calcularPresupuesto(entrada(COMPONENTES, {
      traslado: servicio(60_000, 80_000), instalacion: servicio(40_000, 70_000), precioFinal: P(2_900_000),
    })));
    assert.equal(negociado.precioObjetivo, P(3_000_000), "el precio objetivo no cambia con el precio final");
    assert.equal(negociado.precioTotal, P(2_900_000));
    assert.equal(negociado.conPrecioFinal, true);
    assert.equal(negociado.precioEquipos, P(2_750_000), "los fijos quedan, se ajustan los equipos");
    assert.equal(negociado.ganancia, P(350_000));
    assert.equal(negociado.margenDecimas, 121, "12,069 % → 12,1 %");
    assert.deepEqual(negociado.avisos, ["bajo_objetivo"]);

    const bajoCosto = ok(V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000, 500_000), instalacion: servicio(40_000, 400_000) })));
    assert.equal(bajoCosto.precioEquipos, P(2_100_000));
    assert.equal(bajoCosto.margenDecimas, 150);
    assert.deepEqual(bajoCosto.avisos, ["equipos_bajo_costo"]);

    const negativo = V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000, 3_100_000), instalacion: servicio(40_000, 0) }));
    assert.deepEqual(negativo, { ok: false, error: "servicios_superan_total" });
    // Justo en el total: equipos 0, se acepta (con aviso).
    const justo = ok(V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000, 3_000_000), instalacion: servicio(40_000, 0) })));
    assert.equal(justo.precioEquipos, 0);
    assert.ok(justo.avisos.includes("equipos_bajo_costo"));

    const perdida = ok(V.calcularPresupuesto(entrada(COMPONENTES, { traslado: servicio(60_000), instalacion: servicio(40_000), precioFinal: P(2_500_000) })));
    assert.equal(perdida.ganancia, -P(50_000));
    assert.equal(perdida.margenDecimas, -20);
    assert.deepEqual(perdida.avisos, ["bajo_objetivo", "perdida"]);

    const vacio = ok(V.calcularPresupuesto(entrada([])));
    assert.deepEqual([vacio.costoTotal, vacio.precioTotal, vacio.margenDecimas], [0, 0, null]);
    assert.deepEqual(vacio.avisos, ["sin_costos"]);

    const redondeo = ok(V.calcularPresupuesto(entrada([[1, 1_234_567]])));
    assert.equal(redondeo.precioObjetivo, P(1_452_432));
    assert.equal(redondeo.ganancia, P(217_865));
    assert.equal(redondeo.margenDecimas, 150);

    // Cantidades: 3 simuladores iguales.
    const tres = ok(V.calcularPresupuesto(entrada([[3, 850_000]])));
    assert.equal(tres.costoLineas, P(2_550_000));

    // Errores: mismos códigos y mismo orden que la base.
    const err = (e: V.EntradaPresupuesto) => {
      const r = V.calcularPresupuesto(e);
      assert.equal(r.ok, false);
      return r.ok ? "" : r.error;
    };
    assert.equal(err(entrada([[0, 100]])), "datos_invalidos:items[1].cantidad");
    assert.equal(err(entrada([[1, 100], [1000, 100]])), "datos_invalidos:items[2].cantidad");
    assert.equal(err(entrada([[1, 100], [1.5, 100]])), "datos_invalidos:items[2].cantidad");
    assert.equal(err({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: -1 }] }), "datos_invalidos:items[1].costo_unitario");
    assert.equal(err({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: 0.5 }] }), "datos_invalidos:items[1].costo_unitario");
    assert.equal(err({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: V.IMPORTE_MAXIMO + 1 }] }), "datos_invalidos:items[1].costo_unitario");
    assert.equal(err(entrada(Array.from({ length: 201 }, () => [1, 1] as [number, number]))), "datos_invalidos:items");
    assert.equal(err(entrada([[1, 100]], { margenBp: 9001 })), "datos_invalidos:margen_objetivo");
    assert.equal(err(entrada([[1, 100]], { margenBp: 10_000 })), "datos_invalidos:margen_objetivo");
    assert.equal(err(entrada([[1, 100]], { margenBp: 15.5 })), "datos_invalidos:margen_objetivo");
    assert.equal(err(entrada([[1, 100]], { precioFinal: 0 })), "datos_invalidos:precio_final");
    assert.equal(err(entrada([[1, 100]], { traslado: { costo: -1, cobro: null } })), "datos_invalidos:traslado_costo");
    assert.equal(err(entrada([[1, 100]], { instalacion: { costo: 0, cobro: -5 } })), "datos_invalidos:instalacion_cobro");
    assert.equal(err(entrada([[0, 100]], { margenBp: 9001 })), "datos_invalidos:items[1].cantidad", "primero las líneas, como la base");

    // Lo que viaja a la RPC.
    assert.deepEqual(V.datosCalculoParaRpc(entrada([[2, 1_234.5]], { traslado: servicio(60_000, 80_000), precioFinal: P(2_900_000) })), {
      items: [{ cantidad: 2, costo_unitario: "1234.50" }],
      traslado_costo: "60000.00", traslado_cobro: "80000.00", instalacion_costo: "0.00", instalacion_cobro: null,
      margen_objetivo: "15.00", precio_final: "2900000.00",
    });
  }
  console.log("OK — (3) presupuesto: tabla A, servicios fijos dentro del total, avisos y errores con los códigos de la base.");

  // ── 4) Rango completo sin desbordar ───────────────────────────────────
  {
    // 200 líneas × 999 × máximo = 2e17 centavos (> 2^53): se detecta exacto, no da un número corrido.
    const enorme = V.calcularPresupuesto({ ...entrada([]), lineas: Array.from({ length: 200 }, () => ({ cantidad: 999, costoUnitario: V.IMPORTE_MAXIMO })) });
    assert.deepEqual(enorme, { ok: false, error: "fuera_de_rango:costo_total" });
    // Exactamente el máximo de costo, al 0 %: el precio objetivo se pasa por el redondeo al peso.
    assert.deepEqual(V.calcularPresupuesto({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: V.IMPORTE_MAXIMO }], margenBp: 0 }),
      { ok: false, error: "fuera_de_rango:precio_objetivo" });
    // El mayor costo en pesos enteros que entra, al 0 %.
    const tope = ok(V.calcularPresupuesto({ ...entrada([]), lineas: [{ cantidad: 999, costoUnitario: P(10_010_010) }], traslado: servicio(9) , margenBp: 0 }));
    assert.equal(tope.costoTotal, P(9_999_999_999));
    assert.equal(tope.precioObjetivo, P(9_999_999_999));
    // 90 % sobre 999.999.999,99: 9.999.999.999,9 → 10.000.000.000 > máximo.
    assert.deepEqual(V.calcularPresupuesto({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: P(999_999_999.99) }], margenBp: 9000 }),
      { ok: false, error: "fuera_de_rango:precio_objetivo" });
    const alto = ok(V.calcularPresupuesto({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: P(999_999_999) }], margenBp: 9000 }));
    assert.equal(alto.precioObjetivo, P(9_999_999_990));
    // Margen con precio y ganancia al máximo: ganancia × 10.000 = 1e16 (> 2^53) se compara en BigInt.
    const casiTodo = ok(V.calcularPresupuesto({ ...entrada([]), lineas: [{ cantidad: 1, costoUnitario: 1 }], margenBp: 9000, precioFinal: V.IMPORTE_MAXIMO }));
    assert.equal(casiTodo.ganancia, V.IMPORTE_MAXIMO - 1);
    assert.equal(casiTodo.margenDecimas, 1000);
    assert.deepEqual(casiTodo.avisos, []);
    // Pérdida máxima: precio 0,01, costo máximo.
    const peor = V.margenDecimas(1 - V.IMPORTE_MAXIMO, 1);
    assert.equal(peor, (1 - V.IMPORTE_MAXIMO) * 1000);
    assert.ok(Number.isSafeInteger(peor!));
    // Operación al máximo: diferencias de margen con denominadores distintos (≈1e24 en BigInt).
    const c = V.cifrasOperacion({ importeAcordado: V.IMPORTE_MAXIMO, costoEstimado: V.IMPORTE_MAXIMO - 1, precioObjetivo: 1, estado: "finalizada",
      movimientos: [{ tipo: "costo", importe: V.IMPORTE_MAXIMO, anulado: false }, { tipo: "ingreso", importe: V.IMPORTE_MAXIMO, anulado: false }] });
    assert.equal(c.resultado, 0);
    assert.equal(c.pendiente, 0);
    assert.ok(Number.isSafeInteger(c.objetivo!.diferenciaMargenDecimas!));
    // Un resumen enorme: 9.000 operaciones al máximo todavía entran; 9.100 ya no, y se avisa en vez de redondear.
    const op = { fecha: "2026-12-01", anulada: false, cifras: V.cifrasOperacion({ importeAcordado: V.IMPORTE_MAXIMO, costoEstimado: null, precioObjetivo: null, estado: "en_curso", movimientos: [] }) };
    const dic = { desde: "2026-12-01", hasta: "2026-12-31" };
    assert.equal(V.resumir(Array(9_000).fill(op), dic).acordado, 9_000 * V.IMPORTE_MAXIMO);
    assert.throws(() => V.resumir(Array(9_100).fill(op), dic), RangeError);
  }
  console.log("OK — (4) rango completo: máximos de cada campo sin pasar de Number.MAX_SAFE_INTEGER.");

  // ── 5) Operaciones ────────────────────────────────────────────────────
  {
    const mov = (tipo: V.TipoMovimiento, pesos: number, anulado = false): V.MovimientoCifra => ({ tipo, importe: P(pesos), anulado });
    const venta = (estado: V.EstadoOperacion, movimientos: V.MovimientoCifra[]) =>
      V.cifrasOperacion({ importeAcordado: P(2_900_000), costoEstimado: P(2_550_000), precioObjetivo: P(3_000_000), estado, movimientos });

    // En curso: anticipo y la compra de componentes. Resultado PROVISIONAL.
    const enCurso = venta("en_curso", [mov("ingreso", 1_450_000), mov("costo", 2_480_000)]);
    assert.equal(enCurso.cobrado, P(1_450_000));
    assert.equal(enCurso.pendiente, P(1_450_000));
    assert.equal(enCurso.resultado, P(420_000));
    assert.equal(enCurso.provisional, true);

    // Finalizada CON saldo pendiente: los costos están completos, falta cobrar el saldo.
    const costos = [mov("costo", 2_480_000), mov("costo", 75_000), mov("costo", 40_000), mov("costo", 25_000)];
    const conSaldo = venta("finalizada", [mov("ingreso", 1_450_000), ...costos]);
    assert.equal(conSaldo.provisional, false, "finalizada: el resultado es final aunque falte cobrar");
    assert.equal(conSaldo.conSaldoPendiente, true);
    assert.equal(conSaldo.pendiente, P(1_450_000), "el pendiente se sigue mostrando");
    assert.equal(conSaldo.resultado, P(280_000), "resultado = acordado − costos reales, sin importar lo cobrado");
    assert.equal(conSaldo.costosReales, P(2_620_000));

    // Cobro posterior, sin reabrir: cambia cobrado y pendiente, NO el resultado.
    const cobrada = venta("finalizada", [mov("ingreso", 1_450_000), ...costos, mov("ingreso", 1_450_000)]);
    assert.equal(cobrada.cobrado, P(2_900_000));
    assert.equal(cobrada.pendiente, 0);
    assert.equal(cobrada.conSaldoPendiente, false);
    assert.equal(cobrada.resultado, conSaldo.resultado);
    assert.equal(cobrada.margenRealDecimas, 97, "9,655 % → 9,7 %");

    // Contra lo esperado al vender (acordado − estimado) y contra el precio objetivo del presupuesto.
    assert.deepEqual(cobrada.esperado, {
      costoEstimado: P(2_550_000), ganancia: P(350_000), margenDecimas: 121,
      diferencia: -P(70_000), diferenciaCostos: -P(70_000), diferenciaMargenDecimas: -24,
    });
    assert.deepEqual(cobrada.objetivo, {
      precio: P(3_000_000), ganancia: P(450_000), margenDecimas: 150,
      diferenciaPrecio: -P(100_000), diferencia: -P(170_000), diferenciaMargenDecimas: -53,
    });

    // Anulados: no suman.
    const conAnulados = venta("en_curso", [mov("ingreso", 1_450_000), mov("ingreso", 999, true), mov("costo", 2_480_000), mov("costo", 5_000, true)]);
    assert.equal(conAnulados.cobrado, P(1_450_000));
    assert.equal(conAnulados.costosReales, P(2_480_000));

    // Alquiler con estimación (Expo) y sin estimación (Cumpleaños).
    const expo = V.cifrasOperacion({ importeAcordado: P(1_200_000), costoEstimado: P(350_000), precioObjetivo: null, estado: "finalizada",
      movimientos: [mov("ingreso", 600_000), mov("ingreso", 600_000), mov("costo", 180_000), mov("costo", 160_000), mov("costo", 45_000)] });
    assert.deepEqual([expo.cobrado, expo.pendiente, expo.costosReales, expo.resultado, expo.margenRealDecimas], [P(1_200_000), 0, P(385_000), P(815_000), 679]);
    assert.deepEqual([expo.esperado!.ganancia, expo.esperado!.margenDecimas, expo.esperado!.diferencia], [P(850_000), 708, -P(35_000)]);
    assert.equal(expo.objetivo, null);
    const cumple = V.cifrasOperacion({ importeAcordado: P(400_000), costoEstimado: null, precioObjetivo: null, estado: "en_curso",
      movimientos: [mov("ingreso", 200_000), mov("costo", 60_000)] });
    assert.deepEqual([cumple.resultado, cumple.pendiente, cumple.esperado, cumple.provisional], [P(340_000), P(200_000), null, true]);

    // Sin movimientos: pendiente = acordado, resultado = acordado.
    const nada = V.cifrasOperacion({ importeAcordado: P(100), costoEstimado: 0, precioObjetivo: null, estado: "en_curso", movimientos: [] });
    assert.deepEqual([nada.cobrado, nada.pendiente, nada.resultado, nada.margenRealDecimas], [0, P(100), P(100), 1000]);

    assert.throws(() => V.cifrasOperacion({ importeAcordado: 0, costoEstimado: null, precioObjetivo: null, estado: "en_curso", movimientos: [] }), RangeError);
    assert.throws(() => V.cifrasOperacion({ importeAcordado: 1, costoEstimado: null, precioObjetivo: null, estado: "en_curso",
      movimientos: [{ tipo: "costo", importe: 0, anulado: false }] }), RangeError);
  }
  console.log("OK — (5) operaciones: venta y alquiler de la propuesta, finalizar con saldo, cobros posteriores, anulados y diferencias.");

  // ── 6) Resúmenes ──────────────────────────────────────────────────────
  {
    const mov = (tipo: V.TipoMovimiento, pesos: number): V.MovimientoCifra => ({ tipo, importe: P(pesos), anulado: false });
    const op = (fecha: string, e: V.EntradaOperacion, anulada = false): V.OperacionDeResumen => ({ fecha, anulada, cifras: V.cifrasOperacion(e) });
    const dic = V.rangoPeriodo("este_mes", "2026-12-20");
    assert.deepEqual(dic, { desde: "2026-12-01", hasta: "2026-12-31" });

    // C. Ventas de diciembre: una finalizada (la del ejemplo) y una en curso.
    const ventas = [
      op("2026-12-05", { importeAcordado: P(2_900_000), costoEstimado: P(2_550_000), precioObjetivo: P(3_000_000), estado: "finalizada",
        movimientos: [mov("ingreso", 1_450_000), mov("ingreso", 1_450_000), mov("costo", 2_480_000), mov("costo", 75_000), mov("costo", 40_000), mov("costo", 25_000)] }),
      op("2026-12-20", { importeAcordado: P(2_000_000), costoEstimado: P(1_700_000), precioObjetivo: P(2_000_000), estado: "en_curso",
        movimientos: [mov("ingreso", 1_000_000), mov("costo", 1_200_000)] }),
      // Fuera del período y anulada: no cuentan.
      op("2026-11-30", { importeAcordado: P(5_000_000), costoEstimado: P(1), precioObjetivo: P(5_000_000), estado: "en_curso", movimientos: [] }),
      op("2026-12-10", { importeAcordado: P(7_000_000), costoEstimado: P(1), precioObjetivo: P(7_000_000), estado: "en_curso", movimientos: [] }, true),
    ];
    const C = V.resumir(ventas, dic);
    assert.deepEqual([C.cantidad, C.finalizadas, C.enCurso], [2, 1, 1]);
    assert.deepEqual([C.acordado, C.cobrado, C.pendiente, C.costosReales], [P(4_900_000), P(3_900_000), P(1_000_000), P(3_820_000)]);
    assert.equal(C.esperado.ganancia, P(650_000), "ganancia esperada = Σ (acordado − costos estimados)");
    assert.deepEqual([C.resultadoFinal, C.resultadoProvisional], [P(280_000), P(800_000)]);
    assert.equal(C.margenFinalDecimas, 97, "margen real solo de las finalizadas");
    assert.deepEqual(C.esperado.finalizadas, { operaciones: 1, ganancia: P(350_000), resultado: P(280_000), diferencia: -P(70_000) });
    // Contra el objetivo, sobre conjuntos equivalentes: el precio, sobre las 2 ventas; el resultado, solo sobre la finalizada.
    assert.deepEqual(C.objetivo, {
      operaciones: 2, ganancia: P(750_000), precio: P(5_000_000), acordado: P(4_900_000), diferenciaPrecio: -P(100_000),
      finalizadas: { operaciones: 1, ganancia: P(450_000), resultado: P(280_000), diferencia: -P(170_000) },
    });
    assert.equal(C.pendienteEnFinalizadas, 0);

    // D. Alquileres de diciembre: Expo (finalizado, con estimación) y Cumpleaños (en curso, sin).
    const alquileres = [
      op("2026-12-13", { importeAcordado: P(1_200_000), costoEstimado: P(350_000), precioObjetivo: null, estado: "finalizada",
        movimientos: [mov("ingreso", 600_000), mov("ingreso", 600_000), mov("costo", 180_000), mov("costo", 160_000), mov("costo", 45_000)] }),
      op("2026-12-27", { importeAcordado: P(400_000), costoEstimado: null, precioObjetivo: null, estado: "en_curso",
        movimientos: [mov("ingreso", 200_000), mov("costo", 60_000)] }),
    ];
    const D = V.resumir(alquileres, dic);
    assert.deepEqual([D.cantidad, D.acordado, D.cobrado, D.pendiente, D.costosReales], [2, P(1_600_000), P(1_400_000), P(200_000), P(445_000)]);
    assert.deepEqual([D.esperado.operaciones, D.esperado.ganancia, D.esperado.costosEstimados], [1, P(850_000), P(350_000)]);
    assert.deepEqual(D.esperado.finalizadas, { operaciones: 1, ganancia: P(850_000), resultado: P(815_000), diferencia: -P(35_000) });
    assert.deepEqual([D.resultadoFinal, D.resultadoProvisional], [P(815_000), P(340_000)]);
    assert.deepEqual(D.objetivo, { operaciones: 0, ganancia: 0, precio: 0, acordado: 0, diferenciaPrecio: 0,
      finalizadas: { operaciones: 0, ganancia: 0, resultado: 0, diferencia: 0 } }, "los alquileres no tienen precio objetivo");

    // Finalizado con saldo: el pendiente de las finalizadas se informa aparte.
    const conSaldo = V.resumir([op("2026-12-13", { importeAcordado: P(1_200_000), costoEstimado: null, precioObjetivo: null, estado: "finalizada",
      movimientos: [mov("ingreso", 600_000), mov("costo", 385_000)] })], dic);
    assert.deepEqual([conSaldo.pendiente, conSaldo.pendienteEnFinalizadas, conSaldo.resultadoFinal], [P(600_000), P(600_000), P(815_000)]);

    // Vacío.
    const nada = V.resumir([], dic);
    assert.deepEqual([nada.cantidad, nada.acordado, nada.margenFinalDecimas], [0, 0, null]);
    assert.throws(() => V.resumir([], { desde: "2026-12-31", hasta: "2026-12-01" }), RangeError);

    // Presets.
    assert.deepEqual(V.rangoPeriodo("mes_anterior", "2026-01-15"), { desde: "2025-12-01", hasta: "2025-12-31" });
    assert.deepEqual(V.rangoPeriodo("este_mes", "2028-02-10"), { desde: "2028-02-01", hasta: "2028-02-29" });
    assert.deepEqual(V.rangoPeriodo("mes_anterior", "2027-03-31"), { desde: "2027-02-01", hasta: "2027-02-28" });
    assert.deepEqual(V.rangoPeriodo("este_anio", "2026-11-29"), { desde: "2026-01-01", hasta: "2026-12-31" });
    assert.deepEqual(V.rangoPeriodo("anio_anterior", "2026-11-29"), { desde: "2025-01-01", hasta: "2025-12-31" });
    assert.equal(V.PRESET_INICIAL, "este_anio");
    assert.ok(V.esFechaValida("2028-02-29") && !V.esFechaValida("2027-02-29") && !V.esFechaValida("2026-13-01") && !V.esFechaValida("2026-1-01"));
  }
  console.log("OK — (6) resúmenes C y D, período, anuladas, margen ponderado de las finalizadas y presets.");

  // ── 7) Formatos ───────────────────────────────────────────────────────
  {
    const sinEspacios = (s: string) => s.replace(/\s/g, " ");
    assert.equal(sinEspacios(V.formatoPesos(P(150_000))), "$ 150.000");
    assert.equal(sinEspacios(V.formatoPesos(15_000_050)), "$ 150.000,50");
    assert.equal(sinEspacios(V.formatoPesos(-P(35_000))), "-$ 35.000");
    assert.equal(V.formatoPesos(null), "—");
    assert.equal(V.formatoMargen(121), "12,1 %");
    assert.equal(V.formatoMargen(-20), "−2,0 %");
    assert.equal(V.formatoMargen(0), "0,0 %");
    assert.equal(V.formatoMargen(null), "—");
    assert.equal(V.formatoMargen(123456), "12.345,6 %");
    assert.equal(V.formatoPuntos(-24), "−2,4 puntos");
    assert.equal(V.formatoPuntos(10), "+1,0 punto");
    assert.equal(V.formatoPuntos(0), "0,0 puntos");
    // Redondeo del margen: mitades lejos del cero, también en negativos.
    assert.equal(V.margenDecimas(1, 2000), 1, "0,05 % → 0,1 %");
    assert.equal(V.margenDecimas(-1, 2000), -1);
    assert.equal(V.margenDecimas(1, 2001), 0);
    assert.equal(V.margenDecimas(5, 0), null);
    // Desde IVA y dólares: el único impuesto es el 21 % donde se marca, y no es una liquidación.
    assert.match(V.NOTA_IMPORTES, /tal como los cargás/);
    assert.match(V.NOTA_IMPORTES, /21 % de IVA donde marcás «Agregar IVA»/);
    assert.match(V.NOTA_IMPORTES, /no una liquidación de impuestos/);
    assert.equal(V.TEXTO_ESTADO.venta.finalizada, "Finalizada");
    assert.equal(V.TEXTO_ESTADO.alquiler.finalizada, "Finalizado");
  }
  console.log("OK — (7) formatos y nota de importes.");

  // ── 8) Aislamiento estático ───────────────────────────────────────────
  {
    const lib = readFileSync("lib/ventasAlquileres.ts", "utf8");
    assert.ok(!/^\s*import\s/m.test(lib), "el cálculo no importa nada (ni Finanzas, ni CRM, ni Supabase)");
    const sinComentarios = (s: string) => s.split(/\r?\n/).map((l) => l.replace(/--.*$/, "")).join("\n");
    const sql = sinComentarios(readFileSync("db/ventas-alquileres.sql", "utf8"));
    const nombrados = new Set([...sql.matchAll(/public\.([a-z0-9_]+)/g)].map((m) => m[1]));
    const ajenos = [...nombrados].filter((n) => !n.startsWith("va_"));
    assert.deepEqual(ajenos, [], `el SQL nombra solo objetos va_* (ajenos: ${ajenos.join(", ")})`);
    assert.ok(!/\b(fin|crm|colectivo|empresa|mensualidad|reservas?|turnos)_[a-z]/i.test(sql), "ninguna tabla de otro módulo en el código SQL");
    assert.ok(!/security\s+definer/i.test(sql.replace(/create or replace function public\.va_(catalogo_gestionar|presupuesto_guardar|presupuesto_estado|venta_registrar|alquiler_crear|operacion_gestionar|movimiento_registrar|movimiento_anular|movimiento_corregir)\([\s\S]*?\$fn\$;/g, "")),
      "SECURITY DEFINER solo en las 9 RPC");
    const funciones = [...sql.matchAll(/create or replace function (public\.va_[a-z_]+)\(/g)].length;
    const conSearchPath = [...sql.matchAll(/create or replace function public\.va_[a-z_]+\([\s\S]*?set search_path = ''[\s\S]*?\$fn\$/g)].length;
    assert.equal(funciones, 30);
    assert.equal(conSearchPath, funciones, "todas las funciones fijan search_path vacío");
    const orden = readFileSync("db/orden.txt", "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
    assert.ok(orden.includes("ventas-alquileres.sql") && !orden.includes("ventas-alquileres.verificacion.sql"), "orden.txt aplica el esquema, no la verificación");
    assert.ok(orden.indexOf("ventas-alquileres.sql") < orden.indexOf("fixtures-pruebas.sql"));
  }
  console.log("OK — (8) aislamiento: el cálculo no importa nada y el SQL solo nombra objetos va_*.");

  console.log("OK — ventasAlquileres puro: importes, precio objetivo mínimo exacto, presupuesto, rango completo, operaciones, resúmenes, formatos y aislamiento.");
}

try {
  main();
} catch (e) {
  console.error(e);
  process.exit(1);
}
