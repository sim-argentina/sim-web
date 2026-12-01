# Ventas y alquileres — guía de uso

Panel → **Ventas y alquileres** (solo administrador). Arriba están las cuatro secciones: **Ventas**,
**Presupuestos**, **Catálogo** y **Alquileres**.

Los importes se cargan tal como se acuerdan o se pagan. El único impuesto que calcula el módulo es
el **21 % de IVA donde marcás «Agregar IVA»**:
- **de compra**, en un producto o línea: el importe que cargaste no lo incluye y el costo pasa a ser
  base × 1,21;
- **de venta**, en el presupuesto o la venta: se suma aparte del precio sin IVA.

Es una referencia para presupuestar y cobrar, **no una liquidación de impuestos**: el IVA de compra
integra el costo (no se descuenta como crédito fiscal). Los productos pueden estar en **dólares**:
se pasan a pesos con el dólar blue venta de DolarHoy guardado en cada presupuesto. Este módulo no
está conectado a Finanzas: lo que se carga acá no aparece allá, ni al revés.

## 1. Cargar componentes y costos (Catálogo)

1. **Catálogo → Nueva categoría** (por ejemplo «PC», «Butaca», «Volante y pedales»).
2. En cada categoría, **Nueva opción**:
   - el nombre;
   - la **moneda** (pesos o dólares);
   - el **importe base** en esa moneda;
   - **«Agregar IVA (+21 %)»** si ese importe no incluye el IVA.

   Se ven el importe base, el IVA y el **costo total**. En dólares, también el equivalente en pesos
   con el dólar de referencia y qué cotización se usó.
3. Para actualizar un precio: **Editar** en la opción. Desmarcar el IVA vuelve a la base, que no
   cambia. Queda la **fecha del precio del producto**, distinta de la fecha de la cotización.
4. **El dólar de referencia** (arriba del catálogo):
   - es el blue venta de DolarHoy, con la fecha de publicación y la de consulta;
   - se actualiza solo cada 5 minutos mientras la pantalla está abierta, o con **Actualizar
     cotización**;
   - si DolarHoy no responde, se avisa y se muestra la última cotización válida como tal (nunca un
     valor inventado);
   - sin ninguna, los productos en dólares no se pueden pasar a pesos.
5. Lo que ya no se usa se **desactiva**; no se borra. «Mostrar lo desactivado» lo vuelve a mostrar.

Cambiar o desactivar algo del catálogo **no modifica** los presupuestos ya guardados: cada uno
conserva su copia de nombres, monedas, importes e IVA, y su propio dólar.

## 2. Armar un presupuesto con margen sobre la venta

1. **Presupuestos → Nuevo presupuesto**: referencia, cliente (opcional) y fecha.
2. **Del catálogo:**
   - marcá con las casillas todos los que quieras, de una o varias categorías;
   - **Agregar seleccionados (N)** los agrega juntos, con cantidad 1 (un doble toque no duplica);
   - se copian el nombre, la moneda, el importe y el IVA.

   **Concepto manual** agrega una línea libre. En cada línea se ajustan la cantidad, la moneda, el
   importe base y «Agregar IVA», sin tocar el catálogo.
3. **Dólar del presupuesto** (si hay líneas en dólares):
   - al guardar se fija **un** dólar para todas las líneas en dólares: el vigente de DolarHoy;
   - si DolarHoy no responde, se puede usar la última cotización válida, solo confirmándolo;
   - sin cotización, las líneas en dólares no se calculan (las de pesos sí).

   Después, el dólar de hoy **no lo cambia solo**. **Actualizar dólar del presupuesto** muestra la
   cotización nueva y el efecto en costos, precio y total, y al guardar se aplica a todas las líneas
   en dólares. Las líneas nuevas en dólares usan el dólar ya fijado.
4. **Traslado e instalación:**
   - lo que te cuestan;
   - cómo se cobran: «Incluido en el precio», o un importe fijo que se muestra aparte (0 = sin
     cargo).
5. **Margen objetivo** (empieza en 15 %). Es la ganancia sobre el **precio de venta sin IVA**, no un
   recargo sobre el costo: 15 % de margen con $ 850.000 de costos (con su IVA de compra, si lo
   tienen) da $ 1.000.000.
   - El **precio objetivo** se redondea hacia arriba al peso.
   - La **ganancia al margen objetivo** es ese precio menos los costos.
6. **Precio final SIN IVA** (opcional): si cobrás otro precio (redondeo, ajuste o lo que se acordó).
   Se ven la **diferencia respecto del precio objetivo**, la ganancia esperada y el margen
   resultante. Avisa si queda debajo del objetivo o a pérdida.
7. **«Agregar IVA a la venta (+21 %)»:**
   - separa **venta sin IVA**, **IVA de venta** y **total a cobrar al cliente**;
   - el IVA va una sola vez sobre todo el precio sin IVA, traslado e instalación incluidos;
   - no cambia la ganancia ni el margen.

   Ejemplo: $ 1.000.000 sin IVA + $ 210.000 de IVA = $ 1.210.000 a cobrar.
8. **Guardar**, y después **Marcar como enviado** cuando se lo mandes al cliente. Enviado se puede
   seguir editando. **Duplicar** sirve para armar uno parecido.

## 3. Registrar una venta y sus costos reales

1. En el presupuesto (borrador o enviado, con costos cargados): **Registrar venta**.
2. **Qué se carga:**
   - propone el precio final o, si no hay, el precio objetivo;
   - la **fecha de venta** (hoy o antes) y el **importe acordado SIN IVA**;
   - **«Agregar IVA a la venta»** (viene como en el presupuesto y se puede cambiar hasta el primer
     cobro): se ven el IVA y el **total a cobrar**;
   - si ya hubo, el anticipo cobrado (con su IVA) y los costos ya pagados, que pueden cargarse
     también después.
