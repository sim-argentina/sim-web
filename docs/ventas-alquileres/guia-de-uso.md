# Ventas y alquileres — guía de uso

Panel → **Ventas y alquileres** (solo administrador). Arriba están las cuatro secciones: **Ventas**,
**Presupuestos**, **Catálogo** y **Alquileres**.

Los importes se cargan tal como se acuerdan o se pagan: el módulo **no calcula ni discrimina
impuestos**. Usá el mismo criterio para costos y precios (todo con IVA o todo sin IVA). Este módulo
no está conectado a Finanzas: lo que se carga acá no aparece allá, ni al revés.

## 1. Cargar componentes y costos (Catálogo)

1. **Catálogo → Nueva categoría** (por ejemplo «PC», «Butaca», «Volante y pedales»).
2. En cada categoría, **Nueva opción**: el nombre y su **costo** (lo que te cuesta a vos).
3. Para actualizar un costo: **Editar** en la opción. Queda la fecha de actualización.
4. Lo que ya no se usa se **desactiva**; no se borra. «Mostrar lo desactivado» lo vuelve a mostrar.

Cambiar o desactivar algo del catálogo **no modifica** los presupuestos ya guardados: cada uno
conserva su copia de nombres y costos.

## 2. Armar un presupuesto con margen sobre la venta

1. **Presupuestos → Nuevo presupuesto**: referencia, cliente (opcional) y fecha.
2. **Del catálogo** agrega una opción (copia su costo); **Concepto manual** agrega una línea libre.
   En cada línea se ajustan la cantidad y el costo.
3. **Traslado e instalación:**
   - lo que te cuestan;
   - cómo se cobran: «Incluido en el precio», o un importe fijo que se muestra aparte (0 = sin
     cargo).
4. **Margen objetivo** (empieza en 15 %). Es la ganancia sobre el **precio total de venta**, no un
   recargo sobre el costo: 15 % de margen con $ 850.000 de costos da $ 1.000.000.
   - El **precio objetivo** se redondea hacia arriba al peso.
   - La **ganancia al margen objetivo** es ese precio menos los costos.
5. **Precio final** (opcional): si cobrás otro precio (redondeo, ajuste o lo que se acordó). Se ven
   la **diferencia respecto del precio objetivo**, la ganancia esperada y el margen resultante.
   Avisa si queda debajo del objetivo o a pérdida.
6. **Guardar**, y después **Marcar como enviado** cuando se lo mandes al cliente. Enviado se puede
   seguir editando. **Duplicar** sirve para armar uno parecido.

## 3. Registrar una venta y sus costos reales

1. En el presupuesto (borrador o enviado, con costos cargados): **Registrar venta**.
2. **Qué se carga:**
   - propone el precio final o, si no hay, el precio objetivo;
   - la **fecha de venta** (hoy o antes) y el **importe acordado**;
   - si ya hubo, el anticipo cobrado y los costos ya pagados, que pueden cargarse también después.
3. **Antes de confirmar** se ven la ganancia esperada (acordado − costos estimados) y la diferencia
   respecto del precio objetivo. Si el importe no cubre los costos, avisa «Venta a pérdida».
4. **Registrar venta:**
   - el presupuesto pasa a **vendido** y queda de solo lectura;
   - la venta guarda una copia de los costos estimados, el precio objetivo y el precio final;
   - un doble toque o un reintento no la duplican.
5. **En la ficha de la venta** (Ventas → la venta):
   - **Registrar costo** por cada gasto real (compra de equipos, flete, instalación…);
   - **Registrar cobro** por cada pago del cliente;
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
  - **Diferencia respecto del precio objetivo:** Σ acordado − Σ precio objetivo de todas las ventas
    listadas. Puede venir de negociación, redondeo o ajustes.
  - **Contra el margen objetivo:** resultado final − ganancia al margen objetivo, solo de las
    finalizadas.
- **Anuladas:** se ven con el filtro «Anuladas» y **nunca suman**. Los presupuestos sin venta no
  aparecen en Ventas.

Por qué el margen no garantiza la ganancia: el porcentaje se fija sobre **costos estimados**; el
resultado real depende de los **costos reales**, del precio acordado y de que se cargue todo lo que
se gastó.
