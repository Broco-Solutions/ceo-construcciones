# Pruebas manuales de Etapa 1

Este entorno es local, aislado y persistente. Las pruebas manuales no equivalen a aceptación del piloto ni habilitación productiva. No se aplican migraciones ni datos a producción.

El arranque registra el SHA y la huella exacta del código compilado en `release.json`; `bash CEO_Manual_Local.sh status` permite consultarlos. Los resultados de la misión de costos de referencia se registran en [su estado y matriz](ESTADO-CARGA-INICIAL-Y-COSTOS.md). Las cifras del PR9 y PR13 son antecedentes y no sustituyen esta validación.

## Arranque desde WSL

Desde una terminal WSL, con Docker local disponible:

```bash
cd /home/rcoirini/proyectos-bs/ceo-construcciones
bash CEO_Manual_Local.sh start
```

Esperar el mensaje `LISTO`. El comando valida Docker/destino/puertos, aplica las migraciones de aplicación exclusivamente a `ceo_manual_test`, completa los datos iniciales faltantes y compila ambos servidores. No resetea la base, no cambia contraseñas existentes y no mata procesos ajenos. Dejar esta terminal abierta. No ejecutar el runner automatizado ni otro build mientras estos servidores usan `.next`.

- Aplicación: <http://localhost:3100>
- API/health: <http://127.0.0.1:3101/api/health>
- Detener desde otra terminal: `bash CEO_Manual_Local.sh stop`; también sirve Ctrl+C en la terminal supervisora.
- Comprobar procesos, versión y ubicación de credenciales: `bash CEO_Manual_Local.sh status`.
- Repetir el smoke de sólo lectura y edición descartada: `node apps/web/scripts/manual-smoke.mjs`.

El SHA, árbol y huella de cambios que **efectivamente se compilaron** quedan en `~/.local/state/ceo-construcciones-codex/manual/release.json`. Un árbol con cambios locales se identifica explícitamente. La sesión de Codex puede cerrar sus procesos al finalizar: el comando anterior es el arranque para la terminal del usuario, no una promesa de que la app permanezca encendida.

Las credenciales únicas de los cinco perfiles están en `~/.local/state/ceo-construcciones-codex/manual/credenciales.json` (permiso 600). Consultarlas localmente con `less` y no pegarlas en tickets, Git o chats. Los logs, conexión manual y evidencias también quedan en esa carpeta privada. No usar credenciales productivas.

## Datos iniciales y repetición

Cliente `MAN-CLI`: obras Norte y Sur (`MAN-OBR-1/2`). Otro cliente: obra ajena `MAN-OBR-3`. El Jefe de Obra está asignado inicialmente sólo a Norte. Cinco perfiles, tres proveedores `MAN-PROV-1/2/3`, cemento/cal, precios, plantilla sintética, galpón `MAN-GAL` y patio `MAN-PAT`. Administración tiene recepción delegada en galpón. Hay stock sintético, OC de obra pendiente de recibir y OC general con importe informativo de factura.

El presupuesto sintético tiene costo unitario 1.524 ARS: mano de obra 1.000 + directo 500 + dos unidades de material a 12. Con cantidad 2, costo 3.048; recargo 50%, venta 4.572. Son valores iniciales: conservar los cambios realizados durante pruebas. Para repetir un recorrido comercial, crear otro presupuesto desde la plantilla y usar nombres distintivos; para compras, crear nuevos documentos. No borrar ni resetear para repetir.

BASE CEO — Octubre 2026 tiene actividades en el catálogo normal, recursos/tarifas de MO, materiales y precios históricos. Los materiales de origen usan códigos `CEO-`; `MAN-*` identifica ejemplos sintéticos. Las plantillas BASE anteriores y los presupuestos iniciados se conservan. DG sigue siendo un documento histórico privado con limitaciones físicas por partida, no un padrón de clientes/obras/proveedores. El ejemplo sintético completo permite probar el flujo sin esas limitaciones.

## Costos de referencia y catálogo inicial

La preparación se ejecuta una vez de forma explícita, con los servidores manuales detenidos. No se importa de nuevo durante cada arranque. Originales, manifiestos y resultados detallados están en `~/.local/state/ceo-construcciones-codex/`, fuera de Git. El comando valida PostgreSQL loopback `ceo_manual_test`, contenedor y puerto; un destino cloud se rechaza.

