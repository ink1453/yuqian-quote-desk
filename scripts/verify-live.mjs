import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { cloudConfig } from "./cloud.mjs";
import { remoteQuery } from "./remote.mjs";
const [week, expectedCount] = process.argv.slice(2);
assert.match(week ?? "", /^\d{4}-\d{2}-\d{2}$/, "请传入周一日期 YYYY-MM-DD");
assert.match(expectedCount ?? "", /^\d+$/, "请传入预期清单条数");
const { base } = cloudConfig();
const origin = new URL(base).origin;
const token = randomBytes(32).toString("hex");
const hash = createHash("sha256").update(token).digest("hex");
const response = await fetch(base);
assert.equal(response.status, 200);
assert.match(response.headers.get("content-type"), /^text\/html/);
assert.match(await response.text(), /煜谦报价台/);
for (const asset of ["team.js","team.css","quick/","quick/app.js","quote-template.xlsx"]) {
  assert.equal((await fetch(base + asset)).status,200,asset);
}
async function api(path, body, cookie) {
  const headers = {Origin: origin, "Content-Type":"application/json"};
  if (cookie) headers.Cookie = cookie;
  return fetch(base + "api/" + path, {method: body ? "POST" : "GET", headers, body:body && JSON.stringify(body)});
}
const queue = "queue?week=" + week;
assert.equal((await api(queue)).status,401);
const [{id}] = await remoteQuery(`INSERT INTO quote_desk.assistant_access(label, access_level, invitation_hash, invitation_expires_at)
  VALUES ('部署验证','owner','${hash}',now()+interval '5 minutes') RETURNING id`);
try {
  const login = await api("assistant-session", {token});
  assert.equal(login.status, 200, "管理员领取");
  assert.equal((await login.json()).role, "owner");
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie, "浏览器会话 Cookie");
  const result = await api(queue, null, cookie);
  assert.equal(result.status, 200);
  assert.ok(result.headers.get("set-cookie")?.includes("Max-Age=34560000"));
  const access = await (await api("assistant-access", null, cookie)).json();
  assert.equal(access.invitations.find(row => row.id === id).expiresAt, null);
  const {rows,role} = await result.json();
  assert.equal(role,"owner");
  assert.equal(rows.length, Number(expectedCount));
  assert.equal(new Set(rows.map(({ sku, region }) => JSON.stringify([sku, region]))).size, Number(expectedCount));
  assert.equal((await api("assistant-session",{token})).status,410);
  assert.equal((await api("assistant-session/logout",{},cookie)).status,200);
  assert.equal((await api(queue,null,cookie)).status,401);
  console.log("线上页面、资源、匿名权限、管理员领取、清单条数、二次领取和退出通过");
} finally {
  await remoteQuery("DELETE FROM quote_desk.assistant_access WHERE id=" + Number(id));
}
