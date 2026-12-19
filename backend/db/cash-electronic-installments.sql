-- Apply after cash-electronic-payments.sql.
BEGIN;
ALTER TABLE caja_pagos_electronicos
  DROP CONSTRAINT caja_pagos_electronicos_tipo_movimiento_check,
  ADD CONSTRAINT caja_pagos_electronicos_tipo_movimiento_check
    CHECK (tipo_movimiento IN ('anticipo', 'abono', 'devolucion'));
COMMIT;
