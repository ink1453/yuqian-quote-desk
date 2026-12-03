import assert from "node:assert/strict";
let serve;
globalThis.Deno = { serve: fn => { serve = fn; } };
import { readFile } from "node:fs/promises";
const bundle = await readFile("supabase/functions/desk/index.ts", "utf8");
await import("data:text/javascript;base64," + Buffer.from(bundle).toString("base64"));
const base = "https://example.invalid/functions/v1/desk/";
const home = await serve(new Request(base));
assert.equal(home.status, 200);
assert.equal(home.headers.get("cache-control"), "no-store");
const script = (await home.text()).match(/src="(\/functions\/v1\/desk\/team\.js\?v=[a-f0-9]{16})"/);
assert.ok(script, "首页应加载带版本号的报价台脚本");
const team = await serve(new Request(new URL(script[1], base)));
assert.equal(team.status, 200);
assert.match(await team.text(), /长期有效/);
for (const path of ["brand.png", "quick/", "quote-template.xlsx"]) {
  const response = await serve(new Request(base + path));
  assert.equal(response.status, 200, path);
}
