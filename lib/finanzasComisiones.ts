// Cálculo puro de comisiones de cobro por pago individual (sin acceso a DB).
// La comisión se aplica SOLO a qr/debito/credito con procesador; efectivo y
// transferencia no tienen comisión. Nunca sobre el total del turno: siempre por pago.
//
// Comisión del procesador = porcentaje base + IVA SOBRE ESA COMISIÓN (no sobre la
// venta). No incluye IIBB, percepciones, retenciones ni SIRTAC: dependen de la
// situación fiscal y no son parte de la tasa comercial del posnet.
//
// Histórico (desde la incorporación de Getnet, 12/2026): cada pago con posnet que
// registra el Turnero guarda en su propio JSON la comisión calculada en ese
// momento (`comision`, ver ComisionRegistrada). Finanzas usa esa foto y no la
// recalcula aunque después cambie la tasa. Los pagos anteriores, sin foto, se
// siguen calculando exactamente como siempre (tasa activa de fin_comisiones_cobro
// y la misma fórmula): no hay backfill.

export const METODOS_CON_COMISION = ["qr", "debito", "credito"] as const;
export const METODOS_SIN_COMISION = ["efectivo", "transferencia"] as const;

// Todos los medios de cobro presencial que modela Finanzas, en el orden en que
// se muestran. Cualquier pantalla que ofrezca "cómo se cobró" sale de acá: si
// mañana aparece un medio nuevo, se agrega una vez.
export const METODOS_PAGO = [...METODOS_SIN_COMISION, ...METODOS_CON_COMISION] as const;
export type MetodoPago = (typeof METODOS_PAGO)[number];

export const METODO_PAGO_LABEL: Record<string, string> = {
  efectivo: "Efectivo",
  transferencia: "Transferencia",
  qr: "QR",
  debito: "Débito",
  credito: "Crédito",
};

// Procesadores con posnet en el local: los que reconoce mapProcesador y los que
// tienen tasas en fin_comisiones_cobro. Gift Cards usa su propia lista (su base
// solo admite Mercado Pago y Payway): ver PROCESADORES_GIFT_CARD en lib/giftCards.ts.
export const PROCESADORES = ["mercado_pago", "payway", "getnet"] as const;
export type Procesador = (typeof PROCESADORES)[number];

export const PROCESADOR_LABEL: Record<string, string> = {
  mercado_pago: "Mercado Pago",
  payway: "Payway",
  getnet: "Getnet",
};

// Posnets tal como los elige y guarda el Turnero en posnet_pago. mapProcesador
// los traduce al procesador canónico. Getnet = cobro con acreditación inmediata
// (Pago Inmediato, en cuenta Santander).
export const POSNETS_TURNERO = ["MP", "PayWay", "Getnet"] as const;

// Un cobro lleva procesador exactamente cuando pasa por posnet. Efectivo y
// transferencia no: no hay quién cobre comisión. Es la regla que decide qué
// combinaciones son válidas; nadie debería reimplementarla.
export function requiereProcesador(metodo: string): boolean {
  return (METODOS_CON_COMISION as readonly string[]).includes(String(metodo).trim().toLowerCase());
}

export function esMetodoPagoValido(metodo: string): boolean {
  return (METODOS_PAGO as readonly string[]).includes(String(metodo).trim().toLowerCase());
}

export type ComisionConfig = {
  procesador: string; // 'mercado_pago' | 'payway' | 'getnet'
  metodo_pago: string; // 'qr' | 'debito' | 'credito'
  porcentaje_base: number;
  aplica_iva: boolean;
  iva_porcentaje: number;
  activa: boolean;
};

/**
 * Comisión calculada y guardada en el pago al registrarlo (montos en centavos,
 * enteros). Es la tasa "del momento": si después cambia fin_comisiones_cobro, este
 * pago no se recalcula. La arma SOLO el servidor (registrarComisionesPagos); lo
 * que mande el navegador se descarta.
 */
export type ComisionRegistrada = {
  v: 1;
  procesador: Procesador;
  metodo_pago: string;
  porcentaje_base: number;
  aplica_iva: boolean;
  iva_porcentaje: number;
  monto_centavos: number;
  comision_base_centavos: number;
  iva_comision_centavos: number;
  comision_total_centavos: number;
  neto_centavos: number;
  registrada_at: string;
};

export type PagoInput = {
  metodo_pago?: string | null;
  monto?: number | string | null;
  posnet_pago?: string | null;
  comision?: unknown;
};

export type OrigenComision = "registrada" | "configuracion_actual";

