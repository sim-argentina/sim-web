import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { metodoACuentaTipo, resumirMes, type ComisionesResumen, type FinCuenta } from "@/lib/finanzas";
import { NOMBRE_FUENTE, nombreFuente } from "@/lib/finanzasFuentes";
import { PROCESADOR_LABEL, mapProcesador } from "@/lib/finanzasComisiones";

// La cuenta no-efectivo se llama "Transferencia" en pantalla, pero su identidad
// interna NO cambia: mismo id, tipo "mercado_pago", columnas *_mp de los cierres
// y valor "mercado_pago" en cuenta_estimada. Esta prueba fija:
//   1. el nombre visible sale del TIPO (no depende del texto guardado en la fila);
//   2. la matemática es la misma: Efectivo + Transferencia = General;
//   3. MP, Payway y Getnet caen en Transferencia; el procesador sigue aparte;
//   4. el SQL solo cambia fin_cuentas.nombre (ni ids, ni saldos, ni movimientos);
//   5. los textos de la cuenta dicen Transferencia y los del procesador siguen
//      diciendo Mercado Pago.
//
// resumirMes es pura, pero vive en un módulo que abre el cliente de Supabase al
// importarse; de ahí el --env-file.
// Ejecutar: npx tsx --env-file=.env.local lib/finanzasCuentaTransferencia.test.ts

const leer = (p: string) => readFileSync(p, "utf8");

// ── 1) Nombres visibles ─────────────────────────────────────────────────────
assert.equal(NOMBRE_FUENTE.efectivo, "Efectivo");
assert.equal(NOMBRE_FUENTE.mercado_pago, "Transferencia");
assert.equal(nombreFuente("efectivo"), "Efectivo");
assert.equal(nombreFuente("mercado_pago"), "Transferencia");

// ── 2) Resumen del mes: misma matemática, nombre nuevo ──────────────────────
// La fila de la cuenta todavía con el nombre viejo: el resumen igual muestra
// "Transferencia" porque el nombre sale del tipo.
for (const nombreFila of ["Mercado Pago", "Transferencia"]) {
  const cuentas: FinCuenta[] = [
    { id: "ef", nombre: "Efectivo", ambito: "sim", tipo: "efectivo", activa: true, orden: 1 },
    { id: "tr", nombre: nombreFila, ambito: "sim", tipo: "mercado_pago", activa: true, orden: 2 },
  ];
  const comisiones: ComisionesResumen = {
    brutoStand: 300000, comisionStand: 12345.67, netoStand: 300000 - 12345.67, tasaEfectiva: 12345.67 / 300000,
    porMetodo: {}, porProcesador: { mercado_pago: { bruto: 100000, comision: 7610.9 }, payway: { bruto: 100000, comision: 2178 }, getnet: { bruto: 100000, comision: 2556.77 } },
    detalle: [], advertencias: [], sinConfig: false,
  };
  const r = resumirMes({
    mes: "2026-12",
    movimientos: [],
    ingresosAuto: [
      { fuente: "turnero", fuenteLabel: "Turnero", categoria: "x", metodo: "credito", cuentaTipo: metodoACuentaTipo("credito"), total: 300000, cantidad: 3 },
      { fuente: "turnero", fuenteLabel: "Turnero", categoria: "x", metodo: "efectivo", cuentaTipo: metodoACuentaTipo("efectivo"), total: 50000, cantidad: 2 },
    ],
    ingresosAutoTotal: 350000,
    turnosDelMes: 5,
    saldoInicialGeneral: 1000000,
    saldoInicialEfectivo: 400000,
    saldoInicialMp: 600000,
    sueldoAsignado: 0,
    cuentas,
    categorias: [],
    comisionesData: comisiones,
    comisionesWebData: null,
  });
  const ef = r.porFuente.find((f) => f.tipo === "efectivo")!;
  const tr = r.porFuente.find((f) => f.tipo === "mercado_pago")!;
  assert.equal(r.porFuente.length, 2, "siguen siendo dos fuentes");
  assert.equal(ef.nombre, "Efectivo");
  assert.equal(tr.nombre, "Transferencia", `fila "${nombreFila}" → se muestra Transferencia`);
  // Mismos números de siempre: la comisión de cobro sale de Transferencia.
  assert.equal(tr.ingresos, 300000);
  assert.equal(tr.comisionesStand, 12345.67, "las comisiones de MP/Payway/Getnet salen de Transferencia");
  assert.equal(ef.comisionesStand, 0, "Efectivo nunca paga comisión de cobro");
  const cerca = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) < 0.005, `${msg}: ${a} ≠ ${b}`);
  cerca(tr.saldoTeorico, 600000 + 300000 - 12345.67, "saldo teórico de Transferencia");
  cerca(ef.saldoTeorico, 400000 + 50000, "saldo teórico de Efectivo");
  assert.equal(r.saldoTeoricoMp, tr.saldoTeorico, "saldoTeoricoMp (identificador interno) = saldo de Transferencia");
  assert.ok(Math.abs(r.saldoTeoricoEfectivo + r.saldoTeoricoMp - r.saldoFinalTeoricoGeneral) < 0.005, "Efectivo + Transferencia = General");
}

