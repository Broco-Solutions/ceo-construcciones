# ID 11C · Importación histórica de CEO Obras desde Firebase

Ensayo del 11/12/2026 sobre `main` local, base de código `d7eb2360561a2880a54addcf3d2713a4328661b1`. Se usó PostgreSQL 18 en loopback con las 15 migraciones versionadas. La fuente privada es `sistema-ceo-default-rtdb-export.json`, de 2.962.967 bytes, SHA-256 `615623a5300da48fc5c968ead681231915b0eabdfe25524ad2e2b69e2df4daf3`.

## Transformación

| Origen | Destino y reglas |
| --- | --- |
| `ordenes` | `HistoricalPurchaseOrder`. La clave debe coincidir con `id` y el número entero positivo de `num` con `numOCPDF`. Se conservan el número original, los nombres de obra y proveedor y el instante `new Date(ts)`. |
| Texto y renglones de cada OC | El esquema estricto de origen guarda los campos previstos, los opcionales presentes, estados, notas y renglones libres. Conserva cantidades textuales, unidades vacías y órdenes sin renglones. Las 529 fechas explícitas vacías se conservan. |
| `provData`, `proveedores` | Datos de identidad de origen. Se contrasta el código de la OC, el CUIT canónico válido de la ficha y el nombre exacto normalizado, en ese orden. Las identidades contradictorias o ambiguas quedan pendientes. |
| `obrasData`, `obras` | Datos de identidad de origen. Se contrasta código y nombre exacto normalizado. El rótulo «Ceo» se conserva pendiente de clasificación. Las relaciones no verificables quedan nulas y los nombres originales siguen disponibles en la consulta. |
| `factura` y `facturas` | Un array no vacío aporta todas las referencias individuales y el objeto singular queda como evidencia del resumen. En su ausencia se usa la referencia singular. Cada referencia conserva su identidad de OC y posición, número original, CUIT de origen, importes textuales y timestamp. |
| `conciliaciones` | Se comprueba la referencia, el proveedor, el conjunto de OC y la suma decimal. `sel` contiene importes argentinos. `asig` identifica números de OC. En las tres entradas reales, `asig` repite números y sus conjuntos coinciden exactamente con `sel`. |
| `config.nextOCNum` | Es uno de los límites de la próxima numeración propuesta. El ensayo sólo lee la secuencia. |
| Otros nodos | Se excluyen gastos, historial de eventos, solicitudes, usuarios, encargados, contactos y demás datos ajenos a la carga. |

Las facturas usan la normalización PostgreSQL de 12A–12B. Se agrupan por identidad de proveedor de origen y número normalizado. Una distribución recuperable exige referencias compatibles, OC distintas, un total común y suma exacta de las asignaciones. Una partición que cumple esas condiciones se mantiene separada de la referencia residual si el resto del grupo resulta discrepante. Las seis coincidencias con totales contradictorios o sobreasignación conservan sus referencias individuales. Tampoco se reutilizan comprobantes existentes de otra fuente.

`PurchaseInvoice.amount` parte de `total` y `PurchaseInvoiceLink.allocatedAmount` de `importe` o de una distribución verificada en `sel`. Un importe ausente queda nulo y un cero se conserva. Se usa Decimal de Prisma desde los tokens numéricos del archivo. Tres valores aprobados se corrigen en ambos campos monetarios. El reporte registra seis ajustes de campo, con los lexemas originales. Cualquier pérdida adicional bloquea la carga. Moneda, tipo fiscal, fecha de emisión, estado de pago, identidad fiscal y referencia al backfill quedan nulos. `cargadaHolistor` queda como dato de la OC. Los vínculos se crean exclusivamente con OC históricas.

Las dos referencias «sin factura» quedan en `sourceData.nonInvoiceReference` de la OC. El detalle expone sólo `hasNonInvoiceReference` y permite vincular posteriormente un comprobante real. La persistencia usa los modelos existentes y registra las fechas de inserción y el actor efectivo. El lote, la escritura y la auditoría se confirman juntos.

## Resultado del ensayo

| Medición | Verificado |
| --- | ---: |
| Órdenes históricas | 607 |
| Renglones | 1.521 |
| OC sin renglones / sin proveedor informado | 10 / 8 |
| OC con referencia / con referencias múltiples | 345 / 14 |
| Referencias singulares / de arrays | 331 / 29 |
| Referencias con CUIT válido / sin CUIT | 309 / 51 |
| Grupos normalizados / repetidos, incluida la categoría «sin factura» | 259 / 14 |
| Referencias sin comprobante | 2 |
| Registros de comprobantes / asociaciones / OC vinculadas | 265 / 358 / 343 |
| Consolidaciones por `sel` / por importes individuales | 3 / 4 |
| Vínculos de las siete consolidaciones / recuperados desde `sel` | 100 / 73 |
| Referencias conservadas por separado para revisión | 13 |
| Colisiones de numeración / conflictos bloqueantes en la base del ensayo | 0 / 0 |
| Número siguiente propuesto para la base local | 1792 |

