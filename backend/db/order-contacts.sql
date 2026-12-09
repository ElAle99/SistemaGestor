-- Order-specific contacts. Existing phones do not imply authorization.
ALTER TABLE ordenes_servicio
  ADD COLUMN IF NOT EXISTS notice_name varchar(200),
  ADD COLUMN IF NOT EXISTS notice_phone varchar(20),
  ADD COLUMN IF NOT EXISTS device_line_phone varchar(20);

ALTER TABLE configuracion ADD COLUMN IF NOT EXISTS zona_horaria text;