export type PagoComision = {
  metodo_pago: string;
  procesador: string | null;
  monto: number;
  porcentaje_base: number;
  iva_porcentaje: number;
  porcentaje_total: number;
  comision_base: number;
  iva_comision: number;
  comision: number; // comisión total (base + IVA)
  neto: number;
  // "registrada": foto guardada al cobrar. "configuracion_actual": pago sin foto
  // (anterior a Getnet), calculado con la tasa activa como siempre. null: sin comisión.
  origen: OrigenComision | null;
  advertencia: "sin_procesador" | "sin_config" | null;
};

export type AdvertenciaComision = {
  motivo: "sin_procesador" | "sin_config";
  metodo_pago: string;
  monto: number;
  procesador: string | null;
};

export type ResultadoComisiones = {
  bruto: number;
  comision: number;
  neto: number;
  detalle: PagoComision[];
  advertencias: AdvertenciaComision[];
};

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

// Porcentaje total = base * (1 + IVA/100) si aplica IVA; si no, el base.
export function porcentajeTotalComision(c: Pick<ComisionConfig, "porcentaje_base" | "aplica_iva" | "iva_porcentaje">): number {
  const base = Number(c.porcentaje_base) || 0;
  return c.aplica_iva ? base * (1 + (Number(c.iva_porcentaje) || 0) / 100) : base;
}

// posnet_pago ("MP" / "PayWay" / "Getnet") o procesador canónico → procesador
// canónico. null si no reconocido/vacío.
export function mapProcesador(posnet: string | null | undefined): Procesador | null {
  const p = String(posnet ?? "").trim().toLowerCase();
  if (p === "mp" || p === "mercado_pago" || p === "mercadopago") return "mercado_pago";
  if (p === "payway") return "payway";
  if (p === "getnet") return "getnet";
  return null;
}

export function claveComision(procesador: string, metodo: string): string {
  return `${procesador}:${metodo}`;
}

function esMetodoConComision(m: string): boolean {
  return requiereProcesador(m);
}

// ── Aritmética monetaria exacta (centavos enteros, sin float) ───────────────

const ESCALA_PCT = BigInt(1_000_000); // porcentajes con hasta 6 decimales

