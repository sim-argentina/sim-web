import { strict as assert } from "node:assert";
import { existsSync, readFileSync } from "node:fs";

// Ejecutar: npx tsx lib/ventasAlquileresB3.test.ts
// Ventas y alquileres · B3 (ventas de simuladores), puro (sin base):
//   1) mensajes de la venta (movimientos iniciales por número, presupuesto no vendible);
//   2) la vista previa de la venta: negociada, a pérdida, al precio objetivo y con precio final;
//   3) resúmenes de ventas: lo esperado y el objetivo contra lo real sobre conjuntos equivalentes;
//   4) las copias del presupuesto en la base (qué se copia, que no cambian, cuándo se verifican);
//   5) cableado de pantallas y rutas de B3; 6) aislamiento.

const leer = (p: string) => readFileSync(p, "utf8");
const P = (pesos: number) => Math.round(pesos * 100);

async function main() {
  const B = await import("@/lib/ventasAlquileresB1");
  const O = await import("@/lib/ventasAlquileresOperaciones");
  const sql = leer("db/ventas-alquileres.sql");
  const cuerpo = (fn: string) => new RegExp(`create or replace function public\\.${fn}\\([\\s\\S]*?\\$fn\\$;`).exec(sql)?.[0] ?? "";

  // ── 1) Mensajes ───────────────────────────────────────────────────────
  {
    assert.equal(B.mensajeError("datos_invalidos:ingresos[2].fecha"), "Cobro 2: la fecha tiene que ser de hoy o anterior.");
    assert.equal(B.mensajeError("datos_invalidos:costos[1].concepto"), "Costo 1: falta el concepto (hasta 120 caracteres).");
    assert.equal(B.mensajeError("datos_invalidos:costos[3].importe"), "Costo 3: el importe tiene que ser mayor que $ 0.");
    assert.equal(B.mensajeError("datos_invalidos:ingresos[1].otro"), "Cobro 1: revisá los datos.");
    assert.match(B.mensajeError("presupuesto_no_vendible"), /ya no se puede vender/);
    assert.match(B.mensajeError("presupuesto_incompleto"), /venderlo hace falta cargar al menos un costo/);
    // Desde IVA y dólares, los cobros van contra el total al cliente (acordado sin IVA + IVA de venta).
    assert.match(B.mensajeError("cobro_supera_acordado"), /superan el total a cobrar/);
    assert.equal(O.mensajeOperacion("operacion_finalizada", "venta"), "La venta está finalizada: para cambiar sus datos o sus costos, primero reabrila.");
    // Los movimientos iniciales se validan con estos nombres en la base.
    assert.match(cuerpo("va_movimientos_alta"), /raise exception 'datos_invalidos:%\[%\]\.fecha', p_etiqueta, i/);
    assert.match(cuerpo("va_venta_registrar"), /va_movimientos_alta\(op\.id, v_datos -> 'ingresos', 'ingreso', 'ingresos'\)/);
  }
  console.log("OK — (1) mensajes de la venta: cobros y costos iniciales por número, presupuesto no vendible o incompleto.");

  // ── 2) Vista previa de la venta ───────────────────────────────────────
  {
    const pres = { costoTotal: P(2_550_000), precioObjetivo: P(3_000_000) };
    const negociada = O.previaVenta(pres, P(2_900_000));
    assert.deepEqual([negociada.esperado!.ganancia, negociada.esperado!.margenDecimas, negociada.objetivo!.diferenciaPrecio, negociada.objetivo!.ganancia],
      [P(350_000), 121, -P(100_000), P(450_000)], "negociada: ganancia esperada, margen y diferencia respecto del precio objetivo");
    const alObjetivo = O.previaVenta(pres, P(3_000_000));
    assert.deepEqual([alObjetivo.objetivo!.diferenciaPrecio, alObjetivo.esperado!.margenDecimas], [0, 150]);
    const perdida = O.previaVenta(pres, P(2_400_000));
    assert.deepEqual([perdida.esperado!.ganancia < 0, perdida.esperado!.ganancia], [true, -P(150_000)], "a pérdida");
    const masCara = O.previaVenta(pres, P(3_100_000));
    assert.equal(masCara.objetivo!.diferenciaPrecio, P(100_000), "por encima del objetivo, positiva");
    for (const c of [negociada, perdida]) {
      assert.deepEqual([c.cobrado, c.pendiente, c.costosReales, c.provisional], [0, c.acordado, 0, true], "sin movimientos: todo pendiente, provisional");
      assert.equal(O.vistaEsperado(c), "solo_esperado", "al vender todavía no hay «contra lo esperado»");
    }
    assert.deepEqual((["borrador", "enviado", "vendido", "descartado"] as const).map(B.puedeVender), [true, true, false, false]);
  }
  console.log("OK — (2) vista previa: negociada, al objetivo, a pérdida y por encima; ganancia esperada y diferencia respecto del precio objetivo.");

  // ── 3) Resúmenes de ventas sobre conjuntos equivalentes ───────────────
  {
    let k = 0;
    const mov = (tipo: "ingreso" | "costo", pesos: number, anulado = false) => ({ tipo, importe: P(pesos), anuladoEn: anulado ? "2026-11-30T12:00:00Z" : null });
    const fila = (o: { acordado: number; estimado: number; objetivo: number; estado: "en_curso" | "finalizada"; anulada?: boolean; movs: ReturnType<typeof mov>[] }) => {
      const base = { importeAcordado: P(o.acordado), costoEstimado: P(o.estimado), precioObjetivo: P(o.objetivo), estado: o.estado };
      return {
        id: `v${++k}`, tipo: "venta" as const, nombre: `Venta ${k}`, cliente: null, fecha: "2026-12-05", ...base, presupuestoId: `p${k}`, precioFinal: null, margenObjetivoBp: 1500, ivaVenta: false, ivaCompraEstimado: 0, cotizacionUsd: null,
        lugar: null, simuladores: null, finalizadaEn: null, anuladaEn: o.anulada ? "2026-12-06T12:00:00Z" : null, anuladaMotivo: o.anulada ? "x" : null,
        version: 1, creadoEn: "2026-12-05T12:00:00Z", actualizadoEn: "2026-12-05T12:00:00Z", cifras: O.cifrasDe(base, o.movs),
        movimientosVigentes: o.movs.filter((m) => !m.anuladoEn).length,
      };
    };
    // B del diseño (finalizada con saldo) + una en curso + una a pérdida finalizada + una anulada.
    const b = fila({ acordado: 2_900_000, estimado: 2_550_000, objetivo: 3_000_000, estado: "finalizada",
      movs: [mov("ingreso", 1_450_000), mov("costo", 2_480_000), mov("costo", 75_000), mov("costo", 40_000), mov("costo", 25_000)] });
    const enCurso = fila({ acordado: 2_000_000, estimado: 1_700_000, objetivo: 2_000_000, estado: "en_curso", movs: [mov("costo", 1_900_000)] });
    const perdida = fila({ acordado: 1_300_000, estimado: 1_450_000, objetivo: 1_705_883, estado: "finalizada", movs: [mov("costo", 1_430_000)] });
    const anulada = fila({ acordado: 9_000_000, estimado: 1, objetivo: 9_000_000, estado: "en_curso", anulada: true, movs: [] });
    const r = O.resumenListado([b, enCurso, perdida, anulada], { desde: "2026-12-01", hasta: "2026-12-31" });
    assert.deepEqual([r.cantidad, r.finalizadas, r.enCurso], [3, 2, 1], "la anulada no cuenta");
    assert.deepEqual([r.resultadoFinal, r.resultadoProvisional], [P(280_000) - P(130_000), P(100_000)]);
    // Contra lo esperado: solo las finalizadas (B y pérdida), las dos con estimación.
    assert.deepEqual(r.esperado.finalizadas, { operaciones: 2, ganancia: P(350_000) - P(150_000), resultado: P(150_000), diferencia: P(150_000) - P(200_000) });
    // Diferencia respecto del precio objetivo: sobre las 3 vigentes (se conoce al vender).
    assert.deepEqual([r.objetivo.operaciones, r.objetivo.acordado, r.objetivo.precio, r.objetivo.diferenciaPrecio],
      [3, P(6_200_000), P(6_705_883), P(6_200_000) - P(6_705_883)]);
    // Contra el margen objetivo: solo las finalizadas.
    assert.deepEqual(r.objetivo.finalizadas, { operaciones: 2, ganancia: P(450_000) + P(255_883), resultado: P(150_000), diferencia: P(150_000) - P(705_883) });
    assert.equal(r.objetivo.finalizadas.resultado, r.esperado.finalizadas.resultado, "el mismo conjunto: el mismo resultado real");
  }
  console.log("OK — (3) resúmenes de ventas: esperado y objetivo contra lo real solo en finalizadas; la diferencia de precio, sobre todas las vigentes.");

  // ── 4) Copias del presupuesto en la base ──────────────────────────────
  {
    const registrar = cuerpo("va_venta_registrar");
    assert.match(registrar, /values \(p_clave, 'venta', pr\.referencia, pr\.cliente, v_fecha, v_importe, pr\.costo_total, pr\.id, pr\.precio_objetivo, pr\.precio_final,\s+pr\.margen_objetivo, v_notas\)/,
      "copia costos estimados, precio objetivo, precio final y margen objetivo");
    assert.match(registrar, /select \* into pr from public\.va_presupuestos where id = p_presupuesto for update;/, "bloquea el presupuesto: dos conversiones se ordenan");
    assert.ok(registrar.indexOf("where clave = p_clave") > registrar.indexOf("for update"), "la clave se busca con el presupuesto ya bloqueado");
    assert.ok(registrar.indexOf("raise exception 'presupuesto_no_vendible'") < registrar.indexOf("raise exception 'version_desactualizada'"),
      "una segunda conversión recibe «no vendible» (y no un conflicto de versión)");
    assert.ok(registrar.indexOf("update public.va_presupuestos set estado = 'vendido'") > registrar.indexOf("va_movimientos_alta(op.id, v_datos -> 'costos'"),
      "el presupuesto pasa a vendido después de cargar todo, en la misma función");
    assert.match(sql, /new\.precio_objetivo, new\.precio_final, new\.margen_objetivo, new\.creado_en\)\s+is distinct from \(old\.clave, old\.tipo, old\.presupuesto_id, old\.precio_objetivo, old\.precio_final, old\.margen_objetivo/,
      "las copias no se editan");
    assert.match(sql, /tipo = 'venta' and presupuesto_id is not null and costo_estimado is not null and precio_objetivo is not null\s+and margen_objetivo is not null/);
    assert.match(sql, /create unique index if not exists va_operaciones_presupuesto_uq on public\.va_operaciones \(presupuesto_id\) where anulada_en is null;/, "una sola venta vigente");
    const verif = leer("db/ventas-alquileres.verificacion.sql");
    assert.match(verif, /where o\.anulada_en is null and \(o\.costo_estimado <> p\.costo_total or o\.precio_objetivo <> p\.precio_objetivo\s+or o\.precio_final is distinct from p\.precio_final or o\.margen_objetivo <> p\.margen_objetivo\)/,
      "la verificación compara las copias solo de las vigentes (una anulada conserva las de cuando se vendió)");
  }
  console.log("OK — (4) copias: costos estimados, precio objetivo, precio final y margen; inmutables; una vigente por presupuesto; verificadas en las vigentes.");

  // ── 5) Cableado de B3 ─────────────────────────────────────────────────
  {
    for (const p of ["app/admin/(panel)/ventas-alquileres/ventas/page.tsx", "app/admin/(panel)/ventas-alquileres/ventas/[id]/page.tsx",
      "app/api/admin/ventas-alquileres/ventas/route.ts", "app/api/admin/ventas-alquileres/presupuestos/[id]/venta/route.ts"]) assert.ok(existsSync(p), p);
    assert.match(leer("app/admin/(panel)/ventas-alquileres/page.tsx"), /redirect\("\/admin\/ventas-alquileres\/ventas"\)/, "la entrada del módulo lleva a Ventas");
    const rutaVenta = leer("app/api/admin/ventas-alquileres/presupuestos/[id]/venta/route.ts");
    assert.match(rutaVenta, /rpc<Record<string, unknown>>\("va_venta_registrar"/);
    assert.match(rutaVenta, /"finalizar" in datos\) return invalida\(\)/, "no se finaliza al registrar desde el panel");
    assert.match(leer("app/api/admin/ventas-alquileres/ventas/route.ts"), /filtroOperaciones\(req, "venta"\)/);
    const registrar = leer("components/ventas-alquileres/RegistrarVenta.tsx");
    assert.match(registrar, /const claveVenta = useRef<string>\(nuevaClave\(\)\);/, "una clave por intención de vender");
    assert.match(registrar, /clave: claveVenta\.current, version: p\.version/);
    assert.match(registrar, /cargando=\{ocupado\}>Registrar venta<\/Boton>/, "el botón se bloquea mientras espera");
    assert.match(registrar, /useState\(\(\) => textoEditable\(p\.precioTotal\)\)/, "propone el precio final o, sin él, el objetivo");
    assert.match(registrar, /hasta=\{hoy\}/);
    const ficha = leer("components/ventas-alquileres/FichaVenta.tsx");
    for (const t of ["<CifrasOperacion op={op} />", "<MovimientosOperacion", "<AjustesImporte", "<EstadoOperacion", "Presupuesto original"]) assert.ok(ficha.includes(t), `ficha de venta: ${t}`);
    const cifras = leer("components/ventas-alquileres/CifrasOperacion.tsx");
    assert.match(cifras, /<Cifra etiqueta=\{ROTULOS\.diferenciaObjetivo\}/, "«Diferencia respecto del precio objetivo»");
    assert.match(cifras, /\{c\.provisional \? null : \(\s*<Cifra etiqueta="Contra el margen objetivo"/, "contra el margen objetivo, solo al finalizar");
    for (const p of ["RegistrarVenta", "FichaVenta", "CifrasOperacion", "ResumenOperaciones", "ListaOperaciones"]) {
      const src = leer(`components/ventas-alquileres/${p}.tsx`).replace(/\/\/.*$/gm, "");
      assert.ok(!/negociad[oa]|>\s*Negociaci[oó]n|"Negociaci[oó]n/.test(src), `${p}: no llama negociación a cualquier diferencia`);
      assert.ok(!/ventasAlquileresServer|ventasAlquileresHttp|supabaseAdmin|next\/headers/.test(src), `${p}: no importa código de servidor`);
    }
    const resumen = leer("components/ventas-alquileres/ResumenOperaciones.tsx");
    assert.match(resumen, /\{tipo === "venta" && r\.cantidad > 0 \? <ContraObjetivo/);
    assert.match(resumen, /o\.finalizadas\.operaciones \? signo\(o\.finalizadas\.diferencia\)/, "contra el margen objetivo sobre las finalizadas");
    assert.match(leer("components/ventas-alquileres/EstadoOperacion.tsx"), /Su presupuesto vuelve a «enviado» \(o a «borrador» si nunca se envió\)/);
  }
  console.log("OK — (5) cableado: páginas y rutas de ventas, clave por intención, propuesta del precio, ficha con las piezas de B2 y rótulos acordados.");

  // ── 6) Aislamiento ────────────────────────────────────────────────────
  {
    assert.ok(!/^\s*import\s/m.test(leer("lib/ventasAlquileres.ts")), "el cálculo sigue sin imports");
    for (const p of ["components/ventas-alquileres/RegistrarVenta.tsx", "components/ventas-alquileres/FichaVenta.tsx"]) {
      const imports = leer(p).split("\n").filter((l) => /^\s*import /.test(l)).join("\n");
      assert.ok(!/finanzas|crm/i.test(imports), `${p}: ni Finanzas ni CRM`);
    }
  }
  console.log("OK — (6) aislamiento.");
  console.log("OK — ventasAlquileres B3 puro: mensajes, vista previa, resúmenes equivalentes, copias, cableado y aislamiento.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
