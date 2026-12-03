import { readFile } from "node:fs/promises";
import { statements } from "../worker/statements.mjs";
import { query } from "./cloud.mjs";
const upgrade = process.argv.includes("--permanent-access");
const file = upgrade ? "../db/permanent-access.sql" : "../db/init.sql";
const parts = ["BEGIN;", await readFile(new URL(file, import.meta.url), "utf8")];
for (const [name, {types, sql}] of Object.entries(statements)) {
  if (upgrade && !["session_role","claim_invite","active_invites"].includes(name)) continue;
  const fn = "public.yq_desk_" + name;
  const signature = fn + "(" + types.join(",") + ")";
  const declarations = types.map((type, index) => "p" + (index + 1) + " " + type);
  let index = 0;
  const statement = sql.replaceAll("?", () => "$" + ++index);
  if (index !== types.length) throw new Error("SQL 参数不一致 " + name);
  parts.push(`CREATE OR REPLACE FUNCTION ${fn}(${declarations.join(",")}) RETURNS jsonb
    LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, quote_desk, pg_temp AS $body$
    WITH changed AS (${statement})
    SELECT COALESCE(jsonb_agg(to_jsonb(changed)), '[]'::jsonb) FROM changed;
    $body$;
    REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION ${signature} TO service_role;`);
}
parts.push("NOTIFY pgrst, 'reload schema'; COMMIT;");
await query(parts.join("\n"));
console.log("已安装报价台表结构和服务端操作");
