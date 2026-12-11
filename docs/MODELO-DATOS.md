# Modelo de datos V1

El esquema versionado está en `apps/api/prisma/schema.prisma`; la migración inicial es `20261022000100_backend_v1`. La migración adicional `20261022000200_auth_attempt_expiration_index` agrega el índice de vencimiento de AuthAttempt para su purga acotada. Ninguna se aplicó sobre producción.

## Agregados

| Dominio | Modelos |
| --- | --- |
| Identidad | User, Session, AuthAttempt, WorkAssignment |
| Obras y ubicaciones | Work, Location |
| Catálogo | Unit, Category, Supplier, Material, Presentation, MaterialPrice |
| Cómputo/APU | ApuItem, ApuMaterial, Computation, ComputationLine |
| Presupuestos | Budget, BudgetVersion, BudgetMaterial |
| Pedidos y compras | MaterialRequest, RequestLine, Quotation, QuotationLine, PurchaseOrder, PurchaseOrderLine |
| Histórico de compras | HistoricalPurchaseOrder |
| Facturas de compras | PurchaseInvoice, PurchaseInvoiceLink |
| Recepciones | Receipt, ReceiptLine |
| Inventario | StockBalance, Reservation, StockMovement |
| Trazabilidad | AuditLog, IdempotencyRecord |

AuthAttempt identifica clientes de login mediante hash de token opaco; no impone un bloqueo por cuenta. Su índice resetAt permite purgar contadores vencidos por lotes. ApuItem admite cero ApuMaterial para análisis exclusivamente de mano de obra; no se genera demanda material en ese caso.

Los IDs son internos e inmutables; el código visible de APU admite duplicados. La numeración de OC usa una secuencia PostgreSQL y una restricción única: puede tener huecos, nunca implica una secuencia contable sin saltos. Catálogos y obras tienen código externo único para importaciones repetibles. No hay topes artificiales de obras/materiales.

## Órdenes de compra históricas

`HistoricalPurchaseOrder` guarda las OC cerradas de CEO Obras. `sourceId` y el número original son únicos en el histórico. El número debe ser positivo y su coordinación con el numerador operativo se resolverá al corte. Los nombres de proveedor y obra conservan el texto original, incluso si está vacío. Sus vínculos con el catálogo son opcionales y con eliminación restrictiva, igual que el vínculo obligatorio al usuario que incorporó el registro.

`recordedAt` corresponde al registro original. `importedAt` identifica la incorporación al sistema nuevo. `sourceData` conserva los campos históricos admitidos y los renglones como cadenas, incluidas cantidades decimales, guiones y unidades vacías. La fecha indicada en origen se conserva como texto. Los comprobantes y sus PDF quedan fuera de esta entidad.

La entidad tiene consultas de sólo lectura para Gerencia, Compras y Cómputo. El listado proyecta cabeceras y el detalle devuelve los renglones originales. La separación de `PurchaseOrder` y `PurchaseOrderLine` permite consultar el histórico cerrado sin registrar recepciones, afectar existencias o reservas ni alterar los informes operativos. La migración aditiva `20261211000100_historical_purchase_orders` crea la tabla, índices y restricciones. Hasta aplicarla, las rutas históricas responden `503 FEATURE_NOT_ENABLED`.

## Facturas de compras

`PurchaseInvoice` guarda una vez el número original, el proveedor confirmado, el importe y la moneda del comprobante. `PurchaseInvoiceLink` vincula cada factura con una OC operativa o histórica por su ID interno. Las OC históricas sin proveedor vinculado admiten el proveedor confirmado al registrar la factura y conservan sus datos originales. Una factura puede existir sin una OC identificada.

El total y cada asignación usan `Decimal(24,8)` y salen de la API como texto decimal. `null` indica importe o asignación sin informar. La suma asignada puede ser parcial y no excede el total conocido. La carga manual de importes exige moneda. PostgreSQL exige importes no negativos, moneda de tres letras mayúsculas, exactamente un tipo de OC por vínculo y una única asociación por factura y OC. El estado informativo se guarda una vez por comprobante y admite `PAID`, `PENDING` y `null` (desconocido). Las modificaciones registran actor y fecha, con auditoría de la factura y de sus OC operativas.

