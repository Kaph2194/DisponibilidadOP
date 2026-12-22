# 🚗 Special CAR — FleetSync v2.1 (Supabase)

Sistema de disponibilidad y programación de flota con 4 roles, base de datos en Supabase, seguridad por fila (RLS), reportería con gráficas y mapa de calor.

## Roles

| Rol | Ingreso | Qué hace |
|---|---|---|
| **Administrador** | Email + contraseña | Configura **todo**: gestiona el equipo (invita, asigna roles, elimina) y **carga la base diaria de conductores** desde el Excel de la plataforma (importar/exportar). Tiene acceso a todas las pantallas |
| **Conductor** | Placa + Documento + PIN personal | Sube su disponibilidad por franjas eligiendo con cuál de sus vehículos, reporta la ubicación GPS del vehículo, ve/cancela sus turnos |
| **Analista** | Email + contraseña | Valida disponibilidades (valida/rechaza), crea disponibilidades a nombre de conductores, registra conductores |
| **Coordinador de operaciones** | Email + contraseña | Programa los vehículos (asigna servicio/ruta/zona), administra vehículos y **vincula conductores a vehículos** |
| **Jefe de operación** | Email + contraseña | Reportería completa (KPIs, franjas, zonas, mapa de calor, sin asignar), administra vehículos y vincula conductores, y **gestiona el equipo: crea, elimina y cambia el rol de los empleados** |

## Modelo conductor ⟷ vehículo (muchos a muchos)

- Un **vehículo puede tener varios conductores**, pero la base de datos **rechaza** dos disponibilidades del mismo vehículo que se crucen en horario.
- Un **conductor puede operar varios vehículos**, pero la base de datos **rechaza** dos disponibilidades del mismo conductor que se crucen en horario (aunque sean vehículos distintos).
- Solo el **coordinador** y el **jefe de operación** pueden vincular/desvincular conductores de vehículos (página *Flota*).
- Estas reglas son *exclusion constraints* de Postgres: se cumplen aunque dos personas guarden al mismo tiempo, y la app muestra un mensaje claro (⛔ "ese vehículo/conductor ya tiene una disponibilidad que se cruza…").
- Los turnos **cancelados o rechazados liberan la franja** automáticamente.

## Instalación (15 minutos)

