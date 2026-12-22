// ── FleetSync v2.1 · api.js ───────────────────────────────────
// Toda la comunicación con Supabase vive aquí.

const sb = supabase.createClient(APP_CONFIG.SUPABASE_URL, APP_CONFIG.SUPABASE_ANON_KEY);

const LOCALIDADES = [
  'Usaquén','Chapinero','Santa Fe','San Cristóbal','Usme',
  'Tunjuelito','Bosa','Kennedy','Fontibón','Engativá',
  'Suba','Barrios Unidos','Teusaquillo','Los Mártires',
  'Antonio Nariño','Puente Aranda','La Candelaria',
  'Rafael Uribe Uribe','Ciudad Bolívar','Soacha'
];

// Centroides aproximados para el mapa de calor cuando no hay GPS
const LOC_COORDS = {
  'Usaquén':[4.6946,-74.0308],'Chapinero':[4.6486,-74.0628],'Santa Fe':[4.6080,-74.0760],
  'San Cristóbal':[4.5570,-74.0870],'Usme':[4.4790,-74.1260],'Tunjuelito':[4.5720,-74.1320],
  'Bosa':[4.6180,-74.1930],'Kennedy':[4.6280,-74.1560],'Fontibón':[4.6790,-74.1430],
  'Engativá':[4.7070,-74.1140],'Suba':[4.7410,-74.0830],'Barrios Unidos':[4.6670,-74.0840],
  'Teusaquillo':[4.6440,-74.0930],'Los Mártires':[4.6040,-74.0900],'Antonio Nariño':[4.5880,-74.0990],
  'Puente Aranda':[4.6160,-74.1140],'La Candelaria':[4.5970,-74.0730],
  'Rafael Uribe Uribe':[4.5560,-74.1060],'Ciudad Bolívar':[4.5330,-74.1600],'Soacha':[4.5790,-74.2170]
};

const ROLE_LABELS = {
  conductor:   'Conductor',
  analista:    'Analista',
  coordinador: 'Coordinador de operaciones',
  jefe:        'Jefe de operación',
  admin:       'Administrador'
};

// Supabase devuelve máximo 1000 filas por consulta: traemos todo por páginas
async function fetchAll(buildQuery, PAGE = 1000) {
  let from = 0, all = [];
  while (true) {
    const { data, error } = await buildQuery().range(from, from + PAGE - 1);
    if (error) { console.error(error.message); break; }
    if (!data || !data.length) break;
    all = all.concat(data);
    if (data.length < PAGE) break;
    from += PAGE;
  }
  return all;
}

