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
  porcentaje_base: number; // tasa normal (Getnet: acreditación inmediata = arancel + Pago Inmediato)
  aplica_iva: boolean;
  iva_porcentaje: number;
  activa: boolean;
  // Arancel base mientras rige una bonificación del procesador (Getnet: "Pago
  // Inmediato bonificado"). null = este medio no tiene tarifa promocional.
  porcentaje_base_promo?: number | null;
};

// Tarifa con la que quedó registrado un pago de un procesador con promoción.
//   · promo_pago_inmediato: dentro de la bonificación y del cupo del mes.
//   · inmediato_normal: fuera de vigencia o con el cupo del mes ya agotado.
//   · frontera_pendiente: el pago CRUZA el cupo y la regla de Getnet para ese
//     caso no está confirmada: se registra con la tasa normal (no subestima el
//     costo) y queda marcado para revisarlo cuando se decida la regla.
export type TarifaComision = "promo_pago_inmediato" | "inmediato_normal" | "frontera_pendiente";

/**
 * Bonificación de un procesador con cupo mensual (fin_promos_procesador).
 * Fechas = fecha comercial de Argentina (YYYY-MM-DD), `hasta` inclusive; `desde`
 * null = desde el alta en el procesador (ningún cobro nuestro puede ser anterior).
 * El cupo es de ventas BRUTAS elegibles por mes calendario y se reinicia cada mes.
 * regla_frontera: qué hacer con el pago que cruza el cupo (ver TarifaComision).
 *   'pendiente' (no confirmada), 'A' (ese pago queda bonificado entero) o
 *   'B' (bonificado hasta el tope y tasa normal sobre el excedente).
 */
export type PromoProcesador = {
  procesador: Procesador;
  desde: string | null;
  hasta: string;
  tope_mensual_centavos: number;
  regla_frontera: "pendiente" | "A" | "B";
  activa: boolean;
};

// Medios que consumen el cupo y reciben la bonificación (tarjetas de débito y
// crédito en 1 pago; las prepagas también, si algún día se modelan). El QR no.
export const METODOS_PROMO = ["debito", "credito"] as const;

export function promoVigenteEn(promo: PromoProcesador | null | undefined, fecha: string): boolean {
  if (!promo || !promo.activa || !/^\d{4}-\d{2}-\d{2}$/.test(fecha)) return false;
  if (promo.desde && fecha < promo.desde) return false;
  return fecha <= promo.hasta;
}

export function esPagoElegiblePromo(pago: PagoInput, procesador: Procesador): boolean {
  const metodo = String(pago?.metodo_pago ?? "").trim().toLowerCase();
  return (METODOS_PROMO as readonly string[]).includes(metodo) && mapProcesador(pago?.posnet_pago) === procesador && (Number(pago?.monto) || 0) > 0;
}

/**
 * Bruto elegible ya cobrado en un mes calendario (centavos), reconstruido de los
 * pagos guardados: suma los débitos y créditos del procesador de los turnos del
 * mes que no están cancelados. Cuenta todo lo vendido (con o sin bonificación),
 * porque el cupo es de ventas brutas. Un turno cancelado o borrado deja de contar.
 */
export function consumoPromoMes(
  filas: Array<{ id: number | string; fecha: string; estado?: string | null; pagos_detalle?: unknown }>,
  mes: string,
  procesador: Procesador,
  excluirTurnoId?: number | string | null,
): number {
  let total = 0;
  for (const f of filas) {
    if (String(f.fecha).slice(0, 7) !== mes) continue;
    if (f.estado === "cancelado") continue;
    if (excluirTurnoId != null && String(f.id) === String(excluirTurnoId)) continue;
    for (const p of Array.isArray(f.pagos_detalle) ? (f.pagos_detalle as PagoInput[]) : []) {
      if (esPagoElegiblePromo(p, procesador)) total += aCentavos(p.monto);
    }
  }
  return total;
}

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
  // Solo en pagos de un procesador con bonificación (Getnet), para auditoría:
  tarifa?: TarifaComision;
  promo_aplicada?: boolean;
  promo_cupo_consumido_centavos?: number; // bruto elegible del mes ANTES de este pago
  promo_tope_centavos?: number;
  promo_bonificado_centavos?: number; // parte del monto que quedó bonificada
  fecha_comercial?: string; // fecha de negocio de Argentina con la que se decidió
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
  tarifa: TarifaComision | null; // tarifa registrada (procesadores con bonificación)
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

