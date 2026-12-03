import assert from "node:assert/strict";
import test from "node:test";
import worker from "../worker/handler.mjs";
import { localDatabase } from "../local.mjs";
import { intakeRows, intakeSheet, intakeWorkbook } from "../web/intake.js";

const previewEnv = {};
const origin = "https://quotes.example.invalid";
const week = "2026-11-30";
const january = "2027-01-04";
const sample = {
  sku: "00123", name: "演示 SKU", region: "区域甲", systemPrice: 10.8, previousQuote: 9.8,
  params: { boxPrice: 24, boxWeightKg: 2, finishedWeightKg: 0.5 },
};

async function fixture(t) {
  const DB = await localDatabase();
  t.after(() => DB.close());
  const env = { ...previewEnv, DB };
  const cookies = {};
  for (const [role, level] of Object.entries({owner: "owner", quoter: "quote", assistant: "entry"})) {
    const { randomBytes, createHash } = await import("node:crypto");
    const token = randomBytes(32).toString("hex");
    const digest = createHash("sha256").update(token).digest("hex");
    await DB.prepare("INSERT INTO assistant_access (label,access_level,invitation_hash,invitation_expires_at) VALUES (?, ?, ?, now() + interval '10 minutes')").bind(role,level,digest).first();
    const claim = await worker.fetch(new Request(origin + "/api/assistant-session", {method:"POST", headers:{Origin:origin,"Content-Type":"application/json"}, body:JSON.stringify({token})}), env);
    assert.equal((await claim.json()).role, role);
    cookies[role] = claim.headers.get("set-cookie").split(";")[0];
  }
  const identityHeaders = role => ({ Cookie: cookies[role] });
  const first = await worker.fetch(new Request(origin + "/api/queue?week=" + week, { headers: identityHeaders("owner") }), env);
  const { workspaceId } = await first.json();
  const make = (path, { role = "owner", method = "GET", body, headers, database = DB } = {}) => {
    const request = new Request(origin + "/api/" + path, {
      method,
      headers: {
        ...(role ? identityHeaders(role) : {}),
        ...(body ? { Origin: origin, "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    });
    return worker.fetch(request, { ...env, DB: database });
  };
  const add = (rows, selected = week) => make("entries", { role: "assistant", method: "POST", body: { workspaceId, week: selected, rows } });
  const queue = async (role = "owner", selected = week) => (await make(`queue?week=${selected}`, { role })).json();
  const quote = (rows, role = "owner") => make("quotes", { role, method: "POST", body: { workspaceId, week, rows } });
  const edit = (row, changes) => make(`entries/${row.id}`, { role: "assistant", method: "PATCH", body: { ...row, ...changes, workspaceId } });
  return { DB, make, add, queue, quote, edit, workspaceId };
}

const quoteLine = ({ id, sku, region, dataVersion }, price) => ({ id, sku, region, dataVersion, price });

test("the root service worker URL clears old caches instead of returning 404", async () => {
  const response = await worker.fetch(new Request(origin + "/sw.js"), { ...previewEnv });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /javascript/);
  const body = await response.text();
  assert.match(body, /caches\.delete/);
  assert.match(body, /unregister\(\)/);
  assert.doesNotMatch(body, /addEventListener\("fetch"/);
});

test("Excel paste preserves text SKU, groups and typed percentages", () => {
  const rows = intakeRows(
    "商品编码\t商品名称\t竞价区域\t系统价格\t上周报价\r\n00123\t\"演示\t商品\"\t区域甲\t10.80\t",
    "商品编码\t原箱价格\t原箱重量kg\t成品规格kg\t溢秤率\n00123\t1,234.50\t12\t0.5\t2.4%",
  );
  assert.deepEqual(rows, [{
    sku: "00123", name: "演示\t商品", region: "区域甲", systemPrice: 10.8, previousQuote: null,
    params: { boxPrice: 1234.5, boxWeightKg: 12, finishedWeightKg: 0.5, overRate: 2.4 },
  }]);
  assert.throws(() => intakeRows("00123\t示例", "商品编码\t原箱价格\n00123\t9\n00123\t10"), /多套参数/);
});

test("the workbook's raw logistics fraction is converted without rounding", () => {
  const source = [["商品编码", "商品名称"], ["00123", "演示"]];
  const cost = [["商品编码", "物流费率/单位", "溢秤率", "原箱重量kg"], ["00123", "2.5E-2", "0.05", "0"]];
  const [row] = intakeSheet(source, cost, true);
  assert.deepEqual(row.params, { overRate: 5, logistics: 2.5, boxWeightKg: null });
  assert.throws(() => intakeSheet(source, cost), /须带 %/);
  assert.throws(() => intakeRows("00123\t演示", "商品编码\t损耗率\n00123\t0.05"), /损耗率.*须带 %/);
});

test("workbook intake reports the source row for a name without a SKU code", () => {
  const header = ["商品编码", "商品名称"];
  const missing = Object.assign(["", "无编码商品"], { sourceRow: 35 });
  const result = intakeWorkbook([header, ["00123", "演示商品"], missing], []);
  assert.deepEqual(result.missingCodes, [35]);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].sku, "00123");
});

test("two roles share a queue, batch quotations and preserve region and week boundaries", async (t) => {
  const { add, queue, quote } = await fixture(t);
  assert.deepEqual(await (await add([sample, { ...sample, region: "区域乙" }])).json(), { added: 2, skipped: 0 });
  assert.deepEqual(await (await add([{ ...sample, name: "另一个名称" }])).json(), { added: 0, skipped: 1 });
  const { rows } = await queue();
  assert.equal(rows[0].sku, "00123");
  assert.equal(rows[0].name, sample.name);
  assert.equal(rows[1].region, "区域乙");
  assert.equal(rows[0].status, "待报价");
  const expectedCost = (6 + 2 * (6 / 0.90 - 6) + 0.50 + 0.20) / (1 - 0.11);
  assert.ok(Math.abs(rows[0].cost - expectedCost) < 1e-10);
  const prices = rows.map((row, i) => quoteLine(row, 10 + i));
  assert.equal((await quote(prices, "assistant")).status, 403);
  const batch = await (await quote(prices)).json();
  assert.deepEqual(batch.saved, rows.map((row) => row.id));
  assert.deepEqual(batch.skipped, []);
  assert.deepEqual(batch.savedRows.map((row) => [row.id, row.quote, row.status]), prices.map(({ id, price }) => [id, price, "已报价"]));
  assert.deepEqual((await queue("assistant")).rows.map((row) => [row.status, row.quote]), [["已报价", 10], ["已报价", 11]]);
  assert.deepEqual((await queue("assistant", january)).rows, []);
});

test("cost edits invalidate old drafts and confirmed prices", async (t) => {
  const { add, queue, quote, edit } = await fixture(t);
  await add([sample, { ...sample, sku: "00234" }]);
  const { rows: [first, second] } = await queue();
  assert.equal((await edit(first, { params: { boxPrice: 28 } })).status, 200);
  assert.equal((await edit(first, { name: "旧版本" })).status, 409);
  const batch = await (await quote([quoteLine(first, 15), quoteLine(second, 15)])).json();
  assert.deepEqual(batch.saved, [second.id]);
  assert.deepEqual(batch.skipped.map(row => row.id), [first.id]);
  let rows = (await queue()).rows;
  assert.equal(rows[0].quote, null);
  assert.equal(rows[0].params.boxPrice, 28);
  await edit(rows[1], { params: { boxPrice: 30 } });
  rows = (await queue()).rows;
  assert.equal(rows[1].quote, null);
  assert.equal(rows[1].status, "待报价");
  const updated = await (await quote([quoteLine(rows[1], 16)], "quoter")).json();
  assert.deepEqual(updated.saved, [second.id]);
  assert.deepEqual(updated.skipped, []);
  assert.equal(updated.savedRows[0].quote, 16);
  assert.equal((await queue()).rows[1].quote, 16);
});

test("the last save wins for the same week, SKU and region without adding a row", async (t) => {
  const { add, queue, quote } = await fixture(t);
  await add([sample]);
  const { rows: [first] } = await queue();
  await quote([quoteLine(first, 11)]);
  let rows = (await queue()).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quote, 11);
  await quote([quoteLine(rows[0], 12.5)]);
  rows = (await queue()).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quote, 12.5);
  assert.equal(rows[0].status, "已报价");
});

test("old pages and drafts cannot write to a replacement database that reuses row IDs", async (t) => {
  const original = await fixture(t);
  const replacement = await fixture(t);
  await original.add([sample]);
  await replacement.add([sample]);
  const { workspaceId, rows: [draftRow] } = await original.queue();
  const { workspaceId: newWorkspace, rows: [newRow] } = await replacement.queue();
  assert.notEqual(workspaceId, newWorkspace);
  assert.equal(draftRow.id, newRow.id);
  const oldQuote = { week, rows: [quoteLine(draftRow, 15)] };
  assert.equal((await replacement.make("quotes", { method: "POST", body: oldQuote })).status, 409);
  assert.equal((await replacement.make("quotes", { method: "POST", body: { ...oldQuote, workspaceId } })).status, 409);
  assert.equal((await replacement.make(`entries/${draftRow.id}`, {
    method: "PATCH", body: { ...draftRow, workspaceId },
  })).status, 409);
  assert.equal((await replacement.make("entries", {
    method: "POST", body: { week, rows: [sample], workspaceId },
  })).status, 409);
  assert.equal((await replacement.queue()).rows[0].quote, null);
});

test("a batch skips changed codes and regions while saving intact rows", async (t) => {
  const { add, queue, quote, edit } = await fixture(t);
  await add([sample, { ...sample, sku: "00234" }, { ...sample, sku: "00345" }]);
  const { rows: [first, second, third] } = await queue();
  assert.equal((await edit(first, { sku: "00456" })).status, 200);
  assert.equal((await edit(second, { region: "区域丙" })).status, 200);
  const result = await (await quote([first, second, third].map((row) => quoteLine(row, 15)))).json();
  assert.deepEqual(result.saved, [third.id]);
  assert.deepEqual(result.skipped.map(({ id, sku }) => [id, sku]), [[first.id, first.sku], [second.id, second.sku]]);
  assert.deepEqual((await queue()).rows.map((row) => [row.status, row.quote]), [
    ["待报价", null], ["待报价", null], ["已报价", 15],
  ]);
});

test("previous SKU setup carries forward, with a fresh box price required", async (t) => {
  const { add, queue, quote, edit } = await fixture(t);
  await add([{ ...sample, params: { ...sample.params, lossRate: 0, logistics: 3.25 } }]);
  await add([{ ...sample, params: {} }], january);
  const { rows: [future] } = await queue("owner", january);
  assert.equal(future.params.boxPrice, null);
  assert.equal(future.params.boxWeightKg, 2);
  assert.equal(future.params.lossRate, 0);
  assert.equal(future.params.logistics, 3.25);
  assert.equal(future.status, "缺成本");
  const { rows: [row] } = await queue();
  assert.equal((await edit(row, { params: { boxPrice: null } })).status, 200);
  const { rows: [missing] } = await queue();
  assert.equal(missing.cost, null);
  assert.deepEqual(await (await quote([quoteLine(missing, 10)])).json(),
    { saved: [], savedRows: [], skipped: [{ id: missing.id, sku: missing.sku, reason: "缺成本，请补齐资料" }] });
  assert.equal((await edit(missing, { params: { boxPrice: 0 } })).status, 200);
  assert.ok((await queue()).rows[0].cost > 0);
});

test("a concurrent cost edit cannot invalidate the server's cost check before saving", async (t) => {
  const { DB, add, edit, make, queue, workspaceId } = await fixture(t);
  await add([sample, { ...sample, sku: "00234" }]);
  const { rows: [first, second] } = await queue();
  const database = {
    prepare(sql) {
      const statement = DB.prepare(sql);
      if (!sql.includes("quoted_data_version = data_version")) return statement;
      return {
        bind(...params) {
          const bound = statement.bind(...params);
          return {
            async all() {
              assert.equal((await edit(first, { params: { boxPrice: null } })).status, 200);
              return bound.all();
            },
          };
        },
      };
    },
  };
  const response = await make("quotes", {
    method: "POST", database, body: { workspaceId, week, rows: [quoteLine(first, 15), quoteLine(second, 15)] },
  });
  const result = await response.json();
  assert.deepEqual(result.saved, [second.id]);
  assert.deepEqual(result.skipped.map(({ id }) => id), [first.id]);
  assert.deepEqual((await queue()).rows.map((row) => [row.status, row.quote]), [["缺成本", null], ["已报价", 15]]);
});

test("anonymous and non-member requests cannot read a queue; same-week duplicates are validated", async (t) => {
  const { make, add } = await fixture(t);
  assert.equal((await make(`queue?week=${week}`, { role: null })).status, 401);
  assert.equal((await make(`queue?week=${week}`, {
    role: null, headers: { "oai-authenticated-user-email": "unlisted@example.invalid" },
  })).status, 401);
  assert.equal((await make("entries", {
    method: "POST", body: { week, rows: [sample] }, headers: { Origin: "https://different.example.invalid" },
  })).status, 403);
  assert.equal((await make("queue?week=2026-11-31")).status, 400);
  assert.equal((await add([sample, sample])).status, 400);
});

test("an assistant without a ChatGPT identity can claim a link once and gets assistant-only permissions", async (t) => {
  const { DB, make, workspaceId } = await fixture(t);
  const create = await make("assistant-access", { method: "POST", body: { label: "演示助理" } });
  assert.equal(create.status, 201);
  const { token, invitation } = await create.json();
  assert.match(token, /^[a-f0-9]{64}$/);
  assert.equal(invitation.status, "待领取");
  assert.equal(invitation.level, "entry");
  const before = await DB.prepare("SELECT invitation_hash FROM assistant_access WHERE id = ?").bind(invitation.id).first();
  assert.notEqual(before.invitation_hash, token);
  assert.equal((await make("assistant-session", {
    role: null, method: "POST", body: { token }, headers: { Origin: "https://unrelated.example.invalid" },
  })).status, 403);
  const claim = () => make("assistant-session", { method: "POST", role: null, body: { token, level: "quote" } });
  const claims = await Promise.all([claim(), claim()]);
  assert.deepEqual(claims.map((res) => res.status).sort(), [200, 410]);
  const accepted = claims.find((res) => res.ok);
  const cookie = accepted.headers.get("set-cookie");
  assert.match(cookie, /^__Host-yq-assistant=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
  assert.equal(accepted.headers.get("cache-control"), "no-store");
  const headers = { Cookie: cookie.split(";")[0] };
  const loggedIn = { role: null, headers };
  assert.equal((await (await make(`queue?week=${week}`, loggedIn)).json()).role, "assistant");
  assert.equal((await make("entries", { ...loggedIn, method: "POST", body: { workspaceId, week, rows: [sample] } })).status, 200);
  assert.equal((await make("assistant-access", loggedIn)).status, 403);
  assert.equal((await make("quotes", { ...loggedIn, method: "POST", body: { week, rows: [] } })).status, 403);
  const list = await (await make("assistant-access")).json();
  assert.equal(list.invitations[0].status, "已登录");
  assert.equal(list.invitations[0].expiresAt, null);
  const refresh = await make("queue?week=" + week, loggedIn);
  assert.ok(refresh.headers.get("set-cookie") === cookie);
  assert.deepEqual(Object.keys(list.invitations[0]).sort(), ["expiresAt", "id", "label", "level", "status"]);
  assert.equal((await make(`assistant-access/${invitation.id}/revoke`, { method: "POST", body: {} })).status, 200);
  assert.equal((await make(`queue?week=${week}`, loggedIn)).status, 401);
  assert.ok(!(await (await make("assistant-access")).json()).invitations.some(i => i.id === invitation.id));
});

test("a quotation invitation grants access to save prices without managing invitations", async (t) => {
  const { add, make, queue, workspaceId } = await fixture(t);
  await add([sample]);
  const { rows: [row] } = await queue();
  const invite = (level) => make("assistant-access", { method: "POST", body: { label: "演示报价员", level } });
  assert.equal((await invite("owner")).status, 400);
  const { invitation, token } = await (await invite("quote")).json();
  assert.equal(invitation.level, "quote");
  const claimed = await make("assistant-session", { method: "POST", role: null, body: { token } });
  assert.deepEqual(await claimed.json(), { role: "quoter" });
  const headers = { Cookie: claimed.headers.get("set-cookie").split(";")[0] };
  const colleague = { role: null, headers };
  assert.equal((await (await make(`queue?week=${week}`, colleague)).json()).role, "quoter");
  const quotation = await make("quotes", {
    ...colleague, method: "POST", body: { workspaceId, week, rows: [quoteLine(row, 13.25)] },
  });
  const quoted = await quotation.json();
  assert.deepEqual(quoted.saved, [row.id]);
  assert.deepEqual(quoted.skipped, []);
  assert.equal(quoted.savedRows[0].status, "已报价");
  assert.equal((await queue()).rows[0].quote, 13.25);
  assert.equal((await make("assistant-access", colleague)).status, 403);
  assert.equal((await make("assistant-access", { ...colleague, method: "POST", body: { label: "测试", level: "quote" } })).status, 403);
});

test("revoked and expired links cannot be claimed, and logout invalidates the device session", async (t) => {
  const { DB, make } = await fixture(t);
  const create = async () => (await make("assistant-access", { method: "POST", body: { label: "演示助理" } })).json();
  const claim = (token) => make("assistant-session", { method: "POST", role: null, body: { token } });
  const revoked = await create();
  await make(`assistant-access/${revoked.invitation.id}/revoke`, { method: "POST", body: {} });
  assert.equal((await claim(revoked.token)).status, 410);
  const expired = await create();
  await DB.prepare(`
    UPDATE assistant_access SET invitation_expires_at = now() - interval '1 day' WHERE id = ? RETURNING id
  `).bind(expired.invitation.id).first();
  assert.equal((await claim(expired.token)).status, 410);
  assert.ok(!(await (await make("assistant-access")).json()).invitations.some(i => i.id === expired.invitation.id));
  const joined = await claim((await create()).token);
  const headers = { Cookie: joined.headers.get("set-cookie").split(";")[0] };
  const exit = await make("assistant-session/logout", { role: null, method: "POST", headers, body: {} });
  assert.equal(exit.status, 200);
  assert.match(exit.headers.get("set-cookie"), /Max-Age=0$/);
  assert.equal((await make(`queue?week=${week}`, { role: null, headers })).status, 401);
});

test("a code marked as no-quote is excluded from saving, can be restored, and needs quote permission", async (t) => {
  const { add, queue, quote, make, workspaceId } = await fixture(t);
  await add([sample, { ...sample, sku: "00234" }]);
  const { rows: [first, second] } = await queue();
  const mark = (row, noQuote, role = "owner") => make(`entries/${row.id}/no-quote`, {
    role, method: "POST", body: { workspaceId, version: row.version, noQuote },
  });
  assert.equal((await mark(first, true, "assistant")).status, 403);
  const marked = await (await mark(first, true)).json();
  assert.equal(marked.row.status, "不报价");
  assert.equal(marked.row.noQuote, true);
  assert.equal((await mark(first, false)).status, 409);
  const result = await (await quote([quoteLine(first, 15), quoteLine(second, 15)])).json();
  assert.deepEqual(result.saved, [second.id]);
  assert.deepEqual(result.skipped.map(({ id, reason }) => [id, reason]), [[first.id, "已标记不报价"]]);
  const restored = await (await mark(marked.row, false, "quoter")).json();
  assert.equal(restored.row.status, "待报价");
  assert.equal((await queue()).rows[0].quote, null);
});

test("the migrations create the full schema with its constraints", async () => {
  const DB = await localDatabase();
  const columns = await DB.prepare("select column_name from information_schema.columns where table_schema=current_schema() and table_name='quotes'").bind().all();
  assert.ok(columns.results.some(column => column.column_name === 'no_quote'));
  const invalid = async (sql) => {
    try { await DB.prepare(sql).bind().all(); return false; } catch { return true; }
  };
  assert.equal(await invalid("INSERT INTO quotes (week, sku, name, region, params) VALUES ('2026-11-30', 'X', 'x', '', 'not json')"), true);
  assert.equal(await invalid("INSERT INTO quotes (week, sku, name, region, params, no_quote) VALUES ('2026-11-30', 'X', 'x', '', '{}', 2)"), true);
  assert.equal(await invalid("INSERT INTO assistant_access (label, invitation_expires_at, access_level) VALUES ('x', '2030-01-01', 'admin')"), true);
  assert.equal(await invalid("INSERT INTO workspace_identity (id, token) VALUES (2, 't')"), true);
  await DB.close();
});
