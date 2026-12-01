// Ventas y alquileres · B0 — cálculo puro (sin base ni red).
//
// Importes en CENTAVOS enteros. Toda cuenta que multiplica o suma (líneas, precio
// objetivo, márgenes, totales de un resumen) se hace en BigInt y vuelve a number
// solo cuando el resultado cabe en el rango admitido: así ninguna cuenta intermedia
// pasa de Number.MAX_SAFE_INTEGER (2^53 − 1), ni siquiera con el máximo de cada campo.
//
// La foto que se guarda de cada presupuesto (costo_total, precio_objetivo,
// precio_total) la calcula la base con public.va_calcular (db/ventas-alquileres.sql).
// Esta copia sirve para la vista previa en vivo y para los resúmenes; la prueba de
// contrato (lib/ventasAlquileres.integration.ts) exige que las dos den lo mismo al
// centavo, con los mismos códigos de error.
//
// Independiente de Finanzas y de los demás circuitos comerciales: este archivo no
// importa nada y nada de esto lee ni escribe fin_*, crm_*, colectivo_* ni empresa_*.
// Los importes se toman tal como se cargan. El único impuesto que se calcula es el 21 % de
// IVA donde se marca «Agregar IVA» (de compra, que integra el costo, o de venta, aparte del
// precio sin IVA); no es una liquidación impositiva. Los productos pueden estar en dólares:
// se pasan a pesos con la cotización guardada en cada presupuesto.
// Definiciones: docs/ventas-alquileres/diseno.md y docs/ventas-alquileres/iva-usd.md.

export type Centavos = number;

// ── Límites (los mismos que valida la base) ─────────────────────────────────
/** $ 9.999.999.999,99: el máximo de numeric(12,2). */
export const IMPORTE_MAXIMO: Centavos = 999_999_999_999;
/** Margen objetivo en centésimas de punto (puntos básicos): 0 a 90 %, dos decimales. */
export const MARGEN_MAXIMO_BP = 9_000;
export const MARGEN_INICIAL_BP = 1_500;
export const CANTIDAD_MAXIMA = 999;
export const LINEAS_MAXIMAS = 200;
export const SIMULADORES_MAXIMOS = 50;
/** Ingresos o costos que se pueden cargar juntos al registrar una venta. */
export const MOVIMIENTOS_POR_CARGA = 50;

/** IVA de compra y de venta: 21 %. */
export const IVA_PORCENTAJE = 21;
/** Una cotización consultada hace más de esto solo se usa en un presupuesto con confirmación (la misma regla que la base). */
export const VIGENCIA_COTIZACION_MINUTOS = 15;
/** Rango de cotización del dólar que se acepta como lectura válida (pesos por dólar; el mismo que la base). */
export const COTIZACION_MINIMA: Centavos = 10_000;
export const COTIZACION_MAXIMA: Centavos = 10_000_000;

/** Indicación única para formularios y fichas: qué hace el módulo con los impuestos. */
export const NOTA_IMPORTES =
  "Importes tal como los cargás. Solo se suma el 21 % de IVA donde marcás «Agregar IVA»: es una referencia para presupuestar y cobrar, no una liquidación de impuestos.";

const MAX = BigInt(IMPORTE_MAXIMO);
const SEGURO = BigInt(Number.MAX_SAFE_INTEGER);

/** BigInt → number, solo si es exacto (si no, es un error de programación o de datos). */
function aNumero(b: bigint): number {
  if (b > SEGURO || b < -SEGURO) throw new RangeError("Cifra fuera del rango seguro de JavaScript.");
  return Number(b);
}

const esCentavos = (v: unknown, minimo = 0): v is number =>
  Number.isSafeInteger(v) && (v as number) >= minimo && (v as number) <= IMPORTE_MAXIMO;

// ── Importes y porcentajes: lectura y escritura ─────────────────────────────
/**
 * Importe escrito por una persona → centavos (null si no se entiende o es ambiguo).
 * Como se escribe en Argentina: la coma separa los centavos y el punto los miles
 * ("150.000", "150.000,50"); sin coma, un punto seguido de 1 o 2 cifras es decimal
 * ("150000.5"). Hasta 10 cifras enteras, como la base. Sin signo: nunca negativo.
 */
export function leerImporte(texto: string): Centavos | null {
  const t = String(texto ?? "").replace(/u\$s|us\$|usd|\$|ars|\s/gi, "");
  if (!t) return null;
  let entero: string;
  let dec = "";
  if (t.includes(",")) {
    const m = /^(\d{1,3}(?:\.\d{3})+|\d+),(\d{1,2})$/.exec(t);
    if (!m) return null;
    entero = m[1].replace(/\./g, "");
    dec = m[2];
  } else if (t.includes(".")) {
    if (/^\d{1,3}(?:\.\d{3})+$/.test(t)) entero = t.replace(/\./g, "");
    else {
      const m = /^(\d+)\.(\d{1,2})$/.exec(t);
      if (!m) return null;
      entero = m[1];
      dec = m[2];
    }
  } else if (/^\d+$/.test(t)) entero = t;
  else return null;
  entero = entero.replace(/^0+(?=\d)/, "");
  if (entero.length > 10) return null;
  return Number(entero) * 100 + Number(dec.padEnd(2, "0"));
}

