import { authorizeTicketData } from '../printing/authorizedData.mjs';
import { businessContactLines } from '../printing/BusinessIdentity.mjs';

const money = value => Number(value).toLocaleString('es-MX', { style: 'currency', currency: 'MXN' });
// Visual template only. Reuse the allowlist, never the printable DOM or thermal template.
export function buildShareTicket(type, raw, business = {}) {
  const data = authorizeTicketData(type, raw, business);
  const blocks = [];
  const text = (value, style = 'body') => { if (value) blocks.push({ kind: 'text', text: String(value), style }); };
  const field = (label, value) => { if (value != null && value !== '') text(`${label}: ${value}`); };
  const rule = () => blocks.push({ kind: 'rule' });
  const total = (label, value, strong = false) => blocks.push({ kind: 'amount', label, value: value == null ? 'Por definir' : money(value), strong });
  text(data.business.name, 'brand');
  text(data.business.address, 'center');
  for (const contact of businessContactLines(data.business)) text(contact, 'center');
  rule();
  text(({ service: 'COMPROBANTE DE SERVICIO', sale: 'COMPROBANTE DE VENTA', cashClosing: 'CORTE DE CAJA' })[type], 'title');
  field('Folio', data.folio); field('Fecha', data.date); field('Estado', data.status);
  rule();
  if (type === 'service') {
    field('Cliente', data.customerName); field('Equipo', data.deviceType);
    field('Marca / modelo', [data.brand, data.model].filter(Boolean).join(' '));
    if (data.fault) { text('FALLA REPORTADA', 'label'); text(data.fault); }
    if (data.service) { text('SERVICIO SOLICITADO', 'label'); text(data.service); }
    for (const repair of data.additionalRepairs || []) total(repair.description, repair.price);
    field('Entrega estimada', data.estimatedDelivery);
    rule(); total('Costo estimado', data.estimate); total('Anticipo', data.advance); total('SALDO PENDIENTE', data.pending, true);
    field('Estado del pago', data.paymentStatus);
  } else if (type === 'sale') {
    text('PRODUCTOS / SERVICIOS', 'label');
    for (const item of data.items) {
      text(item.name, 'item'); total(`${item.quantity} × ${money(item.unitPrice)}`, item.amount);
    }
    rule(); total('Subtotal', data.subtotal);
    if (data.discount) total('Descuento', data.discount);
    total('TOTAL', data.total, true); field('Pago', data.paymentMethod);
  } else {
    for (const [key, label] of Object.entries({ opening:'Fondo inicial', sales:'Ventas', repairs:'Reparaciones', advances:'Anticipos', income:'Entradas', expenses:'Salidas', expected:'Esperado', counted:'Contado', difference:'Diferencia' })) {
      if (data[key] != null) total(label, data[key], key === 'counted');
    }
  }
  rule();
  text('Gracias por su preferencia', 'thanks');
  text('Conserve este comprobante', 'center');
  if (type === 'service') text(data.business.terms);
  return { type, folio: data.folio || 'comprobante', blocks };
}
