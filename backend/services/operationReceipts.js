const { createHash } = require('node:crypto');
const { pool } = require('../config/db');
const { withAtomicClient } = require('../config/tenantContext');

async function runOnce(user, key, action, payload, perform) {
  if (!key) return perform();
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(key)) {
    throw Object.assign(new Error('Identificador de operación inválido.'), { statusCode: 400 });
  }
  const hash = createHash('sha256').update(JSON.stringify([action, payload])).digest('hex');
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `${user.negocio_id}:${user.id}:${key.toLowerCase()}`
    ]);
    const params = [user.id, key];
    const { rows: [receipt] } = await db.query(
      'SELECT request_hash, result FROM operation_receipts WHERE negocio_id = app_tenant_id() AND usuario_id = $1 AND operation_id = $2',
      params
    );
    if (receipt && receipt.request_hash !== hash) {
      throw Object.assign(new Error('La operación pendiente tiene otros datos. Reintenta el envío original.'), { statusCode: 409 });
    }
    const result = receipt ? receipt.result : await withAtomicClient(db, perform);
    if (!receipt) {
      await db.query(
        'INSERT INTO operation_receipts (usuario_id, operation_id, request_hash, result) VALUES ($1, $2, $3, $4::jsonb)',
        [...params, hash, JSON.stringify(result)]
      );
    }
    await db.query('COMMIT');
    return result;
  } catch (error) {
    await db.query('ROLLBACK').catch(() => {});
    if (error.code === '42P01') {
      throw Object.assign(new Error('El servidor todavía no admite la confirmación de operaciones. El envío no se aplicó.'), { statusCode: 503 });
    }
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { runOnce };