3. **Antes de confirmar** se ven la ganancia esperada (acordado − costos estimados) y la diferencia
   respecto del precio objetivo. Si el importe no cubre los costos, avisa «Venta a pérdida».
4. **Registrar venta:**
   - el presupuesto pasa a **vendido** y queda de solo lectura;
   - la venta guarda una copia de los costos estimados (y su IVA de compra), el precio objetivo, el
     precio final y el dólar del presupuesto;
   - un doble toque o un reintento no la duplican.
5. **En la ficha de la venta** (Ventas → la venta):
   - **Registrar costo** por cada gasto real (compra de equipos, flete, instalación…);
   - **Registrar cobro** por cada pago del cliente, con su IVA. Los cobros y el pendiente van contra
     el total con IVA. Cada cobro muestra su parte de venta y de IVA, y al cobrar todo el IVA cierra
     exacto. Ejemplo: de $ 1.210.000, un anticipo de $ 605.000 deja $ 605.000 pendientes ($ 500.000
     de venta y $ 105.000 de IVA cobrados);
   - ese reparto no se guarda: se calcula con el total actual (21/121 de cada cobro). Si después se
     ajusta el importe acordado, lo cobrado no cambia y el reparto puede moverse un centavo por el
     redondeo;
   - **con el primer cobro, el IVA de venta queda fijo**: ya no se puede agregar ni quitar, porque
     los cobros se registraron contra ese total. El importe acordado sí se sigue ajustando (con
     motivo si baja). Si el IVA quedó mal: anulá los cobros (quedan en el historial), cambiá el IVA
     y volvé a registrarlos;
   - un movimiento mal cargado no se edita: **Corregir** (anula el anterior con un motivo y carga el
     bueno) o **Anular** (con motivo).

## 4. Cargar un evento de alquiler

1. **Alquileres → Nuevo evento**: nombre, cliente (opcional), fecha (puede ser futura), lugar,
   cantidad de simuladores, importe acordado y notas.
2. **Costo estimado:**
   - «Sin estimación» si no lo calculaste;
   - «Con costo estimado» si lo calculaste: puede ser $ 0, que no es lo mismo que no estimar;
   - solo los eventos con estimación se comparan con lo esperado.
3. **Crear evento.** Después, en su ficha, los cobros (anticipo, saldo) y los costos reales (flete,
   personal, viáticos) igual que en una venta.

## 5. Finalizar con saldo y registrar cobros posteriores

Sirve igual para ventas y eventos.

- **Finalizar** = terminó y los **costos reales están completos**. No hace falta haber cobrado todo:
  - el **pendiente de cobro** sigue a la vista;
  - el resultado pasa de provisional a **final**.
- **Después de finalizar:**
  - los cobros se siguen registrando, corrigiendo o anulando **sin reabrir**;
  - para agregar, corregir o anular un **costo**, o cambiar los datos, primero **Reabrir**;
  - el resultado vuelve a ser provisional hasta finalizar de nuevo.
- **Bajar el importe acordado** pide el motivo (un descuento o un ajuste real) y queda en «Cambios
  del importe acordado». No puede quedar por debajo de lo ya cobrado.
- **Anular:**
  - exige un motivo y no tener cobros ni costos vigentes (anulalos antes);
  - se conserva el historial;
  - una venta anulada devuelve su presupuesto a enviado, para corregirlo y volver a venderlo;
  - la venta anulada conserva sus referencias.

## 6. Interpretar los resúmenes

Los listados de **Ventas** y **Alquileres** tienen arriba las tarjetas, que suman **exactamente lo
listado** (con los filtros elegidos).

- **Período:** elige las operaciones por su **fecha** (de venta o del evento). Cobrado y costos son
  todo lo cargado en esas operaciones, aunque el movimiento tenga otra fecha: no es la caja del
  mes (eso está en Finanzas).
- **Acordado, cobrado y pendiente:** cuánto se pactó, cuánto entró y cuánto falta. El pendiente
  aclara cuánto es de operaciones ya finalizadas.
- **Costos reales:** lo cargado como costo.
- **Resultado final:** acordado − costos reales de las **finalizadas**, con su margen. No depende de
  lo cobrado.
- **Resultado provisional:** lo mismo para las **en curso**. Puede cambiar, porque depende de los
  costos registrados hasta el momento.
- **Contra lo esperado:** resultado final − ganancia esperada, **solo** en las finalizadas con
  estimación. En curso todavía no se compara.
- **Solo en ventas:**
  - **Venta sin IVA, IVA de venta y total al cliente**, por separado. El resultado y los márgenes
    usan la venta sin IVA; el cobrado y el pendiente, el total con IVA. Con IVA, el total cobrado
    aclara cuánto es **cobrado sin IVA**. Todo en pesos: los dólares ya se pasaron con el dólar de
    cada presupuesto.
  - **Diferencia respecto del precio objetivo:** Σ acordado − Σ precio objetivo de todas las ventas
    listadas. Puede venir de negociación, redondeo o ajustes.
  - **Contra el margen objetivo:** resultado final − ganancia al margen objetivo, solo de las
    finalizadas.
- **Anuladas:** se ven con el filtro «Anuladas» y **nunca suman**. Los presupuestos sin venta no
  aparecen en Ventas.

Por qué el margen no garantiza la ganancia: el porcentaje se fija sobre **costos estimados**; el
resultado real depende de los **costos reales**, del precio acordado y de que se cargue todo lo que
se gastó.
