/**
 * Lo que los permisos no frenan. Con estas funciones una lectura sale del servidor o lee sus
 * archivos: abren otra conexión y corren allí el texto que se les dé (que puede escribir), o leen
 * un archivo de la máquina. Se rechaza todo texto que las nombre, también dentro de un texto o un
 * comentario: los comentarios no parten un nombre, así que no hay otra forma de escribirlo.
 */
const OUTSIDE =
  /open(query|rowset|datasource)|fn_trace_gettable|fn_xe_file_target_read_file|fn_get_audit_file|fn_dblog|fn_dump_dblog/i;

export function reachesOutside(sql: string): boolean {
  return OUTSIDE.test(sql);
}
