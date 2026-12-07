# Backend opcional de Online-First

El endpoint autenticado GET /api/android/receipts/:id consulta el recibo del UUID bajo el negocio y usuario de la sesión. Devuelve ID, folio y resultado, sin los detalles de recepción. Un 404 indica ausencia de recibo visible y permite conservar el caso para revisión.

Cuando /api/android/capabilities anuncia onlineCreate, Android envía creaciones mediante /api/android/operations con flow=online-first. El mismo recibo y la orden comparten transacción. Las creaciones rápidas con anticipo, catálogo o fotos y las creaciones desde el editor completo requieren esta capacidad. El protocolo 1 existente sigue disponible para recepción rápida ordinaria.

ANDROID_RETIRE_LEGACY_WRITES=true rechaza nuevas aplicaciones del protocolo heredado con HTTP 426. Los recibos previamente confirmados siguen accesibles y el mismo UUID con igual contenido conserva el resultado. Este ajuste se limita a /api/android/operations. Las rutas compartidas con la web requieren un control adicional para distinguir clientes antiguos antes de un retiro general. La variable se deja desactivada por defecto.

La rama reutiliza las tablas existentes. El validador de Staging verifica el destino, crea negocios sintéticos con marcadores aleatorios y comprueba su limpieza. La entrada consiste en un JSON por stdin sin eco. Campos requeridos: branchId, branchName, production=false, runtime y owner. No usa archivos de credenciales ni ejecuta migraciones.


## Partidas de reparación con precio al cliente

`GET /api/android/capabilities` anuncia `repairLines: true`. El campo opcional
`partidas_reparacion` admite objetos `{ descripcion, precio }` al crear por
recepción rápida o por el formulario completo. Representa partidas adicionales
al servicio base y a las refacciones registradas aparte. El precio llega en MXN
con hasta dos decimales y se valida en centavos. Omitir el campo conserva el
contrato anterior. No se requiere migración: se reutiliza
`orden_reparaciones_adicionales` y su RLS.

Para reemplazar las partidas, el cliente Android envía `kind: "edit-repairs"`
con `flow: "online-first"`, `orderId`, UUID y `baseVersion` obtenido de
`GET /api/android/orders/:id`. El payload contiene únicamente la lista
`partidas_reparacion`. Los IDs existentes se conservan; los nuevos no llevan ID.
Una lista vacía retira las partidas existentes. Las diferencias de precio
actualizan el estimado y, cuando está registrado, el costo real, sin tocar
refacciones, anticipos ni caja. La operación respeta las restricciones de una
orden pagada, entregada o cancelada. La ruta web PUT admite el mismo campo en
una solicitud dedicada de partidas; las solicitudes antiguas no cambian.

La respuesta idempotente mantiene el recibo de identidad. La aplicación
consulta nuevamente el detalle oficial para resolver los importes actuales y
preparar comprobantes. El validador de staging cubre el escenario de partidas
en la rama desechable `allfix-staging-repair-lines`.

## Ediciones parciales

`partialOrderEdit: true` habilita el editor Android. El cliente obtiene una
versión en `GET /api/android/orders/:id` y envía solo campos modificados
junto con `_baseVersion` en `PUT /api/ordenes/:id`. La orden y el cliente
asociado se bloquean durante la comprobación. Una versión obsoleta se rechaza
con 409. La edición del cliente por separado puede aportar `_expected` con
los valores previos de los campos editados.

Los formularios completos anteriores mantienen los importes cuando la orden
ya contiene partidas. Los cambios de precio en estas órdenes se hacen
mediante la operación específica de partidas o el editor con versión.
El cambio reutiliza el esquema existente.

## Identidad y contactos de clientes

La clave de asociación es `clientId` dentro del negocio. Los teléfonos y nombres son criterios de búsqueda. Las solicitudes antiguas que omiten el ID crean un cliente. Enviar un ID selecciona un registro activo del mismo negocio y la creación no modifica sus datos. La edición general conserva la asociación histórica.

Aplicar primero `backend/db/migrations/20261206_order_contacts.sql` con el rol de migración. Agrega campos opcionales a las órdenes, sin rellenar datos históricos. La capacidad `customerIdentity` se habilita cuando el esquema admite los campos.

- `clientSelection` distingue `existing` de `new`. Sigue siendo opcional para clientes antiguos.
- `noticeName` y `noticePhone` representan a la persona y el teléfono autorizados para avisos de esa orden.
- `deviceLinePhone` describe la línea instalada en el equipo.
- Las ediciones parciales conservan los campos de contacto omitidos. Enviar una cadena vacía o null borra el campo indicado.
- Los teléfonos históricos no confieren autorización de WhatsApp.
- El envío manual de borradores conserva el UUID y el cuerpo reservado. Consultar el recibo para resolver una respuesta perdida.

Prueba en Neon Staging con datos sintéticos mediante `validate-android-online-first-staging.cjs --order-contacts`. La opción valida el endpoint directo autorizado antes de aplicar la migración aditiva.