Los tres grupos de `sel` conservan 31, 19 y 23 asignaciones y una suma agregada de 4.595.280,62 en moneda desconocida. Los otros cuatro reúnen 7, 2, 2 y 16 asignaciones. Las 13 referencias pendientes reúnen doce casos de seis grupos contradictorios y una referencia residual con importe 1. Los 265 registros incluyen estas referencias con identificación fiscal todavía pendiente. El detalle está en los reportes privados.

La base del ensayo tenía catálogos vacíos. Quedaron pendientes de cotejo 599 OC con nombre de proveedor informado, que presentan 45 nombres normalizados. Las ocho OC restantes no traían proveedor informado. Las 607 OC quedaron sin obra vinculada. Contienen 36 grafías originales, que corresponden a 30 nombres normalizados. El rótulo «Ceo» figura en 63 OC. Los catálogos productivos requieren revisión al corte.

La segunda ejecución, confirmada por otro usuario sintético de Gerencia tras un nuevo dry-run, reconoció el lote existente y generó cero altas. La base conservó una auditoría de importación y un registro de idempotencia. Se consultaron por API diez OC del archivo y el detalle de los siete grupos consolidados. La prueba sintética con registros operativos preexistentes comparó filas completas de `PurchaseOrder`, `PurchaseOrderLine`, `Receipt`, `ReceiptLine`, `StockBalance`, `StockMovement`, `Reservation`, `MaterialRequest` y `RequestLine`, y la respuesta de necesidades netas. Los valores coincidieron. También se compararon esas tablas y la secuencia antes y después de la carga real aislada y de su repetición.

## Reproducción en PostgreSQL local

Con Node 24, configurar `DATABASE_URL` hacia PostgreSQL en `localhost` o `127.0.0.1`, esquema `public` y un nombre de base terminado en `_test` o `-test`. Aplicar las migraciones del repositorio y crear un usuario local activo de Gerencia. Usar rutas absolutas fuera del repositorio para la fuente y los reportes.

```bash
pnpm --dir apps/api exec tsx scripts/import-firebase-ceo-history.ts \
  "$JSON_PATH" --report-dir "$REPORT_DIR"
```

El comando crea un directorio privado por corrida con `report.json` y `summary.txt`. Revisar los conflictos, las correspondencias pendientes y las huellas. La confirmación del ensayo requiere los SHA-256 obtenidos del dry-run y vuelve a calcular el plan dentro de la transacción.

```bash
pnpm --dir apps/api exec tsx scripts/import-firebase-ceo-history.ts \
  "$JSON_PATH" --report-dir "$REPORT_DIR" --execute \
  --actor-email "$ACTOR_EMAIL" --expected-sha256 "$FILE_SHA256" \
  --expected-plan-sha256 "$PLAN_SHA256"
```

Para repetir, generar y confirmar un dry-run sobre el estado nuevo. Las identidades usan SHA-256 de las claves estables de origen. El registro del lote permite comprobar la existencia de sus filas y vínculos al repetir. Las correcciones posteriores se preservan. Las identidades o números ocupados por otra fuente, la desaparición de filas del lote y las colisiones de comprobantes bloquean la escritura.

## Preparación de la carga provisoria

El ensayo del 17/12/2026 agregó el dry-run productivo de sólo lectura y el reemplazo verificado por manifiesto, huellas de las filas y auditoría de origen. Se probó la importación y la sustitución en una restauración lógica aislada, y se registraron las coincidencias y excepciones observadas en producción. [Estado y evidencia](ESTADO-PROYECTO.md#17122026--id-11c11d--preparación-del-histórico-provisorio) · [Procedimiento de operación](OPERACION-BACKEND.md#histórico-provisorio-de-ceo-obras-en-producción).

## Continuidad para el corte

La propuesta toma el máximo entre el mayor número histórico más uno, el mayor operativo más uno, la configuración de Firebase, el siguiente valor seguro de la secuencia y el máximo externo confirmado más uno. El comando acepta `--external-max` para documentar este último valor en ambos modos. Sin él, el reporte indica que siguen pendientes las numeraciones externas.

La prueba separada prepara una base sintética descartable. Primero comprueba que revertir una transacción que ejecutó `ALTER SEQUENCE ... RESTART WITH` recupera el estado previo. Después aplica el reinicio para la prueba, hace altas y emite dos OC concurrentes con compradores distintos, y verifica números únicos desde el piso propuesto. Los reintentos de la API pueden dejar saltos de secuencia. Para esta prueba usar `RUN_INTEGRATION=1 RUN_FIREBASE_SEQUENCE_TEST=1` sobre una base sintética dedicada con las migraciones aplicadas y ejecutar `tests/firebase-ceo-history.integration.test.ts`.

En el futuro corte autorizado, coordinar el fin de la emisión previa, verificar respaldo restaurable y números externos, recalcular el piso con el destino confirmado y coordinar el reinicio con los escritores de OC detenidos. La continuidad productiva, validación de CEO y habilitación de Compras siguen pendientes.
