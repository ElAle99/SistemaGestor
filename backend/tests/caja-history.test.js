const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');
const { PGlite } = require('@electric-sql/pglite');

test('batched Caja history preserves totals and tenant isolation with 10,000 movements', async t => {
  const db = new PGlite();
  const module = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../services/cajaService.js'), 'utf8');
  vm.runInNewContext(source, { module, require: () => ({ pool: db }) });
  const caja = module.exports;
  try {
    await db.exec(`
      CREATE FUNCTION app_tenant_id() RETURNS bigint LANGUAGE SQL AS 'SELECT 1::bigint';
      CREATE TABLE usuarios (id int, negocio_id bigint, nombre text);
      CREATE TABLE cajas (
        id int, negocio_id bigint, usuario_id int, fecha_apertura timestamp, fecha_cierre timestamp,
        monto_inicial numeric(10,2), total_esperado numeric(10,2), monto_contado numeric(10,2),
        diferencia numeric(10,2), estado text
      );
      CREATE TABLE caja_movimientos (
        id int, negocio_id bigint, caja_id int, usuario_id int, monto numeric(10,2),
        tipo_movimiento text, metodo_pago text, created_at timestamp
      );
      CREATE INDEX ON caja_movimientos(negocio_id, caja_id, created_at, id);
      INSERT INTO usuarios VALUES (1, 1, 'Operador'), (2, 2, 'Otra empresa');
      INSERT INTO cajas SELECT id, 1, 1, now() - id * interval '1 day',
        now() - id * interval '1 day' + interval '8 hours', 100, 500, 499, -1, 'cerrada'
        FROM generate_series(1, 50) id;
      INSERT INTO cajas VALUES (99, 2, 2, now(), NULL, 100, 100, NULL, NULL, 'abierta');
      INSERT INTO caja_movimientos
        SELECT id, 1, (id - 1) % 50 + 1, 1, (id % 1000) / 100.0 + 1,
          (ARRAY['entrada manual','salida_manual','venta_pos','anticipo','devolucion','liquidacion','abono'])[id % 7 + 1],
          (ARRAY['Efectivo','Tarjeta bancaria','Transferencia'])[id % 3 + 1],
          now() - id * interval '1 second'
        FROM generate_series(1, 10000) id;
      INSERT INTO caja_movimientos VALUES (10001, 2, 1, 2, 99999, 'entrada_manual', 'efectivo', now());
    `);
    const legacyRead = async () => {
      const result = await db.query('SELECT id FROM cajas WHERE negocio_id = app_tenant_id() ORDER BY fecha_cierre DESC, id DESC');
      const detail = [];
      for (const row of result.rows) detail.push(await caja.getCajaConDetalle(row.id));
      return detail;
    };
    const baseline = await legacyRead();
    const optimized = await caja.getHistorial({ includeMovements: true });
    assert.equal(optimized.length, 50);
    assert.equal(optimized.reduce((count, row) => count + row.movimientos.length, 0), 10000);
    for (const [index, row] of optimized.entries()) {
      assert.equal(row.id, baseline[index].id);
      assert.equal(row.total_esperado, baseline[index].total_esperado);
      assert.equal(row.diferencia, baseline[index].diferencia);
      assert.equal(row.resultado, baseline[index].resultado);
      assert.deepEqual(row.resumen, baseline[index].resumen);
    }
    const pages = await Promise.all([1, 2, 3].map(page => caja.getHistorial({ page })));
    assert.deepEqual(pages.map(page => page.hasMore), [true, true, false]);
    assert.deepEqual(pages.flatMap(page => page.rows).map(row => row.id), baseline.map(row => row.id));
    if (process.env.ALLFIX_BENCHMARK_CAJA === '1') {
      const before = [], after = [], page = [];
      for (let i = 0; i < 25; i++) {
        let start = performance.now();
        await legacyRead();
        before.push(performance.now() - start);
        start = performance.now();
        await caja.getHistorial({ includeMovements: true });
        after.push(performance.now() - start);
        start = performance.now();
        await caja.getHistorial({ page: 1 });
        page.push(performance.now() - start);
      }
      const stats = values => {
        values.sort((a, b) => a - b);
        return [0.5, 0.95].map(p => values[Math.ceil(values.length * p) - 1].toFixed(1));
      };
      t.diagnostic(`PGlite histórico servicio + SQL; ms p50/p95: antes ${stats(before).join('/')}, completo ${stats(after).join('/')}, primera página ${stats(page).join('/')}`);
    }
  } finally {
    await db.close();
  }
});