La migración `20261211000200_purchase_invoices` conserva por separado las referencias previas de PostgreSQL, con IDs determinísticos, vínculo a su OC, proveedor, número, actores, fechas y datos económicos disponibles. `legacyOrderId` identifica la OC de origen y `sourceData` conserva el registro previo y la fecha de incorporación al esquema nuevo. La fecha de emisión fiscal queda vacía si se desconoce. La normalización es común para migración, búsqueda y escritura. Las nuevas identidades usan el proveedor, número normalizado y tipo fiscal cuando se conoce. Ante coincidencias potenciales se debe elegir el comprobante existente.

Una vez aplicadas ambas tablas, las referencias individuales anteriores leen el comprobante canónico cuando hay uno solo. Las escrituras de compatibilidad requieren una referencia única, exclusiva y compatible. Las tablas y columnas anteriores se conservan como respaldo. En el esquema anterior, la API de facturas responde `503 FEATURE_NOT_ENABLED` y sigue disponible el circuito individual previo. La importación de Firebase y la lectura QR tienen su propio seguimiento en el plan de puesta en marcha.

## Cantidades y economía

Cantidades, coeficientes y precios usan `Decimal(24,8)`; el consolidado de materiales presupuestados usa `Decimal(36,16)` para preservar los productos de dos valores de ocho decimales. Los importes y cantidades se transfieren como texto decimal en la API. Presentaciones tienen una cantidad base positiva explícita; no se deducen conversiones de sus nombres. Las cantidades operativas se expresan siempre en la unidad base del material. `unitPrice` es el precio por `baseQuantity` explícita en líneas comerciales. Los precios no se convierten de moneda ni de base de IVA automáticamente.

MaterialPrice mantiene registros históricos por fecha; material, presentación, proveedor y precio son entidades separadas. `TaxBasis` admite UNSPECIFIED, INCLUDED y EXCLUDED. No se inventa IVA ni tasa. La mano de obra del APU es un importe unitario opcional con moneda y base impositiva, no un jornal.

Cada BudgetVersion guarda un snapshot JSON de cantidades, precios, coeficientes y parámetros de cálculo; BudgetMaterial guarda su consolidado por rubro/material/unidad para informes. Los triggers impiden modificar o eliminar los snapshots económicos; una revisión crea una nueva versión. El estado operativo de una versión puede cambiar. Las referencias a catálogos nunca sustituyen los valores históricos del snapshot.

## Integridad

Las relaciones usan claves foráneas y eliminación restrictiva para históricos. Sesiones/asignaciones pueden borrarse al borrar su usuario; los actores de operaciones históricas están protegidos por FK. Se desactiva el usuario en operación normal.

La migración agrega CHECKs PostgreSQL que Prisma no expresa: físico y reservado no negativos, reservado no superior al físico, mínimos no negativos, cantidades positivas, recibido no superior a lo pedido, reserva cumplida no superior al total, estados coherentes con reserva satisfecha, ubicaciones origen/destino válidas por tipo de movimiento y tripleta de referencia de factura completa. Una ubicación WORK exige obra y las ubicaciones generales no la admiten; `workId` único garantiza una ubicación por obra.

Los CHECKs de fila no reemplazan las transacciones del servicio: reservar, transferir y recibir deben bloquear/actualizar los saldos y líneas implicados de manera atómica. La coherencia entre material de una presentación y de una línea, entre obra/pedido/destino y entre remito/OC se valida en el servicio. Recepciones y movimientos tienen claves únicas de idempotencia; el registro de idempotencia conserva hash de solicitud y respuesta para detectar reintentos con distinto contenido.

StockBalance guarda físico y reservado; disponible se deriva como físico menos reservado. Reservar no cambia físico. Transferir una reserva disminuye físico/reservado en origen, aumenta físico en destino y actualiza fulfilledQuantity. Consumir descuenta únicamente en la ubicación de la obra. No hay FIFO, valoración contable, pagos ni facturas contables.

AuditLog conserva actor, acción, entidad, fecha y valores anteriores y posteriores cuando corresponde.

## Migración y verificación