### 1. Crea el proyecto en Supabase
1. Entra a [supabase.com](https://supabase.com) → **New project** (plan gratuito sirve).
2. Espera a que el proyecto esté listo.

### 2. Ejecuta el esquema
1. Menú **SQL Editor** → **New query**.
2. Pega **todo** el contenido de `supabase/schema.sql` → **Run**.
3. Debe terminar sin errores. Esto crea tablas, roles, vistas, funciones y las políticas de seguridad (RLS).

### 3. Configura la autenticación y crea el equipo
1. **Authentication → Sign In / Providers → Email**: desactiva **"Confirm email"** (ni conductores ni staff necesitan confirmar correo).
2. Ejecuta `supabase/patch_seguridad_2026_12.sql` (**SQL Editor → New query → Run**). La última consulta debe mostrar todo en `false`.
3. Invita a cada persona del equipo en **Authentication → Users → Invite user**: cada una define **su propia contraseña** desde el correo. Nunca uses una contraseña compartida ni la escribas en un archivo del repositorio (el repo es público).
4. Asigna los roles: edita la lista de `supabase/crear_equipo.sql` y ejecútalo (**SQL Editor → Run**). Solo asigna roles; no crea cuentas ni contraseñas.

De ahí en adelante, **José gestiona el equipo desde la app** (menú "Equipo"): crear nuevos empleados, cambiar roles, restablecer contraseñas y eliminar. Para eso hay que desplegar una función segura (paso 3b).

### 3b. Desplegar la función de gestión de equipo
El jefe crea y elimina cuentas desde la app mediante una **Edge Function** (así la llave de administrador nunca queda expuesta en el navegador). Se instala una sola vez:

1. Instala el CLI de Supabase (en tu computador):
   - macOS: `brew install supabase/tap/supabase`
   - Windows (scoop): `scoop install supabase`
   - o vía npm: `npm install -g supabase`
2. En la carpeta del proyecto:
```bash
supabase login
supabase link --project-ref TU_PROJECT_REF     # el ref sale en Settings → General
supabase functions deploy gestionar-empleados --no-verify-jwt
```
3. Listo. La función usa automáticamente las llaves internas del proyecto (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY`), que Supabase ya inyecta; no tienes que configurarlas.

> El `TU_PROJECT_REF` es el identificador corto del proyecto (ej. `abcdefghijklmno`), visible en la URL del dashboard y en Settings → General.
>
> Si aún no despliegas la función, todo lo demás funciona; solo el panel "Equipo" mostrará un aviso de que la función no está disponible.

> Los **conductores no se crean en Authentication**: el staff los registra en la app (página *Flota*), el coordinador o jefe los **vincula a uno o más vehículos**, y la cuenta se crea sola la primera vez que el conductor entra con **placa (de un vehículo vinculado) + documento + un PIN de 6 números que él mismo elige** en ese primer ingreso. Una persona = una cuenta, aunque opere varios vehículos.

### 4. Configura `config.js`
En Supabase: **Settings → API** → copia la URL y la `anon public` key:
```javascript
const APP_CONFIG = {
  SUPABASE_URL: "https://abcdefgh.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOi...",
  DRIVER_EMAIL_DOMAIN: "conductores.specialcar.com.co",
  PERMITIR_INGRESO_ANTIGUO: true   // ver "Seguridad": pásalo a false cuando todos tengan PIN
};
```
La `anon key` es pública por diseño: los datos están protegidos por RLS en la base de datos, no por ocultar la llave.

### 5. Publica
Sube `index.html`, `config.js`, `js/`, `assets/` a **GitHub Pages** (o Netlify/Vercel):
1. Repo público → Settings → Pages → Branch `main` → Save.
2. Tu app queda en `https://TU_USUARIO.github.io/NOMBRE_REPO/`.

> A diferencia de la versión anterior con Apps Script, **esta versión sí funciona en localhost** (no hay problemas de CORS ni JSONP).

## Flujo operativo

1. **Conductor** entra con placa + documento + PIN → sube disponibilidad (días + franja horaria, soporta turnos que cruzan medianoche) → reporta la ubicación GPS del vehículo.
2. **Analista** revisa la cola de *pendientes* → **Valida** o **Rechaza**. También puede crear disponibilidades por teléfono a nombre del conductor (quedan validadas de una vez).
3. **Coordinador** abre *Programación*, elige el día → asigna servicio/ruta y zona a cada disponibilidad validada. El contador rojo "Sin asignar" debe llegar a 0.
4. **Jefe de operación** abre *Centro de decisión* con el rango de fechas → ve cobertura (%), gráfica apilada por franja horaria (asignados vs sin asignar), gráfica por localidad, **mapa de calor** (concentración por zona o por GPS reportado) y la tabla de vehículos sin asignar para tomar decisiones con el equipo.

## Cargue diario de la base de conductores (rol Administrador)

El administrador entra a la pestaña **Base de datos** y:

- **⬆ Cargar documento del día:** sube el Excel `DocumentosAfiliados_*.xlsx` (el mismo que exporta tu plataforma actual, con columnas Empresa, Placa, Tipo, Nombre, Nro Identificacion, Nombre Documento, Inicio Vigencia, Vigente Hasta, Estado, Fecha - Hora Cargue, Usuario). El sistema **deriva automáticamente** los conductores (filas tipo *Conductor*), los vehículos (por placa), los vínculos conductor-vehículo y el estado de vigencia de cada documento. Es idempotente: volver a subir el mismo archivo no duplica nada; solo agrega lo nuevo y refresca la foto de documentos.
- **⬇ Descargar base actual:** exporta todos los documentos a un Excel con el mismo formato, para respaldo.
- **Tabla de vencimientos:** muestra los vehículos con documentos vencidos o sin cargar (SOAT, tecnomecánica, licencia, etc.), para no programar un vehículo con papeles al día.

### Cargue automático diario (activo)

Los 4 cargues se hacen solos desde un proyecto de Google Apps Script propio de FleetSync, en la carpeta [`apps-script/`](apps-script/) de este repositorio (cuenta directortransporte@), que entra al portal SGT a las 6, 12 y 17 h, descarga los reportes y llama las mismas funciones que usa esta app:

| Cargue | Función | Reporte del portal |
|---|---|---|
| Base de documentos | `importar_cargue` | Documentos Afiliados (Activos, Detallado) |
| Conductores | `importar_conductores` | Conductores Gral (Activos) |
| Consolidado | `importar_consolidado` | Parque Automotor, 6 empresas, **solo activos** |
| Cartera | `importar_cartera` | Cartera de Rodamientos (Activos) |

- Inicia sesión con un usuario de FleetSync de rol **admin** o **jefe**; las credenciales están en las *Propiedades del script*, nunca en este repositorio.
- Los Excel **no se guardan en este repositorio** (es público y contienen datos personales).
- Es independiente del módulo de Cartera (proyecto SpecialTO).
- Instalación y diagnóstico: [`apps-script/CARGUE_AUTOMATICO.md`](apps-script/CARGUE_AUTOMATICO.md).

## Flota creada desde las bases de datos y el consolidado

Cada cargue alimenta la **Flota** automáticamente, para que los conductores puedan ingresar con **Placa + Documento**:

| Cargue | Crea vehículos | Vincula para el ingreso |
|---|---|---|
| Base de documentos (`DocumentosAfiliados_*.xlsx`) | Sí | Filas tipo *Conductor* |
| Conductores (Inf. general) | Sí (Placa #1…#5) | El conductor con cada placa |
| Cartera | Sí | El **afiliado** con su placa |
| Consolidado | Sí (con N° interno, clase y empresa) | El **propietario** con su placa |

- Placas y documentos se normalizan (`abc-123` → `ABC123`, `1.023.456` → `1023456`), así el conductor puede escribirlos como quiera al ingresar.
- Si el propietario es una empresa (SAS, LTDA, S.A., etc.) se crea el vehículo pero no se registra la empresa como conductor.
- El botón **🚗 Crear vehículos en flota** (pestaña Consolidado) crea lo que falte con los datos ya cargados, sin volver a subir archivos.

**Para activarlo en un proyecto que ya está funcionando:** SQL Editor → pega `supabase/crear_flota_desde_bases.sql` → Run. Al final muestra cuántos vehículos, conductores y vínculos creó con lo que ya estaba cargado. Es seguro correrlo varias veces.

## Alerta de documentos antes de despachar

Con el cargue diario, el sistema sabe qué documentos de cada vehículo están **vencidos** o **sin cargar**. Los clasifica en dos grupos:

- **Críticos para circular** (bloquean el despacho): SOAT, revisión técnico-mecánica, revisión preventiva, licencia de conducción, seguro de responsabilidad civil, tarjeta de operación, exámenes médicos y planilla de seguridad social.
- **Administrativos** (solo advertencia): RUT, hoja de vida, contratos, etc.

La alerta aparece en varios puntos:

- **Programación (coordinador/admin):** cada vehículo pendiente muestra su estado documental. Si tiene un documento crítico vencido o sin cargar, la fila se marca en rojo y el botón cambia a "Despachar igual". Al intentar asignarlo, el modal muestra qué documentos faltan y **exige marcar una casilla de confirmación** ("despacho bajo mi responsabilidad") antes de continuar. La asignación queda marcada con la nota `[DESPACHADO CON DOCS PENDIENTES]` para trazabilidad.
- **Validación (analista):** cada disponibilidad muestra una etiqueta con su estado documental.
- **Reportería (jefe):** KPI "Con docs críticos" y una tabla de todos los vehículos del rango con documentos pendientes, con el detalle de cuáles.
- **Inicio (conductor):** si su vehículo tiene documentos críticos pendientes, se le avisa en sus próximos turnos para que lo reporte.

El bloqueo no es absoluto (operaciones puede despachar bajo su responsabilidad con la confirmación), pero nunca pasa desapercibido. Si prefieres que sea un bloqueo **total** (imposible asignar hasta regularizar), se puede endurecer con una sola línea; dime y lo cambio.

## Operación 24/7: turnos partidos

La operación no para, así que un turno puede **empezar hoy en la noche y terminar mañana en la madrugada** (ej. 22:00 → 06:00):

- **Subir disponibilidad:** si la hora de fin es menor o igual a la de inicio, el turno es *partido* y termina al día siguiente. El día marcado es el día en que **empieza**.
- **Programación:** el día muestra **todo turno que se cruce con él**, incluidos los que empezaron la noche anterior (etiqueta 🌙 *Viene de…*) y los que siguen en la madrugada siguiente (🌙 *Termina…*). Así, al programar el viernes ves también los carros disponibles de 00:00 a 06:00 que subieron turno el jueves. Es la misma disponibilidad: si ya se asignó el jueves, aparece asignada también el viernes.
- **Asignar:** al escribir las horas del servicio, el modal muestra la fecha real (ej. *Vie 20/11 · 02:00 → 05:00*); las horas antes del inicio del turno se toman del día siguiente.
- **Fechas:** los rangos se muestran con el día de fin cuando cambia (*Jue 19/11 · 22:00 → Vie 20/11 06:00 🌙*). Los Excel traen *Fecha fin* y *Turno partido*.
- **Validación y Reportería** siguen contando cada turno en el día en que empieza, para no contarlo dos veces.

### Vehículos compartidos: horas ocupadas

Si varios conductores comparten un vehículo, al subir disponibilidad el formulario muestra **qué horas ya tiene tomadas el vehículo** en los días marcados (de cualquier conductor, incluido el turno nocturno del día anterior que termina en la madrugada). Con un solo día marcado, esas horas aparecen **tachadas** en la barra.

Si la franja elegida se cruza, dice exactamente con qué turno y sugiere una hora (ej. *Dom 6/12: se cruza con Sáb 5/12 · 22:00 → Dom 6/12 10:00 de Claudia Vanessa. Puedes empezar desde las 10:00.*). Si se marcaron varios días y solo algunos chocan, pregunta si guardar los demás.

**Requiere ejecutar una vez** `supabase/patch_ocupacion_vehiculo.sql` en el SQL Editor (crea la función `ocupacion_vehiculo`; solo responde a staff o a conductores vinculados al vehículo y no expone documento, teléfono ni notas). Sin ese paso la app funciona igual, pero sin el detalle: guarda día por día y avisa qué días no se pudieron guardar.

## Cupos por franja (bloquear horarios cuando ya hay suficientes carros)

En **Programación → 🔒 Cupos por franja** (coordinador, jefe y admin) se definen franjas con un cupo de carros. Ejemplo:

| Franja | Horario | Cupo |
|---|---|---|
| Día | 07:00 → 19:00 | 20 |
| Noche | 19:00 → 07:00 | 30 |

Cuando un día ya hay **20 carros distintos** con disponibilidad (pendiente o validada) que toca la franja *Día*, los conductores **ya no pueden subir disponibilidades que toquen 07:00–19:00 ese día**; solo queda abierto 19:00 → 07:00 (y al revés si se llena la *Noche*).

- **Conductor:** las horas bloqueadas aparecen con 🔒 en la barra y no se puede empezar en ellas (sí se puede *terminar* a las 07:00). El panel muestra cada franja con su ocupación (ej. *Día: 20/20 carros · 🔒 lleno*) y sugiere el horario abierto.
- **Carro que ya cuenta** en la franja: puede subir otro turno ahí (no suma un carro nuevo).
- **Staff** (analista, coordinador, jefe, admin): recibe el aviso y puede crear la disponibilidad como **excepción**.
- **Programación** muestra el estado de cada franja del día (ej. *🔒 Día 07:00–19:00 · 20/20 lleno*).
- Las franjas se pueden **pausar** sin borrarlas. Validar, rechazar o cancelar nunca se bloquea; cancelar o rechazar libera cupo.
- El bloqueo está **en la base de datos** (no se puede saltar desde la app) y evita que dos conductores tomen el último cupo al mismo tiempo.

**Requiere ejecutar una vez** `supabase/patch_cupos_franja.sql` en el SQL Editor. Mientras no haya franjas creadas, no bloquea nada.

## Exportar a Excel (Programación y Validación)

Ambas pantallas tienen un botón **⬇ Exportar Excel** y un buscador (placa, conductor, documento, N° interno o localidad). El Excel contiene **lo que se ve en pantalla**: si hay una búsqueda activa, solo esos resultados.

| Pantalla | Archivo | Hojas |
|---|---|---|
| **Programación** | `Programacion_AAAA-MM-DD.xlsx` | **Programación**: una fila por servicio asignado (o una fila "Sin asignar"), con turno, servicio, zona, horas y pico y placa · **Sin asignar**: vehículos sin servicio o con horas libres · **Resumen**: KPIs del día, pico y placa, quién exportó |
| **Validación** | `Validacion_<estado>_<desde>_a_<hasta>.xlsx` | **Disponibilidades**: fecha, horas, vehículo, conductor, estado, fecha de validación, notas, motivo de cancelación · **Resumen**: conteo por estado |

Las columnas traen filtro automático y ancho ajustado. No requiere cambios en la base de datos.

## Pico y placa (servicio transporte especial)

La programación muestra automáticamente el **pico y placa del día** para servicio de transporte especial en Bogotá: un banner con los dos dígitos restringidos, y cada vehículo se marca con 🚦 y **el tramo exacto de su turno que cae en la restricción** (5:30–21:00), día por día. Un turno de 22:00 a 05:00 nunca queda marcado; uno de 22:00 a 07:00 se marca de 05:30 a 07:00 solo si la placa está restringida el día siguiente. Al asignar, el modal avisa si el servicio elegido cae en pico y placa. La regla es la rotación oficial de parejas de dígitos (lun-sáb, 5:30am–9:00pm; domingos y festivos no aplica). Incluye un enlace a pyphoy.com para verificar. Si el gobierno cambia el decreto (próxima revisión oficial: enero 2027), basta actualizar el ancla en `js/app.js`. Los festivos están cargados para 2026 y 2027 (constante `FESTIVOS`); a finales de 2027 hay que añadir los de 2028.

## Conductores anclados a placa

Al crear un conductor nuevo, es **obligatorio** vincularlo al menos a un vehículo/placa en el mismo momento. Después se le pueden añadir más placas desde la tabla de vehículos. Un conductor nunca queda "suelto" sin vehículo.

## Roles: admin y jefe

Tanto el **administrador** como el **jefe de operación** pueden gestionar el equipo (crear, eliminar, cambiar roles y contraseñas). El admin puede gestionar incluso al jefe de operación. El sistema impide quedarse sin ningún jefe/admin.

## Modelo de datos

```
profiles            (usuario ↔ rol: conductor, analista, coordinador, jefe, admin)
conductores         (persona: nombre, documento=PIN, teléfono, localidad, empresa)
vehiculos           (placa, tipo, número interno, localidad, empresa)
conductor_vehiculo  (vínculo M:N — lo administran coordinador, jefe y admin)
disponibilidades    (conductor + vehículo + inicio/fin — con restricciones de NO solapamiento)
asignaciones        (servicio, zona, notas — 1 por disponibilidad)
ubicaciones         (lat/lng por conductor y vehículo)
documentos          (foto diaria de vigencias: SOAT, tecnomecánica, licencia, etc.)
cargues             (auditoría de cada importación diaria)
```

El cargue diario del Excel alimenta `conductores`, `vehiculos`, `conductor_vehiculo` y `documentos` mediante la función `importar_cargue`, que solo pueden ejecutar admin y jefe.

Seguridad: cada tabla tiene **Row Level Security**. Un conductor solo ve y modifica lo suyo; el staff ve todo; solo el coordinador puede crear asignaciones; solo analista/coordinador validan. Todo se verifica en la base de datos, no en el navegador.

## Seguridad

**Contraseñas y PIN**
- Nadie comparte contraseña: cada persona del equipo define la suya (invitación por correo) y la app exige 10 caracteres o más al crear o restablecer.
- Conductores: la contraseña ya no es solo el documento (que conoce mucha gente). Se compone del documento y un **PIN de 6 números** que el conductor elige en su primer ingreso; la app rechaza PIN repetidos o consecutivos.
- Transición: con `PERMITIR_INGRESO_ANTIGUO: true` en `config.js`, un conductor con cuenta antigua entra una vez con su documento y su cuenta pasa al PIN que escriba. Para saber cuántos faltan, ejecuta en el SQL Editor:
  ```sql
  select count(*) as conductores_sin_pin
  from auth.users u join public.conductores c on c.profile_id = u.id
  where u.encrypted_password = crypt('SC·' || public.norm_doc(c.documento), u.encrypted_password);
  ```
  Cuando el número sea 0 (o los que falten se hayan restablecido como dice la pregunta frecuente), pon `PERMITIR_INGRESO_ANTIGUO: false` y publica.
- En **Authentication → Providers → Email** activa *Prevent use of leaked passwords* (bloquea contraseñas filtradas conocidas).

**Permisos de la base de datos**
- El rol anónimo (la `anon key` que está en `config.js`) no puede leer ninguna tabla ni vista; solo puede llamar a `verificar_conductor` para el primer ingreso. Todo lo demás exige sesión y lo filtra RLS.
- El rol se asigna en el servidor: lo que mande el navegador al registrarse se ignora, y `set_user_role` solo se puede ejecutar desde el SQL Editor.

**Sesiones**
- En **Authentication → Sessions**: deja la duración del token en 1 hora o menos y activa *Detect and revoke potentially compromised refresh tokens*. Si tu plan lo permite, define un tiempo máximo de sesión (por ejemplo 12 horas para el staff).
- Si alguien sale de la empresa, elimínalo desde **Equipo** el mismo día: queda registrado en la auditoría.

**Auditoría**
- La tabla `auditoria` registra creación, eliminación y cambio de rol de cuentas, y los restablecimientos de contraseña hechos desde la app, con quién y cuándo. Solo admin y jefe la leen; nadie la puede editar desde la app. Consulta: `select * from auditoria order by ocurrio_en desc limit 100;`
- Las asignaciones ya tenían su propio historial (`asignaciones_historial`).

**Copias de seguridad**
- En **Database → Backups** confirma que hay copias diarias (planes pagos) y, si es posible, activa *Point in Time Recovery*. En el plan gratuito no hay copias automáticas: descarga un respaldo semanal con `supabase db dump` y guárdalo cifrado, fuera del repositorio.
- El botón **⬇ Descargar base actual** genera un Excel con datos personales: guárdalo en una carpeta con acceso restringido y bórralo cuando ya no se necesite.

**Secretos**
- La `anon key` es pública por diseño. La `service_role key` vive solo en la función `gestionar-empleados` (Supabase la inyecta); nunca la pongas en `config.js`, en `apps-script/` ni en el repositorio.
- Las credenciales del cargue automático (Apps Script) van en **Propiedades del script**, nunca en el código.

## Preguntas frecuentes

- **Un conductor olvidó su PIN o cambió de documento.** En Authentication → Users busca `c<documento>@conductores.specialcar.com.co` y elimina ese usuario. La próxima vez que el conductor entre con placa + documento, elige un PIN nuevo y su cuenta se vuelve a crear vinculada a él.
- **¿Qué pasa si intento guardar un turno que se cruza?** La base de datos lo rechaza y la app muestra el motivo exacto (cruce por vehículo o cruce por conductor). Nunca quedan dobles reservas, ni siquiera con dos usuarios guardando a la vez.
- **Ya había ejecutado el esquema anterior y tengo datos.** Usa `supabase/migracion_v2_a_v2.1.sql` (separa vehículos, crea los vínculos y agrega las restricciones). Si el proyecto está vacío, mejor resetea la base y ejecuta `schema.sql` completo.
- **¿Puedo borrar los conductores de ejemplo?** Sí: elimina la sección "DATOS DE EJEMPLO" del `schema.sql` antes de ejecutarlo, o bórralos desde la app.
- **¿Tiempo real?** Los botones "↻ Actualizar" refrescan al instante. Si quieres actualizaciones automáticas, Supabase Realtime se puede activar después sin cambiar el esquema.
