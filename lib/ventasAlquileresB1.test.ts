import { strict as assert } from "node:assert";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { NextRequest } from "next/server";

// Ejecutar: npx tsx lib/ventasAlquileresB1.test.ts
// Ventas y alquileres · B1, puro (sin base):
//   1) mensajes: cada código que puede lanzar db/ventas-alquileres.sql tiene un mensaje
//      comprensible (no el genérico), también los de línea («Línea 3: …»);
//   2) lo que se escribe en un campo vuelve igual: centavos ↔ «150.000,50», margen ↔ «12,5»;
//   3) estados: lo que la pantalla ofrece coincide con las transiciones de la base;
//   4) middleware real: /admin/ventas-alquileres* lleva al login sin sesión y al calendario con staff;
//   5) cableado: layout con guarda, cada handler empieza con soloAdmin, las mutaciones pasan por
//      cuerpoMutacion (origen, límite, tamaño), sin loading.tsx, menú solo admin, ninguna ruta de
//      venta todavía (B3), nombres acordados en pantalla y la nota de importes en cada pantalla;
//   6) aislamiento: el servidor del módulo solo nombra tablas y RPC va_*; las pantallas no
//      importan código de servidor.

process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:9";
process.env.SUPABASE_SERVICE_ROLE_KEY = "sin-uso";
process.env.ADMIN_SESSION_SECRET = randomBytes(32).toString("hex");

const leer = (p: string) => readFileSync(p, "utf8");
const walk = (d: string, out: string[] = []): string[] => {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p.split(sep).join("/"));
  }
  return out;
};
/** Cuerpo de un handler exportado (hasta el próximo export o el final). */
const handler = (src: string, metodo: string) => {
  const i = src.indexOf(`export async function ${metodo}(`);
  assert.ok(i >= 0, `falta ${metodo}`);
  const j = src.indexOf("\nexport ", i + 1);
  return src.slice(i, j < 0 ? undefined : j);
};

