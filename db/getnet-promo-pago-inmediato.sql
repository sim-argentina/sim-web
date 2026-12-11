-- ════════════════════════════════════════════════════════════════════════════
-- Getnet: "Pago Inmediato" bonificado con cupo mensual — 12/2026
-- ════════════════════════════════════════════════════════════════════════════
--
-- ADITIVA e idempotente (se puede correr dos veces). Requiere getnet-comisiones.sql.
--
-- Condición comercial de la cuenta Getnet (informada por el owner el 11/12/2026):
--   · Pago Inmediato BONIFICADO desde el alta en Getnet hasta el 28/02/2027
--     inclusive (fecha comercial de Argentina).
--   · Cupo: $2.000.000 de ventas BRUTAS elegibles por mes calendario.
--   · Dentro del cupo se paga solo el arancel base:
--       débito 1,00 % + IVA · crédito 1 pago 2,00 % + IVA · QR 0,80 % + IVA.
--   · Superado el cupo, o desde el 01/03/2027: tasa normal de acreditación
--     inmediata (débito 1,53 %, crédito 7,28 %, QR 0,80 %, todas + IVA), que es
--     la que ya está en fin_comisiones_cobro.porcentaje_base.
--   · Consumen el cupo: débito y crédito (1 pago) cobrados con Getnet. NO lo
--     consumen: QR, Mercado Pago, Payway, efectivo, transferencia ni turnos
--     cancelados.
-- Fuente pública consultada el 11/12/2026 (getnet.net/ar/landings/cobra-con-getnet):
-- "Tope de reintegro mensual ... $2.000.000" y "Superado dicho tope se cobrará la
-- tasa del servicio 'Pago Inmediato' en los días que restan del mes". NO dice qué
-- pasa con la venta que cruza el tope: por eso regla_frontera = 'pendiente'.
--
-- Qué hace:
--   1. fin_comisiones_cobro.porcentaje_base_promo (nullable): arancel base durante
--      la bonificación. Solo se completa en Getnet débito (1,00) y crédito (2,00).
--      QR y todos los de Mercado Pago y Payway quedan en NULL (sin cambio).
--   2. fin_promos_procesador: una fila por procesador con la vigencia, el cupo y
--      la regla de la venta que cruza el cupo. Solo la lee el servidor (RLS sin
--      políticas, como fin_comisiones_cobro).
--   3. NO toca porcentaje_base de nadie, ni turnos ni pagos: los pagos ya
--      registrados conservan su comisión. Sin backfill.
--
-- desde = NULL: la bonificación rige desde el alta real en Getnet (fecha que los
-- datos no permiten demostrar; ningún cobro nuestro puede ser anterior al alta).
--
-- Verificación (solo lectura):
--   select procesador, metodo_pago, porcentaje_base, porcentaje_base_promo
--     from public.fin_comisiones_cobro order by procesador, metodo_pago;
--   select * from public.fin_promos_procesador;

alter table public.fin_comisiones_cobro
  add column if not exists porcentaje_base_promo numeric;

alter table public.fin_comisiones_cobro
  drop constraint if exists fin_comisiones_cobro_porcentaje_base_promo_check;
alter table public.fin_comisiones_cobro
  add constraint fin_comisiones_cobro_porcentaje_base_promo_check
  check (porcentaje_base_promo is null or (porcentaje_base_promo >= 0 and porcentaje_base_promo <= 100));

comment on column public.fin_comisiones_cobro.porcentaje_base_promo is
  'Arancel base (sin IVA) mientras rige la bonificación de fin_promos_procesador. NULL = sin tarifa promocional.';

update public.fin_comisiones_cobro
   set porcentaje_base_promo = 1.00, updated_at = now()
 where procesador = 'getnet' and metodo_pago = 'debito' and porcentaje_base_promo is null;
update public.fin_comisiones_cobro
   set porcentaje_base_promo = 2.00, updated_at = now()
 where procesador = 'getnet' and metodo_pago = 'credito' and porcentaje_base_promo is null;

create table if not exists public.fin_promos_procesador (
  id uuid default gen_random_uuid() primary key,
  procesador text not null unique
    check (procesador = any (array['mercado_pago'::text, 'payway'::text, 'getnet'::text])),
  nombre text not null,
  desde date,
  hasta date not null,
  tope_mensual numeric not null check (tope_mensual > 0),
  regla_frontera text not null default 'pendiente'
    check (regla_frontera = any (array['pendiente'::text, 'A'::text, 'B'::text])),
  activa boolean not null default true,
  nota text,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  check (desde is null or desde <= hasta)
);

alter table public.fin_promos_procesador enable row level security;
revoke all on table public.fin_promos_procesador from anon, authenticated;

comment on table public.fin_promos_procesador is
  'Bonificaciones de procesadores con cupo mensual de ventas brutas (hoy: Getnet Pago Inmediato). Fechas = fecha comercial de Argentina; hasta inclusive.';

insert into public.fin_promos_procesador (procesador, nombre, desde, hasta, tope_mensual, regla_frontera, activa, nota)
values (
  'getnet', 'Pago Inmediato bonificado', null, '2027-02-28', 2000000, 'pendiente', true,
  'Cupo de ventas brutas de débito y crédito por mes calendario. La venta que cruza el cupo se registra con la tasa normal y marcada (frontera_pendiente) hasta confirmar con Getnet la regla A o B.'
)
on conflict (procesador) do nothing;
