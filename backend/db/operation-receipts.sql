-- Apply as the schema owner after the tenant role has been provisioned.
CREATE TABLE IF NOT EXISTS operation_receipts (
  negocio_id bigint NOT NULL DEFAULT app_tenant_id(),
  usuario_id bigint NOT NULL,
  operation_id uuid NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  PRIMARY KEY (negocio_id, usuario_id, operation_id)
);

ALTER TABLE operation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE operation_receipts FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS operation_receipts_tenant ON operation_receipts;
CREATE POLICY operation_receipts_tenant ON operation_receipts
  USING (negocio_id = app_tenant_id()) WITH CHECK (negocio_id = app_tenant_id());

REVOKE ALL ON operation_receipts FROM PUBLIC;
GRANT SELECT, INSERT ON operation_receipts TO sistema_gestor_tenant;