export function esMetodoConComision(m: string): boolean {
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
      detalle.push({ metodo_pago: metodo, procesador: null, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, tarifa: null, advertencia: null });
      neto += monto;
      continue;
    }

    // qr / debito / credito: requieren procesador.
    const procesador = mapProcesador(p?.posnet_pago);
    if (!procesador) {
      detalle.push({ metodo_pago: metodo, procesador: null, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, tarifa: null, advertencia: "sin_procesador" });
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
        comision: com, neto: net, origen: "registrada", tarifa: r.tarifa ?? null, advertencia: null,
      });
      comision += com;
      neto += net;
      continue;
    }

    // Pago sin foto (anterior a Getnet): exactamente el cálculo de siempre, con la
    // tasa activa. La base/IVA se informan para el detalle; el total no cambia.
    const cfg = configByKey[claveComision(procesador, metodo)];
    if (!cfg || !cfg.activa) {
      detalle.push({ metodo_pago: metodo, procesador, monto, porcentaje_base: 0, iva_porcentaje: 0, porcentaje_total: 0, comision_base: 0, iva_comision: 0, comision: 0, neto: monto, origen: null, tarifa: null, advertencia: "sin_config" });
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
      comision: com, neto: net, origen: "configuracion_actual", tarifa: null, advertencia: null,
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
 *
 * Bonificación con cupo mensual (opciones.promo, hoy Getnet "Pago Inmediato"):
 * con la fecha comercial del turno y el bruto elegible ya cobrado en el mes
 * (opciones.consumidoPrevioCentavos, sin contar este turno), cada débito/crédito
 * del procesador queda:
 *   · dentro del cupo → arancel base promocional (porcentaje_base_promo) + IVA;
 *   · con el cupo ya agotado o fuera de vigencia → tasa normal;
 *   · si CRUZA el cupo → según promo.regla_frontera (ver PromoProcesador).
 * Los pagos se toman en orden: el primero de un turno consume cupo antes que el
 * segundo. Lo que se decide queda congelado en la foto.
 */
export type OpcionesRegistro = {
  fechaComercial?: string | null; // fecha del turno (Argentina), YYYY-MM-DD
  promo?: PromoProcesador | null;
  consumidoPrevioCentavos?: number | null; // bruto elegible del mes, sin este turno
};

function comisionTramos(
  montoC: number,
  tramos: Array<{ centavos: number; porcentaje: number }>,
  cfg: Pick<ComisionConfig, "aplica_iva" | "iva_porcentaje">,
): ComisionCalculada {
  const cien = BigInt(100) * ESCALA_PCT;
  let base = BigInt(0);
  for (const t of tramos) base += dividirRedondeando(BigInt(t.centavos) * porcentajeEscalado(t.porcentaje), cien);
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

export function registrarComisionesPagos(
  pagos: PagoTurnero[],
  anteriores: unknown,
  configByKey: Record<string, ComisionConfig> | null,
  ahoraIso: string,
  opciones: OpcionesRegistro = {},
): PagoTurneroGuardado[] {
  const previos = (Array.isArray(anteriores) ? anteriores : []).map((a) => ({ pago: (a ?? {}) as PagoInput, usado: false }));
  const promo = opciones.promo ?? null;
  const fecha = String(opciones.fechaComercial ?? "");
  const promoRige = promoVigenteEn(promo, fecha);
  let consumido = Math.max(0, Number(opciones.consumidoPrevioCentavos) || 0);

  return pagos.map((pago) => {
    const limpio: PagoTurnero = { metodo_pago: pago.metodo_pago, monto: pago.monto, posnet_pago: pago.posnet_pago };
    const metodo = String(pago.metodo_pago ?? "").trim().toLowerCase();
    if (!esMetodoConComision(metodo)) return limpio;
    const procesador = mapProcesador(pago.posnet_pago);
    if (!procesador) return limpio;
    const montoC = aCentavos(pago.monto);
    const consumeCupo = Boolean(promo && procesador === promo.procesador && esPagoElegiblePromo(pago, promo.procesador));
    const consumidoAntes = consumido;
    if (consumeCupo) consumido += montoC; // el cupo cuenta todo el bruto elegible, con o sin bonificación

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
    const normal = Number(cfg.porcentaje_base) || 0;
    const promoPct = cfg.porcentaje_base_promo;
    const base = {
      v: 1 as const,
      procesador,
      metodo_pago: metodo,
      aplica_iva: Boolean(cfg.aplica_iva),
      iva_porcentaje: Number(cfg.iva_porcentaje) || 0,
      registrada_at: ahoraIso,
    };

    // Procesador sin bonificación: tasa normal, sin datos de promoción.
    if (!promo || procesador !== promo.procesador) {
      return { ...limpio, comision: { ...base, porcentaje_base: normal, ...calcularComisionPago(pago.monto, cfg) } };
    }

    const tope = Math.max(0, promo.tope_mensual_centavos);
    const auditoria = { promo_cupo_consumido_centavos: consumidoAntes, promo_tope_centavos: tope, fecha_comercial: fecha };
    const conTarifa = (tarifa: TarifaComision, porcentaje: number, bonificado: number, c: ComisionCalculada, aplicada = bonificado > 0) => ({
      ...limpio,
      comision: { ...base, porcentaje_base: porcentaje, ...c, tarifa, promo_aplicada: aplicada, promo_bonificado_centavos: bonificado, ...auditoria },
    });

    // Medio del procesador que no consume cupo (QR): su arancel es el mismo con o
    // sin bonificación; la foto solo dice bajo qué tarifa se cobró.
    if (!consumeCupo || promoPct === null || promoPct === undefined) {
      const pct = promoRige && promoPct !== null && promoPct !== undefined ? Number(promoPct) : normal;
      return conTarifa(promoRige ? "promo_pago_inmediato" : "inmediato_normal", pct, 0,
        calcularComisionPago(pago.monto, { ...cfg, porcentaje_base: pct }), promoRige);
    }

    if (!promoRige || consumidoAntes >= tope) {
      return conTarifa("inmediato_normal", normal, 0, calcularComisionPago(pago.monto, cfg));
    }
    if (consumidoAntes + montoC <= tope) {
      return conTarifa("promo_pago_inmediato", Number(promoPct), montoC, calcularComisionPago(pago.monto, { ...cfg, porcentaje_base: Number(promoPct) }));
    }
    // El pago cruza el cupo.
    const restante = tope - consumidoAntes;
    if (promo.regla_frontera === "A") {
      return conTarifa("promo_pago_inmediato", Number(promoPct), montoC, calcularComisionPago(pago.monto, { ...cfg, porcentaje_base: Number(promoPct) }));
    }
    if (promo.regla_frontera === "B") {
      const c = comisionTramos(montoC, [{ centavos: restante, porcentaje: Number(promoPct) }, { centavos: montoC - restante, porcentaje: normal }], cfg);
      const efectivo = Math.round((c.comision_base_centavos / montoC) * 100 * 10000) / 10000;
      return conTarifa("promo_pago_inmediato", efectivo, restante, c);
    }
    // Regla no confirmada: tasa normal (no subestima el costo) y marcado para revisar.
    return conTarifa("frontera_pendiente", normal, 0, calcularComisionPago(pago.monto, cfg));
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
      porcentaje_base_promo: c.porcentaje_base_promo === null || c.porcentaje_base_promo === undefined ? null : Number(c.porcentaje_base_promo),
    };
  }
  return out;
}

/** Bonificación a partir de una fila de fin_promos_procesador (null si no sirve). */
export function promoDesdeFila(f: Record<string, unknown> | null | undefined): PromoProcesador | null {
  if (!f) return null;
  const procesador = mapProcesador(String(f.procesador ?? ""));
  const hasta = String(f.hasta ?? "");
  const regla = String(f.regla_frontera ?? "pendiente");
  if (!procesador || !/^\d{4}-\d{2}-\d{2}$/.test(hasta)) return null;
  return {
    procesador,
    desde: f.desde ? String(f.desde).slice(0, 10) : null,
    hasta,
    tope_mensual_centavos: aCentavos(f.tope_mensual as number),
    regla_frontera: regla === "A" || regla === "B" ? regla : "pendiente",
    activa: Boolean(f.activa),
  };
}
