ALTER TABLE orden_reparaciones_adicionales
  ADD COLUMN IF NOT EXISTS estado_reparacion text,
  ADD COLUMN IF NOT EXISTS cancelada_en timestamptz,
  ADD COLUMN IF NOT EXISTS cancelada_por bigint,
  ADD COLUMN IF NOT EXISTS motivo_cancelacion text;
