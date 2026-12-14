-- ============================================================
--  PATCH: Rendimiento (timeouts / errores 500 al cargar disponibilidades)
--  Ejecutar en SQL Editor → New query → Run   (se puede ejecutar varias veces)
--
--  Síntoma: "canceling statement due to statement timeout" y errores 500 en
--  v_disponibilidades y v_docs_vehiculo para usuarios con sesión (coordinador,
--  analista…). Como administrador de la base la misma consulta tardaba 1 s;
--  como coordinador superaba los 30 s.
--
--  Causas y arreglos (NO cambian quién puede ver o editar qué, ni lo que
--  devuelven las vistas):
--  1. Las políticas RLS llamaban is_staff() / get_my_role() /
--     get_my_conductor_id() / auth.uid() UNA VEZ POR FILA (≈15.000 veces al
--     leer documentos). Envolverlas en (select …) hace que Postgres las evalúe
--     una sola vez por consulta (recomendación oficial de Supabase).
--  2. v_disponibilidades calculaba los documentos de los 1.168 vehículos
--     aunque solo se pidieran 60, y es_documento_critico() se evaluaba 3 veces
--     por documento. Ahora calcula solo los vehículos de las filas pedidas
--     (índice nuevo sobre upper(placa)) y una vez por documento.
--  Verificado en la base real dentro de una transacción revertida: mismos
--  resultados (md5) antes y después. Para un coordinador: 8 días de >30 s a
--  0,09 s; 30 días de 12,9 s a 0,5 s; v_docs_vehiculo de 2,9 s a 0,25 s.
-- ============================================================

-- ── 1) Políticas RLS: mismas reglas, evaluadas una vez por consulta ──

-- asignaciones
alter policy "staff actualiza asignacion" on public.asignaciones
  using ((select public.get_my_role()) = any (array['coordinador','jefe','analista','admin']::rol_usuario[]));
alter policy "staff asigna" on public.asignaciones
  with check ((select public.get_my_role()) = any (array['coordinador','jefe','analista','admin']::rol_usuario[]));
alter policy "staff elimina asignacion" on public.asignaciones
  using ((select public.get_my_role()) = any (array['coordinador','jefe','analista','admin']::rol_usuario[]));
alter policy "staff y dueño leen asignaciones" on public.asignaciones
  using ((select public.is_staff()) or exists (
    select 1 from public.disponibilidades d
    where d.id = asignaciones.disponibilidad_id and d.conductor_id = (select public.get_my_conductor_id())));

-- asignaciones_historial
alter policy "staff inserta historial" on public.asignaciones_historial
  with check ((select public.is_staff()));
alter policy "staff y dueño ven historial" on public.asignaciones_historial
  using ((select public.is_staff()) or exists (
    select 1 from public.disponibilidades d
    where d.id = asignaciones_historial.disponibilidad_id and d.conductor_id = (select public.get_my_conductor_id())));

-- cargues
alter policy "admin registra cargues" on public.cargues
  with check ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]));
alter policy "staff lee cargues" on public.cargues
  using ((select public.is_staff()));

-- cartera
alter policy "admin gestiona cartera" on public.cartera
  using ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]))
  with check ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]));
alter policy "staff lee cartera" on public.cartera
  using ((select public.is_staff()));

-- conductor_vehiculo
alter policy "coordinador o jefe desvincula" on public.conductor_vehiculo
  using ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "coordinador o jefe vincula" on public.conductor_vehiculo
  with check ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "ve vinculos: staff o propios" on public.conductor_vehiculo
  using ((select public.is_staff()) or conductor_id = (select public.get_my_conductor_id()));

-- conductores
alter policy "conductor ve lo suyo, staff todo" on public.conductores
  using (profile_id = (select auth.uid()) or (select public.is_staff()));
alter policy "coordinador o jefe elimina conductor" on public.conductores
  using ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "staff crea conductores" on public.conductores
  with check ((select public.get_my_role()) = any (array['coordinador','jefe','analista','admin']::rol_usuario[]));