async function main() {
  const B = await import("@/lib/ventasAlquileresB1");
  const V = await import("@/lib/ventasAlquileres");

  // ── 1) Mensajes para todos los códigos de la base ─────────────────────
  {
    const sql = leer("db/ventas-alquileres.sql");
    const codigos = new Set([...sql.matchAll(/raise exception '([a-z_]+(?::[a-z_]+)?)'/g)].map((m) => m[1]));
    assert.ok(codigos.size >= 45, `se leyeron los códigos del SQL (${codigos.size})`);
    // Los de campo con formato (%) se generan con el nombre del campo: se prueban abajo.
    const campos = new Set([...sql.matchAll(/'datos_invalidos:%'[^;]*?, (?:p_clave|'([a-z_]+)')/g)].map((m) => m[1]).filter(Boolean));
    for (const k of ["referencia", "cliente", "fecha", "notas", "margen_objetivo", "traslado_costo", "traslado_cobro", "instalacion_costo",
      "instalacion_cobro", "precio_final", "nombre", "costo", "orden", "categoria_id"]) campos.add(k);
    const genericos = ["No se pudo completar la acción.", "Hay un dato que no es válido. Revisá el formulario."];
    // Los de integridad (triggers) y los de B2/B3 no llegan a las pantallas de B1.
    const fueraDeB1 = /^integridad:|^operacion_|^movimiento_|^items_inmutables$|^cobro_|^acordado_|^presupuesto_no_vendible$|^fuera_de_rango:costos$|^datos_invalidos:(importe_acordado|simuladores|motivo|motivo_ajuste|tipo|concepto|importe|lugar|costo_estimado)$/;
    const sinMensaje = [...codigos].filter((c) => !fueraDeB1.test(c) && genericos.includes(B.mensajeError(c)));
    assert.deepEqual(sinMensaje, [], `códigos sin mensaje propio: ${sinMensaje.join(", ")}`);
    for (const k of campos) assert.ok(!genericos.includes(B.mensajeError(`datos_invalidos:${k}`)), `campo ${k} sin mensaje`);
    assert.equal(B.mensajeError("datos_invalidos:items[3].cantidad"), "Línea 3: la cantidad va de 1 a 999.");
    assert.equal(B.mensajeError("datos_invalidos:items[12].costo_unitario"), "Línea 12: el costo unitario no es válido.");
    assert.equal(B.mensajeError("datos_invalidos:items[2].descripcion"), "Línea 2: falta la descripción (hasta 120 caracteres).");
    assert.equal(B.mensajeError("datos_invalidos:items[2].foo"), "Línea 2: revisá los datos.");
    assert.match(B.mensajeError("version_desactualizada"), /Otra pestaña o dispositivo/);
    assert.match(B.mensajeError("fuera_de_rango:precio_objetivo"), /precio objetivo/);
    assert.equal(B.mensajeError(undefined), "No se pudo completar la acción.");
    assert.equal(B.campoDeError("datos_invalidos:items[3].cantidad"), "items[3].cantidad");
    assert.equal(B.campoDeError("sin_cambio"), null);
    // Los códigos que da calcularPresupuesto (la vista previa) también tienen mensaje.
    for (const c of ["fuera_de_rango:costo_total", "fuera_de_rango:precio_objetivo", "servicios_superan_total", "datos_invalidos:items", "datos_invalidos:margen_objetivo"]) {
      assert.ok(!genericos.includes(B.mensajeError(c)), c);
    }
  }
  console.log("OK — (1) cada código de la base que llega a B1 tiene un mensaje comprensible.");

  // ── 2) Ida y vuelta de lo que se escribe ──────────────────────────────
  {
    const casos = [0, 1, 50, 99, 100, 150, 15_000_000, 15_000_050, 123_456_789, V.IMPORTE_MAXIMO, V.IMPORTE_MAXIMO - 99];
    let s = 7;
    for (let i = 0; i < 5000; i++) {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      casos.push(Math.floor((s / 4294967296) * [1_000, 1_000_000, V.IMPORTE_MAXIMO][i % 3]));
    }
    for (const c of casos) assert.equal(V.leerImporte(B.textoEditable(c)), c, `centavos ${c} → «${B.textoEditable(c)}»`);
    assert.equal(B.textoEditable(15_000_000), "150.000");
    assert.equal(B.textoEditable(15_000_050), "150.000,50");
    assert.equal(B.textoEditable(null), "");
    for (let bp = 0; bp <= V.MARGEN_MAXIMO_BP; bp++) assert.equal(V.leerPorcentaje(B.margenEditable(bp)), bp, `margen ${bp}`);
    assert.deepEqual([B.margenEditable(1500), B.margenEditable(1550), B.margenEditable(1525), B.margenEditable(5)], ["15", "15,5", "15,25", "0,05"]);
    assert.equal(B.MARGEN_INICIAL_TEXTO, "15");
    assert.equal(B.fechaDia("2026-12-05"), "05/12/2026");
    assert.equal(B.normalizar("  Árbol PEÑA "), "arbol pena");
  }
  console.log("OK — (2) importes y márgenes vuelven iguales del campo a los centavos (5.000 casos y los bordes).");

  // ── 3) Estados ────────────────────────────────────────────────────────
  {
    assert.deepEqual(B.accionesPermitidas("borrador"), { editar: true, acciones: ["enviar", "descartar", "duplicar"] });
    assert.deepEqual(B.accionesPermitidas("enviado"), { editar: true, acciones: ["volver_borrador", "descartar", "duplicar"] });
    assert.deepEqual(B.accionesPermitidas("vendido"), { editar: false, acciones: ["duplicar"] });
    assert.deepEqual(B.accionesPermitidas("descartado"), { editar: false, acciones: ["reabrir", "duplicar"] });
    // Las transiciones que ofrece la pantalla son las que acepta el trigger de la base.
    const sql = leer("db/ventas-alquileres.sql");
    for (const [desde, a] of [["borrador", "enviado"], ["enviado", "borrador"], ["borrador", "descartado"], ["enviado", "descartado"], ["descartado", "borrador"]]) {
      assert.ok(new RegExp(`old\\.estado = '${desde}' and new\\.estado (?:in \\([^)]*'${a}'|= '${a}')`).test(sql), `${desde} → ${a} en el trigger`);
    }
    assert.ok(B.ACCIONES_ESTADO.every((a) => B.TEXTO_ACCION[a]), "cada acción tiene su texto");
  }
  console.log("OK — (3) estados y acciones de la pantalla = transiciones de la base.");

  // ── 4) Middleware real ────────────────────────────────────────────────
  {
    const { middleware } = await import("@/middleware");
    const { createSessionToken, ADMIN_COOKIE } = await import("@/lib/adminSession");
    const admin = await createSessionToken("admin");
    const staff = await createSessionToken("staff");
    const ir = async (ruta: string, token?: string) => {
      const res = await middleware(new NextRequest(`https://simexperience.com.ar${ruta}`, { headers: token ? { cookie: `${ADMIN_COOKIE}=${token}` } : {} }));
      const destino = res.headers.get("location");
      return destino ? new URL(destino).pathname : res.headers.get("x-middleware-next") === "1" ? "sigue" : String(res.status);
    };
    for (const ruta of ["/admin/ventas-alquileres", "/admin/ventas-alquileres/presupuestos", "/admin/ventas-alquileres/presupuestos/nuevo",
      "/admin/ventas-alquileres/catalogo", "/admin/ventas-alquileres/presupuestos/00000000-0000-4000-8000-000000000001"]) {
      assert.equal(await ir(ruta), "/admin/login", `${ruta} sin sesión`);
      assert.equal(await ir(ruta, staff), "/admin/calendario", `${ruta} con staff`);
      assert.equal(await ir(ruta, admin), "sigue", `${ruta} con admin`);
      assert.equal(await ir(ruta, "falsa"), "/admin/login", `${ruta} con cookie falsa`);
    }
  }
  console.log("OK — (4) middleware: sin sesión al login, staff al calendario, solo admin entra.");

  // ── 5) Cableado de páginas, APIs y menú ───────────────────────────────
  {
    const layout = leer("app/admin/(panel)/ventas-alquileres/layout.tsx");
    assert.match(layout, /if \(\(await getCurrentAdminRole\(\)\) !== "admin"\) redirect\("\/admin\/calendario"\)/, "layout: solo admin en el servidor");
    const paginas = walk("app/admin/(panel)/ventas-alquileres");
    assert.ok(!paginas.some((p) => /\/(loading|template)\.tsx$/.test(p)), "sin loading.tsx ni template.tsx en el segmento");
    for (const s of ["ventas", "presupuestos", "catalogo", "alquileres"]) assert.ok(paginas.some((p) => p.includes(`/${s}/page.tsx`)), `página de ${s}`);
    assert.match(leer("middleware.ts"), /"\/admin\/ventas-alquileres"/, "en la lista solo-admin del middleware");

    const rutas = walk("app/api/admin/ventas-alquileres").filter((p) => p.endsWith("/route.ts"));
    assert.deepEqual(rutas.map((p) => p.replace("app/api/admin/ventas-alquileres/", "")).sort(),
      ["alquileres/route.ts", "catalogo/route.ts", "cotizacion/route.ts", "movimientos/[id]/route.ts", "operaciones/[id]/estado/route.ts", "operaciones/[id]/movimientos/route.ts",
        "operaciones/[id]/route.ts", "presupuestos/[id]/estado/route.ts", "presupuestos/[id]/route.ts", "presupuestos/[id]/venta/route.ts", "presupuestos/route.ts",
        "ventas/route.ts"],
      "rutas de B1, B2, B3 y la cotización del dólar (IVA y dólares)");
    for (const p of rutas) {
      const src = leer(p);
      const metodos = [...src.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\(/g)].map((m) => m[1]);
      assert.ok(metodos.length, `${p} exporta handlers`);
      for (const m of metodos) {
        const h = handler(src, m);
        assert.match(h, /^export async function \w+\([^)]*\)[^{]*\{\s*const a = await soloAdmin\(\);\s*if \(!a\.ok\) return a\.response;/, `${p} ${m}: soloAdmin primero`);
        if (m !== "GET") assert.ok(h.indexOf("cuerpoMutacion(req)") > h.indexOf("soloAdmin()"), `${p} ${m}: origen, límite y tamaño`);
        assert.ok(!/requireStaffOrAdmin|requireCrmActor|supabaseAdmin/.test(h), `${p} ${m}: sin staff, sin comercial y sin consultas directas`);
      }
    }
    const http = leer("lib/ventasAlquileresHttp.ts");
    assert.match(http, /const a = await requireAdmin\(\);/, "soloAdmin usa requireAdmin");
    assert.match(http, /if \(!isAllowedOrigin\(req\)\) return \{ ok: false, response: forbiddenOrigin\(\) \};/, "cuerpoMutacion controla el origen primero");

    const menu = leer("components/AdminSidebar.tsx");
    assert.match(menu, /label: "Ventas y alquileres",\s*href: "\/admin\/ventas-alquileres",\s*roles: \["admin"\],/, "menú: solo admin");

    // Pantallas: nombres acordados y la nota de importes.
    const pantallas = ["components/ventas-alquileres/Catalogo.tsx", "components/ventas-alquileres/ListaPresupuestos.tsx", "components/ventas-alquileres/EditorPresupuesto.tsx"];
    for (const p of pantallas) {
      const src = leer(p);
      assert.match(src, /<NotaImportes/, `${p}: muestra que los importes se toman tal como se cargan`);
      assert.ok(!/sugerid|presupuestad|negociad[oa] /i.test(src.replace(/\/\/.*$/gm, "")), `${p}: sin «sugerido», «presupuestado» ni «negociado» en pantalla`);
      assert.ok(!/ventasAlquileresServer|ventasAlquileresHttp|supabaseAdmin|next\/headers/.test(src), `${p}: no importa código de servidor`);
    }
    const editor = leer("components/ventas-alquileres/EditorPresupuesto.tsx");
    for (const r of ["precioObjetivo", "gananciaObjetivo", "diferenciaObjetivo", "precioFinal", "gananciaEsperada", "margenResultante"]) {
      assert.ok(editor.includes(`ROTULOS.${r}`), `editor usa ROTULOS.${r}`);
    }
    assert.equal(V.ROTULOS.precioObjetivo, "Precio objetivo");
    assert.equal(V.ROTULOS.gananciaObjetivo, "Ganancia al margen objetivo");
    assert.equal(V.ROTULOS.diferenciaObjetivo, "Diferencia respecto del precio objetivo");
    assert.ok(!/próximamente/.test(editor), "B3: registrar la venta ya está");
    assert.match(editor, /\{puedeVender\(dto\.estado\) \? \(/, "el editor ofrece vender en los estados previstos");
    assert.deepEqual((["borrador", "enviado", "vendido", "descartado"] as const).map(B.puedeVender), [true, true, false, false]);
    assert.match(leer("db/ventas-alquileres.sql"), /if pr\.estado not in \('borrador', 'enviado'\) then\s+raise exception 'presupuesto_no_vendible'/, "las mismas que acepta la base");
    assert.ok(!/va_venta_registrar/.test(editor), "el editor no llama a la base: usa la ruta");
  }
  console.log("OK — (5) cableado: guardas en layout y APIs, mutaciones con origen y límite, menú solo admin, nombres y nota.");

  // ── 6) Aislamiento ────────────────────────────────────────────────────
  {
    const server = leer("lib/ventasAlquileresServer.ts");
    const tablas = [...server.matchAll(/\.from\("([a-z0-9_]+)"\)/g)].map((m) => m[1]);
    assert.ok(tablas.length && tablas.every((t) => t.startsWith("va_")), `solo tablas va_* (${tablas.join(", ")})`);
    const embebidas = [...server.matchAll(/(?:select\(|, |\()([a-z]+_[a-z_]+)\(/g)].map((m) => m[1]).filter((t) => !t.startsWith("va_"));
    assert.deepEqual(embebidas, [], "las relaciones embebidas también son va_*");
    const rpcs = [...walk("app/api/admin/ventas-alquileres"), "lib/ventasAlquileresServer.ts"].flatMap((p) => [...leer(p).matchAll(/rpc(?:<[^(]*>)?\("([a-z_]+)"/g)].map((m) => m[1]));
    // Con el genérico (rpc<Record<…>>("…")) también: son casi todas las llamadas.
    assert.deepEqual([...new Set(rpcs)].sort(), ["va_alquiler_crear", "va_catalogo_gestionar", "va_movimiento_anular", "va_movimiento_corregir",
      "va_movimiento_registrar", "va_operacion_gestionar", "va_presupuesto_estado", "va_presupuesto_guardar", "va_venta_registrar"], "las RPC que usan las rutas: las 9");
    assert.ok(rpcs.length && rpcs.every((n) => n.startsWith("va_")), `solo RPC va_* (${[...new Set(rpcs)].join(", ")})`);
    assert.ok(![...walk("components/ventas-alquileres"), ...walk("app/api/admin/ventas-alquileres")].some((p) => /finanzas|crm/i.test(leer(p).split("\n").filter((l) => /^\s*import /.test(l)).join("\n"))),
      "ni pantallas ni rutas importan Finanzas o el CRM");
    assert.ok(existsSync("lib/ventasAlquileres.ts") && !/^\s*import\s/m.test(leer("lib/ventasAlquileres.ts")), "el cálculo sigue sin imports");
  }
  console.log("OK — (6) aislamiento: solo tablas y RPC va_*; ni Finanzas ni CRM.");

  console.log("OK — ventasAlquileres B1 puro: mensajes, campos, estados, middleware, cableado y aislamiento.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
