const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source=fs.readFileSync(require.resolve('../services/ordenService'),'utf8');
const editSource=source.split('async function editIntake')[1].split('async function replaceRepairLines')[0];
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jLeEAAAAASUVORK5CYII=';
const order={
  id:10, estado_pago:'Pendiente',status:'Recibido', servicio_solicitado:'Pantalla',
  costo_estimado:1600,costo_real:null,anticipo:500,firma_imagen:image,
  reparaciones_adicionales:[{id:9,descripcion:'Batería',precio:100}]
};
function fixture(){
  const updates=[],lines=[],audit=[];
  const edit=vm.runInNewContext('(async function editIntake'+editSource+')',{
    renewedTerms:Symbol(),require: () => require('../services/repairLines'),
    updateOrderRecord:async(id,patch)=>updates.push({id,patch}),
    replaceRepairLines:async(id,data)=>lines.push({id,data}),
    pool:{query:async(_sql,args)=>audit.push(JSON.parse(args[3]))}
  });
  return {edit,updates,lines,audit};
}
test('editing details preserves existing payment and authorization',async()=>{
  const f=fixture();
  await f.edit(order,{color:'Azul'},2);
  assert.equal(f.updates[0].patch.color,'Azul');
  assert.equal(Object.hasOwn(f.updates[0].patch,'anticipo'),false);
  assert.equal(Object.hasOwn(f.updates[0].patch,'firma_imagen'),false);
  assert.equal(f.audit.length,0);
  await assert.rejects(f.edit(order,{anticipo:600},2),{statusCode:422});
});
test('signed terms require a new signature before touching repairs',async()=>{
  const f=fixture(),partidas_reparacion=[{id:9,descripcion:'Batería',precio:200}];
  await assert.rejects(f.edit(order,{partidas_reparacion},2),{statusCode:422});
  assert.equal(f.lines.length,0);
  await assert.rejects(f.edit(order,{partidas_reparacion,firma_autorizacion:image},2),{statusCode:422});
  await f.edit(order,{partidas_reparacion,precio_principal:1600,firma_autorizacion:image.replace('CAQ','CAU')},2);
  assert.equal(f.lines.length,1);
  assert.equal(f.updates[0].patch.costo_estimado,1800);
  assert.equal(Object.hasOwn(f.updates[0].patch,'anticipo'),false);
  assert.equal(f.audit[0].firma_anterior,image);
  assert.deepEqual(f.audit[0].autorizacion_cliente.servicios,[{descripcion:'Pantalla',precio:1600},{descripcion:'Batería',precio:200}]);
});
