const express = require('express');
const { authMiddleware, adminOnly } = require('../middleware/auth');
const ordenService = require('../services/ordenService');
const { rateLimit } = require('../middleware/rateLimit');
const { createQuickOrder } = require('../services/quickOrderService');
const { scopeForUser } = require('../services/catalogService');
const { withSystemContext } = require('../config/tenantContext');

const router = express.Router();

function createOnce(req, action, perform) {
  const key = req.get('Idempotency-Key');
  return key ? require('../services/operationReceipts').runOnce(req.user, key, action, req.body, perform) : perform();
}

router.post('/rapida', authMiddleware, async (req, res) => {
  try {
    if (Object.hasOwn(req.body,'partidas_reparacion') && !['Administrador','Recepcionista'].includes(req.user.rol)) {
      return res.status(403).json({error:'No puedes registrar partidas.'});
    }
    res.status(201).json(await createOnce(req, 'orden.rapida', () => createQuickOrder(req.body, req.user.id, scopeForUser(req.user))));
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'No se pudo crear la orden.' });
  }
});

router.get('/', authMiddleware, async (req, res) => {
  try {
    await ordenService.checkOverdueOrders(req.user.id);
    const ordenes = await ordenService.getAllOrdenes();
    res.json(ordenes);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al obtener órdenes' });
  }
});

router.get('/folio/:folio', authMiddleware, rateLimit({ windowMs: 60 * 1000, max: 30, keyPrefix: 'folio-publico' }), async (req, res) => {
  try {
    // Globally unique public folio; only the existing public allowlist below is returned.
    const orden = await ordenService.getOrdenByFolio(req.params.folio);
    if (!orden) return res.status(404).json({ error: 'Folio no encontrado' });

    res.json({
      folio: orden.folio,
      status: orden.status,
      estado_actual: orden.status,
      deviceType: orden.deviceType,
      equipo: orden.deviceType,
      brand: orden.brand,
      marca: orden.brand,
      model: orden.model,
      modelo: orden.model,
      dateIn: orden.dateIn,
      fecha_ingreso: orden.dateIn,
      estimatedDate: orden.estimatedDate,
      fecha_estimada: orden.estimatedDate,
      tecnicoAsignado: orden.tecnicoAsignado,
      tecnico_asignado: orden.tecnicoAsignado,
      historial: orden.historial || [],
      evidencias: orden.evidencias || [],
      evidenciasPorEstado: orden.evidenciasPorEstado || [],
      publicRemarks: orden.publicRemarks,
      observaciones_publicas: orden.publicRemarks
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al consultar folio' });
  }
});

router.get('/:id', authMiddleware, async (req, res) => {
  try {
    const orden = await ordenService.getOrdenById(parseInt(req.params.id));
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(orden);
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener orden' });
  }
});

router.post('/', authMiddleware, async (req, res) => {
  try {
    if (Object.hasOwn(req.body,'partidas_reparacion') && !['Administrador','Recepcionista'].includes(req.user.rol)) {
      return res.status(403).json({error:'No puedes registrar partidas.'});
    }
    req.body.usuario_creador_id = req.user.id;
    const orden = await createOnce(req, 'orden.crear', () => ordenService.createOrden(req.body));
    res.status(201).json(orden);
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Error al crear orden' });
  }
});

router.put('/:id', authMiddleware, async (req, res) => {
  try {
    req.body.usuario_creador_id = req.user.id;
    const id = Number(req.params.id);
    let orden;
    if (Object.hasOwn(req.body,'partidas_reparacion')) {
      if (!['Administrador','Recepcionista'].includes(req.user.rol)) return res.status(403).json({error:'No puedes editar partidas.'});
      if (!Number.isSafeInteger(id) || id<=0 || Object.keys(req.body).some(key=>!['partidas_reparacion','usuario_creador_id'].includes(key))) {
        return res.status(422).json({error:'Envia las partidas como una edicion independiente.'});
      }
      orden = await ordenService.replaceRepairLines(id,req.body,req.user.id);
    } else {
      orden = await ordenService.updateOrden(parseInt(req.params.id),req.body);
    }
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(orden);
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'Error al actualizar orden' });
  }
});

router.post('/:id/reparaciones-adicionales', authMiddleware, async (req, res) => {
  try {
    if (req.get('Idempotency-Key') && !['Administrador', 'Recepcionista'].includes(req.user.rol)) {
      return res.status(403).json({ error: 'No tienes permiso para añadir reparaciones.' });
    }
    const repair = await createOnce(req, `orden.reparacion.agregar:${req.params.id}`, () => ordenService.addReparacionAdicional(
      parseInt(req.params.id, 10),
      req.body,
      req.user.id
    ));
    res.status(201).json(repair);
  } catch (error) {
    console.error(error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : 'Error al agregar la reparación.'
    });
  }
});

router.get('/pagos/resumen', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!['Administrador','Recepcionista'].includes(req.user.rol)) return res.sendStatus(403);
  try { res.json(await ordenService.paymentSummary()); }
  catch { res.status(500).json({error:'No se pudieron consultar los saldos.'}); }
});

