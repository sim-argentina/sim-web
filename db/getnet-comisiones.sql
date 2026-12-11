-- ════════════════════════════════════════════════════════════════════════════
-- Getnet como procesador de cobro presencial (posnet) del stand — 12/2026
-- ════════════════════════════════════════════════════════════════════════════
--
-- Mínima y ADITIVA. Idempotente (se puede correr dos veces).
--   · El check de procesador pasa a admitir 'getnet' además de los que ya
--     admitía ('mercado_pago', 'payway'). No se elimina ningún valor.
--   · Se cargan las tasas iniciales de Getnet en fin_comisiones_cobro. Quedan
--     editables desde Finanzas → Comisiones (configuración admin), igual que las
--     de Mercado Pago y Payway. `on conflict do nothing`: si ya existen (o un
--     admin ya las cambió) no se pisan.
--   · NO toca filas de Mercado Pago ni de Payway, ni turnos, ni pagos: no hay
--     backfill. Los pagos ya registrados conservan su cálculo.
--
-- Tasas por defecto: Getnet Argentina, acreditación inmediata ("Pago Inmediato",
-- disponible con acreditación en cuenta Santander), publicadas como "hasta",
-- consultadas el 10/12/2026:
--   · Débito ............ 1,53 % + IVA 21 %  → costo efectivo 1,8513 %
--   · Crédito 1 pago .... 7,28 % + IVA 21 %  → costo efectivo 8,8088 %
--   · QR (dinero en cta)  0,80 % + IVA 21 %  → costo efectivo 0,968 %
-- El IVA es SOBRE LA COMISIÓN, no sobre la venta. No incluyen IIBB,
-- percepciones, retenciones ni SIRTAC. Crédito = 1 pago: el Turnero no modela
-- cuotas, y el 3,06 % de cuotas no contempla el costo financiero, así que no se
-- carga. El abono de la terminal (GetPOS, $51.500 + IVA por mes) NO es comisión
-- por venta y no se carga acá.
--
-- Verificación (solo lectura):
--   select procesador, metodo_pago, porcentaje_base, aplica_iva, iva_porcentaje,
--          acreditacion, activa
--     from public.fin_comisiones_cobro order by procesador, metodo_pago;
--   select pg_get_constraintdef(oid) from pg_constraint
--    where conname = 'fin_comisiones_cobro_procesador_check';

alter table public.fin_comisiones_cobro
  drop constraint if exists fin_comisiones_cobro_procesador_check;
alter table public.fin_comisiones_cobro
  add constraint fin_comisiones_cobro_procesador_check
  check (procesador = any (array['mercado_pago'::text, 'payway'::text, 'getnet'::text]));

insert into public.fin_comisiones_cobro
  (procesador, metodo_pago, porcentaje_base, aplica_iva, iva_porcentaje, acreditacion, activa)
values
  ('getnet', 'debito',  1.53, true, 21, 'inmediata', true),
  ('getnet', 'credito', 7.28, true, 21, 'inmediata', true),
  ('getnet', 'qr',      0.80, true, 21, 'inmediata', true)
on conflict (procesador, metodo_pago) do nothing;
