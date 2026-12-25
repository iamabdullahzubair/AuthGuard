// Capture the public objects used by the running release before applying DDL.
// Compare inside the same transaction so a failed check rolls the DDL back.
export async function schemaSnapshot(client) {
  const { rows } = await client.query(`
    WITH relations AS (
      SELECT c.oid, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m')
    )
    SELECT 'relation' AS kind, relname AS name, oid::text AS definition, false AS blocks_insert
      FROM relations
    UNION ALL
    SELECT 'column', r.relname||'.'||a.attname,
      concat_ws('|',a.attnum,format_type(a.atttypid,a.atttypmod),a.attnotnull,
        a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid)),
      a.attnotnull AND d.oid IS NULL AND a.attidentity=''
      FROM relations r JOIN pg_attribute a ON a.attrelid=r.oid
      LEFT JOIN pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      WHERE a.attnum>0 AND NOT a.attisdropped
    UNION ALL
    SELECT 'constraint',r.relname||'.'||c.conname,pg_get_constraintdef(c.oid),true
      FROM relations r JOIN pg_constraint c ON c.conrelid=r.oid
    UNION ALL
    SELECT 'index',r.relname||'.'||i.indexrelid::regclass,pg_get_indexdef(i.indexrelid),i.indisunique
      FROM relations r JOIN pg_index i ON i.indrelid=r.oid
    UNION ALL
    SELECT 'trigger',r.relname||'.'||t.tgname,pg_get_triggerdef(t.oid),true
      FROM relations r JOIN pg_trigger t ON t.tgrelid=r.oid WHERE NOT t.tgisinternal
    UNION ALL
    SELECT 'function',p.oid::regprocedure::text,pg_get_functiondef(p.oid),false
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.prokind IN ('f','p')
  `);
  return new Map(rows.map((row) => [row.kind + ' ' + row.name, row]));
}

export function checkCompatibility(before, after) {
  for (const [key, old] of before) {
    if (after.get(key)?.definition !== old.definition) {
      throw new Error('Rollback compatibility check failed for ' + key);
    }
  }
  for (const [key, row] of after) {
    if (row.blocks_insert && !before.has(key) && before.has('relation ' + row.name.split('.')[0])) {
      throw new Error('New restriction on existing writes: ' + key);
    }
  }
}
