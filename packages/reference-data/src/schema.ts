/**
 * Las tablas de los datos de referencia: una sola lista, que usan el generador y todos los
 * destinos. `personal` marca las columnas con datos de personas (inventadas), las que sirven
 * para probar el enmascarado.
 */

/**
 * `decimal` tiene los decimales de la moneda base y `numeric`, los que traiga cada valor (otra
 * moneda, un tipo de cambio). `decimal`, `numeric` y `date` viajan como texto en su forma única, para no pasar por coma flotante ni por
 * la zona del equipo; `datetime` es un instante en UTC.
 */
export type ColumnType =
  | "text"
  | "integer"
  | "decimal"
  | "numeric"
  | "boolean"
  | "date"
  | "datetime";

export type Value = string | number | boolean | null;
export type Row = readonly Value[];

export interface Column {
  readonly name: string;
  readonly type: ColumnType;
  readonly nullable: boolean;
  readonly personal: boolean;
}

export interface Table {
  readonly name: string;
  readonly columns: readonly Column[];
  /** Vacía cuando la tabla trae filas repetidas a propósito. */
  readonly primaryKey: readonly string[];
}

/** `nombre:tipo`, con `?` si admite nulo y `!` si es un dato personal. */
function table(name: string, primaryKey: string, columns: string): Table {
  return {
    name,
    primaryKey: primaryKey === "" ? [] : primaryKey.split(" "),
    columns: columns.split(" ").map((spec) => {
      const [column = "", rest = ""] = spec.split(":");
      return {
        name: column,
        type: rest.replace(/[?!]/g, "") as ColumnType,
        nullable: rest.includes("?"),
        personal: rest.includes("!"),
      };
    }),
  };
}

export const TABLES = {
  calendario: table(
    "calendario",
    "fecha",
    "fecha:date anio_comercial:integer periodo_comercial:integer semana_comercial:integer semanas_del_anio:integer dia_semana:integer fecha_364_dias_antes:date fecha_misma_semana_anio_anterior:date? feriado:text? evento:text? minutos_del_dia:integer",
  ),
  cadenas: table("cadenas", "cadena_id", "cadena_id:integer nombre:text"),
  marcas: table("marcas", "marca_id", "marca_id:integer nombre:text"),
  tiendas: table(
    "tiendas",
    "tienda_id",
    "tienda_id:integer codigo:text nombre:text ciudad:text region:text abre:date cierra:date?",
  ),
  tiendas_cadena: table(
    "tiendas_cadena",
    "tienda_id desde",
    "tienda_id:integer cadena_id:integer desde:date hasta:date?",
  ),
  remodelaciones: table(
    "remodelaciones",
    "tienda_id desde",
    "tienda_id:integer desde:date hasta:date",
  ),
  canales: table(
    "canales",
    "canal_id",
    "canal_id:integer nombre:text con_tienda:boolean admite_descuento_boleta:boolean admite_devolucion:boolean admite_nota_credito:boolean comision_por_mil:integer",
  ),
  subcategorias: table(
    "subcategorias",
    "subcategoria_id",
    "subcategoria_id:integer subcategoria:text categoria:text departamento:text",
  ),
  productos: table(
    "productos",
    "producto_id",
    "producto_id:integer codigo:text nombre:text marca_id:integer subcategoria_id:integer? precio_lista:decimal imagen_url:text? descripcion:text?",
  ),
  variantes: table(
    "variantes",
    "variante_id",
    "variante_id:integer producto_id:integer sku:text color:text? medida:text?",
  ),
  colecciones: table("colecciones", "coleccion_id", "coleccion_id:integer nombre:text"),
  productos_coleccion: table(
    "productos_coleccion",
    "producto_id desde",
    "producto_id:integer coleccion_id:integer desde:date hasta:date?",
  ),
  clientes: table(
    "clientes",
    "cliente_id",
    "cliente_id:integer nombre:text! correo:text?! telefono:text?! documento:text?! nacimiento:date?!",
  ),
  empleados: table(
    "empleados",
    "empleado_id",
    "empleado_id:integer tienda_id:integer nombre:text! correo:text! documento:text! sueldo_base:decimal!",
  ),
  ventas: table(
    "ventas",
    "venta_id",
    "venta_id:text tipo:text canal_id:integer tienda_id:integer? vendido_en:datetime fecha_negocio:date hora_local:integer venta_origen_id:text? cliente_id:integer? empleado_id:integer? descuento_boleta:decimal total:decimal cargado_en:datetime",
  ),
  venta_lineas: table(
    "venta_lineas",
    "venta_id linea",
    "venta_id:text linea:integer tipo:text canal_id:integer tienda_id:integer? fecha_negocio:date variante_id:integer producto_id:integer marca_id:integer unidades:integer precio_unitario:decimal descuento_linea:decimal descuento_boleta:decimal importe_neto:decimal cargado_en:datetime",
  ),
  presupuestos: table(
    "presupuestos",
    "mes cadena marca",
    "mes:date cadena:text marca:text importe:decimal unidades:integer cargado_en:datetime",
  ),
  // Sin llave: trae cargas repetidas a propósito.
  trafico: table(
    "trafico",
    "",
    "tienda:text fecha:date hora:integer visitas:integer? cargado_en:datetime",
  ),
  dotacion: table(
    "dotacion",
    "codigo_tienda fecha hora",
    "codigo_tienda:text fecha:date hora:integer personas:integer horas_trabajadas:text? cargado_en:datetime",
  ),
  inventario: table(
    "inventario",
    "fecha tienda_id variante_id",
    "fecha:date tienda_id:integer variante_id:integer existencias:integer cargado_en:datetime",
  ),
  cargas: table(
    "cargas",
    "fuente fecha",
    "fuente:text fecha:date estado:text filas:integer cargado_hasta:datetime?",
  ),
  usuarios_prueba: table("usuarios_prueba", "correo", "correo:text! nombre:text! rol:text"),
  permisos_prueba: table(
    "permisos_prueba",
    "correo atributo valor",
    "correo:text! atributo:text valor:text",
  ),
  // La venta en el exterior (ADR 0219): otras horas locales y otras monedas.
  monedas: table("monedas", "codigo", "codigo:text nombre:text decimales:integer"),
  sucursales_exterior: table(
    "sucursales_exterior",
    "sucursal_id",
    "sucursal_id:integer codigo:text nombre:text moneda:text desfase_minutos:integer desfase_verano_minutos:integer?",
  ),
  tipos_cambio: table("tipos_cambio", "fecha moneda", "fecha:date moneda:text por_unidad:numeric"),
  pedidos_exterior: table(
    "pedidos_exterior",
    "pedido_id",
    "pedido_id:text sucursal_codigo:text vendido_en:datetime fecha_local:date hora_local:integer moneda:text? producto_codigo:text? unidades:integer importe:numeric cargado_en:datetime",
  ),
} as const satisfies Record<string, Table>;

export type TableName = keyof typeof TABLES;

export const TABLE_NAMES = Object.keys(TABLES) as TableName[];
