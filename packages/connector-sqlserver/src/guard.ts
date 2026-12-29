/**
 * What permissions do not stop. With these functions a read leaves the server or reads its files:
 * they open another connection and run there the text given to them (which can write), or read a
 * file of the machine. Every text that names them is rejected, also inside a text or a comment:
 * comments do not split a name, so there is no other way to write it.
 */
const OUTSIDE =
  /open(query|rowset|datasource)|fn_trace_gettable|fn_xe_file_target_read_file|fn_get_audit_file|fn_dblog|fn_dump_dblog/i;

export function reachesOutside(sql: string): boolean {
  return OUTSIDE.test(sql);
}