// "1.53" / 1.53 → 1530000n (porcentaje × 10^6) leyendo los dígitos, sin multiplicar floats.
function porcentajeEscalado(p: number | string): bigint {
  const s = typeof p === "number" ? (Number.isFinite(p) ? String(p) : "0") : String(p ?? "0").trim();
  const m = /^(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return BigInt(Math.round((Number(s) || 0) * 1_000_000)); // notación exponencial u otra forma rara
  const decimales = (m[2] ?? "").padEnd(6, "0");
  const redondeo = decimales.length > 6 && Number(decimales[6]) >= 5 ? BigInt(1) : BigInt(0);
  return BigInt(m[1]) * ESCALA_PCT + BigInt(decimales.slice(0, 6)) + redondeo;
}

// a / b redondeando al entero más cercano (mitad hacia arriba), para a, b >= 0.
function dividirRedondeando(a: bigint, b: bigint): bigint {
  return (a * BigInt(2) + b) / (BigInt(2) * b);
}

export function aCentavos(monto: number | string | null | undefined): number {
  return Math.round((Number(monto) || 0) * 100);
}

export type ComisionCalculada = {
  monto_centavos: number;
  comision_base_centavos: number;
  iva_comision_centavos: number;
  comision_total_centavos: number;
  neto_centavos: number;
};

/**
 * comisión base = bruto × % base · IVA = comisión base × % IVA · total = base + IVA ·
 * neto = bruto − total. Cada importe se redondea al centavo (mitad hacia arriba),
 * igual que el resto del proyecto, y base + IVA = total exacto.
 */
export function calcularComisionPago(
  monto: number | string,
  cfg: Pick<ComisionConfig, "porcentaje_base" | "aplica_iva" | "iva_porcentaje">,
): ComisionCalculada {
  const montoC = Math.max(0, aCentavos(monto));
  const cien = BigInt(100) * ESCALA_PCT;
  const base = dividirRedondeando(BigInt(montoC) * porcentajeEscalado(cfg.porcentaje_base), cien);
  const iva = cfg.aplica_iva ? dividirRedondeando(base * porcentajeEscalado(cfg.iva_porcentaje), cien) : BigInt(0);
  const total = base + iva;
  return {
    monto_centavos: montoC,
    comision_base_centavos: Number(base),
    iva_comision_centavos: Number(iva),
    comision_total_centavos: Number(total),
    neto_centavos: montoC - Number(total),
  };
}

const enPesos = (centavos: number) => centavos / 100;

// Una foto de comisión vale solo si corresponde EXACTAMENTE al pago (mismo medio,
// mismo procesador, mismo monto) y sus cuentas cierran. Si no, se ignora y el pago
// se calcula como uno sin foto.
export function comisionRegistradaValida(
  c: unknown,
  metodo: string,
  procesador: string,
  montoCentavos: number,
): c is ComisionRegistrada {
  if (!c || typeof c !== "object") return false;
  const r = c as Record<string, unknown>;
  const enteros = ["monto_centavos", "comision_base_centavos", "iva_comision_centavos", "comision_total_centavos", "neto_centavos"];
  if (r.v !== 1 || r.metodo_pago !== metodo || r.procesador !== procesador) return false;
  if (!enteros.every((k) => Number.isInteger(r[k]) && (r[k] as number) >= 0)) return false;
  const n = (k: string) => r[k] as number;
  return (
    n("monto_centavos") === montoCentavos &&
    n("comision_base_centavos") + n("iva_comision_centavos") === n("comision_total_centavos") &&
    n("monto_centavos") - n("comision_total_centavos") === n("neto_centavos") &&
    Number.isFinite(Number(r.porcentaje_base)) && Number.isFinite(Number(r.iva_porcentaje))
  );
}

// Calcula comisión/neto por cada pago del array pagos_detalle.
// configByKey: mapa `${procesador}:${metodo}` → ComisionConfig activa.
export function calcularComisionesPagos(
  pagos: PagoInput[] | null | undefined,
  configByKey: Record<string, ComisionConfig>
): ResultadoComisiones {
  const detalle: PagoComision[] = [];
  const advertencias: AdvertenciaComision[] = [];
  let bruto = 0, comision = 0, neto = 0;

  for (const p of Array.isArray(pagos) ? pagos : []) {
    const metodo = String(p?.metodo_pago ?? "").trim().toLowerCase();
    const monto = Number(p?.monto) || 0;
    if (monto <= 0) continue;
    bruto += monto;

    // efectivo / transferencia (y cualquier método sin comisión): comisión 0.
    if (!esMetodoConComision(metodo)) {
      detalle.push({ metodo_pago: metodo, procesador: null, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, advertencia: null });
      neto += monto;
      continue;
    }

    // qr / debito / credito: requieren procesador.
    const procesador = mapProcesador(p?.posnet_pago);
    if (!procesador) {
      detalle.push({ metodo_pago: metodo, procesador: null, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, advertencia: "sin_procesador" });
      advertencias.push({ motivo: "sin_procesador", metodo_pago: metodo, monto, procesador: null });
      neto += monto;
      continue;
    }

    // Pago con la comisión registrada al cobrar: se usa tal cual (no se recalcula
    // con la tasa de hoy).
    if (comisionRegistradaValida(p?.comision, metodo, procesador, aCentavos(monto))) {
      const r = p.comision as ComisionRegistrada;
      const com = enPesos(r.comision_total_centavos);
      const net = enPesos(r.neto_centavos);
      const base = Number(r.porcentaje_base) || 0;
      const iva = r.aplica_iva ? Number(r.iva_porcentaje) || 0 : 0;
      detalle.push({
        metodo_pago: metodo, procesador, monto,
        porcentaje_base: base, iva_porcentaje: iva,
        porcentaje_total: round2(base * (1 + iva / 100) * 1000) / 1000,
        comision_base: enPesos(r.comision_base_centavos), iva_comision: enPesos(r.iva_comision_centavos),
        comision: com, neto: net, origen: "registrada", advertencia: null,
      });
      comision += com;
      neto += net;
      continue;
    }

    // Pago sin foto (anterior a Getnet): exactamente el cálculo de siempre, con la
    // tasa activa. La base/IVA se informan para el detalle; el total no cambia.
    const cfg = configByKey[claveComision(procesador, metodo)];
    if (!cfg || !cfg.activa) {
      detalle.push({ metodo_pago: metodo, procesador, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, advertencia: "sin_config" });
      advertencias.push({ motivo: "sin_config", metodo_pago: metodo, monto, procesador });
      neto += monto;
      continue;
    }
    const total = porcentajeTotalComision(cfg);
    const com = round2((monto * total) / 100);
    const net = round2(monto - com);
    const comBase = Math.min(com, round2((monto * (Number(cfg.porcentaje_base) || 0)) / 100));
    detalle.push({
      metodo_pago: metodo, procesador, monto,
      porcentaje_base: Number(cfg.porcentaje_base) || 0,
      iva_porcentaje: cfg.aplica_iva ? (Number(cfg.iva_porcentaje) || 0) : 0,
      porcentaje_total: round2(total * 1000) / 1000,
      comision_base: comBase, iva_comision: round2(com - comBase),
      comision: com, neto: net, origen: "configuracion_actual", advertencia: null,
    });
    comision += com;
    neto += net;
  }

  return { bruto: round2(bruto), comision: round2(comision), neto: round2(neto), detalle, advertencias };
}

// ── Registro de pagos del Turnero (lo usa la API al crear y al editar) ──────

export type PagoTurnero = { metodo_pago: string; monto: number; posnet_pago: string | null };
export type PagoTurneroGuardado = PagoTurnero & { comision?: ComisionRegistrada };

/**
 * Limpia lo que manda el navegador: solo medio, monto y posnet. Cualquier otro
 * campo (comisión, tasa, neto…) se descarta: la comisión la decide el servidor.
 */
export function limpiarPagosTurnero(pagos: unknown): PagoTurnero[] {
  if (!Array.isArray(pagos)) return [];
  return pagos
    .map((pago) => {
      const p = (pago ?? {}) as Record<string, unknown>;
      return {
        metodo_pago: (p.metodo_pago as string) || "qr",
        monto: Number(p.monto) || 0,
        posnet_pago: (p.posnet_pago as string) || null,
      };
    })
    .filter((pago) => pago.monto > 0);
}

/**
 * Agrega a cada pago con posnet la comisión del momento (foto), calculada en el
 * servidor con fin_comisiones_cobro.
 *   · Alta: todos los pagos con posnet y tasa activa reciben su foto.
 *   · Edición: un pago que ya estaba (mismo medio, procesador y monto) conserva lo
 *     que tenía —su foto o, si era anterior a Getnet, ninguna—; solo los pagos
 *     nuevos o cambiados se calculan con la tasa vigente. Así editar el nombre de
 *     un turno no recalcula su comisión, y nada se duplica.
 *   · Sin configuración legible (config null) o sin tasa activa: el pago se guarda
 *     sin foto y Finanzas lo calcula como siempre (la venta nunca se bloquea por esto).
 */
export function registrarComisionesPagos(
  pagos: PagoTurnero[],
  anteriores: unknown,
  configByKey: Record<string, ComisionConfig> | null,
  ahoraIso: string,
): PagoTurneroGuardado[] {
  const previos = (Array.isArray(anteriores) ? anteriores : []).map((a) => ({ pago: (a ?? {}) as PagoInput, usado: false }));
  return pagos.map((pago) => {
    const limpio: PagoTurnero = { metodo_pago: pago.metodo_pago, monto: pago.monto, posnet_pago: pago.posnet_pago };
    const metodo = String(pago.metodo_pago ?? "").trim().toLowerCase();
    if (!esMetodoConComision(metodo)) return limpio;
    const procesador = mapProcesador(pago.posnet_pago);
    if (!procesador) return limpio;
    const montoC = aCentavos(pago.monto);

    const igual = previos.find((x) =>
      !x.usado &&
      String(x.pago.metodo_pago ?? "").trim().toLowerCase() === metodo &&
      mapProcesador(x.pago.posnet_pago) === procesador &&
      aCentavos(x.pago.monto) === montoC,
    );
    if (igual) {
      igual.usado = true;
      return comisionRegistradaValida(igual.pago.comision, metodo, procesador, montoC)
        ? { ...limpio, comision: igual.pago.comision }
        : limpio;
    }

    const cfg = configByKey?.[claveComision(procesador, metodo)];
    if (!cfg || !cfg.activa) return limpio;
    const c = calcularComisionPago(pago.monto, cfg);
    return {
      ...limpio,
      comision: {
        v: 1,
        procesador,
        metodo_pago: metodo,
        porcentaje_base: Number(cfg.porcentaje_base) || 0,
        aplica_iva: Boolean(cfg.aplica_iva),
        iva_porcentaje: Number(cfg.iva_porcentaje) || 0,
        ...c,
        registrada_at: ahoraIso,
      },
    };
  });
}

/** Mapa de tasas activas a partir de las filas de fin_comisiones_cobro. */
export function configPorClave(filas: Array<Record<string, unknown>> | null | undefined): Record<string, ComisionConfig> {
  const out: Record<string, ComisionConfig> = {};
  for (const c of filas ?? []) {
    const procesador = String(c.procesador ?? "");
    const metodo = String(c.metodo_pago ?? "");
    out[claveComision(procesador, metodo)] = {
      procesador, metodo_pago: metodo,
      porcentaje_base: Number(c.porcentaje_base) || 0,
      aplica_iva: Boolean(c.aplica_iva), iva_porcentaje: Number(c.iva_porcentaje) || 0,
      activa: Boolean(c.activa),
    };
  }
  return out;
}