router.get('/:id/abonos', authMiddleware, async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!['Administrador', 'Recepcionista'].includes(req.user.rol)) return res.sendStatus(403);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.sendStatus(400);
  try { res.json(await ordenService.orderPayments(id)); }
  catch { res.status(500).json({ error: 'No se pudo cargar el historial.' }); }
});

router.post('/:id/abonos', authMiddleware, async (req, res) => {
  if (!['Administrador', 'Recepcionista'].includes(req.user.rol)) {
    return res.status(403).json({ error: 'No tienes permiso para registrar abonos.' });
  }
  if (!req.get('Idempotency-Key')) return res.status(400).json({ error: 'Falta el identificador de operación.' });
  try {
    const id = Number(req.params.id);
    const result = await createOnce(req, `orden.abono:${id}`, () =>
      ordenService.addOrderPayment(id, req.body, req.user.id));
    res.status(201).json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'No se pudo confirmar el abono. Reintenta el mismo envío.' });
  }
});

router.post('/:id/reparaciones-adicionales/:lineId/cambio', authMiddleware, async (req, res) => {
  const roles = req.body?.action === 'cancel-refund' ? ['Administrador'] : req.body?.action === 'status'
    ? ['Administrador', 'Recepcionista', 'Técnico']
    : ['Administrador', 'Recepcionista'];
  if (!roles.includes(req.user.rol)) return res.status(403).json({ error: 'No tienes permiso para cambiar esta reparación.' });
  if (!req.get('Idempotency-Key')) return res.status(400).json({ error: 'Falta el identificador de operación.' });
  try {
    const orderId = Number(req.params.id), lineId = Number(req.params.lineId);
    const result = await createOnce(req, `orden.reparacion:${orderId}:${lineId}`, () =>
      ordenService.changeAdditionalRepair(orderId, lineId, req.body, req.user.id));
    res.json(result);
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : 'No se pudo modificar la reparación.' });
  }
});

router.delete('/:id', authMiddleware, adminOnly, async (req, res) => {
  try {
    const deleted = await ordenService.deleteOrden(parseInt(req.params.id), req.user.id);
    if (!deleted) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json({ success: true, message: 'Orden eliminada correctamente' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al eliminar orden' });
  }
});

router.put('/:id/estado', authMiddleware, async (req, res) => {
  try {
    const { estado, comentario, evidencias, fotos, evidenciaComentario, visible_cliente, evidenciaVisibleCliente } = req.body;
    const orden = await ordenService.updateOrdenEstado(
      parseInt(req.params.id),
      estado,
      comentario,
      req.user.id,
      evidencias || fotos || [],
      {
        evidenciaComentario,
        visibleCliente: evidenciaVisibleCliente !== undefined ? evidenciaVisibleCliente : visible_cliente
      }
    );
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(orden);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al actualizar estado' });
  }
});

router.post('/check-overdue', authMiddleware, async (req, res) => {
  try {
    const result = await ordenService.checkOverdueOrders(req.user.id);
    res.json(result);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al revisar ordenes retrasadas' });
  }
});

router.patch('/:id/status', authMiddleware, async (req, res) => {
  try {
    const { estado, comentario } = req.body;
    if (!estado) return res.status(400).json({ error: 'Estado requerido.' });
    const orden = await ordenService.updateOrdenEstado(
      parseInt(req.params.id),
      estado,
      comentario || `Cambio rapido de estado a ${estado}.`,
      req.user.id
    );
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(orden);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al actualizar estado' });
  }
});

router.get('/:id/evidencias', authMiddleware, async (req, res) => {
  try {
    const evidencias = await ordenService.getEvidenciasOrden(parseInt(req.params.id));
    res.json({
      evidencias,
      evidenciasPorEstado: ordenService.groupEvidenciasByEstado
        ? ordenService.groupEvidenciasByEstado(evidencias)
        : []
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al obtener evidencias' });
  }
});

router.post('/:id/evidencias', authMiddleware, async (req, res) => {
  try {
    const { estado, fotos, evidencias, comentario, visible_cliente, evidenciaVisibleCliente } = req.body;
    const inserted = await ordenService.addEvidenciasOrden(parseInt(req.params.id), evidencias || fotos || [], {
      estado: estado || 'Recibido',
      usuarioId: req.user.id,
      comentario: comentario || null,
      visibleCliente: evidenciaVisibleCliente !== undefined ? evidenciaVisibleCliente : visible_cliente
    });
    res.status(201).json(inserted);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al guardar evidencias' });
  }
});

router.delete('/:id/evidencias/:evidenciaId', authMiddleware, async (req, res) => {
  try {
    const deleted = await ordenService.deleteEvidenciaOrden(parseInt(req.params.id), parseInt(req.params.evidenciaId));
    if (!deleted) return res.status(404).json({ error: 'Evidencia no encontrada' });
    res.json({ success: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Error al eliminar evidencia' });
  }
});

router.get('/:id/historial', authMiddleware, async (req, res) => {
  try {
    const orden = await ordenService.getOrdenById(parseInt(req.params.id));
    if (!orden) return res.status(404).json({ error: 'Orden no encontrada' });
    res.json(orden.historial || []);
  } catch (error) {
    res.status(500).json({ error: 'Error al obtener historial' });
  }
});

module.exports = router;
