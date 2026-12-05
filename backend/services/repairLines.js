const LIMIT = 9999999999;
const invalid = (message, statusCode = 422) => Object.assign(new Error(message), {statusCode});

function cents(value) {
  if (typeof value !== 'number' && typeof value !== 'string') throw invalid('Importe invalido.');
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) throw invalid('El importe debe tener como maximo dos decimales.');
  return Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
}

function money(total) {
  if (!Number.isSafeInteger(total) || total < 0 || total > LIMIT) throw invalid('Total fuera de rango.');
  return total / 100;
}

function parse(data, {existing = false} = {}) {
  if (!Object.hasOwn(data, 'partidas_reparacion')) return null;
  const input = data.partidas_reparacion;
  if (!Array.isArray(input) || input.length > 100) throw invalid('La lista admite hasta 100 reparaciones.');
  const ids = new Set();
  return input.map(row => {
    const descripcion = typeof row?.descripcion === 'string' ? row.descripcion.trim() : '';
    if (!descripcion || descripcion.length > 1200 || descripcion.includes('\0')) throw invalid('Descripcion de reparacion invalida.');
    const price = cents(row.precio);
    if (!price) throw invalid('El precio al cliente debe ser mayor a cero.');
    const id = row.id == null ? null : row.id;
    if (id !== null && (!existing || !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || ids.has(String(id)))) {
      throw invalid('Identificador de reparacion invalido o repetido.');
    }
    if (id !== null) ids.add(String(id));
    return {id, descripcion, precio:money(price)};
  });
}

const sum = rows => rows.reduce((total,row)=>total + cents(row.precio),0);
async function insert(db,orderId,actor,rows) {
  for (const row of rows) {
    await db.query(
      'INSERT INTO orden_reparaciones_adicionales(orden_id, descripcion, precio, usuario_id) VALUES($1,$2,$3,$4)',
      [orderId,row.descripcion,row.precio,actor]
    );
  }
}

module.exports={parse,cents,money,sum,insert,invalid};
