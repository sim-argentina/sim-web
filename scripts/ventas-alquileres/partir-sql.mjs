// Parte un archivo SQL del módulo en tramos para aplicarlo por el MCP de Supabase
// (apply_migration), uno por sección del archivo («-- ── N. …»), en orden.
//
//   node scripts/ventas-alquileres/partir-sql.mjs <carpeta-de-salida> [archivo] [prefijo]
//
// Sin archivo: db/ventas-alquileres.sql con el prefijo ventas_alquileres (tramos _01 … _11).
// IVA y dólares: db/ventas-alquileres-iva-usd.sql con el prefijo ventas_iva_usd.
//
// Comprueba antes de escribir:
//   · que los tramos, unidos, son el archivo exacto (byte a byte);
//   · que ningún corte cae dentro de un cuerpo $fn$ … $fn$ ni $do$ … $do$;
// e imprime el tamaño y el md5 de cada tramo. No toca ninguna base.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const salida = process.argv[2];
const archivo = process.argv[3] ?? "db/ventas-alquileres.sql";
const prefijo = process.argv[4] ?? "ventas_alquileres";
if (!salida || !/^[a-z][a-z0-9_]*$/.test(prefijo)) {
  console.error("Uso: node scripts/ventas-alquileres/partir-sql.mjs <carpeta-de-salida> [archivo] [prefijo]");
  process.exit(2);
}
const texto = readFileSync(archivo, "utf8");
const lineas = texto.split("\n");
const cortes = lineas.map((l, i) => (/^-- ── \d+\. /.test(l) ? i : -1)).filter((i) => i >= 0);
if (cortes.length < 2) throw new Error("no se encontraron las secciones «-- ── N.»");
// El primer tramo incluye el encabezado del archivo.
const inicios = [0, ...cortes.slice(1)];
const tramos = inicios.map((ini, k) => lineas.slice(ini, k + 1 < inicios.length ? inicios[k + 1] : lineas.length).join("\n"));
const unido = tramos.join("\n");
if (unido !== texto) throw new Error("los tramos unidos no son el archivo original");
for (const [k, t] of tramos.entries()) {
  for (const marca of ["$fn$", "$do$"]) {
    if (t.split(marca).length % 2 === 0) throw new Error(`el tramo ${k + 1} corta un cuerpo ${marca}`);
  }
}
mkdirSync(salida, { recursive: true });
const md5 = (s) => createHash("md5").update(s).digest("hex");
console.log(`${archivo}: ${Buffer.byteLength(texto)} bytes, md5 ${md5(texto)}, ${tramos.length} tramos`);
for (const [k, t] of tramos.entries()) {
  const nombre = `${prefijo}_${String(k + 1).padStart(2, "0")}.sql`;
  writeFileSync(join(salida, nombre), t.endsWith("\n") ? t : `${t}\n`);
  const titulo = (t.split("\n").find((l) => /^-- ── \d+\. /.test(l)) ?? "-- encabezado y 1. Tablas").replace(/^-- ── /, "").replace(/ ─+$/, "");
  console.log(`${nombre}  ${String(Buffer.byteLength(t)).padStart(6)} bytes  md5 ${md5(t)}  ${titulo}`);
}
