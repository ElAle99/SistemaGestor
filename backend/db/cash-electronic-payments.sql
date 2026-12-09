-- Electronic order payments that occur while no cash drawer is open.
CREATE TABLE IF NOT EXISTS caja_pagos_electronicos (
  id bigserial PRIMARY KEY,
  negocio_id bigint NOT NULL DEFAULT app_tenant_id(),
  usuario_id bigint NOT NULL,
  referencia_id bigint NOT NULL,
  referencia_tipo text NOT NULL DEFAULT 'orden' CHECK (referencia_tipo = 'orden'),
  tipo_movimiento text NOT NULL CHECK (tipo_movimiento IN ('anticipo', 'devolucion')),
  metodo_pago text NOT NULL CHECK (metodo_pago IN ('transferencia', 'tarjeta')),
  monto numeric(10, 2) NOT NULL CHECK (monto > 0),
  descripcion text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS caja_pagos_electronicos_tenant_fecha
  ON caja_pagos_electronicos(negocio_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS caja_pagos_electronicos_one_advance
  ON caja_pagos_electronicos(negocio_id, referencia_id) WHERE tipo_movimiento = 'anticipo';
ALTER TABLE caja_pagos_electronicos ENABLE ROW LEVEL SECURITY;
ALTER TABLE caja_pagos_electronicos FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS caja_pagos_electronicos_tenant ON caja_pagos_electronicos;
CREATE POLICY caja_pagos_electronicos_tenant ON caja_pagos_electronicos
  USING (negocio_id = app_tenant_id()) WITH CHECK (negocio_id = app_tenant_id());
REVOKE ALL ON caja_pagos_electronicos FROM PUBLIC;
GRANT SELECT, INSERT ON caja_pagos_electronicos TO sistema_gestor_tenant;
GRANT USAGE ON SEQUENCE caja_pagos_electronicos_id_seq TO sistema_gestor_tenant;
