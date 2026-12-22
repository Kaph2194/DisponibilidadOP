-- ============================================================
--  SPECIAL CAR — FleetSync  |  Asignar roles al equipo inicial
--  Ejecutar en: SQL Editor → New query → Run
--
--  Este archivo YA NO crea cuentas ni contraseñas. Nunca pongas una
--  contraseña en un archivo del repositorio: el repo es público.
--
--  Paso previo (una vez por persona):
--   Authentication → Users → "Invite user" → escribe su correo.
--   Cada persona recibe un enlace y define SU PROPIA contraseña.
--   (Si alguien no tiene correo, crea la cuenta desde la app, menú
--    "Equipo", con una contraseña temporal distinta para cada uno, de
--    10 o más caracteres, y entrégala en persona.)
--
--  Después, edita la lista de abajo y ejecuta este archivo para
--  asignar los roles. Las cuentas que aún no existan se reportan.
-- ============================================================

with equipo(email, nombre, rol) as (
  values
    ('admin@specialcar.com.co',    'Administrador', 'admin'),
    ('jose@specialcar.com.co',     'José',          'jefe'),
    ('christian@specialcar.com.co','Christian',     'coordinador'),
    ('miguel@specialcar.com.co',   'Miguel',        'coordinador'),
    ('nataly@specialcar.com.co',   'Nataly',        'coordinador'),
    ('claudia@specialcar.com.co',  'Claudia',       'coordinador'),
    ('juan@specialcar.com.co',     'Juan',          'analista')
),
asignados as (
  insert into public.profiles (id, role, full_name)
  select u.id, e.rol::rol_usuario, e.nombre
    from equipo e
    join auth.users u on lower(u.email) = lower(e.email)
  on conflict (id) do update set role = excluded.role, full_name = excluded.full_name
  returning id
)
select e.email, e.rol,
       case when u.id is null then 'FALTA: invítalo primero en Authentication → Users'
            else 'rol asignado' end as resultado
  from equipo e
  left join auth.users u on lower(u.email) = lower(e.email)
 order by e.rol, e.email;
