const express = require('express');
const { authMiddleware } = require('../middleware/auth');
const cajaService = require('../services/cajaService');

const router = express.Router();

function sendCajaError(res, error) {
  res.status(error.statusCode || 500).json({
    error: error.message || 'Error en el modulo de caja.'
  });
}

function registerManualRequest(req, tipo_movimiento, description) {
  const payload = {
    usuario_id: req.user.id,
    tipo_movimiento,
    monto: req.body.monto,
    descripcion: req.body.descripcion || req.body.motivo || description
  };
  const key = req.get('Idempotency-Key');
  const perform = () => cajaService.registerManualMovimiento(payload, { compact: Boolean(key) });
  return key ? require('../services/operationReceipts').runOnce(req.user, key, 'caja.manual', payload, perform) : perform();
}

router.get('/activa', authMiddleware, async (req, res) => {
  try {
    const caja = await cajaService.getCajaActiva();
    res.json({ caja });
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.get('/resumen', authMiddleware, async (req, res) => {
  try {
    const caja = await cajaService.getCajaActiva();
    if (!caja) return res.status(404).json({ error: 'No hay caja abierta.' });
    res.json(caja);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.post('/abrir', authMiddleware, async (req, res) => {
  try {
    const result = await cajaService.openCaja({
      usuario_id: req.user.id,
      monto_inicial: req.body.monto_inicial
    });
    res.status(result.alreadyOpen ? 200 : 201).json(result);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.post('/movimientos', authMiddleware, async (req, res) => {
  try {
    const movimiento = await cajaService.registerMovimiento({
      ...req.body,
      usuario_id: req.user.id
    });
    const caja = await cajaService.getCajaActiva();
    res.status(201).json({ movimiento, caja });
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.post('/entrada', authMiddleware, async (req, res) => {
  try {
    const caja = await registerManualRequest(req, 'entrada_manual', 'Entrada manual de efectivo');
    res.status(201).json(caja);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.post('/salida', authMiddleware, async (req, res) => {
  try {
    const caja = await registerManualRequest(req, 'salida_manual', 'Salida manual de efectivo');
    res.status(201).json(caja);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.post('/cerrar', authMiddleware, async (req, res) => {
  try {
    const caja = await cajaService.closeCaja({
      usuario_id: req.user.id,
      monto_contado: req.body.monto_contado,
      observaciones: req.body.observaciones
    });
    res.json(caja);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.get('/historial', authMiddleware, async (req, res) => {
  try {
    const page = req.query.page === undefined ? null : Number(req.query.page);
    if (page !== null && (!Number.isSafeInteger(page) || page < 1 || page > 10000)) {
      return res.status(400).json({ error: 'Página de historial inválida.' });
    }
    const historial = await cajaService.getHistorial({ includeMovements: req.query.movimientos === '1', page });
    res.json(historial);
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.get('/pagos-electronicos', authMiddleware, async (req, res) => {
  try {
    res.json(await cajaService.getElectronicOrderPayments({ all: req.query.reporte === '1' }));
  } catch (error) {
    sendCajaError(res, error);
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const caja = await cajaService.getCajaConDetalle(parseInt(req.params.id, 10));
    if (!caja) return res.status(404).json({ error: 'Corte no encontrado.' });
    res.json(caja);
  } catch (error) {
    sendCajaError(res, error);
  }
});

module.exports = router;
