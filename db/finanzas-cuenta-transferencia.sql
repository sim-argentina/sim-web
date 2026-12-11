-- ============================================================================
-- Finanzas: la cuenta no-efectivo pasa a llamarse "Transferencia"
-- ============================================================================
--
-- SOLO cambia el nombre visible (fin_cuentas.nombre). Nada más:
--   · Mismo id (en Producción 740715ed-73b6-4009-a5d3-ca1ad4a49d79), mismo
--     tipo 'mercado_pago', mismo ámbito, orden y estado.
--   · No toca fin_movimientos, fin_cierres_mensuales, fin_cierres_cuentas,
--     fin_reglas_clasificacion ni ninguna otra tabla: todas apuntan a la cuenta
--     por id o por tipo, nunca por nombre.
--   · No crea cuentas, no mueve saldos, no cambia checks ni el valor
--     'mercado_pago' de cuenta_estimada / cuenta_destino.
--
-- "Transferencia" agrupa todo lo que no es efectivo: Mercado Pago, Payway,
-- Getnet/Santander y las transferencias. El procesador de cada cobro sigue
-- guardado aparte (posnet_pago / fin_comisiones_cobro.procesador).
--
-- Idempotente: si ya se llama "Transferencia" no hace nada. El nombre es
-- UNIQUE, así que como mucho afecta una fila.
--
-- Vuelta atrás (solo el nombre):
--   update public.fin_cuentas set nombre = 'Mercado Pago'
--    where ambito = 'sim' and tipo = 'mercado_pago' and nombre = 'Transferencia';
--
-- Verificación:
--   select id, nombre, ambito, tipo, activa, orden from public.fin_cuentas order by orden;

update public.fin_cuentas
   set nombre = 'Transferencia'
 where ambito = 'sim'
   and tipo = 'mercado_pago'
   and nombre = 'Mercado Pago'
   and not exists (select 1 from public.fin_cuentas where nombre = 'Transferencia');
