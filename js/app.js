// ── FleetSync v2.1 · app.js ───────────────────────────────────
// Lógica de interfaz. Los datos vienen de Api (js/api.js).

const HOURS = Array.from({length:24},(_,i)=>String(i).padStart(2,'0')+':00');
const DIAS  = ['Dom','Lun','Mar','Mié','Jue','Vie','Sáb'];

let ME = null;                 // { session, profile, conductor }
let loginMode = 'driver';

// selección de horas
let nd = { start:null, end:null, dias:new Set() };   // conductor
let ac = { start:null, end:null };                    // analista
// contexto de modales
let ctxAsignar=null, ctxCancelar=null, ctxConductorEdit=null, ctxVehiculoEdit=null, ctxVincularVeh=null;
let ctxAsignarBloqueado=false;
// mapas / charts
let mapUbic=null, markUbic=null, mapHeat=null, heatLayer=null, zoneMarkers=[];
let chFranjas=null, chZonas=null;
let heatMode='disp', lastReporte=null;
// caches
let cacheConductores=[], cacheVehiculos=[], cacheVinculos=[], misVehs=[];

// ══════════ Helpers ══════════
const $ = id => document.getElementById(id);
const hoyISO = () => { const d=new Date(); return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); };

// Escapa texto antes de meterlo en innerHTML (notas, nombres, servicios los
// escriben personas: sin esto, un "<img onerror=…>" en una nota se ejecutaría
// en el navegador del analista o del coordinador).
function escHtml(v){
  return String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
// Para valores que van dentro de un onclick="UI.fn('…')"
function escJs(v){ return escHtml(String(v ?? '').replace(/\\/g,'\\\\').replace(/'/g,"\\'")); }

// ── Exportación a Excel (usa SheetJS, ya cargado en index.html) ──
function descargarExcel(nombreArchivo, hojas){
  // hojas: [{ nombre, filas:[{col:valor}] }]
  const wb = XLSX.utils.book_new();
  hojas.forEach(h=>{
    const ws = h.filas.length ? XLSX.utils.json_to_sheet(h.filas) : XLSX.utils.aoa_to_sheet([['Sin datos']]);
    if (h.filas.length){
      const cols = Object.keys(h.filas[0]);
      ws['!cols'] = cols.map(c => ({ wch: Math.min(45, Math.max(c.length, ...h.filas.map(f=>String(f[c]??'').length)) + 2) }));
      ws['!autofilter'] = { ref: ws['!ref'] };
    }
    XLSX.utils.book_append_sheet(wb, ws, h.nombre.slice(0,31));
  });
  XLSX.writeFile(wb, nombreArchivo);
}
function filtraTexto(rows, q){
  q = (q||'').toUpperCase().trim();
  if (!q) return rows;
  const qp = q.replace(/[^A-Z0-9]/g,'');
  return rows.filter(r =>
    (qp && (r.placa||'').toUpperCase().replace(/[^A-Z0-9]/g,'').includes(qp)) ||
    (r.conductor_nombre||'').toUpperCase().includes(q) ||
    String(r.documento||'').includes(q) ||
    (r.numero_interno||'').toUpperCase().includes(q) ||
    (r.localidad||'').toUpperCase().includes(q));
}
const ESTADO_LBL = { pendiente:'Pendiente', validada:'Validada', rechazada:'Rechazada', cancelada:'Cancelada' };

function toast(msg, isErr){
  const t=$('toast'); t.textContent=msg; t.className=isErr?'err':''; t.style.display='block';
  clearTimeout(t._h); t._h=setTimeout(()=>t.style.display='none', 4200);
}
function parseFechaLocal(v){
  // "2026-07-30" → medianoche LOCAL (no UTC). Timestamps completos pasan tal cual.
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return new Date(v + 'T12:00:00');
  return new Date(v);
}
function fmtFecha(iso){
  const d=parseFechaLocal(iso);
  return DIAS[d.getDay()]+' '+d.getDate()+'/'+String(d.getMonth()+1).padStart(2,'0');
}
function fmtHora(iso){
  const d=new Date(iso);
  return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');
}
// Operación 24/7: si el turno termina otro día, se muestra ese día ("Jue 19/11 · 22:00 → Vie 20/11 06:00 🌙")
function cruzaMedianoche(r){ return isoLocal(new Date(r.inicio)) !== isoLocal(new Date(new Date(r.fin).getTime()-1)); }
function fmtRango(r){
  return fmtFecha(r.inicio)+' · '+fmtHora(r.inicio)+' → '
    + (cruzaMedianoche(r) ? fmtFecha(r.fin)+' '+fmtHora(r.fin)+' 🌙' : fmtHora(r.fin));
}
// Fecha ISO local del día siguiente (sin pasar por UTC)
function diaSiguienteISO(fecha){ const d=new Date(fecha+'T12:00:00'); d.setDate(d.getDate()+1); return isoLocal(d); }
function horasEntre(a,b){ return Math.round((new Date(b)-new Date(a))/36e5*10)/10; }
function estadoBadge(r){
  if (r.asignacion_id) return '<span class="badge b-asignada">Asignada</span>';
  const m={pendiente:'b-pendiente',validada:'b-validada',rechazada:'b-rechazada',cancelada:'b-cancelada'};
  return `<span class="badge ${m[r.estado]||'b-pendiente'}">${r.estado}</span>`;
}
// Alerta de documentos: devuelve {nivel:'ok'|'warn'|'block', texto, detalle}
function docAlerta(r){
  const crit = r.docs_criticos_pendientes||0;
  const critVenc = r.docs_criticos_vencidos||0;
  if (crit>0){
    return { nivel:'block',
      texto: critVenc>0 ? `⛔ ${critVenc} doc. crítico(s) vencido(s)` : `⛔ ${crit} doc. crítico(s) sin cargar`,
      detalle: r.detalle_criticos||'' };
  }
  const otros = (r.docs_vencidos||0)+(r.docs_sin_cargar||0);
  if (otros>0) return { nivel:'warn', texto:`⚠ ${otros} doc. administrativo(s) pendiente(s)`, detalle:'' };
  return { nivel:'ok', texto:'✓ Documentos al día', detalle:'' };
}
function docBadge(r){
  const a=docAlerta(r);
  const cls = a.nivel==='block'?'b-cancelada':(a.nivel==='warn'?'b-pendiente':'b-validada');
  return `<span class="badge ${cls}" title="${a.detalle}">${a.texto}</span>`;
}
function carteraAlerta(r){
  const p = r.cartera_periodos_vencidos||0;
  const v = r.cartera_valor_vencido||0;
  if (p>0) return { hay:true, texto:`💳 Cartera: ${p} período(s) vencido(s) · $${Number(v).toLocaleString('es-CO')}` };
  return { hay:false, texto:'' };
}
function tsLocal(fecha, hhmm){ return new Date(fecha+'T'+hhmm+':00').toISOString(); }
function rangoDia(fecha){
  const a=new Date(fecha+'T00:00:00');
  return [a.toISOString(), new Date(a.getTime()+864e5).toISOString()];
}
const puedeGestionarFlota = () => ['coordinador','jefe','admin','analista'].includes(ME.profile.role);
const puedeGestionarPersonas = () => ['coordinador','jefe','analista','admin'].includes(ME.profile.role);
const puedeAsignar = () => ['coordinador','jefe','analista','admin'].includes(ME.profile.role);
const puedeVerReporteria = () => ['jefe','admin'].includes(ME.profile.role);

// ══════════ Pico y placa (servicio transporte especial Bogotá) ══════════
// Rotación avanza lun-sáb INCLUYENDO festivos. Domingos no avanzan.
// Festivos y domingos: "No aplica" para circular.
// Ancla: viernes 14/08/2026 → restringe 3 y 4 (verificado pyphoy.com).
const PYP_PARES = [[1,2],[3,4],[5,6],[7,8],[9,0]];
const FESTIVOS = new Set([
  // 2026
  '2026-01-01','2026-01-12','2026-03-23','2026-04-02','2026-04-03','2026-05-01',
  '2026-05-18','2026-06-08','2026-06-15','2026-06-29','2026-07-20','2026-08-07',
  '2026-08-17','2026-10-12','2026-11-02','2026-11-16','2026-12-08','2026-12-25',
  // 2027 (Ley Emiliani; Pascua 28/03/2027)
  '2027-01-01','2027-01-11','2027-03-22','2027-03-25','2027-03-26','2027-05-01',
  '2027-05-10','2027-05-31','2027-06-07','2027-07-05','2027-07-20','2027-08-07',
  '2027-08-16','2027-10-18','2027-11-01','2027-11-15','2027-12-08','2027-12-25'
]);
function isoLocal(d){
  return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
}
function esDomingoOFestivo(d){
  return d.getDay()===0 || FESTIVOS.has(isoLocal(d));
}
// La rotación avanza todos los días lun-sáb, festivos incluidos (solo domingos no)
function diasHabilesEntre(desde, hasta){
  let c=0; const paso = hasta>=desde?1:-1;
  const a=new Date(desde), b=new Date(hasta);
  a.setHours(12,0,0,0); b.setHours(12,0,0,0);
  while(a.getTime()!==b.getTime()){
    a.setDate(a.getDate()+paso);
    if(a.getDay()!==0) c+=paso; // solo excluir domingos
  }
  return c;
}
function picoYPlacaDe(fecha){
  const d = parseFechaLocal(fecha); d.setHours(12,0,0,0);
  // Fecha inválida: sin esta guarda, diasHabilesEntre() nunca termina y congela la página
  if (isNaN(d)) return { aplica:false, digitos:[], texto:'Fecha no válida' };
  if (esDomingoOFestivo(d)) return { aplica:false, digitos:[], texto:'No aplica (domingo/festivo)' };
  const ancla = new Date('2026-08-14T12:00:00'); // viernes → índice 1 (3,4)
  const idxAncla = 1;
  const n = diasHabilesEntre(ancla, d);
  const idx = ((idxAncla + n) % 5 + 5) % 5;
  const par = PYP_PARES[idx];
  return { aplica:true, digitos:par, texto:`Restringe placas terminadas en ${par[0]} y ${par[1]}` };
}
function placaRestringida(placa, fecha){
  const pp = picoYPlacaDe(fecha);
  if (!pp.aplica) return false;
  const m = String(placa).trim().match(/(\d)\D*$/);
  if (!m) return false;
  return pp.digitos.includes(parseInt(m[1],10));
}
// Horario de la restricción para servicio especial: 5:30 a 21:00
const PYP_DESDE = [5,30], PYP_HASTA = [21,0];
// Tramos del turno [inicio, fin) que caen en pico y placa, día por día.
// Un turno de 22:00 a 05:00 nunca choca; uno de 22:00 a 07:00 choca de 05:30 a 07:00
// del día siguiente, y solo si la placa está restringida ESE día.
function pypConflictos(placa, inicioISO, finISO){
  const ini=new Date(inicioISO), fin=new Date(finISO), out=[];
  if (isNaN(ini)||isNaN(fin)||fin<=ini) return out;
  const dia=new Date(ini); dia.setHours(12,0,0,0);
  for (let k=0; k<8 && dia.getTime()-12*36e5 < fin.getTime(); k++, dia.setDate(dia.getDate()+1)){
    const f=isoLocal(dia);
    if (!placaRestringida(placa, f)) continue;
    const a=new Date(dia); a.setHours(...PYP_DESDE,0,0);
    const b=new Date(dia); b.setHours(...PYP_HASTA,0,0);
    const desde=new Date(Math.max(a,ini)), hasta=new Date(Math.min(b,fin));
    if (desde<hasta) out.push({ fecha:f, desde, hasta });
  }
  return out;
}
function pypTexto(c){ return c.map(x=>`${fmtFecha(x.fecha)} ${fmtHora(x.desde)}–${fmtHora(x.hasta)}`).join(', '); }

// ══════════ Navegación por rol ══════════
const NAV = {
  conductor: [
    ['p-c-inicio','🏠','Inicio'],
    ['p-c-nueva','➕','Disponibilidad'],
    ['p-c-turnos','📋','Mis turnos'],
    ['p-c-ubic','📍','Ubicación'],
    ['p-c-perfil','👤','Perfil']
  ],
  analista: [
    ['p-o-programar','🗓','Programación'],
    ['p-a-validar','✅','Validación'],
    ['p-a-crear','➕','Crear disponibilidad'],
    ['p-s-flota','🚗','Flota']
  ],
  coordinador: [
    ['p-o-programar','🗓','Programación'],
    ['p-a-validar','✅','Validación'],
    ['p-s-flota','🚗','Flota']
  ],
  jefe: [
    ['p-j-reportes','📊','Reportería'],
    ['p-o-programar','🗓','Programación'],
    ['p-a-validar','✅','Validación'],
    ['p-s-flota','🚗','Flota'],
    ['p-j-equipo','👥','Equipo']
  ],
  admin: [
    ['p-j-reportes','📊','Reportería'],
    ['p-o-programar','🗓','Programación'],
    ['p-a-validar','✅','Validación'],
    ['p-s-flota','🚗','Flota'],
    ['p-ad-datos','🗄','Base de datos'],
    ['p-ad-cartera','💳','Cartera'],
    ['p-ad-consolidado','📋','Consolidado'],
    ['p-j-equipo','👥','Equipo']
  ]
};

const PAGE_LOADERS = {
  'p-c-inicio':  () => UI.loadConductorData(),
  'p-c-turnos':  () => UI.loadConductorData(),
  'p-c-ubic':    () => UI.initMiUbicacion(),
  'p-a-validar': () => UI.loadValidacion(),
  'p-a-crear':   () => UI.loadCrearAnalista(),
  'p-s-flota':   () => UI.loadFlota(),
  'p-o-programar': () => UI.loadProgramacion(),
  'p-j-reportes':  () => UI.loadReportes(),
  'p-j-equipo':    () => UI.loadEquipo(),
  'p-ad-datos':    () => UI.loadAdminDatos(),
  'p-ad-cartera':  () => UI.loadCartera(),
  'p-ad-consolidado': () => UI.loadConsolidado()
};

function buildNav(role){
  const items = NAV[role]||[];
  $('sideNav').innerHTML = items.map(([id,ic,lbl],i)=>
    `<button class="nav-item ${i===0?'on':''}" data-p="${id}" onclick="UI.go('${id}',this)"><span class="ic">${ic}</span> ${lbl}</button>`).join('');
  $('mobNav').innerHTML = items.map(([id,ic,lbl],i)=>
    `<button class="${i===0?'on':''}" data-p="${id}" onclick="UI.go('${id}',this)"><span class="ic">${ic}</span>${lbl}</button>`).join('');
}

// ══════════ UI ══════════
const UI = {

  // ── Login / sesión ──
  loginTab(mode){
    loginMode=mode;
    $('tabDriver').classList.toggle('on', mode==='driver');
    $('tabStaff').classList.toggle('on', mode==='staff');
    $('formDriver').style.display = mode==='driver'?'':'none';
    $('formStaff').style.display  = mode==='staff'?'':'none';
    $('loginErr').style.display='none';
  },

  async doLogin(){
    const btn=$('btnLogin'), err=$('loginErr');
    err.style.display='none';
    btn.disabled=true; btn.innerHTML='<span class="spin"></span>Entrando…';
    let r;
    if (loginMode==='driver'){
      const plate=$('lgPlate').value.trim(), doc=$('lgDoc').value.trim(), pin=$('lgPin').value.trim();
      r = (!plate||!doc||!pin) ? {ok:false,error:'Ingresa placa, documento y PIN.'} : await Api.loginConductor(plate,doc,pin);
      if (r.ok && r.pinNuevo) toast('Tu PIN quedó guardado. Úsalo cada vez que entres.');
    } else {
      const em=$('lgEmail').value.trim(), pw=$('lgPass').value;
      r = (!em||!pw) ? {ok:false,error:'Ingresa email y contraseña.'} : await Api.loginStaff(em,pw);
    }
    btn.disabled=false; btn.textContent='Entrar';
    if (!r.ok){ err.textContent=r.error; err.style.display='block'; return; }
    await UI.enterApp();
  },

  async logout(){ await Api.logout(); location.reload(); },

  async enterApp(){
    ME = await Api.getMe();
    if (!ME){ toast('No se pudo cargar tu perfil', true); return; }
    const role = ME.profile.role;
    $('loginScreen').style.display='none';
    $('appScreen').style.display='block';
    $('sideName').textContent = ME.conductor?.nombre || ME.profile.full_name || ME.session.user.email;
    $('sideRole').textContent = ROLE_LABELS[role]||role;
    if ($('mobName')) $('mobName').textContent = ME.conductor?.nombre || ME.profile.full_name || ME.session.user.email;
    if ($('mobRole')) $('mobRole').textContent = ROLE_LABELS[role]||role;
    $('sidePlaca').innerHTML  = '';
    buildNav(role);

    const opts = LOCALIDADES.map(l=>`<option>${l}</option>`).join('');
    ['ndLoc','pfLoc','acLoc','mcLoc','mvLoc','mAsigZona'].forEach(id=>{ if($(id)) $(id).innerHTML=opts; });
    // Programación abre mañana por defecto (para planificar el día siguiente)
    const mananaISO = ()=>{ const d=new Date(); d.setDate(d.getDate()+1); return isoLocal(d); };
    ['ndFecha','acFecha'].forEach(id=>{ if($(id)) $(id).value=hoyISO(); });
    if ($('prFecha')) $('prFecha').value = mananaISO();
    if ($('rpDesde')){ $('rpDesde').value=hoyISO(); const h=new Date(); h.setDate(h.getDate()+7); $('rpHasta').value=isoLocal(h); }
    if ($('avDesde')){ $('avDesde').value=hoyISO(); const h=new Date(); h.setDate(h.getDate()+14); $('avHasta').value=isoLocal(h); }

    buildHourRail('ndHoras', nd, ()=>ndResumen());
    buildHourRail('acHoras', ac, ()=>acResumen());
    $('ndFecha').addEventListener('change', buildDiasRail);
    buildDiasRail();

    // Conductor: cargar sus vehículos y perfil
    if (role==='conductor' && ME.conductor){
      misVehs = await Api.misVehiculos(ME.conductor.id);
      const vopts = misVehs.map(v=>`<option value="${v.vehiculo_id}">${v.placa}${v.tipo_vehiculo?' · '+v.tipo_vehiculo:''}${v.numero_interno?' · '+v.numero_interno:''}</option>`).join('');
      $('ndVehiculo').innerHTML = vopts || '<option value="">— Sin vehículos vinculados —</option>';
      ndResumen();
      $('ubVehiculo').innerHTML = vopts || '<option value="">— Sin vehículos vinculados —</option>';
      if (misVehs.length===1) $('sidePlaca').innerHTML = `<span class="placa sm">${misVehs[0].placa}</span>`;
      $('pfNombre').value=ME.conductor.nombre||''; $('pfTel').value=ME.conductor.telefono||'';
      $('pfLoc').value=ME.conductor.localidad||LOCALIDADES[0];
    }

    UI.go(NAV[role][0][0], null);

    // Recordatorio de cargue diario (para admin/jefe)
    if (['admin','jefe'].includes(role)) UI.chequearRecordatorioCargue();
  },

  async chequearRecordatorioCargue(){
    try {
      const cfg = await Api.getConfig();
      if (cfg.recordatorio_cargue_activo !== 'true') return;
      const ultimo = await Api.ultimoCargue();
      const cargadoHoy = ultimo && new Date(ultimo.created_at).toDateString() === new Date().toDateString();
      if (cargadoHoy) return;
      // ¿Ya pasó la hora del recordatorio hoy?
      const [hh,mm] = (cfg.recordatorio_cargue_hora||'07:00').split(':').map(Number);
      const ahora = new Date();
      const horaRec = new Date(); horaRec.setHours(hh, mm, 0, 0);
      if (ahora >= horaRec){
        const portal = cfg.portal_url;
        toast('⏰ Recordatorio: falta el cargue de la base de conductores de hoy', false);
        // Aviso persistente clickeable
        setTimeout(()=>{
          const t=$('toast');
          t.style.display='block'; t.className='';
          t.innerHTML = `⏰ Falta el cargue de hoy. <a href="#" onclick="UI.go('p-ad-datos');document.getElementById('toast').style.display='none';return false" style="color:var(--amber);text-decoration:underline">Ir a cargar →</a>`;
          clearTimeout(t._h); t._h=setTimeout(()=>t.style.display='none', 9000);
        }, 3500);
      }
    } catch(e){ /* silencioso */ }
  },

  go(pageId, btn){
    document.querySelectorAll('.page').forEach(p=>p.classList.remove('on'));
    $(pageId).classList.add('on');
    document.querySelectorAll('[data-p]').forEach(b=>b.classList.toggle('on', b.dataset.p===pageId));
    (PAGE_LOADERS[pageId]||(()=>{}))();
    window.scrollTo({top:0});
  },

  cerrarModal(id){ $(id).classList.remove('on'); },

  // ══════════ CONDUCTOR ══════════
  async loadConductorData(){
    if (!ME.conductor){ toast('Tu usuario no está vinculado a un conductor', true); return; }
    const turnos = await Api.misDisponibilidades(ME.conductor.id);
    $('cHola').textContent = 'Hola, '+(ME.conductor.nombre.split(' ')[0]||'');

    const ahora=new Date(), mes=ahora.getMonth(), anio=ahora.getFullYear();
    const activos = turnos.filter(t=>t.estado!=='cancelada' && t.estado!=='rechazada');
    const delMes  = activos.filter(t=>{ const d=new Date(t.inicio); return d.getMonth()===mes && d.getFullYear()===anio; });
    const prox    = activos.filter(t=>new Date(t.inicio)>ahora).sort((a,b)=>new Date(a.inicio)-new Date(b.inicio));

    $('cKpiMes').textContent = delMes.length;
    $('cKpiHoras').textContent = Math.round(delMes.reduce((s,t)=>s+horasEntre(t.inicio,t.fin),0))+' h';
    $('cKpiProx').textContent = prox.length ? fmtFecha(prox[0].inicio) : '—';

    $('cProximos').innerHTML = prox.length ? prox.slice(0,6).map(t=>{
      const al=docAlerta(t);
      return `<div class="item"><div class="info">
        <div class="t1"><span class="placa sm">${escHtml(t.placa)}</span> &nbsp;${fmtRango(t)}</div>
        <div class="t2">${escHtml(t.localidad||'Sin localidad')}${t.asignacion_id?' · <span style="color:var(--green)">✓ Turno programado</span>':''}</div>
        ${al.nivel==='block'?`<div class="t2" style="color:var(--red);margin-top:4px">⛔ Tu vehículo tiene documentos pendientes: ${al.detalle||''}. Repórtalo a operaciones.</div>`:''}
      </div>${estadoBadge(t)}</div>`;
    }).join('')
      : '<div class="empty">No tienes turnos próximos. Sube tu disponibilidad para que te programen.</div>';

    $('cTurnosList').innerHTML = turnos.length ? turnos.map(t=>{
      const puedeCancelar = t.estado!=='cancelada' && t.estado!=='rechazada' && !t.asignacion_id && new Date(t.inicio)>new Date();
      return `<div class="item"><div class="info">
        <div class="t1"><span class="placa sm">${t.placa}</span> &nbsp;${fmtRango(t)} <span style="color:var(--faint)">· ${horasEntre(t.inicio,t.fin)} h</span></div>
        <div class="t2">${escHtml(t.localidad||'')}${t.notas?' · '+escHtml(t.notas):''}${t.estado==='cancelada'&&t.motivo_cancelacion?' · Motivo: '+escHtml(t.motivo_cancelacion):''}</div>
        ${t.asignacion_id?'<div class="t2" style="color:var(--green);margin-top:3px">✓ Turno asignado — servicio programado</div>':''}
        ${!t.asignacion_id&&t.estado==='validada'?'<div class="t2" style="color:var(--muted);font-size:12px">Pendiente de programación</div>':''}
      </div>
      <div class="acts">${estadoBadge(t)}
        ${puedeCancelar?`<button class="btn btn-red-o sm" onclick="UI.abrirCancelar('${t.id}','${escJs(t.placa+' · '+fmtRango(t))}')">Cancelar</button>`:''}
        ${t.asignacion_id&&!puedeCancelar&&t.estado!=='cancelada'?'<span class="note" style="color:var(--faint);font-size:11px">No se puede cancelar: ya programado</span>':''}
      </div></div>`;
    }).join('') : '<div class="empty">Aún no has registrado disponibilidades.</div>';
  },

  async guardarDisponibilidad(){
    if (!ME.conductor) return toast('Usuario sin conductor vinculado', true);
    const vehId=$('ndVehiculo').value;
    if (!vehId) return toast('No tienes vehículos vinculados. Pide al coordinador que te vincule.', true);
    if (nd.start===null || nd.end===null) return toast('Selecciona la franja horaria', true);
    const dias=[...nd.dias]; if(!dias.length) return toast('Selecciona al menos un día', true);
    if (!$('ndLoc').value) return toast('Selecciona la localidad', true);

    const items = [...dias].sort().map(f=>{
      const finDia = nd.end<=nd.start ? diaSiguienteISO(f) : f; // turno partido: termina al día siguiente
      return { dia:f, row:{ conductor_id:ME.conductor.id, vehiculo_id:vehId,
               inicio:tsLocal(f,HOURS[nd.start]), fin:tsLocal(finDia,HOURS[nd.end]),
               localidad:$('ndLoc').value, notas:$('ndNotas').value.trim() } };
    });
    if (!await guardarConVerificacion(vehId, items, nd, ()=>ndOcupacion())) return;
    nd={start:null,end:null,dias:new Set()}; $('ndNotas').value='';
    buildHourRail('ndHoras',nd,()=>ndResumen()); buildDiasRail(); ndResumen();
  },

  abrirCancelar(id, txt){ ctxCancelar=id; $('mCanInfo').textContent=txt; $('mCanMotivo').value=''; $('mCancelar').classList.add('on'); },
  async confirmarCancelacion(){
    const { error } = await Api.cancelarDisponibilidad(ctxCancelar, $('mCanMotivo').value.trim());
    UI.cerrarModal('mCancelar');
    if (error) return toast(Api.friendly(error), true);
    toast('Turno cancelado');
    UI.loadConductorData(); if($('p-a-validar').classList.contains('on')) UI.loadValidacion();
  },

  // ── Ubicación (conductor) ──
  async initMiUbicacion(){
    if (!mapUbic){
      mapUbic = L.map('mapaMiUbic').setView([4.65,-74.1], 11);
      L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
        {attribution:'© OpenStreetMap · © CARTO', maxZoom:19}).addTo(mapUbic);
    }
    setTimeout(()=>mapUbic.invalidateSize(), 150);
    const u = await Api.miUltimaUbicacion(ME.conductor.id);
    if (u){
      UI._pintarMiUbic(u.lat,u.lng);
      $('ubicUltima').textContent = 'Última reportada: '+new Date(u.reportada_at).toLocaleString('es-CO');
    } else $('ubicUltima').textContent='Aún no has reportado ubicación.';
  },
  _pintarMiUbic(lat,lng){
    if (markUbic) markUbic.remove();
    markUbic = L.circleMarker([lat,lng],{radius:10,color:'#FFB020',fillColor:'#FFB020',fillOpacity:.85}).addTo(mapUbic);
    mapUbic.setView([lat,lng], 14);
  },
  reportarUbicacion(){
    const st=$('ubicStatus');
    const vehId=$('ubVehiculo').value;
    if (!vehId) return toast('No tienes vehículos vinculados.', true);
    if (!navigator.geolocation){ st.textContent='Tu navegador no soporta GPS.'; return; }
    st.innerHTML='<span class="spin"></span>Obteniendo GPS…';
    navigator.geolocation.getCurrentPosition(async pos=>{
      const {latitude:lat, longitude:lng, accuracy}=pos.coords;
      const { error } = await Api.reportarUbicacion(ME.conductor.id, vehId, lat, lng, accuracy);
      if (error){ st.textContent=''; return toast(Api.friendly(error), true); }
      st.textContent=''; toast('Ubicación reportada ✓');
      UI._pintarMiUbic(lat,lng);
      $('ubicUltima').textContent='Última reportada: '+new Date().toLocaleString('es-CO');
    }, err=>{ st.textContent=''; toast('No se pudo obtener el GPS: '+err.message, true); },
    { enableHighAccuracy:true, timeout:12000 });
  },

  // ── Perfil (conductor) ──
  async guardarPerfil(){
    const { error } = await Api.updatePerfilConductor(ME.conductor.id, {
      nombre:$('pfNombre').value.trim(), telefono:$('pfTel').value.trim(),
      localidad:$('pfLoc').value
    });
    if (error) return toast(Api.friendly(error), true);
    toast('Perfil actualizado ✓'); ME = await Api.getMe();
    $('sideName').textContent = ME.conductor?.nombre||'';
  },

  // ══════════ ANALISTA ══════════
  async loadValidacion(){
    const [d1] = rangoDia($('avDesde').value||hoyISO());
    const [,d2] = rangoDia($('avHasta').value||hoyISO());
    const filtro = $('avEstado').value;
    $('avList').innerHTML = '<div class="loading"><span class="spin"></span>Cargando…</div>';
    let rows = await Api.disponibilidadesRangoTodos(d1,d2);
    if (filtro) rows = rows.filter(r=>r.estado===filtro);
    UI._avAll = rows;
    UI.renderValidacion();
  },

  renderValidacion(){
    const rows = filtraTexto(UI._avAll||[], $('avBuscar')?.value);
    const total = (UI._avAll||[]).length;
    $('avCount').textContent = total ? `${rows.length}${rows.length!==total?' de '+total:''} disponibilidad(es)` : '';
    const soyValidador = ['analista','coordinador','jefe','admin'].includes(ME.profile.role);
    UI._avRows = rows; // guardar para selección múltiple y exportación

    // Mostrar barra de selección solo cuando hay pendientes y puede validar
    const hayPendientes = soyValidador && rows.some(r=>r.estado==='pendiente');
    const bar = $('avBulkBar');
    bar.style.display = hayPendientes ? 'flex' : 'none';
    if (hayPendientes) { $('avSelTodos').checked=false; $('avConteo').textContent='0 seleccionados'; }

    $('avList').innerHTML = rows.length ? rows.map(r=>`
      <div class="item" id="avItem_${r.id}" style="position:relative">
        ${soyValidador && r.estado==='pendiente' ? `
        <label style="display:flex;align-items:center;padding-right:10px;cursor:pointer;flex-shrink:0">
          <input type="checkbox" class="av-chk" data-id="${r.id}"
            style="width:18px;height:18px;margin:0;cursor:pointer;accent-color:var(--amber)"
            onchange="UI.onCheckChange()">
        </label>` : '<div style="width:28px;flex-shrink:0"></div>'}
        <div class="info" style="flex:1">
          <div class="t1"><span class="placa sm">${escHtml(r.placa)}</span> &nbsp;${escHtml(r.conductor_nombre)}</div>
          <div class="t2">${fmtRango(r)} · ${escHtml(r.localidad||'—')} · ${escHtml(r.tipo_vehiculo||'')} ${escHtml(r.numero_interno||'')}${r.notas?' · '+escHtml(r.notas):''}</div>
        </div>
        <div class="acts">${estadoBadge(r)}
          ${soyValidador && r.estado==='pendiente' ? `
            <button class="btn btn-green sm" onclick="UI.validar('${r.id}','validada')">Validar</button>
            <button class="btn btn-red-o sm" onclick="UI.validar('${r.id}','rechazada')">Rechazar</button>`:''}</div>
      </div>`).join('')
      : '<div class="empty">No hay disponibilidades con ese filtro.</div>';
  },

  onCheckChange(){
    const chks = document.querySelectorAll('.av-chk:checked');
    const total = document.querySelectorAll('.av-chk').length;
    $('avConteo').textContent = `${chks.length} de ${total} seleccionados`;
    $('avSelTodos').checked = chks.length === total && total > 0;
    $('avSelTodos').indeterminate = chks.length > 0 && chks.length < total;
    // Highlight filas seleccionadas
    document.querySelectorAll('.av-chk').forEach(c=>{
      const item = document.getElementById('avItem_'+c.dataset.id);
      if (item) item.classList.toggle('sel', c.checked);
    });
  },

  toggleSelTodos(checked){
    document.querySelectorAll('.av-chk').forEach(c=>{ c.checked=checked; });
    UI.onCheckChange();
  },

  async validarSeleccionados(estado){
    const ids = [...document.querySelectorAll('.av-chk:checked')].map(c=>c.dataset.id);
    if (!ids.length) return toast('Selecciona al menos una disponibilidad', true);
    const palabra = estado==='validada'?'validar':'rechazar';
    const btn = estado==='validada'?$('avBulkBar').querySelector('.btn-green'):$('avBulkBar').querySelector('.btn-red-o');
    btn.disabled=true; btn.innerHTML=`<span class="spin"></span>${ids.length} ${palabra}ando…`;
    let ok=0, err=0;
    // Procesar en paralelo (máx 10 a la vez para no saturar)
    const chunks = [];
    for(let i=0;i<ids.length;i+=10) chunks.push(ids.slice(i,i+10));
    for(const chunk of chunks){
      await Promise.all(chunk.map(async id=>{
        const { error } = await Api.cambiarEstadoDisponibilidad(id, estado);
        if (error) err++; else ok++;
      }));
    }
    btn.disabled=false;
    btn.innerHTML = estado==='validada'?'✓ Validar seleccionados':'✗ Rechazar seleccionados';
    if (err>0) toast(`${ok} ${estado}(s), ${err} con error`, true);
    else toast(`${ok} disponibilidad(es) ${estado}(s) ✓`);
    UI.loadValidacion();
  },

  async validar(id, estado){
    const { error } = await Api.cambiarEstadoDisponibilidad(id, estado);
    if (error) return toast(Api.friendly(error), true);
    toast(estado==='validada'?'Disponibilidad validada ✓':'Disponibilidad rechazada');
    UI.loadValidacion();
  },

  // Exporta exactamente lo que se ve en pantalla (rango, estado y búsqueda)
  exportarValidacion(){
    const rows = UI._avRows||[];
    if (!rows.length) return toast('No hay disponibilidades para exportar con ese filtro', true);
    const filas = rows.map(r=>({
      'Fecha': isoLocal(new Date(r.inicio)),
      'Día': DIAS[new Date(r.inicio).getDay()],
      'Hora inicio': fmtHora(r.inicio),
      'Fecha fin': isoLocal(new Date(r.fin)),
      'Hora fin': fmtHora(r.fin),
      'Horas': horasEntre(r.inicio, r.fin),
      'Turno partido': cruzaMedianoche(r) ? 'Sí' : 'No',
      'Placa': r.placa,
      'N° interno': r.numero_interno||'',
      'Tipo vehículo': r.tipo_vehiculo||'',
      'Conductor': r.conductor_nombre,
      'Documento': r.documento||'',
      'Teléfono': r.telefono||'',
      'Localidad': r.localidad||'',
      'Estado': ESTADO_LBL[r.estado]||r.estado,
      'Validada el': r.validada_at ? new Date(r.validada_at).toLocaleString('es-CO') : '',
      'Notas': r.notas||'',
      'Motivo cancelación': r.motivo_cancelacion||''
    }));
    const resumen = Object.entries(rows.reduce((o,r)=>{ o[r.estado]=(o[r.estado]||0)+1; return o; },{}))
      .map(([e,n])=>({ 'Estado': ESTADO_LBL[e]||e, 'Cantidad': n }));
    resumen.push({ 'Estado':'Total', 'Cantidad': rows.length });
    const desde=$('avDesde').value||hoyISO(), hasta=$('avHasta').value||hoyISO();
    const est = $('avEstado').value || 'todas';
    descargarExcel(`Validacion_${est}_${desde}_a_${hasta}.xlsx`, [
      { nombre:'Disponibilidades', filas },
      { nombre:'Resumen', filas: resumen }
    ]);
    toast(`Excel descargado: ${rows.length} disponibilidad(es) ✓`);
  },

  async loadCrearAnalista(){
    cacheConductores = await Api.listConductores();
    $('acConductor').innerHTML = cacheConductores.filter(c=>c.activo)
      .map(c=>`<option value="${c.id}">${c.nombre} — CC ${c.documento}</option>`).join('');
    await UI.acCargarVehiculos();
  },

  async acCargarVehiculos(){
    const cid=$('acConductor').value;
    if (!cid){ $('acVehiculo').innerHTML=''; return; }
    const vehs = await Api.misVehiculos(cid);
    $('acVehiculo').innerHTML = vehs.length
      ? vehs.map(v=>`<option value="${v.vehiculo_id}">${v.placa}${v.tipo_vehiculo?' · '+v.tipo_vehiculo:''}</option>`).join('')
      : '<option value="">— Este conductor no tiene vehículos vinculados —</option>';
    acResumen();
  },

  async crearDispAnalista(){
    if (ac.start===null || ac.end===null) return toast('Selecciona la franja horaria', true);
    const f=$('acFecha').value; if(!f) return toast('Selecciona la fecha', true);
    const vehId=$('acVehiculo').value;
    if (!vehId) return toast('El conductor no tiene vehículos vinculados. Pide al coordinador o jefe que lo vincule.', true);
    let finDia=f;
    if (ac.end<=ac.start) finDia=diaSiguienteISO(f); // turno partido: termina al día siguiente
    const items = [{ dia:f, row:{
      conductor_id: $('acConductor').value, vehiculo_id: vehId,
      inicio: tsLocal(f,HOURS[ac.start]), fin: tsLocal(finDia,HOURS[ac.end]),
      localidad: $('acLoc').value, notas: $('acNotas').value.trim(),
      estado: 'validada'
    }}];
    if (!await guardarConVerificacion(vehId, items, ac, ()=>acOcupacion())) return;
    ac={start:null,end:null}; buildHourRail('acHoras',ac,()=>acResumen()); acResumen(); $('acNotas').value='';
  },

  // ══════════ STAFF: Flota (vehículos + conductores + vínculos) ══════════
  async loadFlota(){
    [cacheVehiculos, cacheConductores, cacheVinculos] = await Promise.all([
      Api.listVehiculos(), Api.listConductores(), Api.listVinculos()
    ]);
    const gestFlota = puedeGestionarFlota();          // coordinador y jefe
    const gestPers  = puedeGestionarPersonas();       // + analista
    $('btnNuevoVeh').style.display  = gestFlota?'':'none';
    $('btnNuevoCond').style.display = gestPers?'':'none';

    UI.renderFlota();
  },

  renderFlota(){
    const gestFlota = puedeGestionarFlota();
    const gestPers  = puedeGestionarPersonas();
    const esc = t => String(t??'').replace(/'/g,"\\'");
    // Índices para no recorrer todos los vínculos por cada fila
    const porVeh = {}, porCond = {};
    for (const x of cacheVinculos){
      (porVeh[x.vehiculo_id] ||= []).push(x);
      (porCond[x.conductor_id] ||= []).push(x);
    }
    const q = ($('flBuscar')?.value||'').toUpperCase().trim();
    const qp = q.replace(/[^A-Z0-9]/g,'');
    const MAX = 500;

    let vehs = cacheVehiculos;
    if (q) vehs = vehs.filter(v =>
      (qp && (v.placa||'').toUpperCase().replace(/[^A-Z0-9]/g,'').includes(qp)) ||
      (v.numero_interno||'').toUpperCase().includes(q) ||
      (porVeh[v.id]||[]).some(x => (x.conductor_nombre||'').toUpperCase().includes(q) || String(x.documento||'').includes(q)));
    $('flCountVeh').textContent = `(${vehs.length}${q?' de '+cacheVehiculos.length:''})`;
    $('tblVehiculos').querySelector('tbody').innerHTML = vehs.slice(0,MAX).map(v=>{
      const links = porVeh[v.id]||[];
      const chips = links.map(x=>`<span class="chip">${x.conductor_nombre}${gestFlota?`<button title="Desvincular" onclick="UI.desvincular('${x.id}','${esc(x.conductor_nombre)}','${v.placa}')">✕</button>`:''}</span>`).join('') || '<span style="color:var(--faint)">Sin conductores</span>';
      return `<tr style="${v.activo?'':'opacity:.45'}">
        <td><span class="placa sm">${v.placa}</span></td>
        <td>${v.tipo_vehiculo||'—'}</td><td>${v.numero_interno||'—'}</td><td>${v.localidad||'—'}</td>
        <td>${chips}</td>
        <td style="white-space:nowrap">${gestFlota?`
          <button class="btn btn-ghost sm" onclick="UI.abrirVincular('${v.id}','${v.placa}')">＋ Conductor</button>
          <button class="btn btn-ghost sm" onclick="UI.abrirVehiculoModal('${v.id}')">Editar</button>`:''}</td>
      </tr>`;
    }).join('') + (vehs.length>MAX?`<tr><td colspan="6" style="color:var(--faint)">Mostrando ${MAX} de ${vehs.length}. Usa el buscador para encontrar una placa.</td></tr>`:'')
      || '<tr><td colspan="6" style="color:var(--faint)">Sin vehículos registrados.</td></tr>';

    let conds = cacheConductores;
    if (q) conds = conds.filter(c =>
      (c.nombre||'').toUpperCase().includes(q) || String(c.documento||'').includes(q) ||
      (qp && (porCond[c.id]||[]).some(x => (x.placa||'').replace(/[^A-Z0-9]/g,'').includes(qp))));
    $('flCountCond').textContent = `(${conds.length}${q?' de '+cacheConductores.length:''})`;
    $('tblConductores').querySelector('tbody').innerHTML = conds.slice(0,MAX).map(c=>{
      const vs = (porCond[c.id]||[])
        .map(x=>`<span class="placa sm" style="margin:2px 3px 2px 0">${x.placa}</span>`).join('') || '<span style="color:var(--faint)">Ninguno</span>';
      return `<tr style="${c.activo?'':'opacity:.45'}">
        <td>${c.nombre}</td><td>${c.documento}</td><td>${c.telefono||'—'}</td><td>${c.localidad||'—'}</td>
        <td>${vs}</td>
        <td>${gestPers?`<button class="btn btn-ghost sm" onclick="UI.abrirConductorModal('${c.id}')">Editar</button>`:''}</td>
      </tr>`;
    }).join('') + (conds.length>MAX?`<tr><td colspan="6" style="color:var(--faint)">Mostrando ${MAX} de ${conds.length}. Usa el buscador.</td></tr>`:'')
      || '<tr><td colspan="6" style="color:var(--faint)">Sin conductores registrados.</td></tr>';
  },

  // — Modal vehículo —
  abrirVehiculoModal(id){
    ctxVehiculoEdit = id||null;
    const v = id ? cacheVehiculos.find(x=>x.id===id) : null;
    $('mVehTitle').textContent = v ? 'Editar vehículo' : 'Nuevo vehículo';
    $('mvPlaca').value=v?.placa||''; $('mvTipo').value=v?.tipo_vehiculo||'';
    $('mvNum').value=v?.numero_interno||''; $('mvLoc').value=v?.localidad||LOCALIDADES[0];
    $('mVehiculo').classList.add('on');
  },
  async guardarVehiculoModal(){
    const v = {
      placa:$('mvPlaca').value.trim().toUpperCase(), tipo_vehiculo:$('mvTipo').value.trim(),
      numero_interno:$('mvNum').value.trim(), localidad:$('mvLoc').value
    };
    if (!v.placa) return toast('La placa es obligatoria', true);
    if (ctxVehiculoEdit) v.id=ctxVehiculoEdit;
    const { error } = await Api.saveVehiculo(v);
    if (error) return toast(Api.friendly(error), true);
    UI.cerrarModal('mVehiculo'); toast('Vehículo guardado ✓'); UI.loadFlota();
  },

  // — Modal conductor (persona) —
  abrirConductorModal(id){
    ctxConductorEdit = id||null;
    const c = id ? cacheConductores.find(x=>x.id===id) : null;
    $('mCondTitle').textContent = c ? 'Editar conductor' : 'Nuevo conductor';
    $('mcNombre').value=c?.nombre||''; $('mcDoc').value=c?.documento||'';
    $('mcTel').value=c?.telefono||''; $('mcLoc').value=c?.localidad||LOCALIDADES[0];
    // Al crear: exigir placa. Al editar: no se toca el vínculo aquí.
    if (id){
      $('mcVehiculoWrap').style.display='none';
    } else {
      $('mcVehiculoWrap').style.display='block';
      const vopts = cacheVehiculos.filter(v=>v.activo)
        .map(v=>`<option value="${v.id}">${v.placa}${v.tipo_vehiculo?' · '+v.tipo_vehiculo:''}</option>`).join('');
      $('mcVehiculo').innerHTML = vopts || '<option value="">— Primero crea un vehículo —</option>';
    }
    $('mConductor').classList.add('on');
  },
  async guardarConductorModal(){
    const c = {
      nombre:$('mcNombre').value.trim(), documento:$('mcDoc').value.trim(),
      telefono:$('mcTel').value.trim(), localidad:$('mcLoc').value
    };
    if (!c.nombre||!c.documento) return toast('Nombre y documento son obligatorios', true);

    if (ctxConductorEdit){
      c.id=ctxConductorEdit;
      const { error } = await Api.saveConductor(c);
      if (error) return toast(Api.friendly(error), true);
      UI.cerrarModal('mConductor'); toast('Conductor guardado ✓'); UI.loadFlota();
      return;
    }

    // Crear: la placa es obligatoria
    const vehId = $('mcVehiculo').value;
    if (!vehId) return toast('Debes seleccionar un vehículo/placa. Si no hay, crea primero un vehículo.', true);

    const { data: nuevo, error } = await Api.saveConductorReturn(c);
    if (error) return toast(Api.friendly(error), true);
    // Vincular a la placa
    const { error: e2 } = await Api.vincular(nuevo.id, vehId);
    if (e2){ toast('Conductor creado, pero no se pudo vincular: '+Api.friendly(e2), true); }
    else toast('Conductor creado y vinculado ✓');
    UI.cerrarModal('mConductor'); UI.loadFlota();
  },

  // — Vínculos —
  abrirVincular(vehId, placa){
    ctxVincularVeh = vehId;
    $('mViInfo').innerHTML = `Vehículo: <span class="placa sm">${placa}</span>`;
    const yaVinculados = new Set(cacheVinculos.filter(x=>x.vehiculo_id===vehId).map(x=>x.conductor_id));
    const libres = cacheConductores.filter(c=>c.activo && !yaVinculados.has(c.id));
    $('mViConductor').innerHTML = libres.length
      ? libres.map(c=>`<option value="${c.id}">${c.nombre} — CC ${c.documento}</option>`).join('')
      : '<option value="">— Todos los conductores ya están vinculados —</option>';
    $('mVincular').classList.add('on');
  },
  async confirmarVinculo(){
    const cid=$('mViConductor').value;
    if (!cid) return toast('No hay conductor para vincular', true);
    const { error } = await Api.vincular(cid, ctxVincularVeh);
    if (error) return toast(Api.friendly(error), true);
    UI.cerrarModal('mVincular'); toast('Conductor vinculado ✓'); UI.loadFlota();
  },
  async desvincular(vinculoId, nombre, placa){
    if (!confirm(`¿Quitar a ${nombre} del vehículo ${placa}? Sus disponibilidades ya creadas no se borran.`)) return;
    const { error } = await Api.desvincular(vinculoId);
    if (error) return toast(Api.friendly(error), true);
    toast('Vínculo eliminado'); UI.loadFlota();
  },

  // ══════════ COORDINADOR: Programación ══════════
  async loadProgramacion(){
    const fechaSel = $('prFecha').value||hoyISO();
    // Banner pico y placa
    const pp = picoYPlacaDe(fechaSel);
    const banner=$('pypBanner');
    if (pp.aplica){
      banner.style.borderLeftColor='var(--amber)';
      banner.innerHTML=`<div><div style="font-family:var(--font-d);font-weight:700;font-size:17px">🚦 Pico y placa · ${fmtFecha(fechaSel)}</div>
        <div style="color:var(--muted);font-size:13px">${pp.texto} · No circulan de 5:30am a 9:00pm (servicio transporte especial)</div></div>
        <div style="margin-left:auto;display:flex;gap:8px">
          <span class="placa sm" style="background:#FF5D5D;color:#fff;border-color:#8b1a1a">${pp.digitos[0]}</span>
          <span class="placa sm" style="background:#FF5D5D;color:#fff;border-color:#8b1a1a">${pp.digitos[1]}</span>
        </div>
        <a href="https://www.pyphoy.com/bogota/servicio-de-transporte-especial" target="_blank" style="color:var(--blue);font-size:12px;text-decoration:none">Verificar ↗</a>`;
    } else {
      banner.style.borderLeftColor='var(--green)';
      banner.innerHTML=`<div style="font-family:var(--font-d);font-weight:700;font-size:17px;color:var(--green)">✓ ${fmtFecha(fechaSel)}: ${pp.texto} — circulan todas las placas</div>
        <a href="https://www.pyphoy.com/bogota/servicio-de-transporte-especial" target="_blank" style="margin-left:auto;color:var(--blue);font-size:12px;text-decoration:none">Verificar ↗</a>`;
    }

    const [d1,d2] = rangoDia(fechaSel);
    $('prPendientes').innerHTML = '<div class="loading"><span class="spin"></span>Cargando…</div>';
    // Todos los roles usan la consulta lean en programación (más rápida)
    // Solo la Reportería usa la vista completa con docs/cartera
    const [todas, cupos] = await Promise.all([
      Api.disponibilidadesRangoLean(d1,d2),
      Api.estadoCupos(new Date(d1).toISOString(), new Date(d2).toISOString(), null)
    ]);
    UI._prAll = todas;
    UI._prFecha = fechaSel;
    UI.renderCuposDia(fechaSel, cupos);
    UI.renderProgramacion();
  },

  // ══════════ Cupos por franja ══════════
  puedeGestionarCupos(){ return ['coordinador','jefe','admin'].includes(ME?.profile?.role); },

  // Chips con el estado de cada franja del día en Programación
  renderCuposDia(fecha, cupos){
    const el=$('prCupos'); if (!el) return;
    if ($('btnCupos')) $('btnCupos').style.display = UI.puedeGestionarCupos() ? '' : 'none';
    const delDia = (cupos||[]).filter(c=>c.fecha===fecha);
    if (!delDia.length){ el.innerHTML=''; el.style.display='none'; return; }
    el.style.display='flex';
    el.innerHTML = '<span class="cupos-tit">Cupos por franja:</span>' + delDia.map(c=>{
      const pct = Math.min(100, Math.round(c.ocupados*100/c.cupo));
      return `<span class="cupo-chip ${c.lleno?'lleno':pct>=80?'casi':''}" title="${c.lleno?'Lleno: los conductores ya no pueden subir disponibilidad en esta franja':'Carros con disponibilidad en la franja / cupo'}">
        ${c.lleno?'🔒 ':''}<b>${escHtml(c.nombre)}</b> ${fmtHora(c.inicio)}–${fmtHora(c.fin)} · ${c.ocupados}/${c.cupo}${c.lleno?' lleno':''}
        <i style="width:${pct}%"></i></span>`;
    }).join('');
  },

  async abrirCupos(){
    UI.cupoLimpiar();
    $('mCupos').classList.add('on');
    await UI.renderCupos();
  },

  async renderCupos(){
    const lista = await Api.listCupos();
    const el = $('mCuposLista');
    if (lista===null){
      el.innerHTML = '<div class="empty">⚠ Falta ejecutar <b>supabase/patch_cupos_franja.sql</b> en Supabase.</div>';
      return;
    }
    UI._cupos = lista;
    el.innerHTML = lista.length ? lista.map(c=>`<div class="item" style="padding:10px 12px">
        <div class="info"><div class="t1">${c.activo?'':'⏸ '}${escHtml(c.nombre)} · ${c.hora_inicio.slice(0,5)} → ${c.hora_fin.slice(0,5)}${c.hora_fin<=c.hora_inicio?' 🌙':''}</div>
          <div class="t2">Cupo: <b>${c.cupo}</b> carros${c.activo?'':' · <span style="color:var(--amber)">desactivada</span>'}</div></div>
        <div class="acts">
          <button class="btn btn-ghost sm" onclick="UI.cupoActivar('${c.id}',${!c.activo})">${c.activo?'Pausar':'Activar'}</button>
          <button class="btn btn-ghost sm" onclick="UI.cupoEditar('${c.id}')">Editar</button>
          <button class="btn btn-red-o sm" onclick="UI.cupoBorrar('${c.id}')">Eliminar</button>
        </div></div>`).join('')
      : '<div class="empty">Aún no hay franjas con cupo. Crea la primera abajo.</div>';
  },

  cupoLimpiar(){
    $('cfId').value=''; $('cfNombre').value=''; $('cfIni').value='07:00'; $('cfFin').value='19:00'; $('cfCupo').value='';
    $('cfGuardar').textContent='Agregar franja';
  },
  cupoEditar(id){
    const c=(UI._cupos||[]).find(x=>x.id===id); if (!c) return;
    $('cfId').value=c.id; $('cfNombre').value=c.nombre; $('cfIni').value=c.hora_inicio.slice(0,5);
    $('cfFin').value=c.hora_fin.slice(0,5); $('cfCupo').value=c.cupo;
    $('cfGuardar').textContent='Guardar cambios';
  },
  async cupoGuardar(){
    const c = { id:$('cfId').value||null, nombre:$('cfNombre').value.trim(), hora_inicio:$('cfIni').value,
                hora_fin:$('cfFin').value, cupo:parseInt($('cfCupo').value,10) };
    if (!c.nombre) return toast('Ponle un nombre a la franja (ej. Día)', true);
    if (!c.hora_inicio || !c.hora_fin) return toast('Indica hora de inicio y de fin', true);
    if (c.hora_inicio===c.hora_fin) return toast('La hora de inicio y la de fin no pueden ser iguales', true);
    if (!(c.cupo>0)) return toast('El cupo debe ser un número de carros mayor que 0', true);
    const previo = (UI._cupos||[]).find(x=>x.id===c.id);
    c.activo = previo ? previo.activo : true;
    const { error } = await Api.guardarCupo(c);
    if (error) return toast(Api.friendly(error), true);
    toast(c.id?'Franja actualizada ✓':'Franja creada ✓');
    invalidarOcupacion(); UI.cupoLimpiar(); await UI.renderCupos(); UI.loadProgramacion();
  },
  async cupoActivar(id, activo){
    const c=(UI._cupos||[]).find(x=>x.id===id); if (!c) return;
    const { error } = await Api.guardarCupo({ ...c, activo });
    if (error) return toast(Api.friendly(error), true);
    toast(activo?'Franja activada ✓':'Franja pausada: ya no bloquea'); invalidarOcupacion();
    await UI.renderCupos(); UI.loadProgramacion();
  },
  async cupoBorrar(id){
    const c=(UI._cupos||[]).find(x=>x.id===id);
    if (!confirm(`¿Eliminar la franja "${c?.nombre||''}"? Dejará de bloquear.`)) return;
    const { error } = await Api.borrarCupo(id);
    if (error) return toast(Api.friendly(error), true);
    toast('Franja eliminada'); invalidarOcupacion(); await UI.renderCupos(); UI.loadProgramacion();
  },

  // Divide las disponibilidades del día en "sin asignar" (o con horas libres) y "asignadas"
  _prClasificar(rows){
    const totalH = r => horasEntre(r.inicio, r.fin);
    const sin  = rows.filter(r=>!r.asignacion_id ||
      (r.horas_asignadas && r.horas_asignadas < totalH(r) - 0.1));
    const asig = rows.filter(r=>r.asignacion_id);
    return { sin, asig };
  },

  renderProgramacion(){
    const fechaSel = UI._prFecha || $('prFecha').value || hoyISO();
    const todas = UI._prAll||[];
    const rows = filtraTexto(todas, $('prBuscar')?.value);
    UI._prRows = rows; // lo que se ve: también es lo que se exporta
    // Los KPIs siempre muestran el día completo; las listas respetan la búsqueda
    const k = UI._prClasificar(todas);
    $('prKpiVal').textContent=todas.length;
    $('prKpiAsig').textContent=k.asig.length;
    $('prKpiSin').textContent=k.sin.length;
    const vienen = todas.filter(r=>isoLocal(new Date(r.inicio))<fechaSel).length;
    const siguen = todas.filter(r=>isoLocal(new Date(r.inicio))===fechaSel && cruzaMedianoche(r)).length;
    $('prCount').textContent = [
      rows.length!==todas.length ? `Mostrando ${rows.length} de ${todas.length}` : '',
      vienen ? `🌙 ${vienen} turno(s) vienen de la noche anterior` : '',
      siguen ? `🌙 ${siguen} turno(s) continúan en la madrugada siguiente` : ''
    ].filter(Boolean).join(' · ');
    const { sin, asig } = UI._prClasificar(rows);
    const esAdmin = ME.profile.role === 'admin';

    $('prPendientes').innerHTML = sin.length ? sin.map(r=>{
      const al = docAlerta(r);
      const bloqueado = al.nivel==='block';
      const pyp = pypConflictos(r.placa, r.inicio, r.fin);
      const restringida = pyp.length>0;
      const cart = carteraAlerta(r);
      const info = `${r.placa} · ${fmtRango(r)}`;
      // Solo admin ve el detalle de documentos y cartera en la operación
      return `<div class="item" style="${bloqueado?'border-color:var(--red);border-left:3px solid var(--red)':(restringida||cart.hay?'border-left:3px solid var(--amber)':'')}"><div class="info">
        <div class="t1"><span class="placa sm">${escHtml(r.placa)}</span> &nbsp;${escHtml(r.conductor_nombre)}
          ${restringida?`<span class="badge b-pendiente" style="margin-left:6px" title="Restricción 5:30–21:00 en los tramos indicados">🚦 Pico y placa ${escHtml(pypTexto(pyp))}</span>`:''}
          ${UI._prEtiquetaNoche(r, fechaSel)}</div>
        <div class="t2">${fmtRango(r)} · ${escHtml(r.localidad||'—')} · ${escHtml(r.tipo_vehiculo||'')} ${escHtml(r.numero_interno||'')} · Tel: ${escHtml(r.telefono||'—')}</div>
        ${r.asignacion_id?`<div class="t2" style="color:var(--amber)">Parcial: ${Math.round((r.horas_asignadas||0)*10)/10}h asignadas de ${horasEntre(r.inicio,r.fin)}h</div>`:''}
        ${esAdmin?`<div style="margin-top:6px">${docBadge(r)}${cart.hay?` <span class="badge b-cancelada" style="margin-left:4px">${cart.texto}</span>`:''}</div>`:''}
        ${esAdmin&&bloqueado&&al.detalle?`<div class="t2" style="color:var(--red);margin-top:4px">Pendiente: ${escHtml(al.detalle)}</div>`:''}
      </div>
      <div class="acts"><span class="badge b-sin">${r.asignacion_id?'Horas libres':'Sin asignar'}</span>
        <button class="btn btn-ghost sm" onclick="UI.verHistorial('${r.id}','${escJs(r.placa+' · '+fmtFecha(r.inicio))}')">Historial</button>
        ${puedeAsignar()?`<button class="btn ${bloqueado&&esAdmin?'btn-red-o':'btn-amber'} sm" style="width:auto" onclick="UI.abrirAsignar('${r.id}','${escJs(info)}','${escJs(r.localidad||'')}',${bloqueado&&esAdmin},'${escJs(al.detalle||'')}','${r.inicio}','${r.fin}')">Asignar</button>`:''}
      </div></div>`;
    }).join('')
      : `<div class="empty">${rows.length!==todas.length?'Ningún resultado pendiente para esa búsqueda.':'🎉 No hay vehículos validados sin asignar para este día.'}</div>`;

    // Lista "Ya programadas" — una tarjeta por disponibilidad con todos sus servicios
    $('prAsignadas').innerHTML = asig.length ? asig.map(r=>{
      const totalH = horasEntre(r.inicio, r.fin);
      const asigH = Math.round((r.horas_asignadas||0)*10)/10;
      const libre = Math.round((totalH - asigH)*10)/10;
      const servicios = UI._prServicios(r);
      const info = `${r.placa} · ${fmtRango(r)}`;
      return `<div class="item" style="flex-direction:column;align-items:stretch"><div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
        <div>
          <div class="t1"><span class="placa sm">${escHtml(r.placa)}</span> &nbsp;${escHtml(r.conductor_nombre)} &nbsp;<span style="color:var(--faint)">${fmtRango(r)}</span> ${UI._prEtiquetaNoche(r, fechaSel)}</div>
          <div class="t2">Turno: ${totalH}h · Asignado: ${asigH}h${libre>0?` · <span style="color:var(--amber)">Libre: ${libre}h</span>`:' · <span style="color:var(--green)">Turno completo ✓</span>'}</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${libre>0&&puedeAsignar()?`<button class="btn btn-amber sm" style="width:auto" onclick="UI.abrirAsignar('${r.id}','${escJs(info)}','${escJs(r.localidad||'')}',false,'','${r.inicio}','${r.fin}')">＋ Agregar servicio</button>`:''}
          <button class="btn btn-ghost sm" onclick="UI.verHistorial('${r.id}','${escJs(r.placa+' · '+fmtFecha(r.inicio))}')">Historial</button>
        </div>
      </div>
      <div style="margin-top:10px;display:flex;flex-direction:column;gap:6px">
        ${servicios.map(s=>`<div style="background:var(--panel2);border-radius:8px;padding:10px 12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px">
          <div>
            <div style="font-weight:600;font-size:13.5px">🟢 ${escHtml(s.servicio||'Sin nombre')}${s.inicio&&s.fin?` · ${fmtHora(s.inicio)} → ${fmtHora(s.fin)}`:''}${s.zona?' · '+escHtml(s.zona):''}</div>
            ${s.notas?`<div class="t2">${escHtml(s.notas)}</div>`:''}
            ${s.observacion_baja?`<div style="color:var(--amber);font-size:12px">↩ ${escHtml(s.observacion_baja)}</div>`:''}
          </div>
          ${puedeAsignar()?`<button class="btn btn-red-o sm" onclick="UI.abrirQuitarAsig('${s.id}','${r.id}','${escJs(r.placa)}')">Quitar</button>`:''}
        </div>`).join('')}
      </div></div>`;
    }).join('')
      : `<div class="empty">${rows.length!==todas.length?'Ninguna programada coincide con la búsqueda.':'Ninguna asignación creada aún para este día.'}</div>`;
  },

  // Etiqueta para turnos partidos respecto al día que se está programando
  _prEtiquetaNoche(r, fechaSel){
    const diaIni = isoLocal(new Date(r.inicio));
    if (diaIni < fechaSel) return `<span class="badge b-sin" style="margin-left:6px">🌙 Viene de ${escHtml(fmtFecha(r.inicio))}</span>`;
    if (cruzaMedianoche(r)) return `<span class="badge b-sin" style="margin-left:6px">🌙 Termina ${escHtml(fmtFecha(r.fin))} ${fmtHora(r.fin)}</span>`;
    return '';
  },

  // Servicios activos de una disponibilidad, en orden de hora
  _prServicios(r){
    let aa = r.asignaciones_json;
    try { if (typeof aa === 'string') aa = JSON.parse(aa); } catch { aa = null; }
    const lista = (aa && aa.length) ? aa
      : (r.asignacion_id ? [{id:r.asignacion_id, servicio:r.servicio, zona:r.zona, inicio:null, fin:null, notas:r.asignacion_notas, observacion_baja:r.observacion_baja}] : []);
    return [...lista].sort((a,b)=>String(a.inicio||'').localeCompare(String(b.inicio||'')));
  },

  // Exporta la programación del día (respeta la búsqueda activa)
  exportarProgramacion(){
    const rows = UI._prRows||[];
    const fecha = UI._prFecha || $('prFecha').value || hoyISO();
    if (!rows.length) return toast('No hay disponibilidades validadas para exportar en este día', true);
    const pp = picoYPlacaDe(fecha);
    const base = r => ({
      'Fecha': isoLocal(new Date(r.inicio)),
      'Placa': r.placa,
      'N° interno': r.numero_interno||'',
      'Tipo vehículo': r.tipo_vehiculo||'',
      'Conductor': r.conductor_nombre,
      'Documento': r.documento||'',
      'Teléfono': r.telefono||'',
      'Localidad': r.localidad||'',
      'Fecha fin': isoLocal(new Date(r.fin)),
      'Turno inicio': fmtHora(r.inicio),
      'Turno fin': fmtHora(r.fin),
      'Horas turno': horasEntre(r.inicio, r.fin),
      'Turno partido': cruzaMedianoche(r) ? (isoLocal(new Date(r.inicio))<fecha ? 'Viene de la noche anterior' : 'Termina al día siguiente') : 'No',
      'Pico y placa': pypTexto(pypConflictos(r.placa, r.inicio, r.fin)) || 'No'
    });
    const estadoProg = r => {
      if (!r.asignacion_id) return 'Sin asignar';
      return (r.horas_asignadas||0) < horasEntre(r.inicio,r.fin) - 0.1 ? 'Parcial' : 'Completa';
    };
    // Hoja 1: una fila por servicio (o una fila vacía si no tiene servicio)
    const detalle = [];
    rows.forEach(r=>{
      const servs = UI._prServicios(r);
      if (!servs.length){
        detalle.push({ ...base(r), 'Programación':'Sin asignar', 'Servicio / ruta':'', 'Zona':'',
          'Servicio fecha':'', 'Servicio inicio':'', 'Servicio fin':'', 'Horas servicio':'', 'Notas servicio':'', 'Notas disponibilidad': r.notas||'' });
        return;
      }
      servs.forEach(s=>{
        const ini = s.inicio || r.inicio, fin = s.fin || r.fin;
        detalle.push({ ...base(r), 'Programación': estadoProg(r), 'Servicio / ruta': s.servicio||'', 'Zona': s.zona||'',
          'Servicio fecha': isoLocal(new Date(ini)), 'Servicio inicio': fmtHora(ini), 'Servicio fin': fmtHora(fin), 'Horas servicio': horasEntre(ini, fin),
          'Notas servicio': s.notas||'', 'Notas disponibilidad': r.notas||'' });
      });
    });
    // Hoja 2: lo que falta por cubrir
    const { sin } = UI._prClasificar(rows);
    const pendientes = sin.map(r=>({ ...base(r),
      'Horas asignadas': Math.round((r.horas_asignadas||0)*10)/10,
      'Horas libres': Math.round((horasEntre(r.inicio,r.fin)-(r.horas_asignadas||0))*10)/10 }));
    // Hoja 3: resumen del día
    const k = UI._prClasificar(rows);
    const resumen = [
      { 'Concepto':'Fecha', 'Valor': fecha },
      { 'Concepto':'Validadas del día', 'Valor': rows.length },
      { 'Concepto':'Asignadas', 'Valor': k.asig.length },
      { 'Concepto':'Sin asignar o con horas libres', 'Valor': k.sin.length },
      { 'Concepto':'Pico y placa del día', 'Valor': pp.texto + (pp.aplica?' (5:30–21:00)':'') },
      { 'Concepto':'Pico y placa del día siguiente', 'Valor': picoYPlacaDe(diaSiguienteISO(fecha)).texto },
      { 'Concepto':'Turnos que vienen de la noche anterior', 'Valor': rows.filter(r=>isoLocal(new Date(r.inicio))<fecha).length },
      { 'Concepto':'Turnos que terminan al día siguiente', 'Valor': rows.filter(r=>isoLocal(new Date(r.inicio))===fecha && cruzaMedianoche(r)).length },
      { 'Concepto':'Búsqueda aplicada', 'Valor': ($('prBuscar')?.value||'').trim() || '—' },
      { 'Concepto':'Exportado', 'Valor': new Date().toLocaleString('es-CO') + ' · ' + (ME.profile.full_name||ME.session.user.email) }
    ];
    descargarExcel(`Programacion_${fecha}.xlsx`, [
      { nombre:'Programación', filas: detalle },
      { nombre:'Sin asignar', filas: pendientes },
      { nombre:'Resumen', filas: resumen }
    ]);
    toast(`Excel descargado: ${rows.length} vehículo(s) ✓`);
  },

  abrirAsignar(dispId, info, loc, bloqueado, detalle, inicioISO, finISO){
    ctxAsignar=dispId;
    ctxAsignarBloqueado = !!bloqueado;
    UI._asigRango = { inicio: inicioISO, fin: finISO }; // turno completo del conductor
    $('mAsigInfo').textContent=info;
    $('mAsigServicio').value=''; $('mAsigNotas').value='';
    if (loc) $('mAsigZona').value=loc;
    // Precargar las horas del turno del conductor como sugerencia
    if (inicioISO) $('mAsigInicio').value = fmtHora(inicioISO);
    if (finISO)    $('mAsigFin').value   = fmtHora(finISO);
    // Nota del rango
    if (inicioISO && finISO)
      $('mAsigRangoNota').textContent = `Turno del conductor: ${fmtRango({inicio:inicioISO, fin:finISO})}. Puedes asignar un rango parcial para dejar horas libres para otro servicio.`
        + (cruzaMedianoche({inicio:inicioISO, fin:finISO}) ? ' Turno partido: las horas antes del inicio del turno se toman del día siguiente.' : '');
    UI._asigPlaca = ((UI._prAll||[]).find(r=>r.id===dispId)||{}).placa || '';
    UI.asigPreview();
    const alerta = $('mAsigAlerta');
    if (bloqueado){
      alerta.style.display='block';
      alerta.innerHTML = `⛔ <b>Este vehículo tiene documentos críticos pendientes.</b><br>
        ${detalle?'Pendiente: '+detalle+'<br>':''}
        No debería despacharse hasta regularizarlos. Si aun así decides despacharlo, marca la casilla para confirmar.`;
      $('mAsigConfirmBox').style.display='flex';
      $('mAsigConfirm').checked=false;
    } else {
      alerta.style.display='none';
      $('mAsigConfirmBox').style.display='none';
    }
    $('mAsignar').classList.add('on');
  },
  // Convierte las horas del modal en fechas reales dentro del turno.
  // Devuelve {dIni,dFin} | {} (turno completo) | {error}
  _asigCalcRango(){
    const rango = UI._asigRango || {};
    // Fecha LOCAL del inicio del turno (no UTC: un turno de las 20:00 en Bogotá
    // ya es el día siguiente en UTC)
    const fechaBase = rango.inicio ? isoLocal(new Date(rango.inicio)) : null;
    const hIni = $('mAsigInicio').value, hFin = $('mAsigFin').value;
    if ((hIni && !hFin) || (!hIni && hFin))
      return { error:'Indica hora de inicio y de fin del servicio, o deja ambas vacías para el turno completo' };
    if (!fechaBase || !hIni || !hFin) return {};
    const dIni = new Date(fechaBase + 'T' + hIni + ':00');
    // Turno partido (ej. 22:00→06:00): un servicio de 02:00 pertenece al día siguiente
    if (dIni < new Date(rango.inicio)) dIni.setDate(dIni.getDate()+1);
    // Si fin ≤ inicio en horas, el servicio cruza medianoche
    const dFin = new Date(dIni); const [fh,fm] = hFin.split(':').map(Number);
    dFin.setHours(fh, fm, 0, 0);
    if (dFin <= dIni) dFin.setDate(dFin.getDate()+1);
    // Comparar como fechas (Supabase devuelve "+00:00", toISOString ".000Z")
    if (rango.fin && (dIni < new Date(rango.inicio) || dFin > new Date(rango.fin)))
      return { error:`El servicio (${hIni}→${hFin}) debe estar dentro del turno del conductor (${fmtRango(rango)})` };
    return { dIni, dFin };
  },

  // Vista previa en el modal: fechas reales del servicio y aviso de pico y placa
  asigPreview(){
    const el = $('mAsigPreview'); if (!el) return;
    const rango = UI._asigRango || {};
    const rg = UI._asigCalcRango();
    if (rg.error){ el.style.color='var(--red)'; el.textContent='⚠ '+rg.error; return; }
    const ini = rg.dIni || (rango.inicio && new Date(rango.inicio));
    const fin = rg.dFin || (rango.fin && new Date(rango.fin));
    if (!ini || !fin){ el.textContent=''; return; }
    const txt = `Servicio: ${fmtRango({inicio:ini, fin:fin})} · ${horasEntre(ini,fin)} h`;
    const pyp = pypConflictos(UI._asigPlaca, ini, fin);
    el.style.color = pyp.length ? 'var(--amber)' : 'var(--muted)';
    el.textContent = txt + (pyp.length ? ` · 🚦 Pico y placa: ${pypTexto(pyp)}` : '');
  },

  async confirmarAsignacion(){
    const serv=$('mAsigServicio').value.trim();
    if (!serv) return toast('Escribe el servicio o ruta', true);
    if (ctxAsignarBloqueado && !$('mAsigConfirm').checked)
      return toast('Marca la casilla para confirmar el despacho pese a los documentos pendientes', true);

    const rg = UI._asigCalcRango();
    if (rg.error) return toast(rg.error, true);
    const inicioTS = rg.dIni ? rg.dIni.toISOString() : null;
    const finTS    = rg.dFin ? rg.dFin.toISOString() : null;

    const notas = $('mAsigNotas').value.trim() + (ctxAsignarBloqueado?' [DESPACHADO CON DOCS PENDIENTES]':'');
    const { error } = await Api.asignar(ctxAsignar, serv, $('mAsigZona').value, notas.trim(), inicioTS, finTS);
    UI.cerrarModal('mAsignar');
    if (error) return toast(Api.friendly(error), true);
    toast(ctxAsignarBloqueado?'Vehículo despachado (con docs pendientes) ⚠':'Vehículo asignado ✓');
    UI.loadProgramacion();
  },

  // Quitar asignación con observación obligatoria
  abrirQuitarAsig(asigId, dispId, info){
    UI._ctxQuitarAsig = { asigId, dispId };
    $('mQaInfo').textContent = info;
    $('mQaObs').value = '';
    $('mQuitarAsig').classList.add('on');
  },
  async confirmarQuitarAsig(){
    const obs = $('mQaObs').value.trim();
    if (!obs) return toast('La observación es obligatoria para quitar una asignación', true);
    const { asigId, dispId } = UI._ctxQuitarAsig;
    const { error } = await Api.cancelarAsignacion(asigId, obs, dispId);
    UI.cerrarModal('mQuitarAsig');
    if (error) return toast(Api.friendly(error), true);
    toast('Asignación quitada. Observación registrada ✓');
    UI.loadProgramacion();
  },

  // Historial de asignaciones de una disponibilidad
  async verHistorial(dispId, titulo){
    $('mHistInfo').textContent = titulo;
    $('mHistList').innerHTML = '<span class="loading"><span class="spin"></span>Cargando…</span>';
    $('mHistorial').classList.add('on');
    const hist = await Api.historialAsignacion(dispId);
    const iconos = { asignada:'🟢', quitada:'🔴', reasignada:'🔄' };
    $('mHistList').innerHTML = hist.length ? hist.map(h=>`
      <div style="padding:10px 0;border-bottom:1px solid var(--line)">
        <div style="display:flex;align-items:center;gap:8px">
          <span>${iconos[h.accion]||'•'}</span>
          <b style="text-transform:capitalize">${h.accion}</b>
          <span style="color:var(--muted);font-size:12px">${new Date(h.created_at).toLocaleString('es-CO')}</span>
        </div>
        <div style="color:var(--muted);font-size:13px;margin-top:3px">Por: ${escHtml(h.hecho_por_nombre||'—')}${h.servicio?' · Servicio: '+escHtml(h.servicio):''}</div>
        ${h.observacion?`<div style="color:var(--amber);font-size:12.5px;margin-top:3px">↩ Observación: ${escHtml(h.observacion)}</div>`:''}
      </div>`).join('')
      : '<div class="empty" style="color:var(--muted)">Esta disponibilidad aún no tiene historial de asignaciones.<br><small>El historial se registra cuando se asigna, quita o reasigna un servicio.</small></div>';
  },

  // ══════════ ADMIN: Base de datos (cargue diario) ══════════
  async loadAdminDatos(){
    const [conds, vehs, vins, docsVeh, ultimo, hist, cfg] = await Promise.all([
      Api.listConductores(), Api.listVehiculos(), Api.listVinculos(),
      Api.docsPorVehiculo(), Api.ultimoCargue(), Api.listarCargues(), Api.getConfig()
    ]);
    $('adKpiCond').textContent = conds.length;
    $('adKpiVeh').textContent  = vehs.length;
    $('adKpiVin').textContent  = vins.length;
    const vencidos = docsVeh.reduce((s,d)=>s+(d.docs_vencidos||0),0);
    $('adKpiVenc').textContent = vencidos;

    UI._config = cfg;
    // Cargar valores de configuración en el formulario
    if ($('cfgHora'))   $('cfgHora').value   = cfg.recordatorio_cargue_hora || '07:00';
    if ($('cfgActivo')) $('cfgActivo').value = cfg.recordatorio_cargue_activo || 'true';
    if ($('cfgPortal')) $('cfgPortal').value = cfg.portal_url || '';
    $('cfgAbrirPortal').style.display = cfg.portal_url ? '' : 'none';

    // Banner de estado del cargue del día
    const banner = $('adBannerDia');
    const hoy = hoyISO();
    const cargadoHoy = ultimo && new Date(ultimo.created_at).toDateString() === new Date().toDateString();
    if (cargadoHoy){
      banner.style.borderLeft='3px solid var(--green)';
      banner.innerHTML = `<div><div style="font-family:var(--font-d);font-weight:700;font-size:17px;color:var(--green)">✓ Cargue de hoy realizado</div>
        <div style="color:var(--muted);font-size:13px">Último: ${new Date(ultimo.created_at).toLocaleString('es-CO')} · ${ultimo.filas} filas · ${ultimo.archivo||''}</div></div>`;
    } else {
      banner.style.borderLeft='3px solid var(--amber)';
      const portal = cfg.portal_url;
      banner.innerHTML = `<div style="flex:1;min-width:220px"><div style="font-family:var(--font-d);font-weight:700;font-size:17px;color:var(--amber)">⏰ Cargue de hoy pendiente</div>
        <div style="color:var(--muted);font-size:13px">${ultimo?('Último cargue: '+new Date(ultimo.created_at).toLocaleDateString('es-CO')):'Aún no se ha cargado ningún documento'}. Descarga el archivo del portal y súbelo abajo.</div></div>
        <div style="display:flex;gap:8px">
          ${portal?`<a class="btn btn-blue sm" style="width:auto;text-decoration:none" href="${portal}" target="_blank">1. Ir al portal ↗</a>`:''}
          <button class="btn btn-amber sm" style="width:auto" onclick="document.getElementById('adFile').scrollIntoView({behavior:'smooth'});document.getElementById('adFile').click()">2. Subir archivo</button>
        </div>`;
    }

    UI._docsVeh = docsVeh.filter(d=>(d.docs_vencidos||0)>0 || (d.docs_sin_cargar||0)>0)
      .sort((a,b)=>(b.docs_vencidos||0)-(a.docs_vencidos||0));
    UI.filtrarDocs();

    $('adHistorial').innerHTML = hist.length ? hist.map(c=>`
      <div style="padding:7px 0;border-bottom:1px solid var(--line)">
        <b>${new Date(c.created_at).toLocaleString('es-CO')}</b><br>
        <span style="color:var(--muted)">${c.filas} filas · +${c.conductores_new} cond · +${c.vehiculos_new} veh · +${c.vinculos_new} vínculos</span>
      </div>`).join('') : '<span style="color:var(--faint)">Aún no hay cargues.</span>';
  },

  async guardarConfigCargue(){
    const hora=$('cfgHora').value, activo=$('cfgActivo').value, portal=$('cfgPortal').value.trim();
    const r1 = await Api.setConfig('recordatorio_cargue_hora', hora);
    const r2 = await Api.setConfig('recordatorio_cargue_activo', activo);
    const r3 = await Api.setConfig('portal_url', portal);
    if (r1.error||r2.error||r3.error) return toast('Error al guardar: '+Api.friendly(r1.error||r2.error||r3.error), true);
    toast('Configuración guardada ✓');
    UI.loadAdminDatos();
  },

  abrirPortal(){
    const url = (UI._config||{}).portal_url;
    if (url) window.open(url, '_blank');
  },

  filtrarDocs(){
    const q = ($('adBuscarPlaca').value||'').toUpperCase().trim();
    const rows = (UI._docsVeh||[]).filter(d=>!q || (d.placa||'').includes(q));
    $('tblDocsVeh').querySelector('tbody').innerHTML = rows.length ? rows.slice(0,300).map(d=>`
      <tr><td><span class="placa sm">${d.placa}</span></td>
      <td style="color:${d.docs_vencidos?'var(--red)':'inherit'}">${d.docs_vencidos||0}</td>
      <td style="color:${d.docs_sin_cargar?'var(--amber)':'inherit'}">${d.docs_sin_cargar||0}</td>
      <td style="color:var(--green)">${d.docs_vigentes||0}</td>
      <td>${d.proximo_vencimiento?new Date(d.proximo_vencimiento).toLocaleDateString('es-CO'):'—'}</td></tr>`).join('')
      : '<tr><td colspan="5" style="color:var(--green)">✓ Sin documentos vencidos ni pendientes.</td></tr>';
  },

  // Helpers de lectura de Excel reutilizables
  _leerExcel(file){
    return file.arrayBuffer().then(buf=>{
      const wb = XLSX.read(buf, { cellDates:true });
      return { wb, ws: wb.Sheets[wb.SheetNames[0]] };
    });
  },
  _fmtDate(v){ if(!v) return null; const d=(v instanceof Date)?v:new Date(v); return isNaN(d)?null:d.toISOString().slice(0,10); },
  _fmtTs(v){ if(!v) return null; const d=(v instanceof Date)?v:new Date(v); return isNaN(d)?null:d.toISOString(); },
  _pick(r,keys){ for(const k of keys){ if(r[k]!=null && r[k]!=='') return r[k]; } return ''; },
  // Lee con detección de fila de encabezado (para archivos con título arriba)
  _sheetJson(ws, headerKeywords){
    let raw = XLSX.utils.sheet_to_json(ws, { defval:'' });
    // Si la primera fila no tiene las columnas esperadas, buscar la fila de header
    if (headerKeywords && raw.length){
      const cols = Object.keys(raw[0]).join('|').toLowerCase();
      const ok = headerKeywords.some(k=>cols.includes(k.toLowerCase()));
      if (!ok){
        // Buscar fila de encabezado usando array de arrays
        const aoa = XLSX.utils.sheet_to_json(ws, { header:1, defval:'' });
        let hrow = -1;
        for (let i=0;i<Math.min(10,aoa.length);i++){
          const line = aoa[i].join('|').toLowerCase();
          if (headerKeywords.some(k=>line.includes(k.toLowerCase()))){ hrow=i; break; }
        }
        if (hrow>=0){
          raw = XLSX.utils.sheet_to_json(ws, { defval:'', range: hrow });
        }
      }
    }
    return raw;
  },

  async importarExcel(){
    const tipo = $('adTipo').value;
    const file = $('adFile').files[0];
    if (!file) return toast('Selecciona primero el archivo Excel', true);
    const st=$('adImportStatus'), btn=$('adBtnImport'), res=$('adResultado');
    st.innerHTML='<span class="spin"></span>Leyendo archivo…'; btn.disabled=true; res.style.display='none';

    try {
      const { ws } = await UI._leerExcel(file);

      if (tipo === 'conductores'){
        const raw = UI._sheetJson(ws, ['Documento','Nombres','Apellidos']);
        const P = UI._pick;
        const rows = raw.map(r=>({
          documento: String(P(r,['Documento','documento'])).trim(),
          nombres: String(P(r,['Nombres','nombres'])).trim(),
          apellidos: String(P(r,['Apellidos','apellidos'])).trim(),
          celular: String(P(r,['Celular','celular','Telefono'])).trim(),
          correo: String(P(r,['Correo Electronico','Correo Electrónico','Correo','correo'])).trim(),
          licencia_num: String(P(r,['Numero Licencia','Número Licencia'])).trim(),
          licencia_cat: String(P(r,['Categoria','Categoría'])).trim(),
          licencia_vence: UI._fmtDate(P(r,['Fecha Licencia'])),
          eps: String(P(r,['Nombre EPS','EPS'])).trim(),
          arl: String(P(r,['Entidad ARL','ARL'])).trim(),
          tipo_sangre: String(P(r,['Tipo Sangre'])).trim(),
          tel_emergencia: String(P(r,['Tel Emergencia'])).trim(),
          cod_interno: String(P(r,['Cod. Interno','Cod Interno'])).trim(),
          placa1: String(P(r,['Placa #1'])).trim(), placa2: String(P(r,['Placa #2'])).trim(),
          placa3: String(P(r,['Placa #3'])).trim(), placa4: String(P(r,['Placa #4'])).trim(),
          placa5: String(P(r,['Placa #5'])).trim()
        })).filter(x=>x.documento);
        if (!rows.length){ st.textContent=''; btn.disabled=false; return toast('No se encontraron conductores. ¿El archivo es el correcto?', true); }
        st.innerHTML=`<span class="spin"></span>Cargando ${rows.length} conductores…`;
        const r = await Api.importarConductores(file.name, rows);
        st.textContent=''; btn.disabled=false;
        if (r.error) return toast('Error: '+r.error, true);
        res.style.display='block';
        res.innerHTML = `✅ <b>Conductores actualizados</b><br>Nuevos: <b>${r.nuevos}</b> · Actualizados: <b>${r.actualizados}</b> · Vínculos nuevos: <b>${r.vinculos_nuevos}</b> · Vehículos nuevos en flota: <b>${r.vehiculos_nuevos||0}</b>`;
        toast('Conductores actualizados ✓'); $('adFile').value=''; UI.loadAdminDatos();
        return;
      }

      // tipo documentos (por defecto)
      const raw = UI._sheetJson(ws, ['Placa','Nombre Documento']);
      const P = UI._pick;
      const rows = raw.map(r=>({
        placa: String(P(r,['Placa','placa'])).trim(),
        documento_persona: String(P(r,['Nro Identificacion','Nro Identificación','Documento','documento_persona'])).trim(),
        nombre_persona: String(P(r,['Nombre','nombre_persona'])).trim(),
        tipo_titular: String(P(r,['Tipo','tipo_titular'])).trim(),
        nombre_documento: String(P(r,['Nombre Documento','nombre_documento'])).trim(),
        inicio_vigencia: UI._fmtDate(P(r,['Inicio Vigencia','inicio_vigencia'])),
        vigente_hasta: UI._fmtDate(P(r,['Vigente Hasta','vigente_hasta'])),
        estado: String(P(r,['Estado','estado'])).trim(),
        fecha_cargue: UI._fmtTs(P(r,['Fecha - Hora Cargue','Fecha Hora Cargue','fecha_cargue'])),
        usuario_cargue: String(P(r,['Usuario','usuario_cargue'])).trim(),
        empresa: String(P(r,['Empresa','empresa'])).trim()
      }));
      st.innerHTML=`<span class="spin"></span>Cargando ${rows.length} filas…`;
      const r = await Api.importarCargue(file.name, rows);
      st.textContent=''; btn.disabled=false;
      if (r.error) return toast('Error: '+r.error, true);
      res.style.display='block';
      res.innerHTML = `✅ <b>Cargue exitoso</b> · ${r.filas} filas procesadas<br>
        Nuevos: <b>${r.conductores_nuevos}</b> conductores, <b>${r.vehiculos_nuevos}</b> vehículos,
        <b>${r.vinculos_nuevos}</b> vínculos · <b>${r.documentos}</b> documentos actualizados`;
      toast('Base de datos actualizada ✓');
      $('adFile').value='';
      UI.loadAdminDatos();
    } catch(e){
      st.textContent=''; btn.disabled=false;
      toast('Error al leer el Excel: '+e.message, true);
    }
  },

  // ── Cartera ──
  async loadCartera(){
    UI._cartera = await Api.listarCartera(false);
    const mora = UI._cartera.filter(c=>(c.periodos_vencidos||0)>0);
    $('caKpiTotal').textContent = UI._cartera.length;
    $('caKpiMora').textContent = mora.length;
    const total = mora.reduce((s,c)=>s+(Number(c.valor_vencido)||0),0);
    $('caKpiValor').textContent = '$'+total.toLocaleString('es-CO');
    UI.renderCartera();
  },
  renderCartera(){
    const q=($('caBuscar').value||'').toUpperCase().trim();
    const solo=$('caFiltro').value==='mora';
    let rows=(UI._cartera||[]);
    if (solo) rows=rows.filter(c=>(c.periodos_vencidos||0)>0);
    if (q) rows=rows.filter(c=>(c.placa||'').includes(q));
    $('tblCartera').querySelector('tbody').innerHTML = rows.length ? rows.slice(0,500).map(c=>`
      <tr><td><span class="placa sm">${c.placa}</span></td><td>${c.nombre_afiliado||'—'}</td>
      <td>${c.empresa||'—'}</td><td style="font-size:12px">${c.ultimo_periodo_pago||'—'}</td>
      <td style="color:${c.periodos_vencidos>0?'var(--red)':'inherit'};font-weight:${c.periodos_vencidos>0?'700':'400'}">${c.periodos_vencidos||0}</td>
      <td style="color:${c.valor_vencido>0?'var(--red)':'inherit'}">$${Number(c.valor_vencido||0).toLocaleString('es-CO')}</td>
      <td>${c.estado||'—'}</td></tr>`).join('')
      : '<tr><td colspan="7" style="color:var(--faint)">Sin registros.</td></tr>';
  },
  async importarCartera(){
    const file=$('caFile').files[0];
    if (!file) return toast('Selecciona el archivo de cartera', true);
    const st=$('caStatus'), btn=$('caBtn');
    st.innerHTML='<span class="spin"></span>Leyendo…'; btn.disabled=true;
    try {
      const { ws } = await UI._leerExcel(file);
      const raw = UI._sheetJson(ws, ['Placa','Periodos Vencidos','Nombre Afiliado']);
      const P=UI._pick;
      const rows = raw.map(r=>({
        placa: String(P(r,['Placa','placa'])).trim(),
        num_interno: String(P(r,['Num. Interno','Num Interno'])).trim(),
        identificacion: String(P(r,['Identificacion','Identificación'])).trim(),
        nombre_afiliado: String(P(r,['Nombre Afiliado'])).trim(),
        celular: String(P(r,['Celular'])).trim(), correo: String(P(r,['Correo'])).trim(),
        empresa: String(P(r,['Empresa'])).trim(), clase_vehiculo: String(P(r,['Clase Vehiculo','Clase Vehículo'])).trim(),
        empresa_convenio: String(P(r,['Empresa Convenio'])).trim(),
        ultimo_periodo_pago: String(P(r,['Ultimo Periodo Pago','Último Periodo Pago'])).trim(),
        periodos_vencidos: String(P(r,['# Periodos Vencidos','Periodos Vencidos'])).trim(),
        valor_vencido: String(P(r,['$ Periodos Vencidos','Valor Vencido'])).replace(/[^0-9.-]/g,'').trim(),
        estado: String(P(r,['Estado'])).trim()
      })).filter(x=>x.placa);
      if (!rows.length){ st.textContent=''; btn.disabled=false; return toast('No se encontraron datos de cartera', true); }
      st.innerHTML=`<span class="spin"></span>Cargando ${rows.length}…`;
      const r = await Api.importarCartera(file.name, rows);
      st.textContent=''; btn.disabled=false;
      if (r.error) return toast('Error: '+r.error, true);
      toast(`Cartera actualizada: ${r.filas} registros · ${r.vehiculos_nuevos||0} vehículos nuevos en flota · ${r.vinculos_nuevos||0} vínculos ✓`); $('caFile').value=''; UI.loadCartera();
    } catch(e){ st.textContent=''; btn.disabled=false; toast('Error: '+e.message, true); }
  },

  // ── Consolidado ──
  async loadConsolidado(){
    UI._consolidado = await Api.listarConsolidado();
    $('coKpiTotal').textContent = UI._consolidado.length;
    const empresas = new Set(UI._consolidado.map(c=>c.empresa).filter(Boolean));
    $('coKpiEmpresas').textContent = empresas.size;
    const modelos = UI._consolidado.map(c=>parseInt(c.modelo)).filter(m=>!isNaN(m));
    $('coKpiModelo').textContent = modelos.length ? Math.round(modelos.reduce((a,b)=>a+b,0)/modelos.length) : '—';
    UI.renderConsolidado();
  },
  renderConsolidado(){
    const q=($('coBuscar').value||'').toUpperCase().trim();
    let rows=(UI._consolidado||[]);
    if (q) rows=rows.filter(c=>(c.placa||'').includes(q)||(c.nombre_propietario||'').toUpperCase().includes(q));
    $('tblConsolidado').querySelector('tbody').innerHTML = rows.length ? rows.slice(0,500).map(c=>`
      <tr><td><span class="placa sm">${c.placa}</span></td><td>${c.num_interno||'—'}</td>
      <td style="font-size:12px">${c.nombre_propietario||'—'}</td><td>${c.marca||'—'}</td>
      <td>${c.clase||'—'}</td><td>${c.modelo||'—'}</td>
      <td>${c.soat_fecha?new Date(c.soat_fecha).toLocaleDateString('es-CO'):'—'}</td>
      <td>${c.tecmecanica_fecha?new Date(c.tecmecanica_fecha).toLocaleDateString('es-CO'):'—'}</td>
      <td style="font-size:12px">${c.empresa||'—'}</td></tr>`).join('')
      : '<tr><td colspan="9" style="color:var(--faint)">Sin registros.</td></tr>';
  },
  async importarConsolidado(){
    const file=$('coFile').files[0];
    if (!file) return toast('Selecciona el archivo consolidado', true);
    const st=$('coStatus'), btn=$('coBtn');
    st.innerHTML='<span class="spin"></span>Leyendo…'; btn.disabled=true;
    try {
      const { ws } = await UI._leerExcel(file);
      const raw = UI._sheetJson(ws, ['Placa','Marca Vehículo','Nombre Propietario']);
      const P=UI._pick, D=UI._fmtDate;
      const rows = raw.map(r=>({
        placa: String(P(r,['Placa'])).trim(), num_interno: String(P(r,['No Interno','No. Interno'])).trim(),
        nombre_propietario: String(P(r,['Nombre Propietario'])).trim(), documento: String(P(r,['Documento'])).trim(),
        telefono: String(P(r,['Teléfono','Telefono'])).trim(), celular: String(P(r,['Celular'])).trim(),
        email: String(P(r,['Email'])).trim(), ciudad: String(P(r,['Ciudad Vehiculo','Ciudad Vehículo'])).trim(),
        tar_operacion: String(P(r,['Tar. Operacion #','Tar. Operación #'])).trim(),
        vence_operacion: D(P(r,['Vence T. Operacion','Vence T. Operación'])),
        marca: String(P(r,['Marca Vehículo','Marca Vehiculo'])).trim(), clase: String(P(r,['Clase Vehículo','Clase Vehiculo'])).trim(),
        combustible: String(P(r,['Tipo Combustible'])).trim(), carroceria: String(P(r,['Tipo Carrocería','Tipo Carroceria'])).trim(),
        pasajeros: String(P(r,['Pasajeros'])).trim(), modelo: String(P(r,['Modelo'])).trim(),
        cilindraje: String(P(r,['Cilindraje'])).trim(), chasis: String(P(r,['Chasis'])).trim(), motor: String(P(r,['Motor'])).trim(),
        soat_num: String(P(r,['No. SOAT','No SOAT'])).trim(), soat_entidad: String(P(r,['Entidad Soat','Entidad SOAT'])).trim(),
        soat_fecha: D(P(r,['Fecha SOAT'])), seguros_entidad: String(P(r,['Entidad Seguros'])).trim(),
        seguros_fecha: D(P(r,['Fecha Seguros'])), tecmecanica_fecha: D(P(r,['Fecha TecMecanica','Fecha Tecmecanica'])),
        preventiva_fecha: D(P(r,['Fecha Preventiva'])), tipo_convenio: String(P(r,['Tipo Convenio'])).trim(),
        empresa_convenio: String(P(r,['Empresa Convenio'])).trim(), estado: String(P(r,['Estado'])).trim(),
        estado_vehiculo: String(P(r,['Estado Vehículo','Estado Vehiculo'])).trim(), empresa: String(P(r,['Empresa'])).trim()
      })).filter(x=>x.placa);
      if (!rows.length){ st.textContent=''; btn.disabled=false; return toast('No se encontraron vehículos', true); }
      st.innerHTML=`<span class="spin"></span>Cargando ${rows.length}…`;
      const r = await Api.importarConsolidado(file.name, rows);
      st.textContent=''; btn.disabled=false;
      if (r.error) return toast('Error: '+r.error, true);
      toast(`Consolidado: ${r.filas} filas · ${r.vehiculos_nuevos||0} vehículos nuevos en flota · ${r.conductores_nuevos||0} propietarios registrados · ${r.vinculos_nuevos||0} vínculos ✓`); $('coFile').value=''; UI.loadConsolidado();
    } catch(e){ st.textContent=''; btn.disabled=false; toast('Error: '+e.message, true); }
  },
  async sincronizarFlota(){
    const btn=$('coBtnSync'), st=$('coStatus');
    btn.disabled=true; st.innerHTML='<span class="spin"></span>Creando vehículos en la flota…';
    const r = await Api.sincronizarFlota();
    btn.disabled=false; st.textContent='';
    if (r.error) return toast('Error: '+r.error, true);
    toast(`Flota sincronizada: ${r.vehiculos_nuevos} vehículos nuevos · ${r.conductores_nuevos} conductores/propietarios · ${r.vinculos_nuevos} vínculos. Total flota: ${r.total_vehiculos} ✓`);
  },
  async exportarConsolidado(){
    const rows = UI._consolidado||[];
    if (!rows.length) return toast('No hay datos para exportar', true);
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Consolidado');
    XLSX.writeFile(wb, `Consolidado_${hoyISO().replace(/-/g,'_')}.xlsx`);
    toast('Excel descargado ✓');
  },

  async exportarExcel(){
    const st=$('adExportStatus');
    st.innerHTML='<span class="spin"></span>Preparando…';
    try {
      const docs = await Api.todosLosDocumentos();
      if (!docs.length){ st.textContent=''; return toast('No hay documentos para exportar', true); }
      const rows = docs.map(d=>({
        'Empresa': d.empresa||'', 'Placa': d.placa||'', 'Tipo': d.tipo_titular||'',
        'Nombre': d.nombre_persona||'', 'Nro Identificacion': d.documento_persona||'',
        'Nombre Documento': d.nombre_documento||'',
        'Inicio Vigencia': d.inicio_vigencia||'', 'Vigente Hasta': d.vigente_hasta||'',
        'Estado': d.estado||'',
        'Fecha - Hora Cargue': d.fecha_cargue?new Date(d.fecha_cargue).toLocaleString('es-CO'):'',
        'Usuario': d.usuario_cargue||''
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Documentos');
      const hoy = new Date().toISOString().slice(0,10).replace(/-/g,'_');
      XLSX.writeFile(wb, `DocumentosAfiliados_${hoy}.xlsx`);
      st.textContent=''; toast('Excel descargado ✓');
    } catch(e){ st.textContent=''; toast('Error al exportar: '+e.message, true); }
  },

  // ══════════ JEFE/ADMIN: Equipo ══════════
  async loadEquipo(){
    const tb=$('tblEquipo').querySelector('tbody');
    tb.innerHTML='<tr><td colspan="4" class="loading"><span class="spin"></span>Cargando…</td></tr>';
    const r = await Api.gestionarEmpleados('list');
    if (r.error){ tb.innerHTML=`<tr><td colspan="4" style="color:var(--red)">${r.error}</td></tr>`; return; }
    UI._equipo = r.empleados;
    const soyAdmin = ME.profile.role === 'admin';
    tb.innerHTML = r.empleados.map(e=>{
      const esYo = e.id===ME.session.user.id;
      const esAdmin = e.role === 'admin';
      // El admin solo puede ser tocado por sí mismo
      const puedeEditar = !esAdmin || esYo;
      return `<tr>
        <td>${e.full_name||'—'}${esYo?' <span style="color:var(--amber)">(tú)</span>':''}</td>
        <td>${e.email}</td>
        <td>
          ${puedeEditar ? `
          <select onchange="UI.cambiarRol('${e.id}',this.value)" style="width:auto;padding:5px 9px;font-size:13px">
            <option value="coordinador" ${e.role==='coordinador'?'selected':''}>Coordinador</option>
            <option value="analista" ${e.role==='analista'?'selected':''}>Analista</option>
            <option value="jefe" ${e.role==='jefe'?'selected':''}>Jefe</option>
            <option value="admin" ${e.role==='admin'?'selected':''}>Administrador</option>
          </select>` :
          `<span class="badge b-pendiente" style="font-size:12px">Administrador</span>
           <span class="note" style="margin-left:6px;color:var(--faint)">Solo el admin edita su perfil</span>`}
        </td>
        <td style="white-space:nowrap">
          ${puedeEditar ? `
          <button class="btn btn-ghost sm" onclick="UI.abrirReset('${e.id}','${(e.full_name||e.email).replace(/'/g,'')}')">Clave</button>
          ${esYo?'':`<button class="btn btn-red-o sm" onclick="UI.eliminarEmpleado('${e.id}','${(e.full_name||e.email).replace(/'/g,'')}')">Eliminar</button>`}` :
          '—'}
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="4" style="color:var(--faint)">Sin empleados.</td></tr>';
  },

  abrirEmpleadoModal(){
    $('mEmpTitle').textContent='Nuevo empleado';
    $('meNombre').value=''; $('meEmail').value=''; $('mePass').value=''; $('meRol').value='coordinador';
    $('mEmpleado').classList.add('on');
  },
  async guardarEmpleado(){
    const nombre=$('meNombre').value.trim(), email=$('meEmail').value.trim(),
          pass=$('mePass').value, rol=$('meRol').value;
    if (!nombre||!email||!pass) return toast('Nombre, email y contraseña son obligatorios', true);
    if (pass.length<10) return toast('La contraseña debe tener al menos 10 caracteres', true);
    const btn=$('meGuardar'); btn.disabled=true; btn.innerHTML='<span class="spin"></span>Creando…';
    const r = await Api.gestionarEmpleados('create', { email, password:pass, full_name:nombre, role:rol });
    btn.disabled=false; btn.textContent='Crear';
    if (r.error) return toast(r.error, true);
    UI.cerrarModal('mEmpleado'); toast('Empleado creado ✓'); UI.loadEquipo();
  },
  async cambiarRol(id, rol){
    const r = await Api.gestionarEmpleados('setRole', { target_id:id, role:rol });
    if (r.error){ toast(r.error, true); UI.loadEquipo(); return; }
    toast('Rol actualizado ✓');
    if (id===ME.session.user.id){ toast('Cambiaste tu propio rol, recargando…'); setTimeout(()=>location.reload(),1200); }
  },
  abrirReset(id, nombre){ UI._resetId=id; $('mrInfo').textContent='Empleado: '+nombre; $('mrPass').value=''; $('mReset').classList.add('on'); },
  async confirmarReset(){
    const pass=$('mrPass').value;
    if (pass.length<10) return toast('Mínimo 10 caracteres', true);
    const r = await Api.gestionarEmpleados('resetPassword', { target_id:UI._resetId, password:pass });
    UI.cerrarModal('mReset');
    if (r.error) return toast(r.error, true);
    toast('Contraseña restablecida ✓');
  },
  async eliminarEmpleado(id, nombre){
    if (!confirm(`¿Eliminar a ${nombre}? Esta acción no se puede deshacer.`)) return;
    const r = await Api.gestionarEmpleados('delete', { target_id:id });
    if (r.error) return toast(r.error, true);
    toast('Empleado eliminado'); UI.loadEquipo();
  },

  // ══════════ JEFE: Reportería ══════════
  async loadReportes(){
    const [d1] = rangoDia($('rpDesde').value||hoyISO());
    const [,d2] = rangoDia($('rpHasta').value||hoyISO());
    const rows = (await Api.disponibilidadesRango(d1,d2))
      .filter(r=>['validada','pendiente'].includes(r.estado));
    lastReporte = rows;

    const asig = rows.filter(r=>r.asignacion_id);
    const sin  = rows.filter(r=>!r.asignacion_id);
    $('rpKpiDisp').textContent=rows.length;
    $('rpKpiAsig').textContent=asig.length;
    $('rpKpiSin').textContent=sin.length;
    $('rpKpiCob').textContent=(rows.length?Math.round(asig.length/rows.length*100):0)+'%';

    // Documentos críticos
    const conDocs = rows.filter(r=>(r.docs_criticos_pendientes||0)>0);
    $('rpKpiDocs').textContent = conDocs.length;
    $('tblDocsCriticos').querySelector('tbody').innerHTML = conDocs.length ? conDocs.map(r=>`
      <tr><td><span class="placa sm">${r.placa}</span></td><td>${r.conductor_nombre}</td>
      <td>${fmtFecha(r.inicio)}</td>
      <td>${r.asignacion_id?'<span class="badge b-asignada">Despachada</span>':estadoBadge(r)}</td>
      <td style="color:var(--red);font-size:12.5px">${r.detalle_criticos||'—'}</td></tr>`).join('')
      : '<tr><td colspan="5" style="color:var(--green)">✓ Ningún vehículo del rango tiene documentos críticos pendientes.</td></tr>';

    // — Por franja horaria —
    const fAsig=Array(24).fill(0), fSin=Array(24).fill(0);
    rows.forEach(r=>{
      const a=new Date(r.inicio), b=new Date(r.fin);
      for(let t=new Date(a); t<b; t.setHours(t.getHours()+1)){
        (r.asignacion_id?fAsig:fSin)[t.getHours()]++;
      }
    });
    if (chFranjas) chFranjas.destroy();
    Chart.defaults.color='#8C97A6'; Chart.defaults.borderColor='#28303C';
    chFranjas = new Chart($('chFranjas'), {
      type:'bar',
      data:{ labels:HOURS, datasets:[
        {label:'Asignados', data:fAsig, backgroundColor:'#4EA1FF', stack:'s'},
        {label:'Sin asignar', data:fSin, backgroundColor:'#FF5D5D', stack:'s'}
      ]},
      options:{ responsive:true, plugins:{legend:{position:'bottom'}},
        scales:{ x:{stacked:true,ticks:{maxRotation:0,autoSkip:true}}, y:{stacked:true,beginAtZero:true,ticks:{precision:0}} } }
    });

    // — Por localidad —
    const porLoc={};
    rows.forEach(r=>{
      const l=r.localidad||'Sin zona';
      porLoc[l]=porLoc[l]||{a:0,s:0};
      r.asignacion_id?porLoc[l].a++:porLoc[l].s++;
    });
    const locs=Object.keys(porLoc).sort((x,y)=>(porLoc[y].a+porLoc[y].s)-(porLoc[x].a+porLoc[x].s));
    if (chZonas) chZonas.destroy();
    chZonas = new Chart($('chZonas'), {
      type:'bar',
      data:{ labels:locs, datasets:[
        {label:'Asignados', data:locs.map(l=>porLoc[l].a), backgroundColor:'#4EA1FF', stack:'s'},
        {label:'Sin asignar', data:locs.map(l=>porLoc[l].s), backgroundColor:'#FFB020', stack:'s'}
      ]},
      options:{ indexAxis:'y', responsive:true, plugins:{legend:{position:'bottom'}},
        scales:{ x:{stacked:true,beginAtZero:true,ticks:{precision:0}}, y:{stacked:true} } }
    });

    // — Tabla sin asignar —
    $('tblSinAsignar').querySelector('tbody').innerHTML = sin.length ? sin.map(r=>`
      <tr><td><span class="placa sm">${r.placa}</span></td><td>${r.conductor_nombre}</td>
      <td>${fmtFecha(r.inicio)}</td><td>${fmtHora(r.inicio)} → ${fmtHora(r.fin)}</td>
      <td>${r.localidad||'—'}</td><td>${estadoBadge(r)}</td></tr>`).join('')
      : '<tr><td colspan="6" style="color:var(--green)">✓ Toda la flota disponible está asignada en el rango.</td></tr>';

    // — Sección de cumplimiento (solo admin/jefe) —
    const cumpl = $('rpCumplimiento');
    if (puedeVerReporteria()) {
      cumpl.style.display = 'block';
      UI.loadCumplimiento(rows);
    } else {
      cumpl.style.display = 'none';
    }

    // — Mapa de calor —
    if (!mapHeat){
      mapHeat = L.map('mapaCalor').setView([4.62,-74.11], 11);
      L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png',
        {attribution:'© OpenStreetMap · © CARTO', maxZoom:19}).addTo(mapHeat);
    }
    // Esperar a que el contenedor tenga ancho real antes de renderizar
    setTimeout(()=>{
      mapHeat.invalidateSize();
      UI.renderHeat();
    }, 300);
  },

  async loadCumplimiento(rows){
    // 1) Despachados con documentos críticos
    const conDocs = rows.filter(r=>r.asignacion_id && (r.docs_criticos_pendientes||0)>0);
    $('tblAlertaDocs').querySelector('tbody').innerHTML = conDocs.length ? conDocs.map(r=>`
      <tr>
        <td><span class="placa sm">${r.placa}</span></td>
        <td>${r.conductor_nombre}</td>
        <td style="font-size:12px">${r.servicio||'—'}</td>
        <td>${fmtFecha(r.inicio)}</td>
        <td style="color:var(--red);font-size:12px">${r.detalle_criticos||'—'}</td>
      </tr>`).join('')
      : '<tr><td colspan="5" style="color:var(--green)">✓ Ningún despacho con documentos críticos pendientes.</td></tr>';

    // 2) Despachados con cartera vencida
    const conCartera = rows.filter(r=>r.asignacion_id && (r.cartera_periodos_vencidos||0)>0);
    $('tblAlertaCartera').querySelector('tbody').innerHTML = conCartera.length ? conCartera.map(r=>`
      <tr>
        <td><span class="placa sm">${r.placa}</span></td>
        <td>${r.conductor_nombre}</td>
        <td style="font-size:12px">${r.servicio||'—'}</td>
        <td>${fmtFecha(r.inicio)}</td>
        <td style="color:var(--amber);font-weight:700">${r.cartera_periodos_vencidos}</td>
        <td style="color:var(--amber)">$${Number(r.cartera_valor_vencido||0).toLocaleString('es-CO')}</td>
      </tr>`).join('')
      : '<tr><td colspan="6" style="color:var(--green)">✓ Ningún despacho con cartera vencida.</td></tr>';

    // 3) Conductores sin info general (sin licencia cargada = no están en el Excel de conductores)
    const sinInfo = await Api.conductoresSinInfoGeneral();
    // Filtrar solo los que tienen turnos en el rango actual
    const docConTurno = new Set(rows.map(r=>r.documento).filter(Boolean));
    const sinInfoConTurno = sinInfo.filter(c=>docConTurno.has(c.documento));
    // Agregar placas que operaron
    const placasPorDoc = {};
    rows.forEach(r=>{ if(r.documento){ if(!placasPorDoc[r.documento]) placasPorDoc[r.documento]=new Set(); placasPorDoc[r.documento].add(r.placa); } });
    const turnosPorDoc = {};
    rows.forEach(r=>{ if(r.documento) turnosPorDoc[r.documento]=(turnosPorDoc[r.documento]||0)+1; });

    $('tblAlertaConductores').querySelector('tbody').innerHTML = sinInfoConTurno.length ? sinInfoConTurno.map(c=>`
      <tr>
        <td>${c.nombre}</td>
        <td style="font-size:12px">${c.documento}</td>
        <td>${[...( placasPorDoc[c.documento]||[])].map(p=>`<span class="placa sm" style="margin:2px">${p}</span>`).join('')}</td>
        <td style="text-align:center">${turnosPorDoc[c.documento]||0}</td>
        <td><span class="badge b-pendiente">Sin info general</span></td>
      </tr>`).join('')
      : '<tr><td colspan="5" style="color:var(--green)">✓ Todos los conductores que operaron tienen información general cargada.</td></tr>';
  },

  setHeatMode(mode){
    heatMode=mode;
    $('hmModeDisp').classList.toggle('on', mode==='disp');
    $('hmModeGps').classList.toggle('on', mode==='gps');
    UI.renderHeat();
  },

  async renderHeat(){
    if (!mapHeat || !lastReporte) return;
    if (heatLayer){ heatLayer.remove(); heatLayer=null; }
    zoneMarkers.forEach(m=>m.remove()); zoneMarkers=[];
    let pts=[];

    if (heatMode==='disp'){
      const porLoc={};
      lastReporte.forEach(r=>{ const l=r.localidad; if(LOC_COORDS[l]) porLoc[l]=(porLoc[l]||0)+1; });
      const max=Math.max(1,...Object.values(porLoc));
      Object.entries(porLoc).forEach(([l,n])=>{
        const [lat,lng]=LOC_COORDS[l];
        pts.push([lat,lng, n/max]);
        zoneMarkers.push(L.marker([lat,lng],{icon:L.divIcon({className:'',html:
          `<div style="background:#151B23;border:1px solid #FFB020;color:#E9EDF2;border-radius:8px;padding:2px 7px;font:600 11px Inter,sans-serif;white-space:nowrap">${l}: ${n}</div>`,
          iconSize:null})}).addTo(mapHeat));
      });
    } else {
      const ubs = await Api.ultimasUbicaciones();
      pts = ubs.map(u=>[u.lat,u.lng,0.8]);
      ubs.forEach(u=>{
        zoneMarkers.push(L.circleMarker([u.lat,u.lng],{radius:6,color:'#4EA1FF',fillColor:'#4EA1FF',fillOpacity:.9})
          .bindPopup(`<b>${u.placa}</b><br>${u.nombre}<br><small>${new Date(u.reportada_at).toLocaleString('es-CO')}</small>`)
          .addTo(mapHeat));
      });
      if (!pts.length) toast('Aún no hay ubicaciones GPS reportadas', true);
    }
    if (pts.length){
      heatLayer=L.heatLayer(pts,{radius:38,blur:26,maxZoom:14,
        gradient:{0.2:'#2b5cff',0.5:'#37C97D',0.75:'#FFB020',1:'#FF5D5D'}}).addTo(mapHeat);
    }
  }
};

// Guarda disponibilidades verificando antes la ocupación del vehículo y los cupos por franja.
// items: [{ dia, row }]. Si unos días no se pueden y otros sí, pregunta si guardar los que caben.
// El staff puede crear excepciones a un cupo lleno (la base de datos se lo permite).
// Devuelve true si se guardó al menos uno.
async function guardarConVerificacion(vehId, items, st, repintar){
  invalidarOcupacion();
  const dias = items.map(x=>x.dia);
  const { ocup, cupos } = await cargarBloqueos(vehId, dias);
  const esStaff = ME?.profile?.role && ME.profile.role!=='conductor';
  let aGuardar = items;
  const ch = choques(rangosPlaneados(dias, st), [...(ocup||[]), ...cuposLlenos(cupos)]);
  if (ch.length){
    repintar();
    const linea = p=>`• ${fmtFecha(p.dia)}: ${p.con.map(o=>o.cupo ? quienOcup(o)+' '+fmtRango(o) : 'se cruza con '+fmtRango(o)+' de '+quienOcup(o)).join(' y ')}.${sugerenciaChoque(p)}`;
    const real = new Set(ch.filter(p=>p.con.some(o=>!o.cupo)).map(p=>p.dia));
    const soloCupo = ch.filter(p=>!real.has(p.dia));
    const excluir = new Set(real);
    if (soloCupo.length){
      if (esStaff){
        if (!confirm(`🔒 Cupo lleno:\n\n${soloCupo.map(linea).join('\n')}\n\nLos conductores ya no pueden subir en esa franja. Como staff puedes crear una excepción.\n\n¿Crear de todas formas?`))
          soloCupo.forEach(p=>excluir.add(p.dia));
      } else soloCupo.forEach(p=>excluir.add(p.dia));
    }
    if (excluir.size===items.length){
      toast(real.size ? '⛔ El vehículo ya está ocupado en ese horario. Mira el detalle debajo de las horas.'
                      : '🔒 Cupo lleno en esa franja. Mira debajo de las horas qué horario sigue abierto.', true);
      return false;
    }
    if (excluir.size){
      const det = ch.filter(p=>excluir.has(p.dia)).map(linea).join('\n');
      if (!confirm(`Estos días NO se pueden guardar:\n\n${det}\n\n¿Guardar solo los otros ${items.length-excluir.size} día(s)?`)) return false;
      aGuardar = items.filter(x=>!excluir.has(x.dia));
    }
  }
  const { error } = await Api.crearDisponibilidades(aGuardar.map(x=>x.row));
  // Si algo choca (funciones SQL no instaladas, o alguien guardó justo antes), guardar día por día
  if (error && aGuardar.length>1 && /excl_|CUPO_LLENO/.test(error.message||'')){
    const ok=[], fallo=[];
    for (const x of aGuardar){ const r=await Api.crearDisponibilidades([x.row]); (r.error?fallo:ok).push(x.dia); }
    invalidarOcupacion(); repintar();
    if (!ok.length){ toast(Api.friendly(error), true); return false; }
    toast(`${ok.length} día(s) guardado(s) ✓ · No se pudo: ${fallo.map(fmtFecha).join(', ')} (se cruza con otro turno o el cupo está lleno)`, true);
    return true;
  }
  invalidarOcupacion();
  if (error){ repintar(); toast(Api.friendly(error), true); return false; }
  toast(aGuardar.length+' disponibilidad(es) guardada(s) ✓');
  return true;
}

// ══════════ Componentes reutilizables ══════════
function buildHourRail(elId, state, onChange){
  const el=$(elId);
  el.innerHTML = HOURS.map((h,i)=>`<button type="button" data-i="${i}">${h}</button>`).join('');
  el.querySelectorAll('button').forEach(b=>{
    b.onclick=()=>{
      const i=+b.dataset.i;
      const empieza = state.start===null || (state.start!==null && state.end!==null);
      // Terminar a esa hora sí se puede (ej. 19:00 → 07:00 con "Día" lleno); empezar no
      if (empieza && b.classList.contains('bloq') && ME?.profile?.role==='conductor')
        return toast('🔒 '+(b.title||'Esa hora está bloqueada por cupo lleno'), true);
      if (empieza){ state.start=i; state.end=null; }
      else state.end=i;
      paintRail(el, state); onChange();
    };
  });
  paintRail(el, state);
}
function paintRail(el, state){
  el.querySelectorAll('button').forEach(b=>{
    const i=+b.dataset.i;
    b.classList.remove('sel','mid');
    if (i===state.start || i===state.end) b.classList.add('sel');
    else if (state.start!==null && state.end!==null){
      if (state.end>state.start ? (i>state.start&&i<state.end) : (i>state.start||i<state.end)) b.classList.add('mid');
    }
  });
}
// ══════════ Ocupación del vehículo (turnos de TODOS sus conductores) ══════════
// Un vehículo puede compartirse entre conductores y operar 24/7: antes de guardar
// mostramos qué horas ya están tomadas (incluido el turno nocturno del día anterior
// que termina en la madrugada) y con qué choca exactamente cada día.
function rangosPlaneados(dias, st){
  if (st.start===null || st.end===null) return [];
  return [...dias].sort().map(f=>{
    const finDia = st.end<=st.start ? diaSiguienteISO(f) : f;   // turno partido
    return { dia:f, inicio:new Date(f+'T'+HOURS[st.start]+':00'), fin:new Date(finDia+'T'+HOURS[st.end]+':00') };
  });
}
function choques(planeados, ocup){
  return planeados.map(p=>({ ...p, con:(ocup||[]).filter(o=>new Date(o.inicio)<p.fin && new Date(o.fin)>p.inicio) }))
    .filter(p=>p.con.length);
}
function quienOcup(o){
  if (o.cupo) return `cupo lleno de la franja ${o.nombre} (${o.ocupados}/${o.max} carros)`;
  return o.es_mio ? 'tu propio turno' : (o.conductor||'otro conductor');
}
function fmtOcup(o){
  if (o.cupo) return `🔒 ${fmtRango(o)} · <b>${escHtml(quienOcup(o))}</b>`;
  return `${fmtRango(o)} · <b>${escHtml(quienOcup(o))}</b> (${ESTADO_LBL[o.estado]||escHtml(o.estado)})`;
}
// Instancias de franja llenas que bloquean a ESTE carro (si ya cuenta en la franja, no lo bloquean)
function cuposLlenos(cupos){
  return (cupos||[]).filter(c=>c.lleno && !c.vehiculo_ya_cuenta).map(c=>({
    id:'cupo:'+c.cupo_id+':'+c.fecha, cupo:true, inicio:c.inicio, fin:c.fin,
    nombre:c.nombre, ocupados:c.ocupados, max:c.cupo, fecha:c.fecha }));
}
function sugerenciaChoque(p){
  const antes = p.con.filter(o=>new Date(o.inicio)<=p.inicio);
  const despues = p.con.filter(o=>new Date(o.inicio)>p.inicio);
  const s=[];
  if (antes.length)   s.push('empezar desde las '+fmtHora(new Date(Math.max(...antes.map(o=>+new Date(o.fin))))));
  if (despues.length) s.push('terminar a las '+fmtHora(new Date(Math.min(...despues.map(o=>+new Date(o.inicio))))));
  return s.length ? ' Puedes '+s.join(' o ')+'.' : '';
}
const _ocupCache = {};
function invalidarOcupacion(){ for (const k in _ocupCache) delete _ocupCache[k]; }
function _rangoConsulta(dias){
  const ds=[...dias].sort();
  const desde=new Date(ds[0]+'T00:00:00'); desde.setDate(desde.getDate()-1);
  const hasta=new Date(ds[ds.length-1]+'T00:00:00'); hasta.setDate(hasta.getDate()+2);
  return [desde, hasta];
}
// Turnos del vehículo desde el día anterior (turnos nocturnos que llegan a la madrugada) hasta 2 días después
async function cargarOcupacion(vehId, dias){
  if (!vehId || !dias.length) return [];
  const [desde, hasta] = _rangoConsulta(dias);
  const key='o|'+vehId+'|'+desde.getTime()+'|'+hasta.getTime();
  if (_ocupCache[key] && Date.now()-_ocupCache[key].t < 60000) return _ocupCache[key].data;
  const data = await Api.ocupacionVehiculo(vehId, desde.toISOString(), hasta.toISOString());
  if (data) _ocupCache[key]={ t:Date.now(), data };
  return data; // null = la función SQL aún no está instalada
}
// Estado de los cupos por franja en esos días (null = función no instalada)
async function cargarCupos(vehId, dias){
  if (!dias.length) return [];
  const [desde, hasta] = _rangoConsulta(dias);
  const key='c|'+(vehId||'')+'|'+desde.getTime()+'|'+hasta.getTime();
  if (_ocupCache[key] && Date.now()-_ocupCache[key].t < 60000) return _ocupCache[key].data;
  const data = await Api.estadoCupos(desde.toISOString(), hasta.toISOString(), vehId||null);
  if (data) _ocupCache[key]={ t:Date.now(), data };
  return data;
}
async function cargarBloqueos(vehId, dias){
  const [ocup, cupos] = await Promise.all([cargarOcupacion(vehId, dias), cargarCupos(vehId, dias)]);
  return { ocup, cupos };
}
// cfg: { vehId, dias:[iso], st, railId, panelId }
async function pintarOcupacion(cfg){
  const panel=$(cfg.panelId), rail=$(cfg.railId); if (!panel) return;
  const tok = panel._tok = (panel._tok||0)+1;
  const { ocup, cupos } = (cfg.vehId && cfg.dias.length) ? await cargarBloqueos(cfg.vehId, cfg.dias) : {};
  if (tok!==panel._tok) return;                     // llegó una respuesta vieja
  rail.querySelectorAll('button').forEach(b=>{ b.classList.remove('ocup','bloq'); b.removeAttribute('title'); });
  if ((!ocup && !cupos) || !cfg.vehId || !cfg.dias.length){ panel.style.display='none'; return; }
  panel.style.display='block';
  const esStaff = ME?.profile?.role && ME.profile.role!=='conductor';
  // Solo lo que toca los días marcados (del día anterior, solo lo que llega a ellos)
  const ds=[...cfg.dias].sort();
  const ini0=new Date(ds[0]+'T00:00:00'), fin0=new Date(diaSiguienteISO(ds[ds.length-1])+'T00:00:00');
  const toca = o=>new Date(o.inicio)<fin0 && new Date(o.fin)>ini0;
  const visibles = (ocup||[]).filter(toca);
  const llenos = cuposLlenos(cupos).filter(toca);
  const cuposDia = (cupos||[]).filter(toca);
  const ch = choques(rangosPlaneados(cfg.dias, cfg.st), [...(ocup||[]), ...cuposLlenos(cupos)]);

  // Con un solo día marcado: horas tachadas (otro turno del carro) y con candado (cupo lleno)
  if (ds.length===1){
    rail.querySelectorAll('button').forEach(b=>{
      const h0=new Date(ds[0]+'T'+HOURS[+b.dataset.i]+':00'), h1=new Date(h0.getTime()+36e5);
      const en = o=>new Date(o.inicio)<h1 && new Date(o.fin)>h0;
      const o=visibles.find(en), c=llenos.find(en);
      if (o){ b.classList.add('ocup'); b.title='Ocupado: '+fmtRango(o)+' · '+quienOcup(o); }
      else if (c){ b.classList.add('bloq'); b.title='Cupo lleno: franja '+c.nombre+' '+fmtRango(c)+' ('+c.ocupados+'/'+c.max+' carros)'; }
    });
  }

  const partes = [];
  if (ch.length) partes.push(ch.map(p=>{
    const soloCupo = p.con.every(o=>o.cupo);
    const ic = soloCupo ? '🔒' : '⛔';
    const txt = p.con.map(o=>o.cupo ? `la franja <b>${escHtml(o.nombre)}</b> tiene el cupo lleno (${o.ocupados}/${o.max} carros, ${fmtRango(o)})` : 'se cruza con '+fmtOcup(o)).join(' y ');
    const extra = soloCupo && esStaff ? ' <i>Como staff puedes crear una excepción.</i>' : '';
    return `${ic} <b>${fmtFecha(p.dia)}</b>: ${txt}.${sugerenciaChoque(p)}${extra}`;
  }).join('<br>'));
  if (cuposDia.length) partes.push('<b>Cupos por franja</b>' + (llenos.length&&ds.length===1?' (🔒 en la barra)':'') + ':<br>'
    + cuposDia.map(c=>`• ${fmtRango(c)} · ${escHtml(c.nombre)}: <b>${c.ocupados}/${c.cupo}</b> carros`
        + (c.lleno ? (c.vehiculo_ya_cuenta ? ' · lleno, pero este carro ya cuenta: puede subir' : ' · 🔒 <b>lleno</b>') : '')).join('<br>'));
  if (visibles.length) partes.push(`<b>Horas ya ocupadas en este vehículo</b>${ds.length===1?' (tachadas arriba)':''}:<br>`
    + visibles.sort((a,b)=>new Date(a.inicio)-new Date(b.inicio)).map(o=>'• '+fmtOcup(o)).join('<br>'));
  if (!partes.length){
    // Sin datos de ocupación (función no instalada) no podemos afirmar que esté libre
    if (!ocup){ panel.style.display='none'; return; }
    panel.className='ocup-panel ok';
    panel.innerHTML='✓ El vehículo no tiene otros turnos esos días.';
    return;
  }
  panel.className='ocup-panel'+(ch.length?' bad':'');
  panel.innerHTML = partes.join('<hr>');
}
function ndOcupacion(){
  pintarOcupacion({ vehId:$('ndVehiculo')?.value, dias:[...nd.dias], st:nd, railId:'ndHoras', panelId:'ndOcupacion' });
}
function acOcupacion(){
  const f=$('acFecha')?.value;
  pintarOcupacion({ vehId:$('acVehiculo')?.value, dias:f?[f]:[], st:ac, railId:'acHoras', panelId:'acOcupacion' });
}

function ndResumen(){
  const el=$('ndResumen');
  ndOcupacion();
  if (nd.start===null){ el.innerHTML='Selecciona días y franja horaria.'; return; }
  const fin = nd.end!==null?HOURS[nd.end]:'…';
  const noct = nd.end!==null && nd.end<=nd.start;
  const horas = nd.end!==null ? (nd.end>nd.start?nd.end-nd.start:24-nd.start+nd.end) : 0;
  el.innerHTML=`Franja: <b>${HOURS[nd.start]} → ${fin}</b>${noct?' <b>🌙 turno partido: termina al día siguiente</b>':''}
    ${nd.end!==null?` · <b>${horas} h</b>`:''} · Días seleccionados: <b>${nd.dias.size}</b>`;
}
function acResumen(){
  const el=$('acResumen');
  acOcupacion();
  if (ac.start===null){ el.innerHTML='Selecciona la franja.'; return; }
  const fin=ac.end!==null?HOURS[ac.end]:'…';
  el.innerHTML=`Franja: <b>${HOURS[ac.start]} → ${fin}</b>${ac.end!==null&&ac.end<=ac.start?' <b>🌙 turno partido: termina al día siguiente</b>':''}`;
}
function buildDiasRail(){
  const base=$('ndFecha').value||hoyISO();
  nd.dias=new Set([base]);
  const d0=new Date(base+'T00:00:00');
  const el=$('ndDias'); el.innerHTML='';
  for(let k=0;k<7;k++){
    const d=new Date(d0); d.setDate(d.getDate()+k);
    const iso=isoLocal(d);
    const b=document.createElement('button');
    b.type='button'; b.textContent=DIAS[d.getDay()]+' '+d.getDate();
    b.className=nd.dias.has(iso)?'sel':'';
    b.onclick=()=>{ nd.dias.has(iso)?nd.dias.delete(iso):nd.dias.add(iso);
      b.classList.toggle('sel'); ndResumen(); };
    el.appendChild(b);
  }
  ndResumen();
}

// ══════════ Arranque ══════════
(async function init(){
  if (!APP_CONFIG.SUPABASE_URL || APP_CONFIG.SUPABASE_URL.includes('TU_PROYECTO')){
    $('loginErr').textContent='⚠ Configura SUPABASE_URL y SUPABASE_ANON_KEY en config.js';
    $('loginErr').style.display='block';
    return;
  }
  const session = await Api.getSession();
  if (session) await UI.enterApp();
  ['lgDoc','lgPass'].forEach(id=>$(id).addEventListener('keydown', e=>{ if(e.key==='Enter') UI.doLogin(); }));
})();
