import handler from "./handler.mjs";
import { statements } from "./statements.mjs";
const operations = new Map(Object.entries(statements).map(([name, operation]) => [operation.sql, name]));

const DB = {
  prepare(sql) {
    const operation = operations.get(sql);
    if (!operation) throw new Error("未登记的报价台操作");
    return { bind(...args) {
      async function execute() {
        const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
        const base = Deno.env.get("SUPABASE_URL");
        const response = await fetch(base + "/rest/v1/rpc/yq_desk_" + operation, {
          method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify(Object.fromEntries(args.map((value, index) => ["p" + (index + 1), value]))),
        });
        if (!response.ok) {
          const error = new Error("数据库请求失败");
          error.code = (await response.json().catch(() => ({}))).code;
          throw error;
        }
        return response.json();
      }
      return {
        async first() { return (await execute())[0] ?? null; },
        async all() { return { results: await execute() }; },
      };
    } };
  },
};

Deno.serve((request) => {
  const path = new URL(request.url).pathname.replace(/^\/(?:functions\/v1\/)?desk(?=\/|$)/, "") || "/";
  return handler.fetch(request, { DB, pathname: path, origin: QUOTE_PUBLIC_ORIGIN });
});