alter policy "staff o dueño actualiza conductor" on public.conductores
  using (profile_id = (select auth.uid())
         or (select public.get_my_role()) = any (array['coordinador','jefe','analista','admin']::rol_usuario[]));

-- config
alter policy "admin gestiona config" on public.config
  using ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]))
  with check ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]));
alter policy "staff lee config" on public.config
  using ((select public.is_staff()));

-- consolidado
alter policy "admin gestiona consolidado" on public.consolidado
  using ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]))
  with check ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]));
alter policy "staff lee consolidado" on public.consolidado
  using ((select public.is_staff()));

-- cupos_franja
alter policy "gestores editan cupos" on public.cupos_franja
  using ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]))
  with check ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "staff lee cupos" on public.cupos_franja
  using ((select public.is_staff()));

-- disponibilidades
alter policy "actualiza: dueño o staff" on public.disponibilidades
  using (conductor_id = (select public.get_my_conductor_id())
         or (select public.get_my_role()) = any (array['analista','coordinador','admin']::rol_usuario[]));
alter policy "crea: dueño o analista/coordinador" on public.disponibilidades
  with check (conductor_id = (select public.get_my_conductor_id())
         or (select public.get_my_role()) = any (array['analista','coordinador','admin']::rol_usuario[]));
alter policy "lee: dueño o staff" on public.disponibilidades
  using (conductor_id = (select public.get_my_conductor_id()) or (select public.is_staff()));

-- documentos
alter policy "admin gestiona documentos" on public.documentos
  using ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]))
  with check ((select public.get_my_role()) = any (array['admin','jefe']::rol_usuario[]));
alter policy "staff lee documentos" on public.documentos
  using ((select public.is_staff()));

-- profiles
alter policy "perfil propio actualiza" on public.profiles
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()) and role = (select public.get_my_role()));
alter policy "perfil propio o staff lee" on public.profiles
  using (id = (select auth.uid()) or (select public.is_staff()));

-- ubicaciones (misma regla que antes; ver nota al final)
alter policy "conductor reporta su ubicacion" on public.ubicaciones
  with check (conductor_id = (select public.get_my_conductor_id()) and exists (
    select 1 from public.conductor_vehiculo cv
    where cv.conductor_id = cv.conductor_id and cv.vehiculo_id = cv.vehiculo_id));
alter policy "lee ubicaciones: dueño o staff" on public.ubicaciones
  using (conductor_id = (select public.get_my_conductor_id()) or (select public.is_staff()));

-- vehiculos
alter policy "coordinador o jefe crea vehiculo" on public.vehiculos
  with check ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "coordinador o jefe edita vehiculo" on public.vehiculos
  using ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "coordinador o jefe elimina vehiculo" on public.vehiculos
  using ((select public.get_my_role()) = any (array['coordinador','jefe','admin']::rol_usuario[]));
alter policy "ve vehiculos: staff o conductor vinculado" on public.vehiculos
  using ((select public.is_staff()) or public.conductor_ve_vehiculo(id));

-- ── 2) Documentos por vehículo ──
-- placa_norm = upper(placa), calculada por la base. Con RLS, Postgres no puede
-- usar un índice sobre upper(placa) (upper no es "leakproof"); sobre una
-- columna normal sí. Mismo criterio de comparación que antes.
alter table public.documentos add column if not exists placa_norm text generated always as (upper(placa)) stored;
create index if not exists idx_doc_placa_norm on public.documentos (placa_norm);
drop index if exists public.idx_doc_placa_upper;
analyze public.documentos;

-- v_docs_vehiculo (todos los vehículos, página de documentos): en una sola
-- pasada y con es_documento_critico() una vez por documento (antes 3).
-- Mismas columnas y mismos valores.
create or replace view public.v_docs_vehiculo
with (security_invoker = true) as
select v.id as vehiculo_id,
       v.placa,
       count(*) filter (where d.estado = 'Expiro')                                     as docs_vencidos,
       count(*) filter (where d.estado = 'Sin Cargar')                                 as docs_sin_cargar,
       count(*) filter (where d.estado = 'Vigente')                                    as docs_vigentes,
       count(*) filter (where d.crit and d.estado = any (array['Expiro','Sin Cargar'])) as criticos_pendientes,
       count(*) filter (where d.crit and d.estado = 'Expiro')                          as criticos_vencidos,
       string_agg(distinct case when d.crit and d.estado = any (array['Expiro','Sin Cargar'])
                                then d.nombre_documento || ' (' || d.estado || ')' end, ', ') as detalle_criticos,
       min(d.vigente_hasta) filter (where d.estado = 'Vigente')                        as proximo_vencimiento