```bash
bash CEO_Catalogo_Local.sh inspect "$HOME/.local/state/ceo-construcciones-codex/sources/base.xlsx" "$HOME/.local/state/ceo-construcciones-codex/catalog-inventory-v3.json"
bash CEO_Catalogo_Local.sh apply "$HOME/.local/state/ceo-construcciones-codex/catalog-inventory-v3.json" "$HOME/.local/state/ceo-construcciones-codex/sources/base.xlsx" 5b67b22f03e425f49b1b0922ca575cf1245e9ceac7442b21dbd1e03b5b243e9e
bash CEO_Catalogo_Local.sh inspect-dg "$HOME/.local/state/ceo-construcciones-codex/sources/dg.xls" "$HOME/.local/state/ceo-construcciones-codex/catalog-dg-complement-final.json"
bash CEO_Catalogo_Local.sh apply "$HOME/.local/state/ceo-construcciones-codex/catalog-dg-complement-final.json" "$HOME/.local/state/ceo-construcciones-codex/sources/dg.xls" 0e2e7b84dec93f910a5bd826c25bc61d05856a8952aaaea38f0c3ae2bb6facc0
# El resultado devuelve runId; verificarlo con:
bash CEO_Catalogo_Local.sh verify RUN_ID
```

La carga local ya fue aplicada y repetida. Se comprobaron 17 rubros reutilizados con evidencia de la BASE anterior, 146 actividades, 222 materiales activos de PRECIOS, 94 identidades activas de receta y dos provisionales inactivas que no se fusionan sin evidencia, 222 presentaciones de materiales activos y 10 conservadas de servicios inactivos, 372 referencias de precio (186 netas y 186 con IVA), 78 conceptos de MO y 37 tarifas (27 BASE y 10 DG). Hay 74 actividades con composición MO recuperada. Son referencias históricas: su fecha de origen no es la fecha de importación. Las celdas sin cotización o sin unidad/rendimiento reconciliado permanecen pendientes; los agregados históricos no se suman otra vez a materiales.

| Paso | Recorrido | Comprobar |
|---|---|---|
| 1 | Catálogo: buscar materiales por `CEO-`, actividades y BASE CEO | Registros persistentes en catálogos; no sólo una plantilla |
| 2 | Catálogo → Costos de referencia → Mano de obra → Registrar tarifa | Fuente, fecha, moneda/IVA y actividades vinculadas visibles; historial conservado |
| 3 | Abrir una actividad vinculada y otra de MO directa | Cambia la calculada en la misma serie compatible; la directa conserva su importe |
| 4 | Materiales → Actualizar esta referencia | Mantiene proveedor/canal y presentación; ingresar nuevo precio/fecha; no elegir el más barato automáticamente |
| 5 | Nuevo presupuesto desde BASE CEO | Costos disponibles como opción inicial; cantidades cero; faltantes y referencias históricas explícitos |
| 6 | Borrador anterior → Revisar costos de referencia | Previsualizar no escribe; manuales desmarcados; confirmar conserva cantidades, consumos particulares y recargo |
| 7 | Guardar y luego emitir R2; descargar también R1 | Guardar no emite; R1/PDF idénticos; demanda material invariable por cambiar sólo costos |
| 8 | Otros perfiles y reinicio con `CEO_Manual_Local.sh` | Jefe/Administración sin economía; Compras consulta MO sin editar; datos y credenciales conservados |

Para sustituir un suministro agregado en una actividad, elegir composición completa, referencias compatibles y documentar evidencia del alcance que se retira. La vista previa retira el agregado completo y no crea ajustes residuales. Cancelar conserva la configuración anterior. Cambiar moneda/IVA no convierte valores.

Para revisar este incremento: `node apps/web/scripts/catalog-manual-smoke.mjs` conserva las pruebas del usuario y crea una sola copia `MAN — revisión de catálogo inicial` si no existe. Guarda evidencia privada en `catalog-final/`. `node apps/web/scripts/catalog-pdf-smoke.mjs` crea una única propuesta sintética `MAN — PDF multipágina`, preserva su R1 y permite redescargarla sin emitir otra revisión. La regresión `node apps/web/scripts/catalog-preview-navigation.mjs` demora una respuesta real de revisión y comprueba una sola capa de diálogo al navegar con cambios, sin escritura; ejecutarla después del smoke de catálogo. Estos auxiliares requieren el servidor local abierto; no usan la base E2E.

## Vinculación real de materiales BASE — complemento posterior al PR14

