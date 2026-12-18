'use strict';
// No dotenv, CLI secrets, external HTTP backend, adb or APK access.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const {execFileSync} = require('node:child_process');
const path = require('node:path');
const {Pool} = require('pg');
const root = path.resolve(__dirname, '../..');
const report = message => process.stdout.write(message + '\n');
// Dependencies must never print request bodies, tokens, URLs or database errors.
for (const method of ['log','error','warn','info','debug']) console[method] = () => {};
let admin, pool, server, marker, stage = 'preflight';
let checkName = 'inicio', safeCause = 'No se pudo completar la comprobacion.';
function checkpoint(name, cause) { checkName=name; safeCause=cause; }
function diagnostic(error) {
  // Only fixed local text is printable. Never interpolate message, stack, SQL or HTTP bodies.
  const causes = {
    '28P01':'Autenticacion PostgreSQL rechazada: revisa usuario y password de esta credencial.',
    '28000':'El servidor rechazo la autorizacion de esta credencial.',
    '3D000':'La base de datos indicada no existe en el destino verificado.',
    '42501':'El rol no tiene permisos para esta comprobacion.',
    '42883':'Falta una funcion requerida del esquema.',
    '42P01':'Falta una tabla requerida del esquema.',
    ENOTFOUND:'No se pudo resolver DNS; revisa la conexion de red y el host introducido.',
    EAI_AGAIN:'La resolucion DNS fallo temporalmente.',
    ECONNREFUSED:'Conexion rechazada por el destino verificado.',
    ECONNRESET:'La conexion fue interrumpida.',
    ETIMEDOUT:'Se agoto el tiempo de conexion.',
    CERT_HAS_EXPIRED:'Certificado TLS vencido; no se desactivo su verificacion.',
    DEPTH_ZERO_SELF_SIGNED_CERT:'Certificado TLS autofirmado rechazado.',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE:'No se pudo verificar la cadena TLS.',
    SELF_SIGNED_CERT_IN_CHAIN:'Cadena TLS no confiable; revisa certificados o proxy local.',
    ERR_TLS_CERT_ALTNAME_INVALID:'El certificado TLS no corresponde al host verificado.'
  };
  const code=error?.code || error?.cause?.code;
  if (Object.hasOwn(causes,code)) return causes[code];
  if (['TimeoutError','AbortError'].includes(error?.name)) return 'Se agoto el tiempo de la comprobacion.';
  if (checkName==='permisos-runtime') {
    if (error?.message==='El login de runtime tiene privilegios inseguros.') return 'Runtime rechazado: privilegios elevados, propiedad de tablas RLS o cambio de rol efectivo.';
    if (error?.message==='Ejecuta las migraciones administrativas antes de iniciar el servidor.') return 'runtime_schema_ready no confirma el esquema requerido. Se detuvo sin ejecutar migraciones.';
  }
  return safeCause;
}
const fixtures = [];
const tables = ['operation_receipts','caja_pagos_electronicos','caja_movimientos','caja_sesiones','cajas','android_sync_receipts','android_refresh_sessions','historial_estados','auditoria_ordenes','ordenes_servicio','clientes','usuarios','orden_identidades','entidad_identidades','negocio_logos','archivos','configuracion_sistema','configuracion','order_folio_counters'];
async function main() {
  // Credentials arrive over a non-echoed stdin pipe, never command arguments or files.
  const input=await new Promise((resolve,reject)=>{
    if(process.stdin.isTTY)process.stdin.setRawMode(true);
    process.stdin.resume();
    let text='';process.stdin.setEncoding('utf8');
    process.stdin.on('data',chunk=>{
      text+=chunk;if(text.length>32768)return reject(Error('Input too large'));
      if(/[\r\n]/.test(text)){process.stdin.pause();try{resolve(JSON.parse(text.trim()));}catch{reject(Error('Invalid input'));}}
    });
  });
  const opsStaging=input.branchId==='br-snowy-boat-bddtngsh';
  const repairStaging = input.branchId==='br-broad-lab-bdjit8dx';
  assert.equal(input.branchId,opsStaging?'br-snowy-boat-bddtngsh':repairStaging?'br-broad-lab-bdjit8dx':'br-dawn-heart-bd3sqd27');
  assert.equal(input.branchName,opsStaging?'allfix-operations-validation-20261209':repairStaging?'allfix-staging-repair-lines':'allfix-staging-offline');
  assert.equal(input.production,false);
  const endpoint=opsStaging?{id:'ep-long-bird-bdc4052q',host:'ep-long-bird-bdc4052q.c-8.us-east-2.aws.neon.tech'}:repairStaging
    ? {id:'ep-shiny-shape-bdkfvptb',host:'ep-shiny-shape-bdkfvptb.c-8.us-east-2.aws.neon.tech'}
    : {id:'ep-blue-lab-bdnti3ov',host:'ep-blue-lab-bdnti3ov.c-8.us-east-2.aws.neon.tech'};
  process.env.DATABASE_URL=input.runtime;
  process.env.MIGRATION_DATABASE_URL=input.owner;
  process.env.JWT_SECRET=crypto.randomBytes(48).toString('hex');
  function checked(raw, label) {
    checkpoint(label+'-formato','La URL PostgreSQL no tiene un formato valido. Pegala completa en la entrada oculta.');
    const url = new URL(raw);
    safeCause='La URL debe usar postgres o postgresql.';
    assert.ok(['postgres:','postgresql:'].includes(url.protocol));
    safeCause='La URL debe contener usuario, password y nombre de base de datos.';
    assert.ok(url.username && url.password && url.pathname.length>1);
    safeCause='Solo se permite el puerto PostgreSQL 5432.';
    assert.ok(!url.port || url.port==='5432');
    safeCause='No se permiten fragmentos en la URL; verifica la codificacion de caracteres del password.';
    assert.ok(!url.hash);
    safeCause='La URL contiene parametros no permitidos; solo se admiten sslmode y channel_binding.';
    for (const key of url.searchParams.keys()) assert.ok(['sslmode','channel_binding'].includes(key));
    checkpoint(label+'-tls','La URL debe incluir sslmode=require o sslmode=verify-full; se mantiene la verificacion de certificados.');
    assert.ok(['require','verify-full'].includes(url.searchParams.get('sslmode')));
    checkpoint(label+'-endpoint','El host no pertenece a neon.tech o no coincide con el endpoint verificado de allfix-staging-offline. Usa la URL de esa rama.');
    assert.ok(url.hostname.endsWith('.neon.tech'));
    assert.equal(url.hostname.split('.')[0].replace(/-pooler$/,''),endpoint.id);
    if (endpoint.host) assert.equal(url.hostname.replace('-pooler.','.'),endpoint.host.replace('-pooler.','.'));
    url.search=''; return url;
  }
  const runtime = checked(process.env.DATABASE_URL,'runtime'), owner = checked(process.env.MIGRATION_DATABASE_URL,'administrativa');
  checkpoint('coincidencia-conexiones','Las conexiones runtime y administrativa deben apuntar al mismo host de staging.');
  assert.equal(runtime.hostname.replace('-pooler.','.'),owner.hostname.replace('-pooler.','.'));
  safeCause='Las conexiones runtime y administrativa indican bases diferentes.';
  assert.equal(runtime.pathname,owner.pathname);
  safeCause='Runtime y administrador deben usar usuarios diferentes.';
  assert.notEqual(runtime.username,owner.username);
  report('Destino verificado: '+input.branchName+' / '+endpoint.id+' / '+runtime.pathname.slice(1));
  delete process.env.ALLFIX_NEON_KEY;
  // Block config/env.js entirely, so an existing .env cannot supply alternate targets or integrations.
  const envModule = require.resolve('../config/env');
  require.cache[envModule] = {id:envModule,filename:envModule,loaded:true,exports:{}};
  for (const key of Object.keys(process.env)) if (/^(PG|DB_|SMTP|MAIL|SENDGRID|TWILIO)/.test(key)) delete process.env[key];
  process.env.DATABASE_URL=runtime.toString(); process.env.DB_SSL='true';
  process.env.ANDROID_OFFLINE_ENABLED='true'; process.env.NODE_ENV='test';
  checkpoint('conexion-administrativa','No se pudo conectar o consultar la identidad administrativa; revisa su credencial, red y permisos.');
  admin=new Pool({connectionString:owner.toString(),ssl:{rejectUnauthorized:true},max:1,connectionTimeoutMillis:10000,statement_timeout:20000});
  admin.on('error',()=>{});
  const identity=(await admin.query('SELECT current_database() db, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user')).rows[0];
  checkpoint('base-administrativa','La base conectada no coincide con la base de staging solicitada.');
  assert.equal(identity.db,decodeURIComponent(owner.pathname.slice(1)));
  checkpoint('permisos-administrativos','La credencial administrativa no tiene SUPERUSER ni BYPASSRLS; usa el administrador autorizado de staging.');
  assert.ok(identity.rolsuper||identity.rolbypassrls);
  if (process.argv.includes('--order-contacts')) {
    assert.ok(repairStaging && !owner.hostname.includes('-pooler.'));
    checkpoint('migracion-contactos', 'No pudo aplicarse la migracion de contactos en Staging.');
    await admin.query(require('node:fs').readFileSync(path.join(__dirname,'../db/migrations/20261206_order_contacts.sql'),'utf8'));
  }
  checkpoint('configuracion-runtime','Credencial runtime administrativa o configuracion PostgreSQL rechazada por el backend. Usa el login restringido de staging.');
  ({pool}=require('../config/db')); pool.on('error',()=>{});
  checkpoint('conexion-runtime','No se pudo conectar con runtime; revisa su credencial, red y permisos.');
  await pool.query('SELECT 1');
  checkpoint('permisos-runtime','No se pudo validar el rol runtime o el esquema requerido por el backend.');
  await require('../config/db').initDB();
  for (const table of ['ordenes_servicio','android_sync_receipts','android_refresh_sessions']) {
    checkpoint('RLS-'+table,'No se pudo consultar la proteccion RLS de esta tabla.');
    const r=(await admin.query('SELECT relrowsecurity,relforcerowsecurity FROM pg_class WHERE oid=to_regclass($1)',['public.'+table])).rows[0];
    safeCause=r?'La tabla no tiene ENABLE RLS y FORCE RLS activos. Se detuvo sin cambiar el esquema.':'La tabla requerida no existe en el destino verificado. Se detuvo sin migraciones.';
    assert.ok(r?.relrowsecurity && r.relforcerowsecurity);
  }
  process.env.PORT='0';
  process.argv.push('--dev-preview');
  delete process.env.MIGRATION_DATABASE_URL;
  checkpoint('inicio-backend-local','El backend no pudo iniciar despues de validar las conexiones y el esquema.');
  server=await require('../server').start();
  checkpoint('enlace-loopback','El servidor no esta limitado a 127.0.0.1; ejecucion rechazada.');
  assert.equal(server.address().address,'127.0.0.1');
  const origin='http://127.0.0.1:'+server.address().port;
  const request=async(route,body,token,method=body===undefined?'GET':'POST',key)=>{
    const r=await fetch(origin+route,{method,headers:{'Content-Type':'application/json',...(key?{'Idempotency-Key':key}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    return {status:r.status,body:await r.json()};
  };
  checkpoint('salud-backend-local','El backend local no confirmo disponibilidad de la base mediante healthz.');
  assert.equal((await request('/healthz')).status,200);
  marker='offline-test-'+crypto.randomBytes(8).toString('hex'); report('Fixtures: '+marker);
  stage='fixtures';
  for (const label of ['A','B']) {
    const f={name:marker+label};
    // Keep identity creation atomic: no untracked tenant on partial failure.
    const c=await admin.connect();
    try {
      await c.query('BEGIN');
      f.id=(await c.query('INSERT INTO negocios(nombre) VALUES($1) RETURNING id',[f.name])).rows[0].id;
      const password=crypto.randomBytes(24).toString('hex');
      f.user=(await c.query("INSERT INTO usuarios(negocio_id,username,password,rol,nombre) VALUES($1,$2,$3,'Administrador',$2) RETURNING id",[f.id,f.name,await require('bcrypt').hash(password,10)])).rows[0].id;
      await c.query('COMMIT'); fixtures.push(f);
      const login=await request('/api/auth/login',{username:f.name,password}); assert.equal(login.status,200); f.token=login.body.token;
    } catch(e) { await c.query('ROLLBACK'); throw e; } finally {c.release();}
  }
  const [a,b]=fixtures;
  const req=(route,body,actor=a)=>request('/api/android'+route,body,actor.token);
  const op=(body,actor=a)=>req('/operations',body,actor);
  stage='CRUD, idempotencia y conflictos';
  assert.equal((await req('/capabilities')).body.refresh,true);
  const create={operationId:crypto.randomUUID(),kind:'create',data:{clientName:marker,deviceType:'Celular',brand:'TEST',model:marker,falla_reportada:'Validacion staging',servicio_solicitado:'Prueba sin cobro',anticipo:0}};
  const copies=await Promise.all(Array.from({length:3},()=>op(create)));
  copies.forEach(r=>assert.equal(r.status,200)); assert.equal(new Set(copies.map(r=>r.body.orderId)).size,1);
  const first=copies[0].body;
  assert.equal((await admin.query('SELECT count(*)::int n FROM ordenes_servicio WHERE negocio_id=$1',[a.id])).rows[0].n,1);
  assert.equal((await admin.query('SELECT count(*)::int n FROM android_sync_receipts WHERE negocio_id=$1 AND operation_id=$2',[a.id,create.operationId])).rows[0].n,1);
  assert.equal((await op({...create,data:{...create.data,model:'different'}})).status,409);
  const edit=await op({operationId:crypto.randomUUID(),kind:'update',orderId:first.orderId,baseVersion:first.version,data:{model:marker+'-edit'}});
  assert.equal(edit.status,200); assert.equal(edit.body.order.model,marker+'-edit');
  assert.equal((await op({operationId:crypto.randomUUID(),kind:'update',orderId:first.orderId,baseVersion:first.version,data:{model:'stale'}})).status,409);
  assert.equal((await op({operationId:crypto.randomUUID(),kind:'update',orderId:first.orderId,baseVersion:edit.body.version,data:{model:'foreign'}},b)).status,409);
  const changed=await op({operationId:crypto.randomUUID(),kind:'status',orderId:first.orderId,baseVersion:edit.body.version,data:{estado:'En reparación'}});
  assert.equal(changed.status,200); assert.equal(changed.body.order.status,'En reparación');
  assert.equal((await req('/orders',undefined,b)).body.orders.length,0);
  report('PASS creacion, edicion, estado, reintentos concurrentes, idempotencia y conflictos');
  stage='compuerta y recibos online-first';
  assert.equal((await req('/capabilities')).body.onlineCreate,true);
  process.env.ANDROID_RETIRE_LEGACY_WRITES='true';
  const online={...create,operationId:crypto.randomUUID(),flow:'online-first',data:{...create.data,clientName:marker+'-online'}};
  assert.equal((await op({...online,flow:undefined})).status,426);
  const receipt=await op(online); assert.equal(receipt.status,200); assert.ok(receipt.body.order.folio);
  assert.deepEqual((await req('/receipts/'+online.operationId)).body,receipt.body);
  assert.equal((await req('/receipts/'+online.operationId,undefined,b)).status,404);
  assert.equal((await op(online)).body.orderId,receipt.body.orderId);
  assert.equal((await op({...online,data:{...online.data,model:'changed'}})).status,409);
  process.env.ANDROID_RETIRE_LEGACY_WRITES='false';
  report('PASS compuerta, recibos online-first, reintento y aislamiento');
  stage='sesiones';
  const session=await req('/session',{}); assert.equal(session.status,200);
  const refresh=await req('/refresh',{refreshToken:session.body.refreshToken}); assert.equal(refresh.status,200);
  assert.notEqual(refresh.body.refreshToken,session.body.refreshToken);
  assert.equal((await req('/orders',undefined,{token:refresh.body.token})).status,200);
  assert.equal((await req('/refresh',{refreshToken:session.body.refreshToken})).status,401);
  assert.equal((await req('/refresh',{refreshToken:refresh.body.refreshToken})).status,401);
  const ended=await req('/session',{}); assert.equal(ended.status,200);
  assert.equal((await req('/logout',{refreshToken:ended.body.refreshToken})).status,200);
  assert.equal((await req('/refresh',{refreshToken:ended.body.refreshToken})).status,401);
  const revoked=await req('/session',{}); assert.equal(revoked.status,200);
  await admin.query('UPDATE usuarios SET session_version=session_version+1 WHERE id=$1 AND negocio_id=$2',[a.user,a.id]);
  assert.equal((await req('/refresh',{refreshToken:revoked.body.refreshToken})).status,401);
  // Restore only this disposable identity for subsequent operations.
  await admin.query('UPDATE usuarios SET session_version=session_version-1 WHERE id=$1 AND negocio_id=$2',[a.user,a.id]);
  report('PASS renovacion, rotacion, reutilizacion, logout y revocacion de sesion');
  stage='RLS';
  const {withTenant}=require('../config/tenantContext');
  for (const [actor,other] of [[a,b],[b,a]]) await withTenant(actor.id,async()=>{
    for (const table of ['ordenes_servicio','android_sync_receipts','android_refresh_sessions']) {
      assert.equal((await pool.query('SELECT 1 FROM '+table+' WHERE negocio_id=$1',[other.id])).rowCount,0);
      try {
        assert.equal((await pool.query('UPDATE '+table+' SET negocio_id=negocio_id WHERE negocio_id=$1',[other.id])).rowCount,0);
      } catch (error) {
        // Receipts are intentionally INSERT/SELECT only for the runtime role.
        assert.equal(error.code,'42501');
      }
    }
    const c=await pool.connect();
    try {await c.query('BEGIN'); await assert.rejects(()=>c.query('INSERT INTO android_sync_receipts(negocio_id,usuario_id,operation_id,request_hash,result) VALUES($1,$2,$3,$4,$5)',[other.id,other.user,crypto.randomUUID(),'0'.repeat(64),'{}']),e=>e.code==='42501');}
    finally {await c.query('ROLLBACK');c.release();}
  });
  report('PASS aislamiento HTTP y RLS bidireccional con rol runtime');
  stage='eliminacion';
  const deletion={operationId:crypto.randomUUID(),kind:'delete',orderId:first.orderId,baseVersion:changed.body.version};
  const removed=await op(deletion); assert.equal(removed.status,200); assert.equal(removed.body.deleted,true);
  assert.equal((await op(deletion)).status,200);
  assert.deepEqual((await req('/orders')).body.orders.map(row=>row.order.id),[receipt.body.orderId]);
  report('PASS eliminacion y replay de eliminacion de fixture sintetico');
  const pending={operationId:crypto.randomUUID(),kind:'create',data:{...create.data,model:'Cancel-before-apply'}};
  const cancelled=await req('/operations/cancel',pending);
  assert.equal(cancelled.status,200);assert.equal(cancelled.body.cancelled,true);
  assert.equal((await op(pending)).body.cancelled,true);
  assert.deepEqual((await req('/orders')).body.orders.map(row=>row.order.id),[receipt.body.orderId]);
  const late=await req('/operations/cancel',deletion);
  assert.equal(late.body.deleted,true);assert.notEqual(late.body.cancelled,true);
  report('PASS cancelacion atomica, replay y confirmacion de eliminacion ya aplicada');
  stage='creacion avanzada y compatibilidad web';
  const cash=await request('/api/caja/abrir',{monto_inicial:0},a.token);
  assert.ok([200,201].includes(cash.status),'Synthetic cash register open');
  const advanced={...online,kind:'create-full',operationId:crypto.randomUUID(),
    data:{...online.data,clientName:marker+'-full',model:marker+'-full',costo_estimado:150,anticipo:40,metodo_pago_anticipo:'Efectivo'}};
  const advancedRetries=await Promise.all([op(advanced),op(advanced),op(advanced)]);
  for(const result of advancedRetries)assert.equal(result.status,200);
  const full=advancedRetries[0].body;
  assert.ok(full.order.folio);
  assert.equal(new Set(advancedRetries.map(r=>r.body.orderId)).size,1);
  assert.deepEqual((await req('/receipts/'+advanced.operationId)).body,full);
  assert.equal((await req('/receipts/'+advanced.operationId,undefined,b)).status,404);
  assert.equal((await op({...advanced,data:{...advanced.data,anticipo:50}})).status,409);
  const publicDetail=await request('/api/ordenes/'+full.orderId,undefined,a.token);
  assert.equal(publicDetail.status,200);
  assert.equal(publicDetail.body.folio,full.order.folio);
  assert.equal(Number(publicDetail.body.anticipo),40);
  const movements=await admin.query("SELECT count(*)::int AS n FROM caja_movimientos WHERE negocio_id=$1 AND referencia_tipo='orden' AND referencia_id=$2",[a.id,full.orderId]);
  assert.equal(movements.rows[0].n,1);
  const quickAdvance={...online,operationId:crypto.randomUUID(),
    data:{...online.data,clientName:marker+'-quick-cash',costo_estimado:150,anticipo:30}};
  const quickCash=await op(quickAdvance);
  assert.equal(quickCash.status,200);
  assert.equal((await op(quickAdvance)).body.orderId,quickCash.body.orderId);
  const quickCashMovements=await admin.query("SELECT count(*)::int AS n FROM caja_movimientos WHERE negocio_id=$1 AND referencia_tipo='orden' AND referencia_id=$2",[a.id,quickCash.body.orderId]);
  assert.equal(quickCashMovements.rows[0].n,1);
  const web=await request('/api/ordenes/rapida',{...create.data,clientName:marker+'-web'},a.token);
  assert.equal(web.status,201);
  assert.ok(web.body.folio);
  const compatible=await op({...create,operationId:crypto.randomUUID(),data:{...create.data,clientName:marker+'-legacy'}});
  assert.equal(compatible.status,200);
  assert.ok(compatible.body.version);
  assert.ok(compatible.body.order.folio);
  if(repairStaging || opsStaging){
    stage='partidas con importes';
    assert.equal((await req('/capabilities')).body.repairLines,true);
    const draft={...online,operationId:crypto.randomUUID(),data:{...online.data,clientName:marker+'-priced',
      servicio_solicitado:'Cambio de pantalla',costo_estimado:800,anticipo:200,partidas_reparacion:[
        {descripcion:'Cambio de bateria',precio:350},{descripcion:'Centro de carga',precio:250}
      ]}};
    // Discard the first reply and recover the previously committed operation.
    assert.equal((await op(draft)).status,200);
    const recovered=await req('/receipts/'+draft.operationId);
    const orderId=recovered.body.orderId;
    assert.equal((await op(draft)).body.orderId,orderId);
    const initial=(await req('/orders/'+orderId)).body;
    if(opsStaging){
      stage='firma, edicion y cancelacion';
      const signed={...draft,operationId:crypto.randomUUID(),data:{...draft.data,anticipo:0,anticipos_servicios:[0,0,0],autorizacion_cliente:{firma_imagen:'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLeEAAAAASUVORK5CYII='}}};
      const created=await op(signed);assert.equal(created.status,200);
      const id=created.body.orderId;
      assert.equal((await op(signed)).body.orderId,id);
      const snap=(await req('/orders/'+id)).body;
      assert.ok(snap.order.firma_imagen);
      const edit={kind:'edit-intake',flow:'online-first',orderId:id,baseVersion:snap.version,operationId:crypto.randomUUID(),data:{color:'Azul'}};
      assert.equal((await op(edit)).status,200);
      assert.equal((await req('/operations/cancel',edit)).body.orderId,id);
      assert.equal((await req('/orders/'+id)).body.order.color,'Azul');
      assert.equal((await req('/receipts/'+edit.operationId,undefined,b)).status,404);
      for(const kind of ['edit-intake','edit-repairs','create-full']){
        const cancel={...edit,operationId:crypto.randomUUID(),kind};
        assert.equal((await req('/operations/cancel',cancel)).body.cancelled,true);
        assert.equal((await op(cancel)).body.cancelled,true);
      }
      stage='proteccion transversal de firma';
      const signedPath='/api/ordenes/'+id;
      const frozen=(await req('/orders/'+id)).body;
      const makeWire=(data,kind='edit-intake')=>({...edit,operationId:crypto.randomUUID(),baseVersion:frozen.version,kind,data});
      const line=frozen.order.reparaciones_adicionales[0];
      const changes={partidas_reparacion:frozen.order.reparaciones_adicionales.map(({id,descripcion,precio})=>({id,descripcion,precio:id===line.id?375:precio}))};
      for(const patch of [{servicio_solicitado:'Otro'},{costo_real:1550},{firma_imagen:null},changes]){
        assert.equal((await request(signedPath,patch,a.token,'PUT')).status,422);
      }
      const repairsPath=signedPath+'/reparaciones-adicionales';
      assert.equal((await request(repairsPath,{descripcion:'Extra',precio:20},a.token,'POST',crypto.randomUUID())).status,422);
      for(const action of ['edit','cancel','cancel-refund']){
        const payload={action,price:80,description:'Cambio',reason:marker,version:frozen.order.repair_version};
        assert.equal((await request(repairsPath+'/'+line.id+'/cambio',payload,a.token,'POST',crypto.randomUUID())).status,422);
      }
      assert.equal((await op(makeWire(changes,'edit-repairs'))).status,422);
      assert.equal((await op(makeWire({...changes,firma_autorizacion:snap.order.firma_imagen}))).status,422);
      const oldEdit=makeWire({servicio_solicitado:'Otro'},'update');
      delete oldEdit.flow;
      assert.equal((await op(oldEdit)).status,422);
      assert.equal((await req('/orders/'+id)).body.version,frozen.version);
      const freshSignature='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const authorized=makeWire({...changes,precio_principal:900.25,firma_autorizacion:freshSignature});
      for(let i=0;i<2;i++)assert.equal((await op(authorized)).status,200);
      const revised=(await req('/orders/'+id)).body.order;
      assert.equal(revised.firma_imagen,freshSignature);
      assert.equal(Number(revised.mano_obra),900.25);
      assert.equal(Number(revised.costo_real ?? revised.costo_estimado),1525.25);
      report('PASS firma protegida en web, Android anterior y actual, cambio autorizado y replay');
      report('PASS firma, edicion, recibos, aislamiento y cancelacion avanzada');
      stage='partidas con importes';
    }
    assert.equal(initial.order.costo_estimado,1400);
    assert.equal(initial.order.anticipo,200);
    assert.deepEqual(initial.order.reparaciones_adicionales.map(row=>Number(row.precio)),[350,250]);
    if (process.argv.includes('--order-contacts')) {
      stage='identidad y contactos';
      assert.equal((await req('/capabilities')).body.customerIdentity,true);
      const phone='5550101000';
      const first=await request('/api/clientes',{nombre:marker+'-first',telefono:phone},a.token);
      const second=await request('/api/clientes',{nombre:marker+'-second',telefono:phone},a.token);
      assert.equal(first.status,201);assert.equal(second.status,201);
      assert.notEqual(first.body.id,second.body.id);
      const noPhone=await request('/api/clientes',{nombre:marker+'-optional'},a.token);
      assert.equal(noPhone.status,201);
      const make=async (fields,token=a.token)=> request('/api/ordenes/rapida',{
        ...create.data,clientName:marker+'-third',clientPhone:phone,...fields
      },token);
      const selected=await make({clientId:second.body.id,clientSelection:'existing',
        noticeName:'Familiar',noticePhone:'5550101001',deviceLinePhone:'5550101002'});
      assert.equal(selected.status,201);
      const registered=await make({clientSelection:'new'});
      assert.equal(registered.status,201);
      const before=(await req('/orders/'+selected.body.id)).body;
      assert.equal(before.order.clientId,second.body.id);
      assert.equal(before.order.clientName,marker+'-second');
      assert.equal(before.order.noticeName,'Familiar');
      assert.equal(before.order.noticePhone,'5550101001');
      assert.equal(before.order.deviceLinePhone,'5550101002');
      assert.ok(![first.body.id,second.body.id].includes((await req('/orders/'+registered.body.id)).body.order.clientId));
      const change=await request('/api/ordenes/'+selected.body.id,{_baseVersion:before.version,noticePhone:'5550101003'},a.token,'PUT');
      assert.equal(change.status,200);
      assert.equal(change.body.noticePhone,'5550101003');
      assert.equal(change.body.clientId,second.body.id);
      assert.equal((await req('/orders/'+registered.body.id)).body.order.noticePhone,null);
      assert.equal((await make({clientId:second.body.id},b.token)).status,400);
      report('PASS shared and optional phones, selected IDs, authorized contacts, line isolation and tenant boundaries');
    }
    const path='/api/ordenes/'+orderId;
    const identity=initial.order.clientId;
    const legacy=await request(path,{clientName:marker+' rename',costo_estimado:1400,mano_obra:800,costo_refaccion:0,
      refacciones:[],costo_real:null,anticipo:200},a.token,'PUT');
    assert.equal(legacy.status,200);
    assert.equal(legacy.body.costo_estimado,1400);
    assert.equal(legacy.body.anticipo,200);
    assert.equal(legacy.body.clientId,identity);
    assert.equal(legacy.body.folio,initial.order.folio);
    assert.deepEqual(legacy.body.reparaciones_adicionales,initial.order.reparaciones_adicionales);
    assert.equal((await request(path,{model:'Stale edit',_baseVersion:initial.version},a.token,'PUT')).status,409);
    assert.equal((await request(path,{model:'Tenant B'},b.token,'PUT')).status,404);
    const snapshot=(await req('/orders/'+orderId)).body;
    const equipment=await request(path,{model:'Corrected model',_baseVersion:snapshot.version},a.token,'PUT');
    assert.equal(equipment.status,200);
    assert.equal(equipment.body.model,'Corrected model');
    assert.equal(equipment.body.costo_estimado,1400);
    assert.deepEqual(equipment.body.reparaciones_adicionales,initial.order.reparaciones_adicionales);
    const customerPath='/api/clientes/'+identity;
    assert.equal((await request(customerPath,{telefono:'9835550101'},a.token,'PUT')).status,200);
    assert.equal((await request(customerPath,{telefono:'9835550102',_expected:{telefono:null}},a.token,'PUT')).status,409);
    const explicitPrice=await request(path,{costo_real:1400},a.token,'PUT');
    assert.equal(explicitPrice.status,200);
    assert.equal(explicitPrice.body.costo_real,1400);
    assert.equal(explicitPrice.body.anticipo,200);
    assert.deepEqual(explicitPrice.body.reparaciones_adicionales,initial.order.reparaciones_adicionales);
    const beforeRepair=(await req('/orders/'+orderId)).body;
    assert.equal(beforeRepair.order.clientPhone,'9835550101');
    assert.equal(beforeRepair.order.clientId,identity);
    assert.equal(beforeRepair.order.costo_estimado,1400);
    assert.equal(beforeRepair.order.anticipo,200);
    assert.equal(beforeRepair.order.folio,initial.order.folio);
    assert.deepEqual(beforeRepair.order.reparaciones_adicionales,initial.order.reparaciones_adicionales);
    report('PASS legacy full save, partial order/client saves, stable repair IDs and concurrent conflict');
    const registered=beforeRepair.order.reparaciones_adicionales.map(({id,descripcion,precio})=>({id,descripcion,precio}));
    const add={operationId:crypto.randomUUID(),kind:'edit-repairs',flow:'online-first',orderId,baseVersion:beforeRepair.version,
      data:{partidas_reparacion:[...registered,{descripcion:'Altavoz',precio:100}]}};
    assert.equal((await op(add)).status,200);
    const afterAdd=(await req('/orders/'+orderId)).body;
    assert.equal(afterAdd.order.costo_estimado,1500);
    assert.equal(afterAdd.order.costo_estimado-afterAdd.order.anticipo,1300);
    const altavoz=afterAdd.order.reparaciones_adicionales.find(row=>row.descripcion==='Altavoz');
    const edit={operationId:crypto.randomUUID(),kind:'edit-repairs',flow:'online-first',orderId,baseVersion:afterAdd.version,
      data:{partidas_reparacion:[{id:initial.order.reparaciones_adicionales[0].id,descripcion:'Cambio de bateria',precio:450},{id:altavoz.id,descripcion:'Altavoz',precio:100}]}};
    stage='cancelacion explicita de partida';
    assert.equal((await op(edit,b)).status,404);
    assert.equal((await op(edit)).status,422);
    const cancelPath=path+'/reparaciones-adicionales/'+registered[1].id+'/cambio';
    const cancelBody={action:'cancel',reason:marker,version:afterAdd.order.repair_version};
    const cancelKey=crypto.randomUUID();
    for(let n=0;n<2;n++)assert.equal((await request(cancelPath,cancelBody,a.token,'POST',cancelKey)).status,200);
    const remaining=(await req('/orders/'+orderId)).body;
    assert.equal(remaining.order.reparaciones_adicionales.length,2);
    edit.baseVersion=remaining.version;
    edit.operationId=crypto.randomUUID();
    stage='edicion y saldo tras cancelacion';
    assert.equal((await op(edit)).status,200);
    assert.equal((await op(edit)).status,200);
    assert.equal((await req('/receipts/'+edit.operationId)).body.orderId,orderId);
    assert.equal((await op({...edit,operationId:crypto.randomUUID()})).status,409);
    const final=(await request('/api/ordenes/'+orderId,undefined,a.token)).body;
    assert.equal(Number(final.costo_real ?? final.costo_estimado),1350);
    assert.equal(Number(final.anticipo),200);
    assert.equal(Number(final.costo_real ?? final.costo_estimado)-Number(final.anticipo),1150);
    const pos=await request('/api/pos/order/'+encodeURIComponent(final.folio),undefined,a.token);
    assert.equal(pos.status,200);
    assert.equal(pos.body.total,1350);
    assert.equal(pos.body.anticipo,200);
    assert.equal(pos.body.saldo_pendiente,1150);

    assert.deepEqual(final.reparaciones_adicionales.map(row=>Number(row.precio)),[450,100]);
    assert.equal(final.reparaciones_adicionales[0].id,initial.order.reparaciones_adicionales[0].id);
    const count=(await admin.query("SELECT count(*)::int n FROM caja_movimientos WHERE negocio_id=$1 AND referencia_tipo='orden' AND referencia_id=$2",[a.id,orderId])).rows[0].n;
    assert.equal(count,1);
    stage='saldo exacto y anticipo inmutable';
    const reprice=async price=>{
      const snapshot=(await req('/orders/'+orderId)).body;
      return op({kind:'edit-intake',flow:'online-first',orderId,operationId:crypto.randomUUID(),baseVersion:snapshot.version,data:{precio_principal:price}});
    };
    assert.equal((await reprice(900.35)).status,200);
    const priced=(await req('/orders/'+orderId)).body.order;
    assert.equal(Number(priced.mano_obra),900.35);
    assert.equal(Number(priced.costo_estimado),1450.35);
    assert.equal(Number(priced.costo_real),1450.35);
    assert.equal(Number(priced.anticipo),200);
    assert.equal(priced.estado_pago,'Pendiente');
    assert.equal((await request('/api/pos/order/'+encodeURIComponent(priced.folio),undefined,a.token)).body.saldo_pendiente,1250.35);
    const simple=await op({...online,operationId:crypto.randomUUID(),data:{...online.data,costo_estimado:800,anticipo:200}});
    const simplePath='/api/ordenes/'+simple.body.orderId;
    assert.equal((await request(simplePath,{mano_obra:220.10},a.token,'PUT')).status,200);
    const labor=(await request(simplePath,undefined,a.token)).body;
    assert.equal(Number(labor.costo_real ?? labor.costo_estimado),220.10);
    assert.equal(Number(labor.mano_obra),220.10);
    assert.equal((await request(simplePath,{costo_estimado:199.99},a.token,'PUT')).status,422);
    assert.equal((await request(simplePath,{costo_estimado:200},a.token,'PUT')).status,200);
    const settled=(await request(simplePath,undefined,a.token)).body;
    assert.equal(Number(settled.mano_obra),200);
    assert.equal(Number(settled.anticipo),200);
    assert.equal(settled.estado_pago,'Pagado');
    assert.ok(settled.pagado_en);
    assert.equal((await request('/api/pos/order/'+encodeURIComponent(settled.folio),undefined,a.token)).body.saldo_pendiente,0);
    assert.equal((await admin.query("SELECT count(*)::int n FROM caja_movimientos WHERE negocio_id=$1 AND referencia_tipo='orden' AND referencia_id=$2",[a.id,simple.body.orderId])).rows[0].n,1);
    report('PASS precio, mano de obra, saldo, pago exacto y movimiento unico');
    stage='alta avanzada y rollback';
    const pricedFull={...draft,kind:'create-full',operationId:crypto.randomUUID(),data:{...draft.data,
      clientName:marker+'-priced-full',mano_obra:800}};
    const advancedResult=await op(pricedFull);
    assert.equal(advancedResult.status,200);
    const advancedDetail=(await req('/orders/'+advancedResult.body.orderId)).body.order;
    assert.equal(Number(advancedDetail.costo_real ?? advancedDetail.costo_estimado),1400);
    assert.equal(Number(advancedDetail.anticipo),200);
    assert.deepEqual(advancedDetail.reparaciones_adicionales.map(row=>Number(row.precio)),[350,250]);
    assert.deepEqual((await op(pricedFull)).body,advancedResult.body);
    assert.equal((await admin.query("SELECT count(*)::int n FROM caja_movimientos WHERE negocio_id=$1 AND referencia_tipo='orden' AND referencia_id=$2",
      [a.id,advancedResult.body.orderId])).rows[0].n,1);
    const rejected={...draft,kind:'create-full',operationId:crypto.randomUUID(),data:{...draft.data,
      clientName:marker+'-rollback',anticipo:2000}};
    assert.equal((await op(rejected)).status,422);
    assert.equal((await admin.query('SELECT count(*)::int n FROM clientes WHERE negocio_id=$1 AND nombre=$2',[a.id,rejected.data.clientName])).rows[0].n,0);
    assert.equal((await req('/receipts/'+rejected.operationId)).status,404);
    const invalid={...draft,operationId:crypto.randomUUID(),data:{...draft.data,partidas_reparacion:[{descripcion:'Invalida',precio:'1.001'}]}};
    assert.equal((await op(invalid)).status,422);
    report('PASS partidas 800 + 350 + 250; anticipo unico de 200; edicion 1350 / saldo 1150; aislamiento, replay y rollback');
  }
  report('PASS editor completo y recepcion rapida con anticipo unico, recibos, web y APK anteriores');

}
async function cleanup() {
  if (!fixtures.length) return;
  const c=await admin.connect();
  try {
    await c.query('BEGIN'); await c.query('SET CONSTRAINTS ALL DEFERRED');
    for (const f of fixtures) {
      const own=(await c.query('SELECT nombre FROM negocios WHERE id=$1 FOR UPDATE',[f.id])).rows[0];
      assert.equal(own?.nombre,f.name); assert.ok(f.name.startsWith(marker));
      for (const table of tables) {
        const exists=(await c.query("SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='negocio_id'",[table])).rowCount;
        if(exists) await c.query('DELETE FROM '+table+' WHERE negocio_id=$1',[f.id]);
      }
      await c.query('DELETE FROM negocios WHERE id=$1 AND nombre=$2',[f.id,f.name]);
    }
    await c.query('COMMIT');
    for (const f of fixtures) assert.equal((await c.query('SELECT 1 FROM negocios WHERE id=$1',[f.id])).rowCount,0);
    report('PASS limpieza de fixtures verificada');
  } catch(e) {await c.query('ROLLBACK');throw e;} finally {c.release();}
}
(async()=>{
  let failed=false;
  try {await main();} catch (error) {
    failed=true;
    report('Linea de prueba '+(error.stack?.match(/staging.cjs:(\d+)/)?.[1] || '-'));
    report(stage==='preflight'?'FAIL comprobacion: '+checkName+' | '+diagnostic(error):'FAIL fase: '+stage+' (detalles sensibles suprimidos)');
  }
  finally {
    if(server) await new Promise(resolve=>server.close(resolve));
    try {await cleanup();} catch {failed=true;report('FAIL limpieza: conserva el marcador '+marker+' para recuperacion manual; no se amplio el alcance.');}
    await Promise.allSettled([pool?.end(),admin?.end()]);
  }
  report(failed?'VALIDACION NO CERTIFICADA':'VALIDACION COMPLETA OK'); process.exitCode=failed?1:0;
})();
