const contacts = {
  noticeName: ['notice_name', 200],
  noticePhone: ['notice_phone', 20],
  deviceLinePhone: ['device_line_phone', 20]
};

function invalid(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function selectedId(data) {
  const value = data.clientId;
  if (value == null || value === '') {
    if (data.clientSelection === 'existing') throw invalid('Selecciona un cliente existente.');
    return null;
  }
  if (data.clientSelection === 'new' || !['string', 'number'].includes(typeof value)
      || !/^\d+$/.test(String(value)) || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
    throw invalid('Cliente seleccionado inválido.');
  }
  return Number(value);
}

async function requireClient(db, id) {
  const { rows } = await db.query(
    'SELECT id FROM clientes WHERE negocio_id = app_tenant_id() AND id = $1 AND activo = true FOR KEY SHARE', [id]
  );
  if (!rows.length) throw invalid('El cliente seleccionado no está disponible.');
  return rows[0];
}

async function saveContacts(db, orderId, data) {
  const entries = Object.entries(contacts).filter(([key]) => Object.hasOwn(data, key));
  if (!entries.length) return;
  const values = entries.map(([key, [, max]]) => {
    const value = data[key];
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || value.trim().length > max) throw invalid('Contacto inválido.');
    const text = value.trim();
    if (text && key !== 'noticeName' && (!/^\+?[\d\s().-]+$/.test(text) || !/\d/.test(text))) {
      throw invalid('Escribe un número de teléfono válido.');
    }
    return text || null;
  });
  const changes = entries.map(([, [column]], index) => column + ' = $' + (index + 1));
  await db.query('UPDATE ordenes_servicio SET ' + changes.join(', ') +
    ' WHERE negocio_id = app_tenant_id() AND id = $' + (values.length + 1), [...values, orderId]);
}

module.exports = { selectedId, requireClient, saveContacts };
