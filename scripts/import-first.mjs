import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { query, literal } from "./cloud.mjs";

const path = process.argv[2];
assert.ok(path, "请传入既有报价台的 SQLite 文件路径");
const source = new DatabaseSync(path, {readOnly: true});
const rows = source.prepare("SELECT * FROM quotes ORDER BY id").all();
source.close();
assert.ok(rows.length > 0, "既有报价台至少须包含一条记录");
assert.equal(new Set(rows.map(row => row.week)).size, 1);
for (const row of rows) {
  row.params = JSON.parse(row.params);
  row.updated_at = new Date(row.updated_at.replace(" ", "T") + "Z").toISOString();
  if (row.quoted_data_version !== row.data_version) {
    row.quote = null;
    row.quoted_data_version = null;
  }
}
const columns = Object.keys(rows[0]).map(key => '"' + key.replaceAll('"', '""') + '"').join(",");
const input = "jsonb_populate_recordset(NULL::quote_desk.quotes, " + literal(JSON.stringify(rows)) + "::jsonb)";
const result = await query(`BEGIN;
  LOCK TABLE quote_desk.quotes IN SHARE ROW EXCLUSIVE MODE;
  INSERT INTO quote_desk.quotes (${columns}) SELECT ${columns} FROM ${input}
  ON CONFLICT (week, sku, region) DO NOTHING;
  DO $check$ BEGIN
    IF EXISTS (SELECT * FROM ${input} EXCEPT SELECT * FROM quote_desk.quotes) THEN
      RAISE EXCEPTION '目标记录与来源有差异，已取消本次导入';
    END IF;
  END $check$;
  SELECT setval(pg_get_serial_sequence('quote_desk.quotes','id'), (SELECT MAX(id) FROM quote_desk.quotes));
  SELECT COUNT(*) AS verified FROM ${input} i JOIN quote_desk.quotes q ON q.id=i.id;
  COMMIT;`);
assert.equal(Number(result.at(-1).verified), rows.length);
console.log("已逐字段核对 " + rows.length + " 条记录");