const Api = {

  // Convierte errores de Postgres en mensajes claros para el usuario
  friendly(error){
    const m = error?.message || '';
    if (m.includes('excl_vehiculo_horario'))
      return '⛔ Ese vehículo ya tiene un turno que se cruza con ese horario: puede ser de otro conductor que comparte el vehículo, o un turno nocturno del día anterior que termina en la madrugada.';
    if (m.includes('CUPO_LLENO')) {
      // CUPO_LLENO|nombre|AAAA-MM-DD|HH:MI|HH:MI|ocupados|cupo
      const [, nombre, fecha, hi, hf, n, cupo] = m.slice(m.indexOf('CUPO_LLENO')).split('|');
      const f = fecha ? fecha.split('-').reverse().slice(0,2).join('/') : '';
      return `🔒 Cupo lleno: la franja ${nombre} (${hi}–${hf}) del ${f} ya tiene ${n} de ${parseInt(cupo)} carros. Sube tu disponibilidad fuera de ese horario.`;
    }
    if (m.includes('excl_conductor_horario'))
      return '⛔ Ese conductor ya tiene una disponibilidad que se cruza con ese horario (en este u otro vehículo).';
    if (m.includes('no está vinculado'))
      return '⛔ El conductor no está vinculado a ese vehículo. El coordinador o el jefe deben crear el vínculo primero.';
    if (m.includes('duplicate key') && m.includes('conductor_vehiculo'))
      return 'Ese conductor ya está vinculado a este vehículo.';
    if (m.includes('duplicate key') && m.includes('documento'))
      return 'Ya existe un conductor con ese documento.';
    if (m.includes('duplicate key') && m.includes('placa'))
      return 'Ya existe un vehículo con esa placa.';
    return 'Error: ' + m;
  },

  // ── Autenticación ────────────────────────────────────────
  // La cuenta del conductor se identifica por su documento (una persona,
  // una cuenta, aunque opere varios vehículos).
  driverEmail(doc) {
    return 'c' + doc.trim().replace(/[^0-9a-z]/gi,'') + '@' + APP_CONFIG.DRIVER_EMAIL_DOMAIN;
  },

  // PIN personal del conductor: 6 dígitos, sin repetidos ni consecutivos.
  pinConductorInseguro(pin) {
    if (!/^\d{6}$/.test(pin)) return 'El PIN debe tener exactamente 6 números.';
    if (/^(\d)\1+$/.test(pin)) return 'El PIN no puede ser el mismo número repetido.';
    const sube = '0123456789012345', baja = '9876543210987654';
    if (sube.includes(pin) || baja.includes(pin)) return 'El PIN no puede ser una secuencia (123456, 654321…).';
    return null;
  },

  // Conductor: placa (de un vehículo vinculado) + documento + PIN personal.
  // La contraseña ya no se deriva solo del documento (que conoce mucha gente):
  // incluye un PIN que solo sabe el conductor.
  async loginConductor(plate, doc, pin) {
    const raw   = doc.trim();
    doc = raw.replace(/[^0-9a-z]/gi, '');          // "1.023.456" → "1023456"
    plate = plate.toUpperCase().replace(/[^A-Z0-9]/g, ''); // "abc-123" → "ABC123"
    pin = String(pin || '').trim();
    const malo = this.pinConductorInseguro(pin);
    if (malo) return { ok: false, error: malo };
    const email = this.driverEmail(doc);
    const pass  = 'SC2·' + pin + '·' + doc;

    let { error } = await sb.auth.signInWithPassword({ email, password: pass });
    if (!error) return { ok: true };

    // Transición: cuentas antiguas cuya contraseña era solo "SC·documento".
    // Si entra con la contraseña antigua, se le cambia de una vez al PIN nuevo.
    // Apaga PERMITIR_INGRESO_ANTIGUO en config.js cuando todos hayan migrado.
    if (APP_CONFIG.PERMITIR_INGRESO_ANTIGUO) {
      for (const antigua of new Set(['SC·' + doc, 'SC·' + raw])) {
        ({ error } = await sb.auth.signInWithPassword({ email, password: antigua }));
        if (!error) {
          const { error: eUp } = await sb.auth.updateUser({ password: pass });
          if (eUp) { await sb.auth.signOut(); return { ok: false, error: 'No se pudo guardar tu PIN: ' + eUp.message }; }
          return { ok: true, pinNuevo: true };
        }
      }
    }

    // Primer ingreso: verificar el par placa+documento y registrarse
    const { data: match, error: e1 } = await sb.rpc('verificar_conductor', {
      p_placa: plate, p_documento: doc
    });
    if (e1) return { ok: false, error: e1.message };
    if (!match || !match.length) return { ok: false, error: 'Placa o documento no encontrado, o no estás vinculado a ese vehículo. Verifica con tu coordinador.' };
    if (match[0].ya_registrado) return { ok: false, error: 'Placa, documento o PIN incorrectos. Si olvidaste tu PIN, pide al coordinador que lo restablezca.' };

    // El rol NO se envía: la base de datos asigna "conductor" siempre.
    const { error: e2 } = await sb.auth.signUp({
      email, password: pass,
      options: { data: { conductor_id: match[0].conductor_id } }
    });
    if (e2) return { ok: false, error: e2.message };

    const { error: e3 } = await sb.auth.signInWithPassword({ email, password: pass });
    return e3 ? { ok: false, error: e3.message } : { ok: true, pinNuevo: true };
  },

  async loginStaff(email, password) {
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
    return error ? { ok: false, error: 'Email o contraseña incorrectos.' } : { ok: true };
  },

  async logout() { await sb.auth.signOut(); },

  async getSession() {
    const { data } = await sb.auth.getSession();
    return data.session;
  },

  async getMe() {
    const session = await this.getSession();
    if (!session) return null;
    const { data: profile } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
    if (!profile) return null;
    let conductor = null;
    if (profile.role === 'conductor') {
      const { data } = await sb.from('conductores').select('*').eq('profile_id', session.user.id).maybeSingle();
      conductor = data;
    }
    return { session, profile, conductor };
  },

  // ── Conductores (personas) ───────────────────────────────
  async listConductores() {
    return fetchAll(() => sb.from('conductores').select('*').order('nombre').order('id'));
  },

  async saveConductor(c) {
    if (c.id) { const { id, ...rest } = c; return sb.from('conductores').update(rest).eq('id', id); }
    return sb.from('conductores').insert(c);
  },

  // Inserta y devuelve el conductor creado (para vincularlo enseguida)
  async saveConductorReturn(c) {
    const { data, error } = await sb.from('conductores').insert(c).select().single();
    return { data, error };
  },

  async updatePerfilConductor(id, campos) {
    return sb.from('conductores').update(campos).eq('id', id);
  },

  // ── Vehículos ────────────────────────────────────────────
  async listVehiculos() {
    return fetchAll(() => sb.from('vehiculos').select('*').order('placa'));
  },

  async saveVehiculo(v) {
    if (v.id) { const { id, ...rest } = v; return sb.from('vehiculos').update(rest).eq('id', id); }
    return sb.from('vehiculos').insert(v);
  },

  // ── Vínculos conductor ⟷ vehículo ────────────────────────
  async listVinculos() {
    return fetchAll(() => sb.from('v_vinculos').select('*').order('id'));
  },

  async vincular(conductorId, vehiculoId) {
    const me = await this.getSession();
    return sb.from('conductor_vehiculo').insert({
      conductor_id: conductorId, vehiculo_id: vehiculoId, asignado_por: me?.user?.id
    });
  },

  async desvincular(vinculoId) {
    return sb.from('conductor_vehiculo').delete().eq('id', vinculoId);
  },

  // Vehículos que puede operar un conductor
  async misVehiculos(conductorId) {
    const { data, error } = await sb.from('v_vinculos').select('*')
      .eq('conductor_id', conductorId).order('placa');
    return error ? [] : data;
  },

  // ── Disponibilidades ─────────────────────────────────────
  async misDisponibilidades(conductorId) {
    const { data, error } = await sb.from('v_disponibilidades')
      .select('*').eq('conductor_id', conductorId)
      .order('inicio', { ascending: false }).limit(200);
    return error ? [] : data;
  },

  async disponibilidadesRango(desdeISO, hastaISO) {
    // Paginamos de 200 en 200 para evitar timeout en rangos amplios
    const PAGE = 200; let from = 0; const all = [];
    while (true) {
      const { data, error } = await sb.from('v_disponibilidades')
        .select('*')
        .gte('inicio', desdeISO).lt('inicio', hastaISO)
        .order('inicio').range(from, from + PAGE - 1);
      if (error) { console.error('disponibilidades error:', error.message); break; }
      if (!data || !data.length) break;
      all.push(...data);
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return all;
  },

  // Turnos activos de un vehículo (de cualquier conductor) que se cruzan con [desde, hasta).
  // Requiere supabase/patch_ocupacion_vehiculo.sql. Si la función aún no existe
  // devuelve null y la app sigue funcionando como antes (solo sin el detalle).
  async ocupacionVehiculo(vehiculoId, desdeISO, hastaISO) {
    if (!vehiculoId) return [];
    if (this._sinOcupacion) return null; // la función no está instalada: no reintentar en cada clic
    const { data, error } = await sb.rpc('ocupacion_vehiculo', {
      p_vehiculo: vehiculoId, p_desde: desdeISO, p_hasta: hastaISO
    });
    if (error) {
      console.warn('ocupacion_vehiculo:', error.message);
      if (error.code === 'PGRST202' || /does not exist|could not find/i.test(error.message||'')) this._sinOcupacion = true;
      return null;
    }
    return data || [];
  },

  // ── Cupos por franja (supabase/patch_cupos_franja.sql) ──
  // Estado de cada franja activa por día en [desde, hasta). null si la función no está instalada.
  async estadoCupos(desdeISO, hastaISO, vehiculoId) {
    if (this._sinCupos) return null;
    const { data, error } = await sb.rpc('estado_cupos', { p_desde: desdeISO, p_hasta: hastaISO, p_vehiculo: vehiculoId || null });
    if (error) {
      console.warn('estado_cupos:', error.message);
      if (error.code === 'PGRST202' || /does not exist|could not find/i.test(error.message||'')) this._sinCupos = true;
      return null;
    }
    return data || [];
  },
  async listCupos() {
    const { data, error } = await sb.from('cupos_franja').select('*').order('hora_inicio');
    if (error) { console.warn('cupos_franja:', error.message); return null; }
    return data || [];
  },
  async guardarCupo(c) {
    const me = await this.getSession();
    const row = { nombre: c.nombre, hora_inicio: c.hora_inicio, hora_fin: c.hora_fin, cupo: c.cupo,
                  activo: c.activo, updated_by: me?.user?.id, updated_at: new Date().toISOString() };
    return c.id ? sb.from('cupos_franja').update(row).eq('id', c.id)
                : sb.from('cupos_franja').insert(row);
  },
  async borrarCupo(id) { return sb.from('cupos_franja').delete().eq('id', id); },

  async crearDisponibilidades(rows) {
    const me = await this.getSession();
    return sb.from('disponibilidades').insert(
      rows.map(r => ({ ...r, creada_por: me?.user?.id }))
    );
  },

  async cancelarDisponibilidad(id, motivo) {
    return sb.from('disponibilidades')
      .update({ estado: 'cancelada', motivo_cancelacion: motivo || '' })
      .eq('id', id);
  },

  async cambiarEstadoDisponibilidad(id, estado) {
    const me = await this.getSession();
    const patch = { estado };
    if (estado === 'validada') {
      patch.validada_por = me?.user?.id;
      patch.validada_at  = new Date().toISOString();
    }
    return sb.from('disponibilidades').update(patch).eq('id', id);
  },

  // ── Asignaciones (coordinador) ───────────────────────────
  async asignar(disponibilidadId, servicio, zona, notas, inicio, fin) {
    const me = await this.getSession();
    const result = await sb.from('asignaciones').insert({
      disponibilidad_id: disponibilidadId,
      servicio, zona: zona||'', notas: notas||'',
      inicio: inicio||null, fin: fin||null,
      asignada_por: me?.user?.id
    });
    if (!result.error) {
      await sb.rpc('registrar_historial_asignacion', {
        p_disponibilidad_id: disponibilidadId,
        p_accion: 'asignada',
        p_servicio: servicio, p_zona: zona||'', p_notas: notas||''
      });
    }
    return result;
  },

  async cancelarAsignacion(asignacionId, observacion, disponibilidadId) {
    const me = await this.getSession();
    const result = await sb.from('asignaciones').update({
      estado: 'cancelada',
      observacion_baja: observacion||'',
      bajada_por: me?.user?.id,
      bajada_at: new Date().toISOString()
    }).eq('id', asignacionId);
    if (!result.error && disponibilidadId) {
      await sb.rpc('registrar_historial_asignacion', {
        p_disponibilidad_id: disponibilidadId,
        p_accion: 'quitada',
        p_observacion: observacion||''
      });
    }
    return result;
  },

  async historialAsignacion(disponibilidadId) {
    const { data, error } = await sb.from('asignaciones_historial')
      .select('*').eq('disponibilidad_id', disponibilidadId)
      .order('created_at', { ascending: false });
    return error ? [] : data;
  },

  // ── Ubicaciones ──────────────────────────────────────────
  async reportarUbicacion(conductorId, vehiculoId, lat, lng, precision) {
    return sb.from('ubicaciones').insert({
      conductor_id: conductorId, vehiculo_id: vehiculoId,
      lat, lng, precision_m: precision || null
    });
  },

  async ultimasUbicaciones() {
    const { data, error } = await sb.from('v_ultima_ubicacion').select('*');
    return error ? [] : data;
  },

  async miUltimaUbicacion(conductorId) {
    const { data } = await sb.from('ubicaciones').select('*')
      .eq('conductor_id', conductorId)
      .order('reportada_at', { ascending: false }).limit(1).maybeSingle();
    return data;
  },

  // ── Equipo (solo jefe/admin) · vía Edge Function segura ──
  async gestionarEmpleados(action, extra = {}) {
    const session = await this.getSession();
    if (!session) return { error: 'Sesión expirada.' };
    try {
      const res = await fetch(`${APP_CONFIG.SUPABASE_URL}/functions/v1/gestionar-empleados`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.access_token}`,
          'apikey': APP_CONFIG.SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ action, ...extra })
      });
      const data = await res.json();
      if (!res.ok) return { error: data.error || 'Error del servidor.' };
      return data;
    } catch (e) {
      return { error: 'No se pudo contactar la función. ¿Está desplegada? ' + e.message };
    }
  },

  // ── Cargue diario de conductores/documentos (admin/jefe) ──
  async importarCargue(archivo, rows) {
    const { data, error } = await sb.rpc('importar_cargue', { p_archivo: archivo, p_rows: rows });
    if (error) return { error: error.message };
    return data;
  },

  async importarConductores(archivo, rows) {
    const { data, error } = await sb.rpc('importar_conductores', { p_archivo: archivo, p_rows: rows });
    if (error) return { error: error.message };
    return data;
  },

  async importarCartera(archivo, rows) {
    const { data, error } = await sb.rpc('importar_cartera', { p_archivo: archivo, p_rows: rows });
    if (error) return { error: error.message };
    return data;
  },

  async importarConsolidado(archivo, rows) {
    const { data, error } = await sb.rpc('importar_consolidado', { p_archivo: archivo, p_rows: rows });
    if (error) return { error: error.message };
    return data;
  },

  async listarCartera(soloMora) {
    let q = sb.from('cartera').select('*').order('periodos_vencidos', { ascending: false });
    if (soloMora) q = q.gt('periodos_vencidos', 0);
    const { data, error } = await q.limit(2000);
    return error ? [] : data;
  },

  // Crea en la flota los vehículos (y vínculos con su propietario) que
  // estén en consolidado, cartera o base de documentos y aún no existan.
  async sincronizarFlota() {
    const { data, error } = await sb.rpc('sincronizar_flota');
    if (error) return { error: error.message };
    return data;
  },

  async listarConsolidado() {
    const PAGE=1000; let from=0, all=[];
    while(true){
      const { data, error } = await sb.from('consolidado').select('*').order('placa').range(from, from+PAGE-1);
      if (error || !data || !data.length) break;
      all = all.concat(data);
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return all;
  },

  async ultimoCargue() {
    const { data } = await sb.from('cargues').select('*')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    return data;
  },

  async listarCargues() {
    const { data, error } = await sb.from('cargues').select('*')
      .order('created_at', { ascending: false }).limit(30);
    return error ? [] : data;
  },

  // Todos los documentos (para exportar el Excel)
  async todosLosDocumentos() {
    const PAGE = 1000; let from = 0, all = [];
    while (true) {
      const { data, error } = await sb.from('documentos').select('*')
        .order('placa').range(from, from + PAGE - 1);
      if (error || !data || !data.length) break;
      all = all.concat(data);
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return all;
  },

  async docsPorVehiculo() {
    const { data, error } = await sb.from('v_docs_vehiculo').select('*');
    return error ? [] : data;
  },

  // Consulta lean para todos los estados (validación)
  async disponibilidadesRangoTodos(desdeISO, hastaISO) {
    const PAGE = 500; let from = 0; const all = [];
    while (true) {
      const { data, error } = await sb.from('disponibilidades')
        .select(`id, conductor_id, vehiculo_id, inicio, fin, localidad, notas, estado,
                 motivo_cancelacion, validada_at,
                 conductores!inner(nombre, documento, telefono),
                 vehiculos!inner(placa, tipo_vehiculo, numero_interno)`)
        .gte('inicio', desdeISO).lt('inicio', hastaISO)
        .order('inicio').range(from, from + PAGE - 1);
      if (error) { console.error('todos error:', error.message); break; }
      if (!data || !data.length) break;
      all.push(...data.map(d=>({
        ...d,
        conductor_nombre: d.conductores?.nombre||'',
        documento: d.conductores?.documento||'',
        telefono: d.conductores?.telefono||'',
        placa: d.vehiculos?.placa||'',
        tipo_vehiculo: d.vehiculos?.tipo_vehiculo||'',
        numero_interno: d.vehiculos?.numero_interno||'',
        asignacion_id: null, servicio: null, zona: null,
        docs_criticos_pendientes: 0, cartera_periodos_vencidos: 0
      })));
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return all;
  },

  // Consulta optimizada para programación (solo campos necesarios para operar)
  async disponibilidadesRangoLean(desdeISO, hastaISO) {
    const PAGE = 500; let from = 0; const all = [];
    while (true) {
      const { data, error } = await sb.from('disponibilidades')
        .select(`id, conductor_id, vehiculo_id, inicio, fin, localidad, notas, estado,
                 conductores!inner(nombre, documento, telefono),
                 vehiculos!inner(placa, tipo_vehiculo, numero_interno),
                 asignaciones(id, servicio, zona, notas, estado, inicio, fin, observacion_baja, asignada_por)`)
        .eq('estado', 'validada')
        // Operación 24/7: todo turno que se cruce con el día, incluidos los que
        // empezaron la noche anterior y terminan en la madrugada de este día
        .lt('inicio', hastaISO).gt('fin', desdeISO)
        .neq('asignaciones.estado', 'cancelada')
        .order('inicio').range(from, from + PAGE - 1);
      if (error) { console.error('lean error:', error.message); break; }
      if (!data || !data.length) break;
      // Normalizar al mismo formato que v_disponibilidades
      all.push(...data.map(d=>({
        ...d,
        conductor_nombre: d.conductores?.nombre||'',
        documento: d.conductores?.documento||'',
        telefono: d.conductores?.telefono||'',
        placa: d.vehiculos?.placa||'',
        tipo_vehiculo: d.vehiculos?.tipo_vehiculo||'',
        numero_interno: d.vehiculos?.numero_interno||'',
        asignacion_id: d.asignaciones?.find(a=>a.estado!=='cancelada')?.id||null,
        servicio: d.asignaciones?.find(a=>a.estado!=='cancelada')?.servicio||null,
        zona: d.asignaciones?.find(a=>a.estado!=='cancelada')?.zona||null,
        asignacion_notas: d.asignaciones?.find(a=>a.estado!=='cancelada')?.notas||null,
        observacion_baja: d.asignaciones?.find(a=>a.estado!=='cancelada')?.observacion_baja||null,
        asignaciones_json: d.asignaciones?.filter(a=>a.estado!=='cancelada')||[],
        total_asignaciones: d.asignaciones?.filter(a=>a.estado!=='cancelada').length||0,
        // Una asignación sin rango (inicio/fin vacíos) cubre el turno completo
        horas_asignadas: Math.min((new Date(d.fin)-new Date(d.inicio))/36e5,
          (d.asignaciones||[]).filter(a=>a.estado!=='cancelada')
            .reduce((s,a)=>s + (a.inicio&&a.fin
              ? (new Date(a.fin)-new Date(a.inicio))
              : (new Date(d.fin)-new Date(d.inicio)))/36e5, 0)),
        docs_criticos_pendientes: 0, docs_criticos_vencidos: 0,
        docs_vencidos: 0, docs_sin_cargar: 0, detalle_criticos: null,
        cartera_periodos_vencidos: 0, cartera_valor_vencido: 0
      })));
      if (data.length < PAGE) break;
      from += PAGE;
    }
    return all;
  },
  async conductoresSinInfoGeneral() {
    const { data, error } = await sb.from('conductores')
      .select('id,nombre,documento,telefono')
      .or('licencia_num.is.null,licencia_num.eq.')
      .eq('activo', true)
      .order('nombre');
    return error ? [] : data;
  },

  // ── Configuración (recordatorio de cargue, etc.) ─────────
  async getConfig() {
    const { data, error } = await sb.from('config').select('*');
    if (error) return {};
    const o = {}; (data||[]).forEach(r=>o[r.clave]=r.valor); return o;
  },

  async setConfig(clave, valor) {
    const me = await this.getSession();
    return sb.from('config').upsert({ clave, valor, updated_by: me?.user?.id, updated_at: new Date().toISOString() });
  }
};
