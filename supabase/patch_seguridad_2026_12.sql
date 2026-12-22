-- ============================================================
--  SPECIAL CAR — FleetSync  |  Parche de seguridad (dic 2026)
--  Ejecutar UNA VEZ en: SQL Editor → New query → Run
--
--  Qué corrige:
--   1. Nadie puede darse un rol al registrarse: el rol que manda el
--      navegador en signUp se ignora (siempre entra como conductor).
--   2. set_user_role deja de ser una RPC pública (cualquiera con la
--      anon key podía volverse admin). Solo se usa desde el SQL Editor.
--   3. El rol anónimo ya no puede leer tablas ni vistas: antes la
--      única barrera era RLS; ahora además no hay GRANT.
--   4. Las funciones SECURITY DEFINER dejan de estar abiertas a anon,
--      salvo verificar_conductor (la necesita el primer ingreso).
--   5. verificar_conductor ya no devuelve el nombre del conductor a
--      quien no ha iniciado sesión (evita consultar nombres por cédula).
--   6. Solo el staff puede escribir el historial de asignaciones.
--   7. Nueva tabla de auditoría: cambios de rol y altas/bajas de
--      perfiles quedan registrados con quién y cuándo.
--
--  Es idempotente: se puede correr más de una vez.
-- ============================================================

-- ------------------------------------------------------------
-- 1. El registro no acepta roles enviados por el navegador
-- ------------------------------------------------------------
-- Antes: el rol salía de raw_user_meta_data->>'role', y el navegador
-- controla ese campo en signUp. Ahora todo usuario nuevo es conductor;
-- el staff recibe su rol desde la función gestionar-empleados
-- (service role) o desde el SQL Editor con set_user_role.
-- El vínculo con el conductor solo se hace si el email sintético
-- corresponde al documento de ese conductor.
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_conductor uuid := nullif(new.raw_user_meta_data->>'conductor_id','')::uuid;
  v_nombre    text := '';
begin
  if v_conductor is not null then
    select c.nombre into v_nombre
      from public.conductores c
     where c.id = v_conductor
       and c.profile_id is null
       and lower(new.email) like 'c' || lower(public.norm_doc(c.documento)) || '@%';
    if not found then v_conductor := null; v_nombre := ''; end if;
  end if;

  insert into public.profiles (id, role, full_name)
  values (new.id, 'conductor', coalesce(v_nombre, ''))
  on conflict (id) do nothing;

  if v_conductor is not null then
    update public.conductores
       set profile_id = new.id
     where id = v_conductor and profile_id is null;
  end if;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 2. set_user_role solo desde el SQL Editor (rol postgres)
-- ------------------------------------------------------------
revoke execute on function public.set_user_role(text, rol_usuario) from public, anon, authenticated;

-- ------------------------------------------------------------
-- 3. Sin lectura anónima de tablas y vistas
-- ------------------------------------------------------------
-- Ningún dato se lee antes de iniciar sesión: el ingreso del conductor
-- usa la RPC verificar_conductor y Supabase Auth.
revoke all on all tables in schema public from anon;
alter default privileges in schema public revoke all on tables from anon;

-- ------------------------------------------------------------
-- 4. Funciones SECURITY DEFINER cerradas para anon
-- ------------------------------------------------------------
-- Se mantienen para anon solo las auxiliares que usan las políticas
-- RLS (sin sesión devuelven null/false) y verificar_conductor.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure::text as firma, p.proname
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prosecdef
       and p.proname not in ('get_my_role','get_my_conductor_id','is_staff','is_admin',
                             'conductor_ve_vehiculo','verificar_conductor','rls_auto_enable')
  loop
    execute format('revoke execute on function %s from public, anon', f.firma);
  end loop;
end $$;

-- authenticated conserva las RPC que usa la app (cada una revisa el rol por dentro)
do $$
declare f text;
begin
  foreach f in array array[
    'public.importar_cargue(text,jsonb)', 'public.importar_conductores(text,jsonb)',
    'public.importar_cartera(text,jsonb)', 'public.importar_consolidado(text,jsonb)',
    'public.sincronizar_flota()', 'public.estado_cupos(timestamptz,timestamptz,uuid)',
    'public.ocupacion_vehiculo(uuid,timestamptz,timestamptz)'
  ] loop
    if to_regprocedure(f) is not null then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------
