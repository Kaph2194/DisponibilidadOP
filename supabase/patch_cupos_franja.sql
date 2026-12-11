-- ============================================================
--  PATCH: Cupos por franja horaria
--  Ejecutar en SQL Editor → New query → Run   (se puede ejecutar varias veces)
--
--  Qué hace: permite definir franjas (ej. "Día" 07:00–19:00) con un cupo de
--  carros. Cuando un día ya hay ese número de carros distintos con
--  disponibilidad (pendiente o validada) que toca la franja, los CONDUCTORES
--  no pueden subir más disponibilidades que toquen esa franja ese día; solo
--  quedan abiertas las otras horas (ej. 19:00–07:00).
--
--  - Una franja puede cruzar la medianoche (ej. "Noche" 19:00–07:00): la del
--    día D va de D 19:00 a D+1 07:00.
--  - Un carro que ya cuenta en la franja puede subir otro turno en ella (no
--    suma un carro nuevo).
--  - El staff (analista, coordinador, jefe, admin) NO queda bloqueado: la app
--    le avisa y puede crear excepciones. Los procesos internos (sin usuario)
--    tampoco.
--  - Validar, rechazar o cancelar nunca se bloquea.
--  - Sin franjas activas, no cambia nada.
-- ============================================================

create table if not exists public.cupos_franja (
  id          uuid primary key default gen_random_uuid(),
  nombre      text not null,
  hora_inicio time not null,
  hora_fin    time not null,
  cupo        int  not null check (cupo > 0),
  activo      boolean not null default true,
  updated_by  uuid references public.profiles(id),
  updated_at  timestamptz not null default now(),
  constraint chk_cupo_horas check (hora_inicio <> hora_fin)
);

alter table public.cupos_franja enable row level security;

drop policy if exists "staff lee cupos" on public.cupos_franja;
create policy "staff lee cupos" on public.cupos_franja
  for select using (public.is_staff());

drop policy if exists "gestores editan cupos" on public.cupos_franja;
create policy "gestores editan cupos" on public.cupos_franja
  for all using (public.get_my_role() in ('coordinador','jefe','admin'))
  with check (public.get_my_role() in ('coordinador','jefe','admin'));

-- ── Instancias de las franjas activas que se cruzan con [p_desde, p_hasta) ──
-- Devuelve, por franja y por día, cuántos carros distintos la ocupan.
-- p_vehiculo (opcional): indica si ese carro ya cuenta en la instancia.
create or replace function public.estado_cupos(
  p_desde    timestamptz,
  p_hasta    timestamptz,
  p_vehiculo uuid default null
)
returns table (
  cupo_id            uuid,
  nombre             text,
  fecha              date,
  inicio             timestamptz,
  fin                timestamptz,
  ocupados           int,
  cupo               int,
  lleno              boolean,
  vehiculo_ya_cuenta boolean
)
language sql stable security definer set search_path = public as $$
  with inst as (
    select c.id, c.nombre, c.cupo, d::date as fecha,
           ((d::date + c.hora_inicio) at time zone 'America/Bogota') as ini,
           (((d::date + case when c.hora_fin <= c.hora_inicio then 1 else 0 end) + c.hora_fin)
              at time zone 'America/Bogota') as fin
    from public.cupos_franja c
    cross join generate_series(
      ((p_desde at time zone 'America/Bogota')::date - 1)::timestamp,
      ((p_hasta at time zone 'America/Bogota')::date)::timestamp,
      interval '1 day') d
    where c.activo
  )
  select i.id, i.nombre, i.fecha, i.ini, i.fin,
         x.n, i.cupo, x.n >= i.cupo, coalesce(x.ya, false)
  from inst i
  cross join lateral (
    select count(distinct dp.vehiculo_id)::int as n,
           bool_or(dp.vehiculo_id = p_vehiculo) as ya
    from public.disponibilidades dp
    where dp.estado in ('pendiente','validada')
      and dp.inicio < i.fin and dp.fin > i.ini
  ) x
  where i.ini < p_hasta and i.fin > p_desde
  order by i.ini, i.nombre;
$$;

revoke all on function public.estado_cupos(timestamptz, timestamptz, uuid) from public, anon;
grant execute on function public.estado_cupos(timestamptz, timestamptz, uuid) to authenticated;

-- ── Bloqueo en la base (no se puede saltar desde la app) ──
create or replace function public.check_cupo_franja()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r record;
begin
  -- Solo cuando la fila queda activa y algo relevante cambió
  if new.estado not in ('pendiente','validada') then return new; end if;
  if tg_op = 'UPDATE'
     and old.estado in ('pendiente','validada')
     and old.inicio = new.inicio and old.fin = new.fin
     and old.vehiculo_id = new.vehiculo_id then
    return new;                          -- p. ej. validar: nunca se bloquea
  end if;
  -- Staff y procesos internos (sin usuario) pueden crear excepciones
  if auth.uid() is null or public.is_staff() then return new; end if;

  -- Serializa a quienes intentan entrar a la misma franja del mismo día,
  -- para que dos conductores no ocupen el último cupo a la vez
  for r in
    select * from public.estado_cupos(new.inicio, new.fin, new.vehiculo_id) order by cupo_id, fecha
  loop
    perform pg_advisory_xact_lock(hashtext('cupo:' || r.cupo_id || ':' || r.fecha));
  end loop;

  for r in
    select * from public.estado_cupos(new.inicio, new.fin, new.vehiculo_id)
    where lleno and not vehiculo_ya_cuenta
  loop
    raise exception 'CUPO_LLENO|%|%|%|%|%|%', r.nombre, r.fecha,
      to_char(r.inicio at time zone 'America/Bogota', 'HH24:MI'),
      to_char(r.fin    at time zone 'America/Bogota', 'HH24:MI'),
      r.ocupados, r.cupo
      using errcode = 'P0001';
  end loop;
  return new;
end $$;

drop trigger if exists trg_disp_cupo_franja on public.disponibilidades;
create trigger trg_disp_cupo_franja
  before insert or update of inicio, fin, vehiculo_id, estado on public.disponibilidades
  for each row execute function public.check_cupo_franja();