from public.vehiculos v
left join (
  -- offset 0: evita que Postgres repita es_documento_critico() en cada filtro
  select upper(dd.placa) as placa_up, dd.estado, dd.nombre_documento, dd.vigente_hasta,
         public.es_documento_critico(dd.nombre_documento) as crit
  from public.documentos dd
  offset 0
) d on d.placa_up = v.placa
group by v.id, v.placa;

-- v_disponibilidades: los documentos se calculan solo para los vehículos de
-- las filas pedidas (con el índice de arriba), no para los 1.168. Mismas
-- columnas, mismo orden y mismos valores que antes.
create or replace view public.v_disponibilidades
with (security_invoker = true) as
select d.id, d.conductor_id, d.vehiculo_id, d.inicio, d.fin, d.localidad, d.notas, d.estado,
       d.motivo_cancelacion, d.created_at, d.validada_at,
       c.nombre as conductor_nombre, c.documento, c.telefono,
       v.placa, v.tipo_vehiculo, v.numero_interno,
       ar.asignacion_id, a1.servicio, a1.zona, a1.estado as asignacion_estado,
       a1.notas as asignacion_notas, a1.observacion_baja,
       coalesce(ar.total_asignaciones, 0::bigint) as total_asignaciones,
       coalesce(ar.horas_asignadas, 0::numeric)   as horas_asignadas,
       ar.asignaciones_json,
       coalesce(dv.criticos_pendientes, 0::bigint) as docs_criticos_pendientes,
       coalesce(dv.criticos_vencidos, 0::bigint)   as docs_criticos_vencidos,
       coalesce(dv.docs_vencidos, 0::bigint)       as docs_vencidos,
       coalesce(dv.docs_sin_cargar, 0::bigint)     as docs_sin_cargar,
       dv.detalle_criticos,
       coalesce(cv2.periodos_vencidos, 0)          as cartera_periodos_vencidos,
       coalesce(cv2.valor_vencido, 0::numeric)     as cartera_valor_vencido
from public.disponibilidades d
join public.conductores c on c.id = d.conductor_id
join public.vehiculos v   on v.id = d.vehiculo_id
left join public.v_asignaciones_resumen ar on ar.disponibilidad_id = d.id
left join public.asignaciones a1 on a1.id = ar.asignacion_id
left join lateral (
  select count(*) filter (where x.crit and x.estado = any (array['Expiro','Sin Cargar'])) as criticos_pendientes,
         count(*) filter (where x.crit and x.estado = 'Expiro')                          as criticos_vencidos,
         count(*) filter (where x.estado = 'Expiro')                                     as docs_vencidos,
         count(*) filter (where x.estado = 'Sin Cargar')                                 as docs_sin_cargar,
         string_agg(distinct case when x.crit and x.estado = any (array['Expiro','Sin Cargar'])
                                  then x.nombre_documento || ' (' || x.estado || ')' end, ', ') as detalle_criticos
  from (select dd.estado, dd.nombre_documento,
               public.es_documento_critico(dd.nombre_documento) as crit
        from public.documentos dd
        where dd.placa_norm = v.placa
        offset 0) x
) dv on true
left join public.v_cartera_vehiculo cv2 on cv2.placa = v.placa;

-- NOTA (sin cambiar aquí): la política "conductor reporta su ubicacion"
-- compara cv.conductor_id = cv.conductor_id y cv.vehiculo_id = cv.vehiculo_id
-- (siempre verdadero), así que no verifica que el conductor esté vinculado
-- al vehículo que reporta. Se dejó igual para no cambiar permisos sin
-- revisarlo; corregirlo es un cambio aparte.
