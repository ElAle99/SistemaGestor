const { pool } = require('../config/db');
const cajaService = require('./cajaService');

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function validateQuickOrder(data) {
  data = { ...data };
  for (const [list, text] of [['fallas', 'falla_reportada'], ['reparaciones', 'servicio_solicitado']]) {
    if (data[list] === undefined) continue;
    if (!Array.isArray(data[list]) || !data[list].length || data[list].length > 20
      || data[list].some(value => typeof value !== 'string' || !value.trim() || value.trim().length > 250)) {
      throw invalid('Selecciona entre 1 y 20 fallas/reparaciones de máximo 250 caracteres.');
    }
    data[list] = [...new Set(data[list].map(value => value.trim().replace(/\s+/g, ' ')))];
    data[text] = data[list].join('\n');
  }
  const fields = {
    clientName: ['Nombre del cliente', 200],
    deviceType: ['Equipo', 50], brand: ['Marca', 100], model: ['Modelo', 100],
    falla_reportada: ['Falla reportada', 10000], servicio_solicitado: ['Reparación a realizar', 10000]
  };
  const order = {};
  for (const field of ['inspeccion_visual', 'accesorios_entregados']) {
    const values = data[field] ?? [];
    if (!Array.isArray(values) || values.length > 20 || values.some(value => typeof value !== 'string' || !value.trim() || value.trim().length > 250)) {
      throw invalid('La recepción admite hasta 20 selecciones por campo, de máximo 250 caracteres.');
    }
    order[field] = [...new Set(values.map(value => value.trim().replace(/\s+/g, ' ')))];
  }
  if (data.nota_recepcion != null && (typeof data.nota_recepcion !== 'string' || data.nota_recepcion.length > 2000)) throw invalid('La nota de recepción admite hasta 2000 caracteres.');
  order.nota_recepcion = data.nota_recepcion?.trim() || '';
  // Reuse readable fields already supported by editing and receipt rendering.
  order.inspeccion_obs = [order.inspeccion_visual.length ? `Inspección visual: ${order.inspeccion_visual.join('; ')}` : '',
    order.nota_recepcion ? `Nota de recepción: ${order.nota_recepcion}` : ''].filter(Boolean).join('\n\n') || null;
  order.acc_otro_text = order.accesorios_entregados.join('; ') || null;
  const lockType = data.lock_type || 'Ninguno';
  if (!['Ninguno', 'PIN', 'Contraseña', 'Patrón'].includes(lockType)) throw invalid('Tipo de acceso inválido.');
  order.lock_type = lockType;
  order.lock_pin = lockType === 'PIN' ? data.lock_pin || null : null;
  order.lock_pass = lockType === 'Contraseña' ? data.lock_pass || null : null;
  order.lock_pattern = lockType === 'Patrón' ? data.lock_pattern || null : null;
  if (order.lock_pin !== null && (typeof order.lock_pin !== 'string' || !/^\d{1,20}$/.test(order.lock_pin))) throw invalid('El PIN admite hasta 20 dígitos.');
  if (order.lock_pass !== null && (typeof order.lock_pass !== 'string' || order.lock_pass.length > 100)) throw invalid('La contraseña admite hasta 100 caracteres.');
  if (order.lock_pattern !== null && (typeof order.lock_pattern !== 'string' || !/^[1-9](?:-[1-9]){0,8}$/.test(order.lock_pattern)
    || new Set(order.lock_pattern.split('-')).size !== order.lock_pattern.split('-').length)) throw invalid('Patrón inválido.');
  // Leaving access blank is always allowed, even after choosing a method.
  if (!order.lock_pin && !order.lock_pass && !order.lock_pattern) order.lock_type = 'Ninguno';
  order.evidencias = data.evidenciasNuevas ?? [];
  if (!Array.isArray(order.evidencias) || order.evidencias.length > 12 || order.evidencias.some(photo =>
    typeof photo !== 'string' || photo.length > 12 * 1024 * 1024 || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(photo))) {
    throw invalid('Adjunta hasta 12 imágenes JPG, PNG o WEBP válidas.');
  }
  if (order.evidencias.reduce((sum, photo) => sum + photo.length, 0) > 20 * 1024 * 1024) throw invalid('Las fotos superan el límite total de 15 MB.');
  order.fallas = data.fallas;
  order.reparaciones = data.reparaciones;
  for (const [key, [label, max]] of Object.entries(fields)) {
    if (typeof data[key] !== 'string' || !data[key].trim()) throw invalid(`${label} es obligatorio.`);
    order[key] = data[key].trim();
    if (order[key].length > max) throw invalid(`${label}: máximo ${max} caracteres.`);
  }
  for (const [key, max] of [['clientPhone', 20], ['clientPhoneAlt1', 20], ['color', 50]]) {
    if (data[key] != null && typeof data[key] !== 'string') throw invalid('Texto inválido.');
    order[key] = data[key]?.trim() || null;
    if (order[key]?.length > max) throw invalid(`Máximo ${max} caracteres.`);
  }
  for (const key of ['clientPhone', 'clientPhoneAlt1']) {
    if (order[key] && !/^\+?[\d\s().-]+$/.test(order[key])) throw invalid('El contacto debe ser un teléfono válido.');
    if (order[key] && !/\d/.test(order[key])) throw invalid('El contacto debe contener un número.');
  }
  for (const key of ['costo_estimado', 'anticipo']) {
    const value = data[key];
    if (value === '' || value == null) { order[key] = key === 'anticipo' ? 0 : null; continue; }
    if (!['string', 'number'].includes(typeof value) || !/^\d+(\.\d{1,2})?$/.test(String(value)) || Number(value) > 99999999.99) {
      throw invalid('Los importes deben ser positivos, con máximo dos decimales.');
    }
    order[key] = Number(value);
  }
  const repairs = ['partidas_reparacion', 'anticipos_servicios', 'autorizacion_cliente'].some(key => Object.hasOwn(data, key))
    ? require('./repairLines') : null;
  const primaryPrice = order.costo_estimado;
  if (Object.hasOwn(data, 'partidas_reparacion')) {
    order.repairLines = repairs.parse(data);
    if (order.repairLines.length) order.costo_estimado = repairs.money(repairs.cents(primaryPrice ?? 0) + repairs.sum(order.repairLines));
  }
  const amounts = [primaryPrice, ...(order.repairLines || []).map(row => row.precio)];
  if (Object.hasOwn(data, 'anticipos_servicios')) {
    const deposits = data.anticipos_servicios;
    if (!Array.isArray(deposits) || deposits.length !== amounts.length) throw invalid('Anticipos por servicio inválidos.');
    const depositsInCents = deposits.map(repairs.cents);
    if (depositsInCents.some((deposit, index) => deposit > repairs.cents(amounts[index] ?? 0)) ||
        depositsInCents.reduce((sum, deposit) => sum + deposit, 0) !== repairs.cents(order.anticipo)) {
      throw invalid('Los anticipos por servicio deben coincidir con el anticipo de la orden.');
    }
    order.anticipos_servicios = depositsInCents.map(repairs.money);
  }
  if (Object.hasOwn(data, 'autorizacion_cliente')) {
    const signature = data.autorizacion_cliente?.firma_imagen;
    if (primaryPrice === null || typeof signature !== 'string' || signature.length > 262144 ||
        !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
      throw invalid('La autorización requiere un precio y una firma PNG válida.');
    }
    const deposits = order.anticipos_servicios || [order.anticipo, ...amounts.slice(1).map(() => 0)];
    if (deposits[0] > primaryPrice) throw invalid('El anticipo del servicio principal excede su precio.');
    order.autorizacion_cliente = {
      consentimiento_version: 1,
      firma_imagen: signature,
      servicios: [order.servicio_solicitado, ...(order.repairLines || []).map(row => row.descripcion)].map(
        (descripcion, index) => ({ descripcion, precio: amounts[index], anticipo: deposits[index] })
      )
    };
  }
  const method = data.metodo_pago_anticipo ?? data.advancePaymentMethod ?? 'Efectivo';
  const normalized = String(method).toLowerCase();
  if (!['efectivo', 'transferencia', 'tarjeta'].includes(normalized)) throw invalid('Método de pago inválido.');
  order.paymentMethod = normalized;
  if (order.anticipo > 0 && order.costo_estimado === null) throw invalid('Define el costo antes de recibir un anticipo.');
  if (order.anticipo > order.costo_estimado) throw invalid('El anticipo no puede ser mayor al costo.');
  order.clientId = data.clientId == null || data.clientId === '' ? null : Number(data.clientId);
  if (order.clientId !== null && (!Number.isSafeInteger(order.clientId) || order.clientId <= 0)) throw invalid('Cliente inválido.');
  return order;
}

