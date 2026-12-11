// Nombres VISIBLES de las dos fuentes de caja de Finanzas. Módulo puro (sin DB)
// para que lo usen el panel, el PDF, las rutas y las pruebas.
//
// La identidad interna NO cambia: la cuenta no-efectivo sigue siendo
// fin_cuentas.tipo = "mercado_pago" (mismo id), con sus columnas *_mp en los
// cierres y el valor "mercado_pago" en cuenta_estimada / cuenta_destino. Solo
// se llama distinto en pantalla: "Transferencia".
//
// "Transferencia" agrupa todo lo que no es efectivo: Mercado Pago, Payway,
// Getnet/Santander y las transferencias. El PROCESADOR de cada cobro sigue
// existiendo por separado (PROCESADOR_LABEL en lib/finanzasComisiones.ts): un
// cobro Getnet tiene procesador Getnet y cae en la cuenta Transferencia.
export const NOMBRE_FUENTE = {
  efectivo: "Efectivo",
  mercado_pago: "Transferencia",
} as const;

export type FuenteCaja = keyof typeof NOMBRE_FUENTE;

export function nombreFuente(tipo: string | null | undefined): string {
  return tipo === "efectivo" ? NOMBRE_FUENTE.efectivo : NOMBRE_FUENTE.mercado_pago;
}
