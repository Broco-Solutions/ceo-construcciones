# CEO Construcciones — Plan de puesta en marcha y continuidad de Etapa 1

**Fecha de referencia:** 10/12/2026  
**Equipo:** Broco Solutions — Tomás Broda y Ramiro Falcón; ejecución técnica por Codex.  
**Referente operativo:** Alejo Sánchez Hermelo (Compras y Logística).  
**Rama de referencia:** `main` (al elaborar este plan: `37a9476`).  
**Estado:** plan de trabajo aprobado para documentar y seguir; ejecución técnica y aceptación operativa pendientes donde se indica.

## 1. Objetivo y relación con la hoja de ruta

El objetivo inmediato es que Alejo y el comprador de Rosario puedan emitir órdenes de compra, consultar el histórico y vincular facturas en el sistema nuevo, sin depender de la aplicación anterior. La obra nueva que CEO está iniciando será la candidata para el piloto. La Etapa 1 y los 79 objetivos originales del [checklist maestro](CHECKLIST-V1-ETAPA-1.md) se conservan. Este documento detalla la secuencia operativa y el seguimiento de los ID 11–18 del ciclo posterior a la reunión; es un complemento del checklist, no un segundo conteo de los 79 puntos ni un reemplazo del PRD.

Prevalecen contrato y Anexo I. La migración histórica completa, la vinculación ampliada de facturas y otras mejoras posteriores deben tratarse como decisiones operativas de este ciclo, sin declarar automáticamente ampliado el alcance comercial. Consultar al responsable de Broco ante cualquier conflicto. No rediseñar la arquitectura ni anticipar facturación fiscal, contabilidad, pagos, certificaciones, RR. HH. u otros módulos futuros.

## 2. Fuentes y decisiones