La migración se genera desde el esquema y añade las restricciones/triggers revisables en SQL. `prisma validate` y `prisma generate` validan estructura y cliente sin conectar a una base. `prisma migrate deploy` requiere una base aislada para la verificación de integración; nunca debe apuntarse a producción durante pruebas. El despliegue productivo requiere autorización explícita posterior y respaldo verificado.

Reglas pendientes de CEO: IVA, equivalencias comerciales reales, precisión/redondeo operativos, matriz final de permisos/aprobaciones, formatos de migración y datos iniciales. La estructura no da estas decisiones por validadas.

## Importaciones controladas

Rutas autorizadas para Gerencia:

- `GET /api/v1/imports/{kind}/template`: encabezados CSV descargables.
- `POST /api/v1/imports/{kind}/preview`: validación sin escritura y `confirmationHash`.
- `POST /api/v1/imports/{kind}/commit`: mismo contenido y hash, con `Idempotency-Key` obligatorio.

El cuerpo acepta `{ "rows": [...] }` o `{ "csv": "..." }`; commit añade `confirmationHash`. El CSV usa coma, encabezados de plantilla, comillas dobles escapadas y admite CRLF y texto multilineal. Los decimales son texto con punto decimal y hasta ocho decimales; los números JSON se rechazan para evitar pérdida de precisión. Cada archivo contiene entre una y mil filas y respeta el límite del cuerpo HTTP. Un commit es una única transacción: cualquier error deja cero filas nuevas. Debe importarse cada tipo por separado y en orden de dependencias.

| kind | Columnas obligatorias | Columnas opcionales |
| --- | --- | --- |
| suppliers | externalCode, name | taxId, email, phone, address |
| works | externalCode, name | — |
| materials | externalCode, name, unitCode | categoryCode, minimum |
| prices | externalCode, materialCode, price, currency, taxBasis, effectiveAt | supplierCode, presentationId, baseQuantity |
| purchase-orders | externalCode, supplierCode, destinationCode, materialCode, quantity, unitPrice, currency, taxBasis | workCode, notes |
| initial-stock | externalCode, materialCode, locationCode, quantity, reason | — |

`externalCode` identifica el registro en la fuente y es estable entre reintentos; en órdenes identifica la cabecera y puede repetirse entre materiales distintos. El resto de los códigos referencia catálogos existentes. Unidades y rubros deben crearse primero mediante API. Las obras importadas crean su ubicación con código `OBRA-{externalCode}`. Un archivo de precios puede indicar una presentación ya registrada y su equivalencia exacta; sin presentación, baseQuantity es 1. No se normalizan equivalencias desconocidas. Las filas de precios cero se rechazan.

La importación inicial admite únicamente altas: los duplicados existentes, dentro del archivo o previamente importados se informan como errores. Una clave externa ya usada no se interpreta como autorización para corregir datos. El servidor registra identificadores externos globales por tipo, independientemente del actor; repetir el mismo commit con la misma clave devuelve su resultado original. Reutilizar esa clave con otro contenido genera conflicto. Cambiar el archivo exige nueva previsualización y nueva clave de idempotencia.

Para órdenes abiertas de CEO Obras, el adaptador debe exportar exclusivamente las cantidades **pendientes de recibir en el sistema nuevo**, con precio normalizado explícito por unidad base. Las líneas de una OC deben compartir proveedor, moneda, IVA, destino y obra. Se importan emitidas, con numeración interna nueva y referencia al código original en observaciones; no incrementan existencias ni simulan recepciones históricas. Los saldos físicos reales entran por `initial-stock` a partir del recuento entregado por CEO. Cada fila de ese inventario requiere un identificador estable del recuento y motivo. Sólo se admite una apertura por material y ubicación: se rechazan pares repetidos dentro del archivo y pares con movimientos previos o saldo físico/reservado existente, incluso si cambia el identificador externo. La validación se repite dentro de la transacción serializable; las correcciones posteriores requieren un ajuste con motivo. Los proveedores con distinta clave externa e identificación fiscal repetida también se informan por fila antes de confirmar.

La exportación original completa de CEO Obras se conserva fuera del repositorio, con archivo original, fecha de extracción, responsable, formato y control de integridad SHA-256. No se ejecutó una migración real: los formatos de origen, fecha de corte, cantidades pendientes y stock contado siguen sujetos a entrega y validación de CEO. No hay sincronización automática.