-- 5. verificar_conductor sin nombre
-- ------------------------------------------------------------
drop function if exists public.verificar_conductor(text, text);
create function public.verificar_conductor(p_placa text, p_documento text)
returns table (conductor_id uuid, ya_registrado boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  return query
  select c.id, (c.profile_id is not null)
  from public.conductores c
  join public.conductor_vehiculo cv on cv.conductor_id = c.id
  join public.vehiculos v on v.id = cv.vehiculo_id
  where public.norm_doc(c.documento) = public.norm_doc(p_documento)
    and public.norm_placa(v.placa)   = public.norm_placa(p_placa)
    and c.activo and v.activo
  limit 1;
end $$;
revoke all on function public.verificar_conductor(text, text) from public;
grant execute on function public.verificar_conductor(text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 6. Historial de asignaciones: solo staff
-- ------------------------------------------------------------
create or replace function public.registrar_historial_asignacion(
  p_disponibilidad_id uuid,
  p_accion text,
  p_servicio text default null,
  p_zona text default null,
  p_notas text default null,
  p_observacion text default null
) returns void
language plpgsql security definer set search_path = public as $$
declare v_nombre text;
begin
  if not public.is_staff() then
    raise exception 'Solo el staff registra historial de asignaciones';
  end if;
  select full_name into v_nombre from public.profiles where id = auth.uid();
  insert into public.asignaciones_historial
    (disponibilidad_id, accion, servicio, zona, notas, observacion, hecho_por, hecho_por_nombre)
  values
    (p_disponibilidad_id, p_accion, p_servicio, p_zona, p_notas, p_observacion, auth.uid(), coalesce(v_nombre,''));
end $$;
revoke execute on function public.registrar_historial_asignacion(uuid,text,text,text,text,text) from public, anon;
grant execute on function public.registrar_historial_asignacion(uuid,text,text,text,text,text) to authenticated;

-- ------------------------------------------------------------
-- 7. Auditoría de roles y cuentas
-- ------------------------------------------------------------
create table if not exists public.auditoria (
  id          bigint generated always as identity primary key,
  ocurrio_en  timestamptz not null default now(),
  actor_id    uuid,          -- quién hizo el cambio (null = SQL Editor o sistema)
  actor_email text,
  accion      text not null, -- rol_cambiado, perfil_creado, perfil_eliminado, empleado_creado, ...
  objetivo_id uuid,
  detalle     jsonb not null default '{}'::jsonb
);
create index if not exists idx_auditoria_fecha on public.auditoria (ocurrio_en desc);

alter table public.auditoria enable row level security;
revoke all on public.auditoria from anon, authenticated;
grant select on public.auditoria to authenticated;
drop policy if exists "admin y jefe leen auditoria" on public.auditoria;
create policy "admin y jefe leen auditoria" on public.auditoria
  for select using (public.get_my_role() in ('admin','jefe'));
-- Sin políticas de insert/update/delete: solo escriben el trigger y la
-- función gestionar-empleados (service role). Nadie la edita desde la app.

create or replace function public.auditar_perfiles()
returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.auditoria (actor_id, accion, objetivo_id, detalle)
    values (auth.uid(), 'perfil_creado', new.id, jsonb_build_object('rol', new.role));
    return new;
  elsif tg_op = 'UPDATE' then
    if new.role is distinct from old.role then
      insert into public.auditoria (actor_id, accion, objetivo_id, detalle)
      values (auth.uid(), 'rol_cambiado', new.id,
              jsonb_build_object('antes', old.role, 'despues', new.role));
    end if;
    return new;
  else
    insert into public.auditoria (actor_id, accion, objetivo_id, detalle)
    values (auth.uid(), 'perfil_eliminado', old.id, jsonb_build_object('rol', old.role));
    return old;
  end if;
end $$;
revoke execute on function public.auditar_perfiles() from public, anon, authenticated;

drop trigger if exists trg_auditar_perfiles on public.profiles;
create trigger trg_auditar_perfiles
  after insert or update of role or delete on public.profiles
  for each row execute function public.auditar_perfiles();

-- ------------------------------------------------------------
-- Verificación: todas las columnas deben decir false
-- ------------------------------------------------------------
select
  has_function_privilege('anon', 'public.set_user_role(text, rol_usuario)', 'execute')          as anon_set_user_role,
  has_function_privilege('authenticated', 'public.set_user_role(text, rol_usuario)', 'execute') as auth_set_user_role,
  has_function_privilege('anon', 'public.importar_cargue(text, jsonb)', 'execute')              as anon_importar,
  has_table_privilege('anon', 'public.conductores', 'select')                                   as anon_lee_conductores,
  has_table_privilege('anon', 'public.cartera', 'select')                                       as anon_lee_cartera,
  has_table_privilege('anon', 'public.v_cartera_vehiculo', 'select')                            as anon_lee_v_cartera;
