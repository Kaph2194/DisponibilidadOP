-- ============================================================
--  PATCH: Ocupación de un vehículo (turnos de todos sus conductores)
--  Ejecutar en SQL Editor → New query → Run
--
--  Para qué: cuando dos o más conductores comparten un vehículo, un
--  conductor no puede leer los turnos de los demás (RLS). Por eso, al
--  chocar con el turno de otro, solo veía "ya tiene una disponibilidad
--  que se cruza" sin saber cuál. Esta función devuelve los turnos
--  activos (pendiente/validada) del vehículo en un rango, para que la
--  app muestre las horas ocupadas y diga exactamente con qué choca.
--
--  Seguridad: solo responde si quien consulta es staff o está vinculado
--  al vehículo. Devuelve solo horario, estado y el nombre corto del
--  conductor; no expone documento, teléfono ni notas.
-- ============================================================

create or replace function public.ocupacion_vehiculo(
  p_vehiculo uuid,
  p_desde    timestamptz,
  p_hasta    timestamptz
)
returns table (
  id        uuid,
  inicio    timestamptz,
  fin       timestamptz,
  estado    text,
  es_mio    boolean,
  conductor text
)
language sql stable security definer set search_path = public as $$
  select d.id, d.inicio, d.fin, d.estado::text,
         d.conductor_id is not distinct from public.get_my_conductor_id() as es_mio,
         -- nombre corto: dos primeras palabras del nombre
         array_to_string((regexp_split_to_array(trim(c.nombre), '\s+'))[1:2], ' ') as conductor
  from public.disponibilidades d
  join public.conductores c on c.id = d.conductor_id
  where d.vehiculo_id = p_vehiculo
    and d.estado in ('pendiente', 'validada')
    and d.inicio < p_hasta
    and d.fin    > p_desde
    and (public.is_staff() or public.conductor_ve_vehiculo(p_vehiculo))
  order by d.inicio;
$$;

revoke all on function public.ocupacion_vehiculo(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.ocupacion_vehiculo(uuid, timestamptz, timestamptz) to authenticated;