- Reunión CEO <> Broco del 10/12/2026: PDF privado «CEO __ Broco - Reunión sobre importaciones - 2026_12_10 10_01 GMT-03_00 - Notes by Gemini (Spanish).pdf», 43 páginas, transcripción hasta 00:38:43. Prevalece la conversación frente a las notas automáticas.
- Fuente oficial de migración indicada por Ramiro: `sistema-ceo-default-rtdb-export.json` (exportación de Firebase Realtime Database recibida el 10/12/2026). El archivo original se conserva fuera de Git. No buscar otras bases como requisito previo; si hubo nuevas operaciones, pedir una exportación de corte de la misma fuente.
- Referencia técnica de presupuestos: [Presupuesto BASE - OCTUBRE 26.xlsx](https://docs.google.com/spreadsheets/d/11OsCOWs0YfStFFU0igN2F9N7bkmYNlh8/edit), original CEO. No sustituirlo por una plantilla de importación ni inferir coeficientes ausentes.
- Video «WhatsApp Video 2026-12-10 at 10.59.55.mp4» y aclaración posterior de Ramiro sobre el audio: compartir el PDF directamente desde el celular a WhatsApp, sin descargarlo manualmente; en computadora alcanza con descargarlo.
- [PRD](PRD-ETAPA-1.md), [decisiones](DECISIONES-CIERRE.md), [estado del proyecto](ESTADO-PROYECTO.md), [modelo de datos](MODELO-DATOS.md), [operación backend](OPERACION-BACKEND.md) y [reglas para agentes](../AGENTS.md).

| Decisión de CEO / evidencia | Implicancia |
|---|---|
| 00:03:56–00:07:04: traspasar todas las OC anteriores y marcarlas recibidas/cerradas. | Cierre histórico por migración, no acreditación de recepción física. Las nuevas OC sí siguen recepción parcial/completa real. |
| 00:13:41–00:20:05 y 00:24:18: OC y facturas son las funciones principales de Alejo. | Preservar datos y relaciones; registro manual y lectura QR de facturas. Factura no implica recepción ni pago. |
| 00:21:02–00:23:28: comprador de Rosario hoy envía OC por WhatsApp con rangos de números. | Reutilizar Compras y numeración centralizada; facilitar uso móvil. No crear un sexto rol por defecto. |
| 00:12:01–00:13:41: cierre de sesión cada 12 h. | Implementar y comprobar. Duración máxima desde el login propuesta para que vuelva a autenticarse al día siguiente; no se acordó expresamente el detalle técnico. |
| 00:00:03–00:02:57: un material con múltiples presentaciones. | Confirmar equivalencias de bolsas, palets, rollos, bolsones, camiones con proveedor. |
| 00:27:33–00:28:32 y aclaración posterior de Ramiro del 10/12/2026: Alejo confirma como 100% confiables las composiciones de costos, los consumos decimales de materiales y los rendimientos de mano de obra del BASE, utilizados por CEO desde hace muchos años. | Fuente operativa validada por CEO: recuperar los coeficientes originales sin redondear, recalibrar ni reemplazar por estimaciones. No exigir una nueva validación general de los rendimientos. Distinguir estos coeficientes de la vigencia de los precios y tarifas monetarias. |
| 00:09:42: nuevo PDF comercial aprobado visualmente por Alejo. | Registrar la aceptación visual de ID 03; no modificar PDF históricos ni asumir cerrados otros objetivos. |
| 00:29:21–00:30:08: comenzar tras aviso de Broco; WhatsApp automático más adelante. | Corte coordinado y seguimiento posterior. Compartir un PDF manualmente es distinto de notificar automáticamente. |

Notas de control: las invitaciones de Firebase se enviaron a las cuentas individuales y el equipo informó acceso; no se acredita permiso de propietario. El cierre de sesión se acordó, no se ejecutó en la reunión. Los respaldos diarios fueron mencionados por Tomás, no verificados aquí. El recuento real informado del JSON es mayor que la estimación oral de 300 OC. Face ID visto en el video no constituye un requerimiento confirmado.

## 3. Punto de partida y trazabilidad

Cargas reales informadas por Ramiro: 43 proveedores, 201 materiales, 17 rubros del BASE (incluidos dos reutilizados/conciliados: Estructura y Revoques), 142 actividades únicas de obra. Son resultados comunicados por el responsable; la misión 11 deberá conciliar con el catálogo efectivo antes de migrar. No volver a importar catálogos ya existentes ni eliminar registros DEMO sin revisar dependencias. Precios, composiciones y tarifas actuales siguen pendientes.

Inventario preliminar del JSON (reproducir en la misión de análisis; no confundir con conteos finales del corte):

| Dato | Cantidad de referencia |
|---|---:|
| OC | 607 |
| Renglones | 1.521 |
| OC con factura registrada | 345 (verificar definición y recuento por asociación) |
| Fichas de proveedores | 49 |
| Fichas de obras | 36 |
| Gastos históricos | 1.019 |
| Conciliaciones de facturas | 3 |
| Historial de operaciones | 2.292 |
| Siguiente número de OC en config.nextOCNum | 1792 |

Riesgos identificados: casi todos los renglones no tienen unidad estructurada, muchos usan descripción libre, existen cantidades no utilizables y OC sin renglones, no hay precios unitarios generalizados, facturas compartidas con importes no distribuidos y discrepancias de nombres de proveedores/obras. El estado antiguo no refleja recepciones reales (el encargado no lo utilizaba). Por eso el plan anterior de importar sólo abiertas se sustituye por preservar todo el histórico de OC como cerrado. Los gastos históricos y conciliaciones son fuentes complementarias: no convertirlos sin evidencia en OC, líneas o pagos ficticios.

## 4. Orden de ejecución

| Fase | Objetivos | Dependencia | Prioridad |
|---|---|---|---|
| 1. Preparación | 11A | JSON oficial y código actual | Crítica — solución aprobada |
| 2. Compras y facturas | 11B, 12A–12C | Resultado 11A; diseño mínimo coordinado | Crítica/alta |
| 3. Móvil y seguridad | 13, 14, 15 | Puede avanzar en paralelo sin editar simultáneamente los mismos archivos; 15 integra 13 y 12 | Alta |
| 4. Transición | 11C–11E | Histórico, facturas, móvil y seguridad verificados; respaldo y autorización | Crítica |
| 5. Presupuestos y catálogos | 16A–16C, 17 | BASE original, catálogo conciliado y equivalencias | Paralela, no bloquea Compras |
| 6. Piloto y seguimiento | PILOTO, 18 | Corte y aviso a CEO | Piloto prioritario; automatización posterior |

**Puerta de puesta en marcha propuesta:** histórico navegable y facturas manuales/múltiples correctas, lectura QR probada (si queda pendiente, acordar explícitamente con Alejo un camino temporal aceptable), compartir OC desde móvil, numeración concurrente, sesiones, respaldo restaurable y validación del corte. No bloquear por composiciones completas, tarifas nuevas, rankings o notificaciones automáticas. No fijar fechas de entrega sin acuerdo del equipo.

## 5. Checklist de trabajo — actualizar aquí los ID de este ciclo

Formato: `Estado: Por verificar / En análisis / Requiere ajuste / Bloqueado / Validado técnicamente / Listo / Diferido | Responsable: ... | Fecha: AAAA-MM-DD | Evidencia: ... | Observaciones: ...`. Marcar una casilla sólo cuando se satisfagan sus criterios y se registre la evidencia. Un commit, un test aislado o una pantalla no equivalen a validación de CEO. Las asignaciones siguientes son propuestas de coordinación, salvo compromisos expresos de la reunión.

### Fase 1 — Preparación de la migración (ID 11A)

El analista senior de Broco realizó el análisis funcional y técnico y Ramiro aprobó la solución de histórico separado para 11B. Los controles documentales de la fuente y la conciliación de registros requieren su evidencia de corte.

- [x] **11A.1 — Inventario verificable y diagnóstico de fuente.** Leer el JSON completo; registrar nombre, hash SHA-256, fecha de corte si consta, claves, conteos y relaciones; separar datos de OC, facturas, conciliaciones, gastos, proveedores, obras y auditoría. Comparar con el inventario preliminar y explicar diferencias. Mantener identificadores originales y no publicar datos personales.
- [ ] **11A.2 — Conciliación con el sistema actual.** Leer esquema, módulos de compras/recepciones/facturas, importadores, numeración, permisos, reportes, catálogos y pruebas en main. Reutilizar entidades por identificador inequívoco; listar coincidencias seguras, ambigüedades, faltantes, duplicados, obras generales y referencias huérfanas. No inventar cliente, destino, unidad, cantidad ni importe.
- [x] **11A.3 — Propuesta mínima y plan reproducible.** Entregar informe de mapeo origen→destino por entidad/campo, estrategia de histórico sin impacto en stock, relaciones de facturas, reglas de numeración, tratamiento de gastos/conciliaciones, requisitos de adaptación, casos de prueba y bloqueos. Proponer procedimiento con previsualización/dry-run, reintentos sin duplicados, evidencia y reversión. Solicitar decisión sólo en ambigüedades que afecten integridad o uso real.

**Cierre de fase:** informe revisado por Broco con conteos comprobados, casos conflictivos y decisiones pendientes explícitas. No ejecutar cargas ni cambiar código durante 11A. 
**Estado al 11/12/2026.** 11A.1 y 11A.3 validados técnicamente por Codex con hash, diagnóstico de la fuente, mapeo y [ensayo de 11C](ANALISIS-MIGRACION-FIREBASE-CEO.md). 11A.2 avanzó con reglas y casos sintéticos de conciliación. Sigue pendiente el cotejo contra los catálogos que se usarán al corte.

### Fase 2 — Adecuación de Compras y Facturas

#### ID 11B — Compatibilidad con órdenes históricas

- [x] **11B.1 — Consulta de histórico.** Preservar número y fecha originales (si existen), proveedor, obra, descripción libre, cantidades/unidades tal como constan, observaciones, referencias e importes disponibles. Distinguir desconocido de cero. Permitir consulta aunque falte correspondencia de material; evitar crear artículos ficticios o duplicar el catálogo. Conservar origen del registro y estado legado.
- [x] **11B.2 — Cierre histórico sin stock.** Las OC anteriores se muestran recibidas/cerradas por migración, diferenciadas del circuito real. No crear recepciones físicas, remitos, saldos ni movimientos de inventario artificiales. Excluir el histórico migrado de cálculos operativos de faltantes, pendientes de recibir y demás métricas cuando corresponda; preservar consultas históricas. Las nuevas OC conservan las reglas actuales de emisión, precio pendiente, recepciones y cancelación.
- [ ] **11B.3 — Numeración e integridad.** Mantener números originales sin colisionar con existentes y continuar la numeración desde el corte: 1792 es la referencia del archivo actual, no un valor fijo; verificar máximo real, reservas y posibles operaciones posteriores o números ya utilizados. Probar emisión concurrente de dos compradores, conservación de fechas, búsquedas e inmutabilidad de documentos históricos existentes.

**Estado al 11/12/2026.** Codex implementó y validó localmente el histórico separado, la consulta por número, proveedor u obra y el detalle en Órdenes de compra. El listado distingue las OC «Recibida · Histórica» y las pruebas compararon recepciones, stock, reservas, reportes y faltantes antes y después de incorporar registros sintéticos. [Evidencia técnica del ID 11B](ESTADO-PROYECTO.md#11122026--id-11b--histórico-de-órdenes-de-compra).

Los gastos históricos del Excel quedan excluidos de la importación de OC. El JSON original se conserva fuera del repositorio. Los PDF de factura se usarán para extraer datos y se descartan tras el procesamiento. La gestión y vinculación de facturas corresponde al ID 12. El 11/12/2026 Codex validó 11B.1 mediante consulta de OC del JSON original en PostgreSQL aislado. 11B.3 avanzó con el control de colisiones y el ensayo sintético de continuidad con dos compradores. Quedan por confirmar los catálogos y la numeración definitiva de corte. [Evidencia de 11C](ANALISIS-MIGRACION-FIREBASE-CEO.md).

**Cierre:** Alejo puede localizar el histórico por número, proveedor y obra; se preserva la información disponible sin contaminar inventario ni informes. Implementación en base local aislada antes de migrar.

#### ID 12 — Registro y vinculación de facturas

- [x] **12A — Registro manual y consulta.** Desde una OC, registrar número e importe/moneda si se conocen, identificar proveedor y permitir consultar/buscar las facturas por número, OC, proveedor y obra. Mantener permisos de Gerencia/Compras y Administración restringida, con auditoría; no introducir módulo contable. No inferir estado pagado ni recepción.
- [ ] **12B — Relaciones múltiples y conciliación histórica.** Una OC puede tener varias facturas y una factura puede vincularse a varias OC. Identificar un comprobante de forma inequívoca cuando hay datos suficientes (proveedor/emisor, tipo, punto de venta, número). Preservar referencias de origen y montos asignados verificables; cuando la factura consolidada no tiene distribución, mostrar total una sola vez y asignación pendiente. No duplicar importes, sumar montos desconocidos como cero ni inventar repartos. Tratar coincidencias ambiguas para revisión. Incluir casos de factura sin OC recuperable y gasto histórico sin relación fiable.
- [ ] **12C — Carga de PDF y lectura QR.** Permitir seleccionar uno o varios PDF, extraer los datos disponibles del QR fiscal o sugerir campos a partir del texto digital cuando el QR no sea interpretable. Mantener la alternativa manual, proponer coincidencias cuando sean seguras y dejar que Alejo elija las OC y confirme. Detectar duplicados y probar facturas reales anonimizadas/autorizadas, incluidas consolidadas. No enviar datos fiscales a terceros ni introducir IA o almacenamiento externo sin aprobación.

**Estado al 11/12/2026 · Codex.** Registro manual y consulta (12A) y asociaciones múltiples (12B) implementados sobre `main` local. 12A queda validado técnicamente. Las asociaciones múltiples y los importes de 12B pasaron las pruebas sintéticas. Su casilla sigue abierta para la conciliación histórica. La migración aditiva conserva referencias ya registradas en PostgreSQL y deja las coincidencias ambiguas para revisión. El salto a una coincidencia por número del ID 11B abre el resultado aunque hubiera filtros previos en la pestaña de destino. [Evidencia técnica](ESTADO-PROYECTO.md#11122026--id-12a12b--facturas-de-compras).

El 11/12/2026 Codex verificó en 11C las asociaciones del archivo original y las siete consolidaciones. 12B conserva pendiente la revisión de las referencias ambiguas y su aceptación operativa. [Evidencia del ensayo](ANALISIS-MIGRACION-FIREBASE-CEO.md).

**Avance de 12C al 11/12/2026 · Codex.** Carga múltiple y lectura local del QR implementadas en `main`. Los PDF sintéticos cubren lectura en distintas páginas, copias y revisión manual. La API busca coincidencias por CUIT y número, incluidas referencias históricas sin proveedor. La casilla queda abierta hasta validar con Alejo facturas reales autorizadas, incluidas consolidadas. [Evidencia técnica y límites](ESTADO-PROYECTO.md#11122026--id-12c--carga-de-facturas-pdf-y-lectura-qr).

- [x] **12C.1 — Simplificación de la carga y vinculación desde PDF.** Codex · 15/12/2026 · Validación técnica en `main` local. Carga múltiple por arrastre o selector nativo, listado directo de OC del proveedor y avance después de confirmar cada factura. La prueba operativa con facturas reales de Alejo sigue pendiente en 12C. [Pruebas y capturas](ESTADO-PROYECTO.md#15122026--id-12c1--carga-pdf-y-vinculación-de-facturas).

**Avance de 12C al 16/12/2026 · Codex.** La revisión local detecta OC en el nombre y el texto del PDF. Las sugerencias verificadas permiten elegir órdenes operativas e históricas individualmente o en conjunto. La confirmación conserva el total en una sola factura y deja las asignaciones vacías hasta que se informen. 12C sigue abierto para la aceptación operativa con Alejo, incluidas las facturas reales consolidadas y las que traen un QR legado. [Evidencia y límites](ESTADO-PROYECTO.md#16122026--id-12c--sugerencias-de-oc-en-facturas-pdf).

**Avance de 12C al 17/12/2026 · Codex.** La precarga textual queda disponible en `main` local. Los campos sugeridos y las OC requieren confirmación. La casilla de 12C sigue abierta hasta repetir la prueba con Alejo y sus cuatro PDF de Materiales Avenida, además de las validaciones operativas ya previstas. [Evidencia de precarga textual](ESTADO-PROYECTO.md#17122026--id-12c--precarga-de-facturas-desde-el-texto-del-pdf).

**Cierre:** Alejo puede hacer su tarea semanal de facturas desde la plataforma, consultar el histórico y evitar duplicaciones. La lectura QR es prioridad alta antes del corte; cualquier diferimiento requiere acuerdo operativo. No automatizar reparto de importes consolidados sin ejemplos y criterio validado.

### Fase 3 — Usabilidad móvil y seguridad

#### ID 13 — Compartir el PDF de una OC

- [x] **13.1 — Compartir desde celular.** En el detalle de una OC autorizada, disponer de una acción visible y sencilla para compartir el **archivo PDF real** directamente mediante el menú nativo del dispositivo (WhatsApp como destino elegido por el usuario). No requerir descargar y buscar el archivo manualmente, ni limitarlo a un enlace o texto. Reutilizar el PDF emitido y sus permisos; no regenerar un histórico alterando importes. Mantener descarga en computadora y alternativa de descarga si el dispositivo no permite compartir archivos; cancelación normal sin error falso ni envío automático.
- [ ] **13.2 — Validación real.** Probar Android y iPhone, navegador e instalación en inicio/PWA cuando corresponda. Comprobar adjunto correcto, nombre, elección de contacto, cancelación, incompatibilidad, errores y sesión/permisos. Probar escritorio con descarga convencional. La simulación del menú por tests no sustituye la prueba en dispositivos reales.

**Cierre:** el comprador puede emitir desde el celular y enviar el PDF por WhatsApp sin una descarga manual previa. No contratar API de WhatsApp para esta función.

**Avance al 15/12/2026 · Codex.** 13.1 verificado técnicamente en `main` local con Playwright y el PDF servido por la API. 13.2 queda pendiente de comprobar el envío por WhatsApp en Android e iPhone con Alejo. [Evidencia técnica](ESTADO-PROYECTO.md#15122026--id-13--compartir-el-pdf-de-una-oc).

#### ID 14 — Sesiones de 12 horas

- [x] **14.1 — Implementar y verificar duración de sesión.** Codex · 16/12/2026 · Validación técnica en `main` local. Las sesiones vencen a las 12 horas desde el login. La actividad y las recargas conservan el mismo vencimiento. Se verificaron API, expiración visual, reapertura simulada, reingreso, datos guardados, logout y permisos en escritorio y móvil emulado. [Evidencia técnica](ESTADO-PROYECTO.md#16122026--id-14--sesiones-de-12-horas).

**Cierre operativo.** Queda pendiente validar el vencimiento y el reingreso en dispositivos de CEO.

#### ID 15 — Compras móvil

- [x] **15.1 — Recorrido del comprador de Rosario.** Con el rol Compras existente, verificar creación y emisión de OC con proveedor, obra o compra general, materiales/presentaciones y cantidades, precio pendiente cuando corresponda y compartir PDF. Reducir pasos o campos innecesarios sólo con necesidad real; mantener restricciones efectivas en servidor. Alejo debe poder encontrar las OC y asociarles facturas. No crear roles nuevos ni duplicar el circuito.
- [ ] **15.2 — Validación con Alejo.** Probar dos compradores simultáneos, números sin superposición, OC visible en la cuenta autorizada, WhatsApp y registro de factura. Alejo capacita al comprador de Rosario en su Android. Confirmar alta de usuarios por correos válidos, no publicar credenciales en Git.

**Avance al 16/12/2026 · Codex.** 15.1 validado en `main` local a 360 y 390 px, con menú nativo simulado y dos cuentas sintéticas de Compras. También se comprobó la concurrencia por HTTP con PostgreSQL aislado. 15.2 queda pendiente con Alejo y el comprador de Rosario, incluido el envío real por WhatsApp y la capacitación. [Evidencia técnica](ESTADO-PROYECTO.md#16122026--id-15--validación-integral-de-compras-móvil).

**Cierre:** ambos compradores pueden trabajar sin rangos manuales de numeración, WhatsApp externo a la emisión ni transcripción posterior en Excel.

### Fase 4 — Migración definitiva y puesta en marcha (ID 11C–11E)

- [ ] **11C.1 — Respaldo y recuperación.** Acreditar respaldo recuperable del sistema nuevo, retención según contrato y prueba de restauración en entorno aislado; verificar la política diaria mencionada en reunión sin afirmar que está configurada. Mantener JSON original privado, hash y copia protegida.
- [x] **11C.2 — Ensayo reproducible.** Ejecutar dry-run y migración en PostgreSQL local/aislado con datos autorizados protegidos. Comparar conteos, identidades, números, asociaciones, totales conocidos y excepciones contra fuente. Probar segunda ejecución sin duplicados, fallo parcial/reversión, cero movimientos de stock por histórico, integridad de registros ya importados y flujos nuevos de OC. No importar facturas, usuarios o registros huérfanos por suposición.

**11C.2 validado técnicamente por Codex el 11/12/2026.** Dry-run, importación local, repetición idempotente y reversión forzada comprobados. [Reglas, conteos y pruebas](ANALISIS-MIGRACION-FIREBASE-CEO.md).

**Compatibilidad con CI, 11/12/2026.** Codex verificó la URL de API V1 con `connection_limit=3&pool_timeout=2` sobre PostgreSQL aislado. [Evidencia de la corrección local](ESTADO-PROYECTO.md#11122026--id-11c--compatibilidad-con-ci).

- [ ] **11D.1 — Corte coordinado.** Alejo confirma qué exportación es definitiva (actualizar desde la misma fuente si hubo cambios), detiene emisión en la aplicación anterior durante el traspaso y acuerda continuidad de numeración. Broco revisa resultados del ensayo, referencias y excepciones; obtiene autorización explícita para ejecutar en producción y define responsable/recuperación.
- [ ] **11D.2 — Ejecución autorizada.** Sólo tras aprobación y respaldo verificado, ejecutar la migración en el destino correcto, registrar huella, fecha, lote, versión, conteos, errores y auditoría. No cambiar infraestructura ni credenciales por iniciativa propia. No iniciar cargas productivas por el solo hecho de existir este plan.
- [ ] **11E — Verificación y habilitación.** Conciliar recuentos del corte y muestras de OC/facturas con Alejo, validar búsquedas, totales, datos existentes, próxima numeración y operación nueva sin impacto histórico en stock. Entregar reporte de excepciones y comunicar el inicio autorizado. La aplicación anterior se conserva como respaldo/consulta; evitar doble emisión.

**17/12/2026 · Preparación provisoria 11C/11D · Codex, `main` local.** El dry-run productivo y el reemplazo ensayado sobre la restauración lógica están documentados en el [estado del proyecto](ESTADO-PROYECTO.md#17122026--id-11c11d--preparación-del-histórico-provisorio). 11C.1 sigue abierto por la evidencia de retención a 30 días. Railway mostró los calendarios diario, semanal y mensual y la copia manual informada. Para 11D.1/11D.2 sigue pendiente la autorización de escritura para el lote provisorio, y para el corte siguen pendientes el JSON definitivo, la revisión de excepciones y la continuidad de numeración.

**Cierre:** aceptación de Alejo del histórico y circuito real, respaldo recuperable, corte documentado y confirmación de uso del sistema nuevo. Cualquier discrepancia material bloquea el aviso de inicio hasta resolverla o acordar una excepción explícita.

### Fase 5 — Composiciones y catálogos (en paralelo)

#### ID 16 — Composiciones de actividades

**Criterio funcional confirmado por CEO (10/12/2026):** el análisis unitario del BASE es una fuente confiable para presupuestar, según Alejo y la aclaración posterior de Ramiro. Sus rendimientos de mano de obra y consumos físicos por actividad, incluso cuando contienen decimales aparentemente inusuales, se consideran validados operativamente por el uso de muchos años. Deben trasladarse fielmente: por ejemplo, 1,2 h sigue siendo 1,2 h (no 1,5 h); conservar también todos los decimales relevantes del consumo de cada material y su unidad. No aplicar márgenes, redondeos, mínimos artificiales ni sustituciones por valores de referencia externos. La revisión de Codex se limita a comprobar la extracción de fórmulas y unidades, identidad de materiales/actividades y relaciones, y detectar faltantes o ambigüedades reales. No cuestionar un coeficiente por el solo hecho de su precisión. Registrar los importes y criterios de costo del origen como evidencia histórica cuando correspondan; esta validación de la composición no acredita por sí sola que las listas de precios y tarifas monetarias históricas estén vigentes. Mantener la actualización de precios y tarifas separada, conforme a la decisión anterior de esperar los valores actualizados.

- [ ] **16A — Extracción y conciliación.** Leer el BASE original, seguir fórmulas de COSTO hacia hojas de análisis, distinguir consumos físicos, mano de obra, importes globales y precios; conservar hoja/celda, unidad, valor original y códigos de actividad/material importados. Revisar duplicados y actividades homónimas, materiales no identificables y equivalencias. Informar composiciones completas/parciales/no recuperables, sin completar faltantes por suposición.
- [ ] **16B — Composición de materiales.** Definir vía mínima para cargar relaciones actividad–material–consumo por unidad de trabajo, respetando valores decimales y unidades base, sin precio desactualizado. Revisar la capacidad actual de guardar consumos sin costo antes de modificar. Validar muestras contra fórmulas originales y cálculo de necesidades; pendientes identificados sin interpretarlos como cero.
- [ ] **16C — Mano de obra.** Recuperar conceptos, unidades y rendimientos originales cuando sean verificables. Permitir rendimientos con tarifa pendiente si el diseño actual lo exige; no inventar tarifas cero ni convertir horas en jornales sin equivalencia. Conservar los rendimientos decimales originales completos, sin redondeo; quedan validados por Alejo. Sólo consultar si la fuente presenta faltantes, unidades o relaciones ambiguas, o si CEO solicita expresamente cambiar un coeficiente. Probar cálculo cuando se cargue tarifa y visibilidad de costos pendientes. Conciliar con recursos existentes para no duplicarlos.

**Cierre:** composiciones verificables vinculadas a actividades reales con trazabilidad, sin precios históricos tratados como vigentes ni cálculos falsos por faltantes. Las excepciones se documentan para CEO. No bloquear el arranque de Compras por completar todas las composiciones.

#### ID 17 — Presentaciones comerciales

- [ ] **17.1 — Equivalencias de compra.** Alejo consulta a proveedores: bolsas por palet de cemento, kg por rollo de alambre y presentaciones de arena (bolsa, bolsón, camión). Broco recupera equivalencias explícitas del BASE y concilia contra materiales existentes. No convertir masa a volumen sin relación validada; no inventar tamaños de palet/rollo.
- [ ] **17.2 — Validación de compra.** Configurar las presentaciones disponibles utilizando la función existente, sin alterar unidad maestra ni crear materiales duplicados. Verificar cantidades en unidad base y precios por presentación cuando se reciban listas actualizadas.

**Cierre:** el comprador puede elegir una presentación conocida del mismo material y mantener la unidad base de stock. Sólo cargar equivalencias y precios confirmados.

### Fase 6 — Piloto y seguimiento

- [ ] **PILOTO.1 — Obra piloto y capacitación.** Alejo identifica la obra nueva, confirma cliente/obra y usuarios de encargados. Broco valida accesos por rol y capacitación progresiva. Inicialmente Alejo puede registrar recepciones reales cuando le confirmen la entrega; evitar altas ficticias. Confirmar stock de apertura por ubicación antes de operar inventario físico.
- [ ] **PILOTO.2 — Seguimiento operativo.** Reunión posterior al inicio: evaluar OC emitidas por ambos compradores, facturas, uso móvil, recepciones, dudas y obstáculos. Registrar hallazgos, responsable y prioridad; retomar control de herramientas/consumibles y ajustes de stock según CEO. Mantener exportaciones de consulta y respaldo durante la transición, sin obligar a conservar doble carga.
- [ ] **ID 18 — Notificaciones WhatsApp (diferido).** Evaluar aviso al encargado por nueva OC asignada. CallMeBot fue mencionado, no aprobado como proveedor definitivo; revisar consentimiento, seguridad, fiabilidad, condiciones y alternativas antes de implementar. No confundir con ID 13; no bloquear salida a operación. No publicar PIN, token, teléfonos ni credenciales.

**Cierre del piloto:** CEO valida el circuito cotidiano y se documentan pendientes y próximos objetivos; el cierre formal de Etapa 1 permanece sujeto al checklist maestro y aceptación correspondiente.

## 6. Responsabilidades y decisiones pendientes

| Responsable | Próximo aporte |
|---|---|
| Ramiro y Tomás | Diagnóstico y adaptación de la migración, conciliación, revisión técnica, verificación de respaldos y coordinación del corte. |
| Codex | Ejecutar misiones pequeñas autorizadas, leer código vigente y documentación, comprobar regresiones y registrar evidencia. |
| Alejo | Confirmar equivalencias de presentación, obra piloto, correos/roles, revisión de casos ambiguos y fecha de corte; capacitar al comprador y encargados; validar uso real. |
| Broco + CEO | Confirmar tratamiento de factura consolidada sin asignación, gastos sin OC, históricos incompletos, numeración al corte y alcance de QR antes de empezar. No queda pendiente una validación general de consumos o rendimientos ni una política de redondeo: conservar los valores originales confirmados por Alejo; resolver sólo ambigüedades reales de extracción y vigencia de importes. |

## 7. Protocolo de continuidad para Codex

1. Leer AGENTS, README, checklist maestro, PRD, estado del proyecto y este plan. Revisar el estado actual de main y el objetivo pendiente de menor dependencia; no reiniciar hitos cerrados. Si no existe docs/architecture/, usar la arquitectura vigente documentada en AGENTS, README, modelo y operación backend. Inspeccionar archivos reales antes de proponer cambios.
2. Para cada misión, identificar ID/subtarea y alcance, dependencias, criterios de aceptación y fuente exacta. Si falta el JSON/BASE en el entorno de Codex, pedir la copia privada correspondiente; **no simular una migración real con fixtures ni subir archivos privados a Git**.
3. Mantener el monorepo, reglas de permisos, cinco perfiles y contratos existentes. Hacer cambios mínimos con pruebas de integración, contrato/OpenAPI si aplica y recorridos manuales. No agregar automatismos, estados o servicios sin justificación.
4. Respetar ramas/PR, preservar cambios locales, no usar force-push ni eludir checks. Autorización por misión para cambios de código; autorización explícita separada para migraciones/escrituras productivas, despliegues y cambios de infraestructura. No modificar Railway/Vercel por este plan.
5. Al finalizar, actualizar sólo las casillas afectadas de este documento y enlazar su evidencia en los puntos vinculados del checklist maestro (no duplicar las casillas de los ID 11–18). Registrar avances técnicos y estado real de integración/despliegue en ESTADO-PROYECTO; no afirmar que tests locales implican aceptación. Anotar bloqueos y siguiente tarea concreta.
6. Mantener información sensible, exports y evidencias privadas fuera de Git. En la documentación versionada incluir sólo referencias, conteos, hashes, decisiones, pruebas y resultados agregados.

### Registro de seguimiento

| Fecha | ID | Estado / decisión | Responsable / evidencia | Próximo paso |
|---|---|---|---|---|
| 10/12/2026 | 03 | Formato del PDF comercial aprobado visualmente en reunión; otras validaciones se conservan en checklist. | Alejo, transcripción 00:09:42. | No rediseñar el formato sin solicitud. |
| 10/12/2026 | 11–18 | Plan registrado. JSON oficial confirmado; compartir OC móvil confirmado. Sin ejecución de migración ni desarrollos nuevos por este registro. | Ramiro / reunión y aclaraciones posteriores. | 11A.1–11A.3: diagnóstico de sólo lectura. |
| 10/12/2026 | 16 | Criterio funcional validado: composiciones, consumos y rendimientos originales del BASE confiables por uso histórico; no redondear. La vigencia de importes monetarios se trata por separado. | Confirmación posterior de Ramiro sobre lo expresado por Alejo. | Extraer y conciliar en 16A–16C, conservando valores exactos; no repetir una validación general. |
| 11/12/2026 | 11A | Análisis funcional y técnico realizado. Solución aprobada. | Analista senior de Broco y Ramiro. | Conciliar los registros reales al preparar el corte. |
| 11/12/2026 | 11B | Consulta histórica y aislamiento de stock validados técnicamente con datos sintéticos. | Codex y [evidencia técnica](ESTADO-PROYECTO.md#11122026--id-11b--histórico-de-órdenes-de-compra). | ID 12 para facturas. Conciliación y numeración definitiva al corte. |
| 11/12/2026 | 11C.2 | Importador y ensayo local con la fuente original verificados. | Codex y [evidencia agregada](ANALISIS-MIGRACION-FIREBASE-CEO.md). | Revisar el ensayo y excepciones antes de iniciar 12C. |
| 11/12/2026 | 12C | Implementación local de carga PDF y lectura QR con muestras sintéticas. | Codex y [evidencia técnica](ESTADO-PROYECTO.md#11122026--id-12c--carga-de-facturas-pdf-y-lectura-qr). | Validación con facturas reales autorizadas de CEO. |

**La próxima misión es preparar el respaldo y la migración definitiva del histórico.** El corte conserva sus requisitos de conciliación, respaldo verificable y autorización.