Código de aplicación probado: commits `b228580`, `ee24d35` y `559c909`; documentación/checks/SHA de main en [PR15](https://github.com/Broco-Solutions/ceo-construcciones/pull/15). El SHA exacto compilado del entorno manual está en `manual/release.json` privado y se verifica nuevamente tras integrar. Pruebas nuevas reales y suites: API187+3, web49, E2E72; datos y PDF preservados, sin cambios de esquema.

El complemento ya se aplica explícitamente en local, no durante cada arranque. Conserva el catálogo/credenciales y presupuestos previos; 67 actividades tienen materiales calculados, 3 son directos legítimos y 76 conservan límites específicos. La MO calculada sigue en 74; estos grupos se solapan. Ver [clasificación por actividad](CARGA-INICIAL-RESULTADOS.md#cierre-de-vinculación-material-real-posterior-al-pr14--04112026).

Para probar un caso real completo:

1. En **Actividades de obra**, buscar **REVOQUE HIDROFUGO CAPA AISLADORA** (`COSTO!B35`). La ficha distingue **Materiales calculados**, **Mano de obra**, **Otros directos** y **Costo por unidad**. La composición incluye cemento, arena y aditivo; otros directos 0, sin sumar el suministro original otra vez.
2. En **Costos de referencia → Materiales**, buscar **CEMENTO PORTLAND LOMA NEGRA** de BASE (`PRECIOS!A5`), fuente Orlandi/mayo 2026, presentación 25 kg. Usar **Actualizar esta referencia**, conservando canal, presentación, moneda e IVA informado; registrar una fecha y precio de prueba propios. No cambiar el IVA comercial del presupuesto para forzar compatibilidad.
3. Volver a la actividad: cambia el costo por unidad; los consumos permanecen. La referencia histórica anterior continúa en el historial. Un valor de prueba se identifica por su registro posterior, sin alterar el precio original.
4. Crear un presupuesto desde **BASE CEO — Octubre 2026**. Toma referencias de esa serie; cantidades iniciales 0. La copia `MAN — BASE materiales vinculados` también permite recorrer la UI sin reemplazar el borrador anterior.
5. En un borrador creado con las composiciones nuevas, modificar un consumo o precio particular y guardar. Después de registrar otra referencia, abrir **Revisar costos de referencia**: previsualizar, seleccionar sólo el cambio deseado y aplicar. Se conservan consumos, ajustes manuales y recargo; guardar no emite.
6. En **MAN — revisión de catálogo inicial** (anterior al complemento), el agregado se conserva. La revisión ofrece **Sustituir suministro histórico por composición BASE (cambio de receta separado)**, **desmarcado**. Sólo la aceptación expresa sustituye ese suministro. No se ofrece sustitución automática si se cambió su receta o agregado particular; las tarifas no reemplazan composiciones.
7. Emitir R1 antes de un cambio y R2 después de aceptar. Redescargar R1: mismo PDF, sin costos internos ni composición. El cambio de precios no altera la demanda física.
8. Comparar con **OBRADOR Y MOVILIDAD** (`B13`, directo) y **MENORES A 2m2** (`B170`, falta cotización de cal `PRECIOS!E12:F12`). Conservan su naturaleza y el faltante específico; no reciben materiales o ceros inventados.

Las referencias sin fecha muestran **Fecha no informada**. Conservan importes conocidos sin presentarlos como una cotización actual ni compararlos por una fecha técnica. Los factores numéricos explícitos de receta se documentan como factores económicos, no IVA ni rendimiento.

El original y el manifiesto usados en el complemento están fuera de Git. Comandos ejecutados con app manual detenida:

```bash
bash CEO_Catalogo_Local.sh inspect "$HOME/.local/state/ceo-construcciones-codex/sources/base.xlsx" "$HOME/.local/state/ceo-construcciones-codex/base-link-inventory.json"
bash CEO_Catalogo_Local.sh apply "$HOME/.local/state/ceo-construcciones-codex/base-link-inventory.json" "$HOME/.local/state/ceo-construcciones-codex/sources/base.xlsx" 5b67b22f03e425f49b1b0922ca575cf1245e9ceac7442b21dbd1e03b5b243e9e
```

La inspección es sin escritura; la aplicación se confirmó por comando explícito. Su reejecución conserva precios posteriores y ediciones; no requiere repetirla para arrancar. `node apps/web/scripts/base-links-manual-smoke.mjs` verifica los vínculos reales, crea una sola copia MAN si falta, revisa cinco anchos y descarta edición; no registra precios de prueba en el catálogo manual. Evidencia sensible en `base-link-manual/` privado. La prueba de propagación con precio nuevo se ejecuta en otra base aislada con `apps/api/scripts/verify-base-material-links.ts`; informe privado `base-link-real-verification.json`.

## Recorrido de aceptación manual

| Caso | Acción | Resultado esperado |
|---|---|---|
| 1. Cliente y obras | Gerencia: abrir MAN-CLI y las dos obras; crear otra obra con cliente | Relación persistida; el Jefe no puede abrir la obra ajena |
| 2. BASE y costo unitario | Nuevo presupuesto desde BASE; cantidades vacías y cero | Costo por unidad conocido visible; vacío pendiente, cero sin subtotal ni demanda; faltantes explícitos |
| 3. Cantidades y VARIOS | Sintético: cantidad 2; agregar actividad en VARIOS | Subtotal/totales actualizan sin perder foco; no se deducen insumos de directos |
| 4. Salida del editor | Modificar; breadcrumb, menú, Atrás/Adelante y logout; probar las tres decisiones | Cancelar conserva escrito/destino; guardar sale una vez; descartar no persiste; recarga/cierre usa aviso nativo |
| 5. Moneda/IVA | Cancelar cambio; luego confirmar y restaurar revisión | Cancelar deja todo igual; confirmar exige revisión sin convertir importes; restaurar recupera borrador anterior |
| 6. Composición y corralones | Agregar/reemplazar/quitar material; consumo/precio; comparar proveedores, Tab/Escape | Una capa modal; equivalencia explícita; sin duplicados; precio manual retira procedencia; maestro intacto |
| 7. Rentabilidad | Cambiar recargo final y comparar materiales | Cambia precio comercial; mismas cantidades de materiales y costo |
| 8. R1/R2/PDF | Emitir, modificar borrador y emitir de nuevo; abrir R1, historial y PDF | Dos revisiones, una referencia; R1 inmutable; PDF comercial sin costos, recargo ni composición interna |
| 9. Excel de precios | Archivo sintético, mapear, revisar inconsistencias, confirmar e intentar repetir | Vista previa no importa; confirmación persiste; idempotencia impide duplicación |
| 10. Abastecimiento | Nueva necesidad 100; pedido 40; OC 40; recepción parcial 20; consumo 5; transferencia aparte | Sin doble conteo; transferencia cambia ubicación, no consumo; OC sin aprobación obligatoria |
| 11. Administración | Acceder con su perfil; recibir OC general delegada; revisar importe/estado de factura | Alcance limitado; sin presupuestos, catálogo económico general ni obras ajenas |
| 12. Indicadores | Gerencia: cliente/obra/proveedor, emitir nueva revisión y exportar | No suma R1+R2 como dos presupuestos; filtros y exportación consistentes |

Revisar también móvil 360/390 y escritorio 1280/1440, teclado, estados de guardado, condiciones largas y PDF de varias páginas. Registrar caso, perfil, nombre del documento, acción, resultado observado y esperado. No adjuntar credenciales ni originales privados.

## Separación de resultados

Un error de edición, cálculo, permiso o integridad es un defecto de aplicación. Una partida histórica sin rendimiento/unidad verificada es una limitación específica de datos, detallada en [conciliación DG](DG-1153-RECONCILIACION.md); reconocer un aviso no vuelve exacta la demanda. La habilitación productiva, sus migraciones/datos y la aceptación operativa por CEO son posteriores y requieren su proceso autorizado.

La evidencia de esta pasada se registra en [aceptación](ACEPTACION-CIERRE-ETAPA-1.md) y [estado](ESTADO-CIERRE-ETAPA-1.md). Consultar allí el candidato validado y la integración; `release.json` acredita el binario local usado.

## Habilitación online autorizada — 05/11/2026

La misión posterior autorizó y ejecutó respaldo puntual, las siete migraciones pendientes, BASE/DG con vinculación PR15 y accesos/datos DEMO en el entorno online existente. El registro, límites históricos, accesos privados y smoke real del dominio están en [DEMO-ONLINE.md](DEMO-ONLINE.md). Esto no cambia el carácter exclusivamente local de las ejecuciones anteriores ni los controles de sus auxiliares.

## Recorrido UX transversal del candidato

Aplicar después de verificar el SHA/despliegue registrado en estado. Usar el dominio de [demo online](DEMO-ONLINE.md), sus credenciales privadas vigentes y registros nuevos **DEMO UX**; nunca precios BASE ni operaciones ajenas. No ejecutar seeds/runners contra online.

1. Clientes/Obras: escribir nombre/código con tildes, elegir una sugerencia y limpiar; la sugerencia filtra sin navegar.
2. Abrir un formulario: desplegar el selector sin escribir, buscar entidad, elegir y comprobar etiqueta/ID; Escape cierra primero opciones.
3. Actividades: buscar código/ítem/descripción combinado con rubro/estado.
4. Tabla: seleccionar página, todos los resultados del filtro, excluir una fila y paginar; exportar seleccionados. Cambiar filtro limpia la selección visiblemente.
5. Presupuesto propio: agregar varias actividades, revisar y confirmar; una repetida exige elección expresa. La línea anterior conserva cantidad/composición.
6. Stock en ubicación DEMO UX: Configurar mínimos, agregar materiales aun sin saldo; probar valores diferentes, 0, herencia y vacío sin cambios. Revisar antes de confirmar.
7. Con saldos DEMO UX propios: seleccionar materiales del mismo origen, preparar movimiento multilínea, ingresar cantidades y revisar. Confirmar una vez; los movimientos comparten identificador de lote.
8. Emitir presupuesto DEMO UX nuevo y descargar PDF V2. Descargar una R1 anterior para comprobar su presentación histórica conservada.
9. OC: nueva muestra ficticia sin comunicación comercial; revisar vista previa, destino, unidades/presentaciones y carácter público de notas. No emitir compras reales.
10. Inicio → Visión ejecutiva/Seguimiento físico: conservar filtros al abrir detalle, separar moneda/IVA y conciliar con Excel; repetir con otros perfiles sin ampliar permisos.

Reportar fallos con ruta, rol y entidad, sin adjuntar claves ni datos privados. Las limitaciones históricas siguen detalladas por registro; este incremento no completa las 76 composiciones parciales.

## Preparación local preservada

Si el entorno todavía no existe, `bash CEO_Preparar_Local.sh` comprueba el repositorio, Node/pnpm, Git y Docker local, conserva una copia recuperable fuera del árbol y prepara PostgreSQL exclusivo de pruebas. No instala dependencias, no aplica migraciones ni publica código. Cargar `source "$HOME/.local/state/ceo-construcciones-codex/local.env"` sólo para shells locales, sin imprimir su contenido. Los verificadores ocupan 3000/3001 y no deben competir con otro build. La aplicación manual usa 3100/3101 y su propia base persistente. No borrar bases ni reutilizar un contexto Docker remoto para desbloquear pruebas.

## ID 03 · PDF comercial e IVA (3.10 y 3.11)

Validación interna satisfactoria informada por el responsable del proyecto el 01/12/2026. El recorrido queda disponible para regresiones.

1. En una base local aislada, crear un borrador sintético con comitente y obra de prueba y domicilios diferentes. Usar una partida de 2,5 unidades a 4.000.000 por unidad, con recargo cero, para obtener un total de 10.000.000,00. Completar plazo, condiciones, exclusiones y observaciones con texto sintético de varias líneas.
2. Elegir ARS y **+ IVA** en **Moneda y tratamiento de IVA**. En **Presentación y PDF**, previsualizar y abrir el PDF. Verificar A4 vertical, logo horizontal, dirección de obra, fecha argentina y texto seleccionable. Confirmar seis columnas, rubros destacados y total `$ 10.000.000,00 + IVA`. Para repetir el caso con **IVA incluido** y **No especificado**, usar borradores separados con el mismo total. Verificar que sólo cambie la leyenda. Probar también USD y comprobar que se conserve la moneda informada.
3. Agregar una partida incluida y otra excluida. Verificar «Incluida en otra partida» y «No se cotiza», con celdas de cantidad e importe vacías. Revisar que el documento muestre los importes comerciales y que la composición, los costos internos y los proveedores queden fuera del texto y los metadatos. Agregar suficientes partidas y notas para continuar en varias páginas. Abrir todas las páginas y revisar los encabezados repetidos, el inicio de cada rubro con su primera partida y la continuidad de descripciones y notas.
4. Verificar que **EL PRESENTE PRESUPUESTO NO INCLUYE** contenga las exclusiones y que **NOTA** muestre plazo, condiciones y observaciones en ese orden. Emitir R1, guardar su PDF y volver a emitir el mismo borrador. Debe devolver la misma revisión. Cambiar una observación, emitir R2 y comparar el PDF de R1 byte a byte con el guardado. Si hay un antecedente sintético V1 o V2, comprobar también que conserve diseño y bytes, y que una nueva revisión con cambios use V3.

## ID 04 · Habilitación de precios pendientes en preproducción

El 01/12/2026 se comprobó en modo de sólo lectura que la API activa de `pre-produccion` sigue la rama `preproduccion` y usa el PostgreSQL privado de ese entorno. Las 11 migraciones aplicadas coinciden por checksum. Falta `20261130000100_purchase_order_pending_prices`, sin registro iniciado ni cambios parciales en las columnas. El SQL revisado admite `null` en `unitPrice` y agrega `priceEstimated` y `confirmedUnitPrice`. En PostgreSQL local se verificó la migración. En Railway falta acreditar un respaldo recuperable.

1. Identificar el servicio y volumen de PostgreSQL exclusivos de `pre-produccion`. Confirmar un respaldo reciente de ese volumen o un dump de esa base con restauración verificada en un destino aislado. Conservar la evidencia de recuperación.
2. En una sesión autorizada que alcance esa base, cargar la variable segura `DATABASE_URL` correspondiente y ejecutar desde la raíz `pnpm --filter @ceo/api exec prisma migrate status`. Verificar que la única migración pendiente sea `20261130000100_purchase_order_pending_prices` y que el historial y las columnas sigan sin aplicación parcial. Si cambia el estado observado, revisar la diferencia antes de escribir.
3. Con el destino, el respaldo y el SQL verificados, ejecutar `pnpm --filter @ceo/api db:deploy` y repetir `pnpm --filter @ceo/api exec prisma migrate status`. Confirmar que el historial quede al día y que el esquema admita `unitPrice = null`.
4. Con una OC sintética de preproducción, dejar Precio estimativo vacío, crear, comprobar `null` y emitir. Descargar el PDF, registrar una recepción parcial y probar **Actualizar precios** con Compras y Gerencia en OC sintéticas. Comparar los bytes del PDF emitido antes y después. Verificar que una cotización con precio vacío sea rechazada.

## ID 05 · Recepción móvil para Jefe de Obra (4.6, 4.7 y 7.4)

Con una OC sintética emitida y una obra asignada al Jefe, repetir a 390 y 360 px. Para validar también la recepción sin precio, usar una base con la migración del ID 04 aplicada.

1. Abrir **Recepciones**. Encontrar la OC por número, obra, destino, materiales y estado. Comprobar que falten las órdenes para obras ajenas y las destinadas al galpón o patio.
2. Abrir la OC. Comprobar el destino automático visible y la ausencia de controles económicos. Ingresar un remito y una cantidad parcial, dejando otro material vacío. Verificar el aviso al superar lo pendiente y el botón **Todo** por material.
3. Tocar **Revisar recepción** y comprobar remito, ubicación y cantidades. Confirmar. La orden queda en recepción parcial, aumenta el stock por lo recibido y el historial muestra remito y usuario. Reintentar la misma recepción si se pierde la respuesta y comprobar un único ingreso de stock.
4. Reabrir desde **Con recepción parcial** y tocar **Recibir todo lo pendiente**. Confirmar con un nuevo remito y comprobar el estado **Recibida**, ambas entregas en el historial y la ausencia de movimientos de consumo. Verificar que los controles se puedan tocar con la navegación móvil visible.
5. Repetir con Gerencia y Compras en sus destinos autorizados. Registrar el resultado del piloto con el responsable de CEO.

## ID 06 · Control individual de herramientas

Ampliación funcional posterior al PRD original, pendiente de aceptación operativa de CEO. Usar PostgreSQL local aislado y datos sintéticos.

1. Con Gerencia o Compras, abrir **Inventario → Herramientas** y registrar dos herramientas con el mismo nombre. Elegir el galpón como ubicación inicial. Comprobar los códigos `HER` distintos. Número de serie, marca o modelo, responsable y observaciones son opcionales.
2. Abrir una ficha y **Entregar** la herramienta en una obra asignada al Jefe, con «Juan Pérez» como responsable. Desde esa ficha, **Trasladar** a otra obra y verificar que el responsable se conserva si se deja el valor sugerido. **Devolver** al galpón con responsable vacío y verificar «Sin asignar».
3. Usar **Cambiar condición** para registrar «Mala» y agregar una observación. Confirmar que la ubicación se conserva. Revisar en el historial los estados anterior y nuevo, la operación, el actor, la fecha y hora y la observación. En el listado, filtrar por ubicación y condición y buscar por nombre o código.
4. Abrir la misma ficha en dos sesiones con gestión. Registrar un cambio en una y luego intentar registrar otro desde la ficha anterior. La segunda muestra el aviso y permite actualizar la ficha. Comprobar que sólo se agregó el movimiento confirmado.
5. Probar con el Jefe de Obra una herramienta en su obra asignada y otra en obra ajena. Verificar ficha e historial en la propia, ausencia de acciones de escritura y rechazo por URL directa de la ajena. Repetir el acceso a la sección con Cómputo y Administración restringida y confirmar el acceso restringido.
6. Repetir alta, movimientos y filtros a 390 y 360 px. Comparar el stock y los movimientos de materiales antes y después. Con una OC sintética, comprobar que Jefe de Obra sigue pudiendo registrar una recepción parcial en su obra.
7. En una base local que tenga sólo las 11 migraciones previas a ID 04, comprobar `503 FEATURE_NOT_ENABLED` para herramientas y ausencia de alta en la pantalla. Probar la recepción con una OC de precio explícito y confirmar que las funciones de precio pendiente conservan su rechazo controlado.

La migración aditiva de herramientas es `20261201000100_tool_assets`. La habilitación en Railway requiere revisión, autorización y respaldo recuperable verificado. El `migrate deploy` del árbol con ID 06 incluiría también la migración anterior de ID 04 si sigue pendiente. El procedimiento de ID 04 se refiere a su propio candidato y su habilitación sigue pendiente.

## ID 08 · Referencia interna BNA (3.8 y 3.11)

1. En una base local sintética, abrir un presupuesto en ARS como Gerencia o Cómputo. Con BNA disponible, comprobar la etiqueta «Banco Nación — Billetes» y comparar importe y fecha con la fila Dolar U.S.A, columna Venta. La fecha publicada puede corresponder al último día hábil. [Billetes en el Banco Nación](https://www.bna.com.ar/Personas)
2. Simular HTTP 403 de BNA y una respuesta válida de DolarApi. Comprobar la etiqueta «DolarApi (Ámbito Financiero)» y «Última actualización informada» con la fecha de esa fuente. Con ambas fuentes disponibles por separado, comprobar en escritorio y móvil el costo y el precio de venta aproximados en USD, redondeados al centavo, y los importes originales en ARS. [DolarApi](https://dolarapi.com/docs/argentina/ambito/)
3. Simular una falla de ambas fuentes y confirmar el aviso del HTTP 503 del endpoint. Guardar, previsualizar y emitir en los tres escenarios. Verificar que consultar la cotización no agrega revisiones y que el PDF histórico conserva sus bytes. En un presupuesto en USD, comprobar que se omiten la sección y la solicitud.
4. Confirmar que Compras, Jefe de Obra y Administración restringida reciben 403 al solicitar la cotización con sus sesiones.
5. En la próxima validación autorizada en preproducción, repetir la consulta con Gerencia o Cómputo. Correlacionar la respuesta con `bna_reference_failed` y, si se sirvió DolarApi, `bna_reference_fallback_used`. El 09/12/2026 a las 09:25:12 de Argentina, Railway registró HTTP 403 de BNA en `headers`. Queda pendiente comprobar DolarApi desde Railway. La caché conserva una cotización válida por 15 minutos o la falla de ambas fuentes por un minuto.

## ID 09 · Advertencia de cantidades de OC (3.12 y 4.4)

### Pedidos de materiales

1. Preparar una obra de prueba con una revisión de referencia de 100 kg. Como Jefe de Obra asignado, solicitar 150 kg. Comprobar el aviso junto al material y el exceso de 50 kg en «Revisá y confirmá» y «Enviar pedido». Confirmar que se creó un único pedido y que se mostraron sólo cantidades.
2. Con una cobertura previa de 80 kg, revisar 30 kg y verificar el previsto de 100 kg, cubierto de 80 kg, faltante de 20 kg y exceso de 10 kg. Volver a Materiales, editar a 20 kg y luego a 10,5 kg y confirmar que ambas cantidades quedan dentro del faltante. Probar 20,00000001 kg y comprobar un exceso de 0,00000001 kg.
3. Cambiar a una obra sin referencia. Verificar el mensaje de consulta pendiente y luego el de falta de referencia. Repetir con una referencia incompleta y simular un fallo de necesidades. Confirmar que se puede avanzar y enviar en todos los casos.

### Órdenes de compra

1. Preparar una obra con una revisión de referencia de 100 kg y una OC emitida por 80 kg. Como Compras o Gerencia, revisar una OC nueva de 30 kg. Comprobar previsto 100, comprado anteriormente 80, propuesto 30, total 110 y exceso 10 kg.
2. Confirmar y emitir. En el detalle, verificar que la OC se cuenta una sola vez y que se mantiene el precio pendiente cuando se dejó vacío. Anularla y comprobar que desaparece el aviso del detalle. Revisar que el PDF de proveedor conserva su presentación.
3. Comparar con 20 kg propuestos y verificar que el total de 100 kg queda dentro de lo previsto. Repetir con una recepción parcial y otra completa de la OC previa, un borrador ajeno y una OC anulada. La comparación cuenta la cantidad ordenada una vez por cada OC vigente.
4. Probar una obra sin referencia, un material sin previsto en una referencia completa, una referencia con composiciones incompletas y una compra general. Cambiar la referencia y volver a consultar. Simular un fallo de la comparación y confirmar que el alta y la emisión siguen disponibles.
5. Como Jefe de Obra, abrir una OC accesible de una obra asignada y comprobar la ausencia del control de cantidades y de importes. La consulta de comparación debe devolver 403 para ese perfil, Cómputo y Administración restringida.
6. Repetir la revisión de pedidos y de OC a 1440, 1280, 390 y 360 px. Comprobar que el aviso, los datos de cantidad y la acción de confirmación queden accesibles y que no haya desplazamiento horizontal.

La aceptación operativa de los ID 08 y 09 corresponde a CEO.

## Importaciones Excel y CSV (5.5)

1. Ingresar como Gerencia a **Administración → Importaciones**. Leer **¿Cómo preparar tu archivo Excel?**, que explica cómo usar **Datos** y **Contexto**, conservar los encabezados y pegar como valores. Verificar que la guía y **Orden recomendado de carga** sigan visibles al elegir Clientes, Obras históricas, Proveedores, Rubros, Materiales, Actividades de obra, Precios, OC abiertas o Stock inicial.
2. Seleccionar **Descargar plantilla Excel**. Leer **Contexto** para ver campos obligatorios, referencias y ejemplos. Completar **Datos** sin cambiar los encabezados. Usar formato de texto para códigos, CUIT y teléfonos, y números para cantidades y precios. Los ejemplos están en **Contexto** y sirven de guía para completar los datos propios.
3. Seleccionar **Importar archivo** con un XLSX o un CSV. Al guardar como CSV en español, usar UTF-8 y los encabezados de **Datos**. Se admite coma o punto y coma. Para archivos técnicos anteriores, usar la descarga secundaria **Descargar plantilla CSV técnica**. El límite administrativo de CSV es 1,5 MB. El de XLSX y el de los archivos cargados en el lector de listas de precios es 1 MB.
4. Verificar el nombre del archivo, la cantidad total, las filas válidas y los errores. La fila 1 de la vista previa es el primer renglón debajo del encabezado. Corregir en el archivo y volver a cargar si hay errores. Sustituir las fórmulas por valores explícitos. Abrir **Confirmar importación** y elegir **Cancelar** para conservar la revisión sin escribir datos, o **Importar** para aplicar el lote y ver el resultado.
5. Para **Rubros**, completar **Nombre** y dejar **Código** vacío si debe generarse al confirmar. Revisar que se indiquen los duplicados de código o nombre en el archivo y en el catálogo. Confirmar el lote válido antes de cargar los materiales o actividades que usan esos rubros.
6. Para **Materiales**, usar el símbolo exacto de la unidad, por ejemplo `kg`, o su código o nombre en el catálogo. Usar el código o nombre del rubro si corresponde. Dejar Código vacío para que se genere al confirmar. Verificar el aviso en la vista previa y revisar cualquier coincidencia con un nombre existente.
7. Para **Actividades de obra**, completar **Actividad**, **Rubro** y **Unidad**. Dejar **Código** vacío para generarlo al confirmar. El rubro y la unidad deben existir en el catálogo. Usar preferentemente el código exacto del rubro. También se admite el nombre si identifica un solo rubro. Si falta un rubro, cargarlo desde **Rubros** y volver a previsualizar el archivo de actividades. Resolver códigos repetidos y actividades duplicadas por nombre, rubro y unidad antes de confirmar. Verificar en el catálogo que el costo por unidad figure como **Pendiente**.

### Listas de precios

Desde **Administración → Importaciones → Precios**, **Catálogo → Costos → Importar Excel / CSV** o **Proveedores y precios → Importar Excel / CSV**, descargar la misma plantilla. Verificar que las instrucciones de precios indiquen que se pueden usar otras listas compatibles mediante asignación de columnas. Elegir proveedor, moneda (ARS o USD), base impositiva y fecha de vigencia de la lista. Si la referencia es histórica, indicar su fecha original.

Cargar el archivo y seleccionar **Revisar diferencias**. La plantilla asigna sus columnas automáticamente. Para otras listas compatibles, seleccionar la hoja y asignar las columnas. Una presentación se indica por el nombre o identificador exacto de una presentación existente y compatible. Con esa presentación, informar el precio por envase. Con la presentación vacía, informar el precio por unidad base.

Revisar los valores anterior y nuevo, la equivalencia y los errores antes de **Confirmar importación validada**. Gerencia puede usar los CSV técnicos de Precios desde Administración con los datos y vigencias de cada fila. Para el recorrido local con datos sintéticos, una bolsa de 25 kg a ARS 7210 equivale a ARS 288,40/kg y una a ARS 6629,93 equivale a ARS 265,1972/kg. Ambos valores son ilustrativos y se usan como referencias históricas.