async function createQuickOrder(data, usuarioId, negocioId = null) {
  const order = validateQuickOrder(data);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    if (data.guardar_catalogo === true) {
      await require('./catalogService').learnOrder(order, negocioId, db);
    }
    // Serialize folio allocation and duplicate checks across quick receptions.
    await db.query('LOCK TABLE ordenes_servicio IN SHARE ROW EXCLUSIVE MODE');
    if (order.anticipo > 0) await cajaService.ensurePaymentAllowed({ metodo_pago: order.paymentMethod, monto: order.anticipo }, db);

    const customerIdentity = require('./customerIdentity');
    const selectedId = customerIdentity.selectedId(data);
    const cliente = selectedId ? await customerIdentity.requireClient(db, selectedId) : (
      await db.query(`INSERT INTO clientes (nombre, telefono_principal, telefono_alternativo_1)
        VALUES ($1, $2, $3) RETURNING id`, [order.clientName, order.clientPhone, order.clientPhoneAlt1])
    ).rows[0];

    const year = new Date().getFullYear();
    const allocated = await db.query('SELECT allocate_order_folio($1) AS folio', [year]);
    const folio = allocated.rows[0].folio;
    const additionalTotal = order.repairLines?.length ? require('./repairLines').sum(order.repairLines) / 100 : 0;
    const paidCents = Math.round(order.anticipo * 100);
    const totalCents = Math.round(order.costo_estimado * 100);
    const paymentStatus = paidCents > 0 && paidCents === totalCents ? 'Pagado' : 'Pendiente';
    const result = await db.query(`INSERT INTO ordenes_servicio
      (folio, cliente_id, usuario_creador_id, tipo_equipo, marca, modelo, color, falla_reportada,
       servicio_solicitado, costo_estimado, costo_real, mano_obra, anticipo, estado, pendiente_presupuesto, status_reason,
       lock_type, lock_pin, lock_pass, lock_pattern, pin, password, patron, estado_pago, pagado_en)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NULL,$11,$12,'Recibido',$13,$14,$15,$16,$17,$18,$16,$17,$18,$19::varchar,CASE WHEN $19::varchar = 'Pagado' THEN CURRENT_TIMESTAMP END) RETURNING *`,
    [folio, cliente.id, usuarioId, order.deviceType, order.brand, order.model, order.color,
      order.falla_reportada, order.servicio_solicitado, order.costo_estimado, (order.costo_estimado || 0) - additionalTotal,
      order.anticipo, order.costo_estimado === null, order.costo_estimado === null ? 'Pendiente de presupuesto' : null,
      order.lock_type, order.lock_pin, order.lock_pass, order.lock_pattern, paymentStatus]);
    const created = result.rows[0];
    if (['noticeName', 'noticePhone', 'deviceLinePhone'].some(key => Object.hasOwn(data, key))) {
      await require('./customerIdentity').saveContacts(db, created.id, data);
    }
    if (order.repairLines?.length) await require('./repairLines').insert(db, created.id, usuarioId, order.repairLines);
    if (order.autorizacion_cliente) {
      await db.query('UPDATE ordenes_servicio SET firma_imagen = $1 WHERE id = $2',
        [order.autorizacion_cliente.firma_imagen, created.id]);
    }
    if (order.inspeccion_obs || order.acc_otro_text) {
      await db.query('UPDATE ordenes_servicio SET otros_insp = $1, accesorios_otros = $2 WHERE id = $3',
        [order.inspeccion_obs, order.acc_otro_text, created.id]);
    }
    const history = await db.query(`INSERT INTO historial_estados (orden_id, estado, usuario_id, comentario)
      VALUES ($1, 'Recibido', $2, 'Orden registrada en recepción rápida.') RETURNING id`, [created.id, usuarioId]);
    if (order.evidencias.length) {
      await require('./ordenService').addEvidenciasOrden(created.id, order.evidencias, {
        estado: 'Recibido', historialEstadoId: history.rows[0]?.id, usuarioId,
        comentario: 'Evidencia de recepción.', visibleCliente: false
      }, db);
    }
    if (order.anticipo > 0) await cajaService.registerMovimiento({
      usuario_id: usuarioId, tipo_movimiento: 'anticipo', metodo_pago: order.paymentMethod, monto: order.anticipo,
      descripcion: `Anticipo de orden ${folio}`, referencia_tipo: 'orden', referencia_id: created.id
    }, { client: db, lock: true, electronicOrderPayment: true });
    await db.query(`INSERT INTO auditoria_ordenes (orden_id, usuario_id, accion, detalle)
      VALUES ($1, $2, 'crear', $3::jsonb)`, [created.id, usuarioId, JSON.stringify({ folio, origen: 'recepcion_rapida', anticipo: order.anticipo, costo: order.costo_estimado,
        ...(order.anticipos_servicios ? { anticipos_servicios: order.anticipos_servicios } : {}),
        ...(order.autorizacion_cliente ? { autorizacion_cliente: order.autorizacion_cliente } : {})
      })]);
    await db.query('COMMIT');
    return { id: created.id, negocio_id: created.negocio_id, folio, status: 'Recibido', estado_pago: paymentStatus };
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { createQuickOrder, validateQuickOrder };