// ── 3) MP, Payway y Getnet → cuenta Transferencia; el procesador sigue aparte ─
for (const metodo of ["qr", "debito", "credito", "transferencia", "mercadopago"]) {
  assert.equal(metodoACuentaTipo(metodo), "mercado_pago", `${metodo} → Transferencia (tipo interno mercado_pago)`);
}
assert.equal(metodoACuentaTipo("efectivo"), "efectivo");
assert.equal(mapProcesador("MP"), "mercado_pago");
assert.equal(mapProcesador("PayWay"), "payway");
assert.equal(mapProcesador("Getnet"), "getnet");
assert.equal(PROCESADOR_LABEL.mercado_pago, "Mercado Pago", "el PROCESADOR sigue llamándose Mercado Pago");
assert.equal(PROCESADOR_LABEL.getnet, "Getnet");

// ── 4) El SQL solo renombra ─────────────────────────────────────────────────
{
  const sql = leer("db/finanzas-cuenta-transferencia.sql");
  const codigo = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n").toLowerCase();
  assert.match(codigo, /update public\.fin_cuentas\s+set nombre = 'transferencia'/, "renombra la cuenta");
  assert.match(codigo, /tipo = 'mercado_pago'/, "la elige por tipo");
  assert.match(codigo, /nombre = 'mercado pago'/, "solo si todavía se llama Mercado Pago (idempotente)");
  assert.doesNotMatch(codigo, /\b(insert|delete|drop|alter|truncate|create)\b/, "no crea, borra ni altera nada");
  assert.doesNotMatch(codigo, /fin_movimientos|fin_cierres|fin_reglas|turnos_stand|\bset\s+(id|tipo)\b/, "no toca movimientos, cierres, reglas ni ids");
  assert.equal((codigo.match(/\bupdate\b/g) || []).length, 1, "una sola sentencia");
  const orden = leer("db/orden.txt");
  assert.ok(orden.indexOf("finanzas-cuenta-transferencia.sql") > orden.indexOf("getnet-promo-pago-inmediato.sql"), "va en orden.txt después de 13p");
  assert.ok(orden.indexOf("finanzas-cuenta-transferencia.sql") < orden.indexOf("fixtures-pruebas.sql"), "y antes de los fixtures");
  const fixtures = leer("db/fixtures-pruebas.sql");
  assert.match(fixtures, /\('Transferencia',\s*'sim',\s*'mercado_pago'/, "los fixtures locales crean la cuenta con el nombre nuevo");
  assert.doesNotMatch(fixtures, /'Mercado Pago',\s*'sim',\s*'mercado_pago'/, "sin una segunda cuenta mercado_pago");
}

// ── 5) Textos ───────────────────────────────────────────────────────────────
{
  const ui = leer("app/admin/(panel)/finanzas/FinanzasClient.tsx");
  assert.match(ui, />Saldo real Transferencia</);
  assert.doesNotMatch(ui, /Saldo real Mercado Pago/);
  assert.doesNotMatch(ui, /"·\s*MP"|\(Efectivo o MP\)|Efectivo \+ MP|Dif\. MP/, "sin la abreviatura MP como cuenta");
  assert.match(ui, /Comisiones web · Mercado Pago Checkout Pro/, "el procesador web sigue nombrado");
  assert.match(ui, /Comisiones del stand \(Mercado Pago \/ Payway \/ Getnet\)/, "los procesadores del stand siguen nombrados");

  const pdf = leer("app/admin/(panel)/finanzas/informePdf.ts");
  assert.match(pdf, /\["Transferencia", \.\.\.filaFuente\(mp,/, "el PDF muestra la fila Transferencia");
  assert.doesNotMatch(pdf, /\["Mercado Pago", \.\.\.filaFuente/);
  assert.match(pdf, /c\.saldo_real_mp, c\.saldo_teorico_mp, c\.saldo_inicial_mp, c\.diferencia_mp/, "con las mismas columnas *_mp de siempre");

  const cal = leer("app/admin/(panel)/finanzas/CalendarioFinanciero.tsx");
  assert.equal((cal.match(/<option value="mercado_pago">Transferencia<\/option>/g) || []).length, 4, "el valor guardado sigue siendo mercado_pago");
  assert.doesNotMatch(cal, /<option value="mercado_pago">Mercado Pago<\/option>/);

  // Identificadores internos intactos.
  const fin = leer("lib/finanzas.ts");
  assert.match(fin, /export type CuentaTipo = "efectivo" \| "mercado_pago";/);
  assert.match(fin, /saldoTeoricoMp/);
  assert.match(fin, /nombre: nombreFuente\(tipo\)/);
  const gen = leer("scripts/pruebas/generar-historico-ia.mjs");
  assert.doesNotMatch(gen, /where nombre = 'Mercado Pago'/, "los generadores buscan la cuenta por tipo, no por nombre");
}

console.log("OK — finanzasCuentaTransferencia: Transferencia en pantalla, misma identidad interna y misma matemática.");