/** Valor que devuelve la base (numeric como número o texto) → centavos. */
export function aCentavos(v: number | string | null | undefined): Centavos | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) : null;
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(v.trim());
  if (!m) return null;
  const c = Number(m[2]) * 100 + Number((m[3] ?? "0").padEnd(2, "0"));
  return m[1] ? -c : c;
}

/** Centavos → "123456.78", la forma que aceptan las RPC. */
export function textoImporte(c: Centavos): string {
  if (!Number.isSafeInteger(c) || c < 0) throw new RangeError("Importe inválido.");
  return `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, "0")}`;
}

/**
 * Porcentaje escrito por una persona → puntos básicos (15 % = 1500). Acepta "15",
 * "15,5", "15.25" y "15 %"; de 0 a 90 con hasta dos decimales. 100 % dividiría por cero.
 */
export function leerPorcentaje(texto: string): number | null {
  const t = String(texto ?? "").replace(/%|\s/g, "");
  const m = /^(\d{1,2})(?:[.,](\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const bp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bp <= MARGEN_MAXIMO_BP ? bp : null;
}

/** Puntos básicos → "15.00", la forma que aceptan las RPC. */
export function textoMargen(bp: number): string {
  if (!Number.isInteger(bp) || bp < 0 || bp > MARGEN_MAXIMO_BP) throw new RangeError("Margen inválido.");
  return `${Math.trunc(bp / 100)}.${String(bp % 100).padStart(2, "0")}`;
}

/** Cantidad escrita por una persona → entero de 1 a 999. */
export function leerCantidad(texto: string): number | null {
  const t = String(texto ?? "").trim();
  if (!/^\d{1,3}$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= CANTIDAD_MAXIMA ? n : null;
}

const F_PESOS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const F_PESOS_CENTAVOS = new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const F_ENTERO = new Intl.NumberFormat("es-AR", { maximumFractionDigits: 0 });

/** "$ 150.000" (o "$ 150.000,50" si tiene centavos); negativos con signo. */
export function formatoPesos(c: Centavos | null): string {
  if (c === null) return "—";
  return (c % 100 === 0 ? F_PESOS : F_PESOS_CENTAVOS).format(c / 100);
}

/** Décimas de punto → "12,1 %"; sin precio, "—". */
export function formatoMargen(decimas: number | null): string {
  if (decimas === null) return "—";
  const a = Math.abs(decimas);
  return `${decimas < 0 ? "−" : ""}${F_ENTERO.format(Math.trunc(a / 10))},${a % 10} %`;
}

const F_DOLARES = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const F_DOLARES_CENTAVOS = new Intl.NumberFormat("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** "US$ 1.210" (o "US$ 1.210,50"). */
export function formatoDolares(c: Centavos | null): string {
  if (c === null) return "—";
  return `${c < 0 ? "−" : ""}US$ ${(c % 100 === 0 ? F_DOLARES : F_DOLARES_CENTAVOS).format(Math.abs(c) / 100)}`;
}
/** Un importe en su moneda. */
export const formatoMoneda = (c: Centavos | null, moneda: Moneda) => (moneda === "USD" ? formatoDolares(c) : formatoPesos(c));

/** Diferencia en décimas de punto → "−2,4 puntos". */
export function formatoPuntos(decimas: number | null): string {
  if (decimas === null) return "—";
  const a = Math.abs(decimas);
  const signo = decimas < 0 ? "−" : decimas > 0 ? "+" : "";
  return `${signo}${F_ENTERO.format(Math.trunc(a / 10))},${a % 10} ${a === 10 ? "punto" : "puntos"}`;
}

// ── Aritmética exacta ───────────────────────────────────────────────────────
/** n / d redondeado al entero más cercano; las mitades se alejan del cero. d > 0. */
function dividirRedondeado(n: bigint, d: bigint): bigint {
  return n >= 0n ? (2n * n + d) / (2n * d) : -((-2n * n + d) / (2n * d));
}

// ── IVA y dólares (la misma definición que va_con_iva_compra, va_a_pesos, va_iva_venta y va_cobro_iva) ──
export type Moneda = "ARS" | "USD";
export const esMoneda = (v: unknown): v is Moneda => v === "ARS" || v === "USD";

/** Costo en la moneda del producto: la base, o base + 21 % de IVA de compra (al centavo, mitades hacia arriba). */
export function conIvaCompra(base: Centavos, iva: boolean): Centavos {
  if (!Number.isSafeInteger(base) || base < 0) throw new RangeError("Importe base inválido.");
  return iva ? aNumero(dividirRedondeado(BigInt(base) * 121n, 100n)) : base;
}

/** Dólares a pesos con una cotización (pesos por dólar, en centavos), al centavo. */
export function aPesos(dolares: Centavos, cotizacion: Centavos): Centavos {
  if (!Number.isSafeInteger(dolares) || dolares < 0) throw new RangeError("Importe en dólares inválido.");
  if (!Number.isSafeInteger(cotizacion) || cotizacion <= 0) throw new RangeError("Cotización inválida.");
  return aNumero(dividirRedondeado(BigInt(dolares) * BigInt(cotizacion), 100n));
}

/** IVA de venta: 21 % del precio de venta sin IVA, al centavo. */
export function ivaDeVenta(precioSinIva: Centavos): Centavos {
  if (!Number.isSafeInteger(precioSinIva) || precioSinIva < 0) throw new RangeError("Precio inválido.");
  return aNumero(dividirRedondeado(BigInt(precioSinIva) * BigInt(IVA_PORCENTAJE), 100n));
}

/**
 * Parte de IVA de lo cobrado: IVA × cobrado / total, redondeada al centavo SOBRE LO ACUMULADO.
 * Con todo cobrado da exactamente el IVA; sin IVA, 0.
 */
export function cobroIva(cobrado: Centavos, total: Centavos, iva: Centavos): Centavos {
  if (total <= 0 || iva <= 0 || cobrado <= 0) return 0;
  return aNumero(dividirRedondeado(BigInt(cobrado) * BigInt(iva), BigInt(total)));
}

/**
 * Desglose de cada cobro en base e IVA, en el orden en que se cobró: la parte de IVA de cada uno es
 * la diferencia entre lo acumulado con él y sin él. Así la suma da cobroIva del total cobrado (y,
 * con todo cobrado, exactamente el IVA), aunque haya anulaciones o correcciones en el medio.
 */
export function desgloseCobros<T extends { importe: Centavos }>(cobros: readonly T[], total: Centavos, iva: Centavos): Array<T & { base: Centavos; iva: Centavos }> {
  let acumulado = 0;
  let ivaAcumulado = 0;
  return cobros.map((c) => {
    acumulado += c.importe;
    const ivaHasta = cobroIva(acumulado, total, iva);
    const parte = ivaHasta - ivaAcumulado;
    ivaAcumulado = ivaHasta;
    return { ...c, base: c.importe - parte, iva: parte };
  });
}

/** Una línea del presupuesto en su moneda: cantidad, importe base unitario y si agrega el 21 % de IVA de compra. */
export type LineaPresupuesto = { cantidad: number; moneda: Moneda; importeBase: Centavos; ivaCompra: boolean };
export type LineaEnPesos = {
  /** Costo unitario en la moneda de la línea (base + IVA si corresponde). */
  costoMoneda: Centavos;
  /** Costo unitario en pesos (el que suma a los costos del presupuesto). */
  costoUnitario: Centavos;
  /** Base unitaria en pesos y la parte de IVA de compra (costoUnitario − basePesos). */
  basePesos: Centavos;
  ivaCompraUnitario: Centavos;
};

/**
 * Las líneas en pesos con la cotización del presupuesto (la misma regla y los mismos códigos de
 * error que va_presupuesto_guardar): primero los importes de cada línea, después la cotización
 * (sin ella, una línea en dólares no se puede calcular: «cotizacion_requerida») y por último la
 * conversión, cada unidad al centavo.
 */
export function lineasEnPesos(lineas: readonly LineaPresupuesto[], cotizacion: Centavos | null):
  Resultado<{ lineas: LineaEnPesos[]; ivaCompra: Centavos; hayDolares: boolean; costoDolares: Centavos }> {
  const mal = (error: string) => ({ ok: false as const, error });
  if (!Array.isArray(lineas) || lineas.length > LINEAS_MAXIMAS) return mal("datos_invalidos:items");
  let hayDolares = false;
  for (const [i, l] of lineas.entries()) {
    if (!Number.isInteger(l?.cantidad) || l.cantidad < 1 || l.cantidad > CANTIDAD_MAXIMA) return mal(`datos_invalidos:items[${i + 1}].cantidad`);
    if (!esMoneda(l.moneda)) return mal(`datos_invalidos:items[${i + 1}].moneda`);
    if (!esCentavos(l.importeBase)) return mal(`datos_invalidos:items[${i + 1}].importe_base`);
    if (typeof l.ivaCompra !== "boolean") return mal(`datos_invalidos:items[${i + 1}].iva_compra`);
    if (conIvaCompra(l.importeBase, l.ivaCompra) > IMPORTE_MAXIMO) return mal(`datos_invalidos:items[${i + 1}].importe_base`);
    hayDolares ||= l.moneda === "USD";
  }
  if (hayDolares && cotizacion === null) return mal("cotizacion_requerida");
  const out: LineaEnPesos[] = [];
  let ivaCompra = 0n;
  let costoDolares = 0n;
  for (const [i, l] of lineas.entries()) {
    const costoMoneda = conIvaCompra(l.importeBase, l.ivaCompra);
    const costoUnitario = l.moneda === "USD" ? aPesos(costoMoneda, cotizacion!) : costoMoneda;
    const basePesos = l.moneda === "USD" ? aPesos(l.importeBase, cotizacion!) : l.importeBase;
    if (costoUnitario > IMPORTE_MAXIMO) return mal(`datos_invalidos:items[${i + 1}].importe_base`);
    ivaCompra += BigInt(l.cantidad) * BigInt(costoUnitario - basePesos);
    if (l.moneda === "USD") costoDolares += BigInt(l.cantidad) * BigInt(costoMoneda);
    out.push({ costoMoneda, costoUnitario, basePesos, ivaCompraUnitario: costoUnitario - basePesos });
  }
  if (ivaCompra > MAX || costoDolares > SEGURO) return mal("fuera_de_rango:costo_total");
  return { ok: true, valor: { lineas: out, ivaCompra: aNumero(ivaCompra), hayDolares, costoDolares: aNumero(costoDolares) } };
}

/** Margen en décimas de punto: ganancia / precio × 100, redondeado a un decimal. Sin precio, null. */
export function margenDecimas(ganancia: Centavos, precio: Centavos): number | null {
  if (!(precio > 0)) return null;
  return aNumero(dividirRedondeado(BigInt(ganancia) * 1000n, BigInt(precio)));
}

/**
 * PRECIO OBJETIVO: el que da el margen objetivo SOBRE EL PRECIO, costo / (1 − m/100),
 * redondeado hacia arriba al peso entero, así el margen nunca queda debajo del
 * objetivo. Es el menor precio en pesos enteros con (precio − costo) / precio ≥ m.
 * En aritmética entera: pesos = ⌈costo_centavos × 100 / (10000 − bp)⌉.
 * Devuelve centavos en BigInt: con el máximo de costo y 90 % no entra en number seguro.
 */
export function precioObjetivo(costo: Centavos, margenBp: number): bigint {
  if (!Number.isSafeInteger(costo) || costo < 0) throw new RangeError("Costo inválido.");
  if (!Number.isInteger(margenBp) || margenBp < 0 || margenBp > MARGEN_MAXIMO_BP) throw new RangeError("Margen inválido.");
  const a = BigInt(costo) * 100n;
  const b = BigInt(10_000 - margenBp);
  return ((a + b - 1n) / b) * 100n;
}

// ── Presupuesto ─────────────────────────────────────────────────────────────
/** Costo estimado del servicio y su cobro al cliente: null = incluido en el precio; 0 = sin cargo. */
export type Servicio = { costo: Centavos; cobro: Centavos | null };
export type LineaCosto = { cantidad: number; costoUnitario: Centavos };
export type EntradaPresupuesto = {
  lineas: readonly LineaCosto[];
  traslado: Servicio;
  instalacion: Servicio;
  margenBp: number;
  /** Precio final del presupuesto SIN IVA (opcional: negociación, redondeo o ajuste). Sin él, el total es el precio objetivo. */
  precioFinal: Centavos | null;
  /** «Agregar IVA a la venta (+21 %)»: aparte del precio sin IVA, una sola vez sobre todo el precio. */
  ivaVenta?: boolean;
};

export type Aviso = "sin_costos" | "bajo_objetivo" | "perdida" | "equipos_bajo_costo";
export const TEXTO_AVISO: Record<Aviso, string> = {
  sin_costos: "Todavía no hay costos: el precio objetivo es $ 0.",
  bajo_objetivo: "El margen queda debajo del objetivo.",
  perdida: "El precio no cubre los costos: hay pérdida.",
  equipos_bajo_costo: "Los equipos quedan por debajo de su costo: la ganancia sale de traslado e instalación.",
};

export type CalculoPresupuesto = {
  /** Σ cantidad × costo unitario (componentes y conceptos manuales). */
  costoLineas: Centavos;
  costoServicios: Centavos;
  /** Costos totales estimados: líneas + traslado + instalación, cada uno una sola vez. */
  costoTotal: Centavos;
  /** Precio objetivo: el que da el margen objetivo sobre el total. */
  precioObjetivo: Centavos;
  /** Precio de venta SIN IVA: el precio final del presupuesto si se cargó; si no, el precio objetivo. Base de la ganancia y del margen. */
  precioTotal: Centavos;
  conPrecioFinal: boolean;
  /** IVA de venta (0 sin «Agregar IVA a la venta») y lo que paga el cliente. */
  ivaVenta: Centavos;
  totalCliente: Centavos;
  /** Suma de los cobros con importe fijo (los incluidos valen 0 acá). */
  cobroServiciosFijos: Centavos;
  /** Lo que ve el cliente como equipos: total − cobros fijos. El margen es sobre el total. */
  precioEquipos: Centavos;
  ganancia: Centavos;
  margenDecimas: number | null;
  avisos: Aviso[];
};

export type Resultado<T> = { ok: true; valor: T } | { ok: false; error: string };

/**
 * Cálculo del presupuesto. Los errores usan los MISMOS códigos que la base
 * (datos_invalidos:<campo>, fuera_de_rango:<campo>, servicios_superan_total) y se
 * revisan en el mismo orden, así un dato inválido da el mismo mensaje en los dos lados.
 */
export function calcularPresupuesto(e: EntradaPresupuesto): Resultado<CalculoPresupuesto> {
  const mal = (error: string): Resultado<CalculoPresupuesto> => ({ ok: false, error });
  if (!Array.isArray(e.lineas) || e.lineas.length > LINEAS_MAXIMAS) return mal("datos_invalidos:items");
  let lineas = 0n;
  for (const [i, l] of e.lineas.entries()) {
    if (!Number.isInteger(l?.cantidad) || l.cantidad < 1 || l.cantidad > CANTIDAD_MAXIMA) return mal(`datos_invalidos:items[${i + 1}].cantidad`);
    if (!esCentavos(l.costoUnitario)) return mal(`datos_invalidos:items[${i + 1}].costo_unitario`);
    lineas += BigInt(l.cantidad) * BigInt(l.costoUnitario);
  }
  if (!esCentavos(e.traslado?.costo)) return mal("datos_invalidos:traslado_costo");
  if (!esCentavos(e.instalacion?.costo)) return mal("datos_invalidos:instalacion_costo");
  if (e.traslado.cobro !== null && !esCentavos(e.traslado.cobro)) return mal("datos_invalidos:traslado_cobro");
  if (e.instalacion.cobro !== null && !esCentavos(e.instalacion.cobro)) return mal("datos_invalidos:instalacion_cobro");
  if (!Number.isInteger(e.margenBp) || e.margenBp < 0 || e.margenBp > MARGEN_MAXIMO_BP) return mal("datos_invalidos:margen_objetivo");
  if (e.precioFinal !== null && !esCentavos(e.precioFinal, 1)) return mal("datos_invalidos:precio_final");
  if (e.ivaVenta !== undefined && typeof e.ivaVenta !== "boolean") return mal("datos_invalidos:iva_venta");

  const servicios = BigInt(e.traslado.costo) + BigInt(e.instalacion.costo);
  const costoTotal = lineas + servicios;
  if (costoTotal > MAX) return mal("fuera_de_rango:costo_total");
  const objetivo = precioObjetivo(Number(costoTotal), e.margenBp);
  if (objetivo > MAX) return mal("fuera_de_rango:precio_objetivo");
  const total = e.precioFinal === null ? objetivo : BigInt(e.precioFinal);
  const fijos = BigInt(e.traslado.cobro ?? 0) + BigInt(e.instalacion.cobro ?? 0);
  if (fijos > total) return mal("servicios_superan_total");
  const iva = e.ivaVenta ? BigInt(ivaDeVenta(aNumero(total))) : 0n;
  if (total + iva > MAX) return mal("fuera_de_rango:total_cliente");

  const ganancia = total - costoTotal;
  const avisos: Aviso[] = [];
  if (costoTotal === 0n) avisos.push("sin_costos");
  if (total > 0n && ganancia * 10_000n < BigInt(e.margenBp) * total) avisos.push("bajo_objetivo");
  if (ganancia < 0n) avisos.push("perdida");
  const hayFijos = e.traslado.cobro !== null || e.instalacion.cobro !== null;
  if (hayFijos && total - fijos < lineas) avisos.push("equipos_bajo_costo");

  return {
    ok: true,
    valor: {
      costoLineas: aNumero(lineas),
      costoServicios: aNumero(servicios),
      costoTotal: aNumero(costoTotal),
      precioObjetivo: aNumero(objetivo),
      precioTotal: aNumero(total),
      conPrecioFinal: e.precioFinal !== null,
      ivaVenta: aNumero(iva),
      totalCliente: aNumero(total + iva),
      cobroServiciosFijos: aNumero(fijos),
      precioEquipos: aNumero(total - fijos),
      ganancia: aNumero(ganancia),
      margenDecimas: margenDecimas(aNumero(ganancia), aNumero(total)),
      avisos,
    },
  };
}

/** Los datos de cálculo como los recibe public.va_calcular (y la parte numérica de va_presupuesto_guardar). */
export function datosCalculoParaRpc(e: EntradaPresupuesto): Record<string, unknown> {
  return {
    items: e.lineas.map((l) => ({ cantidad: l.cantidad, costo_unitario: textoImporte(l.costoUnitario) })),
    traslado_costo: textoImporte(e.traslado.costo),
    traslado_cobro: e.traslado.cobro === null ? null : textoImporte(e.traslado.cobro),
    instalacion_costo: textoImporte(e.instalacion.costo),
    instalacion_cobro: e.instalacion.cobro === null ? null : textoImporte(e.instalacion.cobro),
    margen_objetivo: textoMargen(e.margenBp),
    precio_final: e.precioFinal === null ? null : textoImporte(e.precioFinal),
    ...(e.ivaVenta === undefined ? {} : { iva_venta: e.ivaVenta }),
  };
}

// ── Operación (venta o evento de alquiler) ──────────────────────────────────
export type TipoOperacion = "venta" | "alquiler";
export type EstadoOperacion = "en_curso" | "finalizada";
export const TEXTO_ESTADO: Record<TipoOperacion, Record<EstadoOperacion, string>> = {
  venta: { en_curso: "En curso", finalizada: "Finalizada" },
  alquiler: { en_curso: "En curso", finalizada: "Finalizado" },
};
export type TipoMovimiento = "ingreso" | "costo";
export type MovimientoCifra = { tipo: TipoMovimiento; importe: Centavos; anulado: boolean };

export type EntradaOperacion = {
  /** Venta: la venta SIN IVA (base de la ganancia). Alquiler: lo acordado (sin IVA). */
  importeAcordado: Centavos;
  /** Solo ventas: «Agregar IVA a la venta (+21 %)». Los cobros y el pendiente van contra el total con IVA. */
  ivaVenta?: boolean;
  /** Venta: la copia del costo total del presupuesto. Alquiler: opcional. */
  costoEstimado: Centavos | null;
  /**
   * Solo venta: la copia del PRECIO OBJETIVO del presupuesto (el que daba el margen
   * objetivo). El precio final guardado en el presupuesto y el importe acordado de la
   * venta se conservan aparte; la diferencia con este precio puede incluir negociación,
   * redondeos o ajustes anteriores al envío.
   */
  precioObjetivo: Centavos | null;
  estado: EstadoOperacion;
  movimientos: readonly MovimientoCifra[];
};

export type CifrasOperacion = {
  /** Venta sin IVA (o lo acordado de un alquiler): la base de la ganancia y del margen. */
  acordado: Centavos;
  /** IVA de venta (0 sin IVA) y el total al cliente = acordado + IVA: lo que se cobra. */
  ivaVenta: Centavos;
  totalCliente: Centavos;
  /** Σ ingresos vigentes (total cobrado, con su IVA). */
  cobrado: Centavos;
  /** Parte de IVA de lo cobrado (proporcional, redondeada sobre lo acumulado) y lo cobrado sin IVA. */
  cobradoIva: Centavos;
  cobradoSinIva: Centavos;
  /** total al cliente − cobrado. Se muestra siempre, también en una operación finalizada. */
  pendiente: Centavos;
  /** Σ costos vigentes. */
  costosReales: Centavos;
  /** Resultado económico: acordado − costos reales. No depende de lo cobrado. */
  resultado: Centavos;
  margenRealDecimas: number | null;
  /** En curso: el resultado es provisional (los costos reales pueden no estar completos). */
  provisional: boolean;
  conSaldoPendiente: boolean;
  /** Contra lo esperado al vender o al contratar (solo con costo estimado). */
  esperado: {
    costoEstimado: Centavos;
    /** acordado − costo estimado. */
    ganancia: Centavos;
    margenDecimas: number | null;
    /** resultado − ganancia esperada (negativo = peor que lo esperado). */
    diferencia: Centavos;
    /** costo estimado − costos reales (negativo = se gastó más). */
    diferenciaCostos: Centavos;
    diferenciaMargenDecimas: number | null;
  } | null;
  /** Solo venta: contra el precio objetivo del presupuesto original. */
  objetivo: {
    /** Precio objetivo. */
    precio: Centavos;
    /** Ganancia al margen objetivo: precio objetivo − costo estimado. */
    ganancia: Centavos;
    margenDecimas: number | null;
    /** Diferencia respecto del precio objetivo: acordado − precio objetivo (negociación, redondeos o ajustes previos al envío). */
    diferenciaPrecio: Centavos;
    /** resultado − ganancia al margen objetivo. */
    diferencia: Centavos;
    diferenciaMargenDecimas: number | null;
  } | null;
};

/** Nombres para pantallas e informes (una sola forma de llamarlos). */
export const ROTULOS = {
  precioObjetivo: "Precio objetivo",
  gananciaObjetivo: "Ganancia al margen objetivo",
  diferenciaObjetivo: "Diferencia respecto del precio objetivo",
  precioFinal: "Precio final",
  importeAcordado: "Importe acordado",
  gananciaEsperada: "Ganancia esperada",
  margenResultante: "Margen resultante",
  // IVA de venta: siempre por separado, sin presentarlo como una liquidación a pagar.
  ventaSinIva: "Venta sin IVA",
  ivaVenta: "IVA de venta",
  totalCliente: "Total a cobrar al cliente",
  totalCobrado: "Total cobrado",
  cobradoSinIva: "Cobrado sin IVA",
  agregarIvaVenta: "Agregar IVA a la venta (+21 %)",
  agregarIvaCompra: "Agregar IVA (+21 %)",
} as const;

/** Cifras de una operación a partir de su acuerdo y sus movimientos (los anulados no suman). */
export function cifrasOperacion(e: EntradaOperacion): CifrasOperacion {
  if (!esCentavos(e.importeAcordado, 1)) throw new RangeError("Importe acordado inválido.");
  if (e.ivaVenta !== undefined && typeof e.ivaVenta !== "boolean") throw new RangeError("IVA de venta inválido.");
  if (e.costoEstimado !== null && !esCentavos(e.costoEstimado)) throw new RangeError("Costo estimado inválido.");
  if (e.precioObjetivo !== null && !esCentavos(e.precioObjetivo, 1)) throw new RangeError("Precio objetivo inválido.");
  let cobrado = 0n;
  let costos = 0n;
  for (const m of e.movimientos) {
    if (!esCentavos(m.importe, 1)) throw new RangeError("Importe de movimiento inválido.");
    if (m.anulado) continue;
    if (m.tipo === "ingreso") cobrado += BigInt(m.importe);
    else if (m.tipo === "costo") costos += BigInt(m.importe);
    else throw new RangeError("Tipo de movimiento inválido.");
  }
  const A = BigInt(e.importeAcordado);
  const iva = e.ivaVenta ? ivaDeVenta(e.importeAcordado) : 0;
  const total = A + BigInt(iva);
  const resultado = A - costos;
  const n = (b: bigint) => aNumero(b);
  const cobradoIva = cobroIva(n(cobrado), n(total), iva);

  let esperado: CifrasOperacion["esperado"] = null;
  if (e.costoEstimado !== null) {
    const ganancia = A - BigInt(e.costoEstimado);
    esperado = {
      costoEstimado: e.costoEstimado,
      ganancia: n(ganancia),
      margenDecimas: margenDecimas(n(ganancia), e.importeAcordado),
      diferencia: n(resultado - ganancia),
      diferenciaCostos: n(BigInt(e.costoEstimado) - costos),
      // Mismo denominador (el acordado): la diferencia de márgenes es diferencia / acordado.
      diferenciaMargenDecimas: margenDecimas(n(resultado - ganancia), e.importeAcordado),
    };
  }

  let objetivo: CifrasOperacion["objetivo"] = null;
  if (e.precioObjetivo !== null && e.costoEstimado !== null) {
    const P = BigInt(e.precioObjetivo);
    const ganancia = P - BigInt(e.costoEstimado);
    // r/A − g/P con denominadores distintos: (r·P − g·A) / (A·P), exacto en BigInt.
    const difMargen = dividirRedondeado((resultado * P - ganancia * A) * 1000n, A * P);
    objetivo = {
      precio: e.precioObjetivo,
      ganancia: n(ganancia),
      margenDecimas: margenDecimas(n(ganancia), e.precioObjetivo),
      diferenciaPrecio: n(A - P),
      diferencia: n(resultado - ganancia),
      diferenciaMargenDecimas: aNumero(difMargen),
    };
  }

  return {
    acordado: e.importeAcordado,
    ivaVenta: iva,
    totalCliente: n(total),
    cobrado: n(cobrado),
    cobradoIva,
    cobradoSinIva: n(cobrado) - cobradoIva,
    pendiente: n(total - cobrado),
    costosReales: n(costos),
    resultado: n(resultado),
    margenRealDecimas: margenDecimas(n(resultado), e.importeAcordado),
    provisional: e.estado === "en_curso",
    conSaldoPendiente: total - cobrado > 0n,
    esperado,
    objetivo,
  };
}

// ── Resúmenes ───────────────────────────────────────────────────────────────
// Fecha de cada resumen: la de la OPERACIÓN (venta: fecha de venta; alquiler: fecha
// del evento). Cobrado y costos son todo lo cargado hasta hoy en las operaciones del
// período, no la caja por fecha de movimiento (eso es Finanzas). Solo entran
// operaciones vigentes: un presupuesto (borrador, enviado o descartado) no es una venta.

export type OperacionDeResumen = { fecha: string; anulada: boolean; cifras: CifrasOperacion };
export type Periodo = { desde: string; hasta: string };

export type Resumen = {
  cantidad: number;
  finalizadas: number;
  enCurso: number;
  /** Σ venta sin IVA (o acordado de los alquileres): la base de los resultados. */
  acordado: Centavos;
  /** Σ IVA de venta, Σ total al cliente y cuántas llevan IVA. Todo en pesos. */
  ivaVenta: Centavos;
  totalCliente: Centavos;
  conIva: number;
  cobrado: Centavos;
  cobradoIva: Centavos;
  cobradoSinIva: Centavos;
  /** Σ (total al cliente − cobrado). */
  pendiente: Centavos;
  /** Parte del pendiente que corresponde a operaciones ya finalizadas. */
  pendienteEnFinalizadas: Centavos;
  costosReales: Centavos;
  /** Resultado de las finalizadas (final) y de las en curso (provisional), siempre separados. */
  resultadoFinal: Centavos;
  resultadoProvisional: Centavos;
  /** Margen real ponderado de las finalizadas: Σ resultado / Σ acordado. */
  margenFinalDecimas: number | null;
  /** Solo las operaciones con costo estimado (en alquileres puede ser una parte). */
  esperado: {
    operaciones: number;
    costosEstimados: Centavos;
    ganancia: Centavos;
    /** La comparación con lo real, solo donde lo real es final. */
    finalizadas: { operaciones: number; ganancia: Centavos; resultado: Centavos; diferencia: Centavos };
  };
  /** Solo ventas: contra el precio objetivo de sus presupuestos, siempre sobre conjuntos equivalentes. */
  objetivo: {
    operaciones: number;
    /** Ganancia al margen objetivo de esas ventas. */
    ganancia: Centavos;
    /** Σ precio objetivo y Σ acordado de las MISMAS ventas: la diferencia respecto del precio objetivo. */
    precio: Centavos;
    acordado: Centavos;
    diferenciaPrecio: Centavos;
    /** Resultado contra la ganancia al margen objetivo, solo donde el resultado es final. */
    finalizadas: { operaciones: number; ganancia: Centavos; resultado: Centavos; diferencia: Centavos };
  };
};

const FECHA_RE = /^\d{4}-\d{2}-\d{2}$/;
/** YYYY-MM-DD que existe en el calendario. */
export function esFechaValida(s: unknown): s is string {
  if (typeof s !== "string" || !FECHA_RE.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}
export const periodoValido = (p: Periodo): boolean => esFechaValida(p.desde) && esFechaValida(p.hasta) && p.desde <= p.hasta;

export function resumir(operaciones: readonly OperacionDeResumen[], periodo: Periodo): Resumen {
  if (!periodoValido(periodo)) throw new RangeError("Período inválido.");
  const s = {
    cantidad: 0, finalizadas: 0, enCurso: 0, acordado: 0n, iva: 0n, total: 0n, conIva: 0, cobrado: 0n, cobradoIva: 0n,
    pendiente: 0n, pendienteFin: 0n, costos: 0n,
    resFinal: 0n, resProv: 0n, acordadoFin: 0n,
    espOps: 0, espCostos: 0n, espGanancia: 0n, espFinOps: 0, espFinGanancia: 0n, espFinResultado: 0n,
    objOps: 0, objGanancia: 0n, objPrecio: 0n, objAcordado: 0n, objFinOps: 0, objFinGanancia: 0n, objFinResultado: 0n,
  };
  for (const o of operaciones) {
    if (o.anulada || !esFechaValida(o.fecha) || o.fecha < periodo.desde || o.fecha > periodo.hasta) continue;
    const c = o.cifras;
    s.cantidad += 1;
    s.acordado += BigInt(c.acordado);
    s.iva += BigInt(c.ivaVenta);
    s.total += BigInt(c.totalCliente);
    if (c.ivaVenta > 0) s.conIva += 1;
    s.cobrado += BigInt(c.cobrado);
    s.cobradoIva += BigInt(c.cobradoIva);
    s.pendiente += BigInt(c.pendiente);
    s.costos += BigInt(c.costosReales);
    if (c.provisional) {
      s.enCurso += 1;
      s.resProv += BigInt(c.resultado);
    } else {
      s.finalizadas += 1;
      s.resFinal += BigInt(c.resultado);
      s.acordadoFin += BigInt(c.acordado);
      s.pendienteFin += BigInt(c.pendiente);
    }
    if (c.esperado) {
      s.espOps += 1;
      s.espCostos += BigInt(c.esperado.costoEstimado);
      s.espGanancia += BigInt(c.esperado.ganancia);
      if (!c.provisional) {
        s.espFinOps += 1;
        s.espFinGanancia += BigInt(c.esperado.ganancia);
        s.espFinResultado += BigInt(c.resultado);
      }
    }
    if (c.objetivo) {
      s.objOps += 1;
      s.objGanancia += BigInt(c.objetivo.ganancia);
      s.objPrecio += BigInt(c.objetivo.precio);
      s.objAcordado += BigInt(c.acordado);
      if (!c.provisional) {
        s.objFinOps += 1;
        s.objFinGanancia += BigInt(c.objetivo.ganancia);
        s.objFinResultado += BigInt(c.resultado);
      }
    }
  }
  const n = aNumero;
  return {
    cantidad: s.cantidad,
    finalizadas: s.finalizadas,
    enCurso: s.enCurso,
    acordado: n(s.acordado),
    ivaVenta: n(s.iva),
    totalCliente: n(s.total),
    conIva: s.conIva,
    cobrado: n(s.cobrado),
    cobradoIva: n(s.cobradoIva),
    cobradoSinIva: n(s.cobrado - s.cobradoIva),
    pendiente: n(s.pendiente),
    pendienteEnFinalizadas: n(s.pendienteFin),
    costosReales: n(s.costos),
    resultadoFinal: n(s.resFinal),
    resultadoProvisional: n(s.resProv),
    margenFinalDecimas: s.acordadoFin > 0n ? n(dividirRedondeado(s.resFinal * 1000n, s.acordadoFin)) : null,
    esperado: {
      operaciones: s.espOps,
      costosEstimados: n(s.espCostos),
      ganancia: n(s.espGanancia),
      finalizadas: {
        operaciones: s.espFinOps,
        ganancia: n(s.espFinGanancia),
        resultado: n(s.espFinResultado),
        diferencia: n(s.espFinResultado - s.espFinGanancia),
      },
    },
    objetivo: {
      operaciones: s.objOps,
      ganancia: n(s.objGanancia),
      precio: n(s.objPrecio),
      acordado: n(s.objAcordado),
      diferenciaPrecio: n(s.objAcordado - s.objPrecio),
      finalizadas: { operaciones: s.objFinOps, ganancia: n(s.objFinGanancia), resultado: n(s.objFinResultado), diferencia: n(s.objFinResultado - s.objFinGanancia) },
    },
  };
}

export type PresetPeriodo = "este_mes" | "mes_anterior" | "este_anio" | "anio_anterior";
export const PRESETS_PERIODO: ReadonlyArray<{ valor: PresetPeriodo; texto: string }> = [
  { valor: "este_mes", texto: "Este mes" },
  { valor: "mes_anterior", texto: "Mes anterior" },
  { valor: "este_anio", texto: "Este año" },
  { valor: "anio_anterior", texto: "Año anterior" },
];
export const PRESET_INICIAL: PresetPeriodo = "este_anio";

const ultimoDia = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dos = (n: number) => String(n).padStart(2, "0");

/** Rango del preset para "hoy" en SIM (hoyEnSim). Meses y años completos, también hacia adelante. */
export function rangoPeriodo(preset: PresetPeriodo, hoy: string): Periodo {
  if (!esFechaValida(hoy)) throw new RangeError("Fecha de hoy inválida.");
  const [y, m] = hoy.split("-").map(Number);
  switch (preset) {
    case "este_mes":
      return { desde: `${y}-${dos(m)}-01`, hasta: `${y}-${dos(m)}-${dos(ultimoDia(y, m))}` };
    case "mes_anterior": {
      const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
      return { desde: `${py}-${dos(pm)}-01`, hasta: `${py}-${dos(pm)}-${dos(ultimoDia(py, pm))}` };
    }
    case "este_anio":
      return { desde: `${y}-01-01`, hasta: `${y}-12-31` };
    case "anio_anterior":
      return { desde: `${y - 1}-01-01`, hasta: `${y - 1}-12-31` };
  }
}
