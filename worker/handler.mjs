import { statements } from "./statements.mjs";
import { ASSETS, calculate, feeKeys } from "./assets.generated.mjs";
const costKeys = ["boxPrice", "boxWeightKg", "finishedWeightKg", "overRate", "lossRate", "materials", "processing", ...feeKeys];
const initialParams = {
  overRate: 10, lossRate: 10, materials: 0.50, processing: 0.20,
  warehouse: 1, business: 1, headquarters: 1, logistics: 1,
  contract: 4, tax: 1, promotion: 1, penalty: 1,
};
const queueLimit = 250;
const assistantCookie = "__Host-yq-assistant";
const sessionSeconds = 400 * 24 * 60 * 60;
const validSecret = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const memberRole = (level) => level === "owner" ? "owner" : level === "quote" ? "quoter" : "assistant";

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function respond(body, status = 200, headers = {}) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers },
  });
}

const toHex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const newSecret = () => toHex(crypto.getRandomValues(new Uint8Array(32)));
const hashSecret = async (value) => toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));

function assistantSecret(request) {
  const prefix = assistantCookie + "=";
  return request.headers.get("Cookie")?.split(";").map((value) => value.trim())
    .find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

function sessionHeader(value, seconds) {
  return { "Set-Cookie": `${assistantCookie}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}` };
}

async function getRole(request, env) {
  const secret = assistantSecret(request);
  if (validSecret(secret)) {
    const session = await env.DB.prepare(statements.session_role.sql).bind(await hashSecret(secret)).first();
    if (session) return memberRole(session.access_level);
  }
  throw new RequestError(401, "请使用一次性邀请链接登录");
}

function weekValue(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RequestError(400, "请选择一个有效的周一日期");
  }
  const time = new Date(value + "T00:00:00Z");
  if (!Number.isFinite(time.valueOf()) || time.toISOString().slice(0, 10) !== value || time.getUTCDay() !== 1) {
    throw new RequestError(400, "请选择一个有效的周一日期");
  }
  return value;
}

function fields(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError(400, "数据格式不正确");
  return value;
}

function text(value, label, max, required = true) {
  if (value == null && !required) return "";
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) {
    throw new RequestError(400, `${label}需填写有效文字，最多 ${max} 字`);
  }
  return value.trim();
}

function amount(value, label, min = 0, max = 100000000) {
  if (value == null || value === "") return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new RequestError(400, `${label}数值无效`);
  }
  return value;
}

function integer(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new RequestError(400, "记录编号或版本无效");
  return value;
}

function entry(value) {
  const row = fields(value);
  const input = fields(row.params ?? {});
  const params = {};
  for (const key of costKeys) {
    if (Object.hasOwn(input, key)) {
      params[key] = amount(input[key], "成本参数", key === "boxWeightKg" ? 0.000001 : 0,
        feeKeys.includes(key) ? 100 : ["overRate", "lossRate"].includes(key) ? 99.999999 : undefined);
    }
  }
  return {
    sku: text(row.sku, "商品编码", 64),
    name: text(row.name, "商品名称", 160),
    region: text(row.region, "竞价区域", 100, false),
    system_price: amount(row.systemPrice, "系统价格"),
    previous_quote: amount(row.previousQuote, "上周报价"),
    params,
  };
}

function priceQuote(value) {
  const row = fields(value);
  const price = amount(row.price, "本周报价", 0.01);
  if (price === null) throw new RequestError(400, "请填写本周报价");
  return {
    id: integer(row.id),
    sku: text(row.sku, "商品编码", 64),
    region: text(row.region, "竞价区域", 100, false),
    dataVersion: integer(row.dataVersion),
    price,
  };
}

function checkList(list, normalize, identify) {
  if (!Array.isArray(list) || !list.length || list.length > queueLimit) {
    throw new RequestError(400, `一次可提交 1 至 ${queueLimit} 条`);
  }
  const rows = list.map((row, index) => {
    try {
      return normalize(row);
    } catch (error) {
      if (error instanceof RequestError) throw new RequestError(400, `第 ${index + 1} 条，${error.message}`);
      throw error;
    }
  });
  if (new Set(rows.map(identify)).size !== rows.length) {
    throw new RequestError(400, "本次提交中有重复记录，请核对商品编码与区域");
  }
  return rows;
}

function costOf(params) {
  return calculate({ ...params, fees: params }).values.fullCost;
}

function mapRow(row) {
  const params = row.params;
  const cost = costOf(params);
  const noQuote = row.no_quote === 1;
  const status = noQuote ? "不报价" : row.quote !== null ? "已报价" : cost === null ? "缺成本" : "待报价";
  return {
    id: row.id, sku: row.sku, name: row.name, region: row.region, version: row.version, dataVersion: row.data_version,
    systemPrice: row.system_price, previousQuote: row.previous_quote, quote: noQuote ? null : row.quote, noQuote,
    params, cost, status, updatedAt: new Date(row.updated_at).toISOString(),
  };
}

async function workspaceIdOf(env) {
  const read = () => env.DB.prepare(statements.workspace_token.sql).bind(1).first();
  const existing = await read();
  if (existing) return existing.token;
  // 首次访问时生成。并发创建由主键保证只有一行，随后统一读取。
  await env.DB.prepare(statements.create_workspace.sql).bind(1, newSecret().slice(0, 32)).first();
  return (await read()).token;
}

async function requireWorkspace(body, env) {
  if (!body.workspaceId || body.workspaceId !== (await workspaceIdOf(env))) {
    throw new RequestError(409, "清单已切换。请刷新页面后按商品编码重新填写。");
  }
}

async function bodyOf(request, env) {
  if (request.headers.get("Origin") !== (env.origin ?? new URL(request.url).origin)) throw new RequestError(403, "请在报价台内操作");
  if (!request.headers.get("Content-Type")?.startsWith("application/json")) {
    throw new RequestError(415, "请提交 JSON 数据");
  }
  const reader = request.body?.getReader();
  const maxBytes = 400000;
  const decoder = new TextDecoder();
  let length = 0;
  let contents = "";
  if (reader) {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new RequestError(413, "内容过大，请分批提交");
      }
      contents += decoder.decode(chunk.value, { stream: true });
    }
  }
  try {
    return fields(JSON.parse(contents + decoder.decode()));
  } catch {
    throw new RequestError(400, "提交内容格式不正确");
  }
}

async function redeemInvite(request, env) {
  const { token } = await bodyOf(request, env);
  if (!validSecret(token)) throw new RequestError(400, "邀请链接格式不正确");
  const secret = newSecret();
  const [invitationHash, sessionHash] = await Promise.all([hashSecret(token), hashSecret(secret)]);
  const record = await env.DB.prepare(statements.claim_invite.sql).bind(sessionHash, invitationHash).first();
  if (!record) throw new RequestError(410, "这个邀请已领取、撤销或过期。请向报价人索取新邀请");
  return respond({ role: memberRole(record.access_level) }, 200, sessionHeader(secret, sessionSeconds));
}

async function logoutAssistant(request, env) {
  await bodyOf(request, env);
  const secret = assistantSecret(request);
  if (validSecret(secret)) {
    await env.DB.prepare(statements.end_session.sql).bind(await hashSecret(secret)).first();
  }
  return respond({ ok: true }, 200, sessionHeader("", 0));
}

function mapInvitation(row) {
  return {
    id: row.id, label: row.label, status: row.status, level: row.access_level,
    expiresAt: row.status === "已登录" && row.session_expires_at == null ? null : new Date(row.session_expires_at ?? row.invitation_expires_at).toISOString(),
  };
}

async function manageInvites(request, env, url) {
  if (await getRole(request, env) !== "owner") throw new RequestError(403, "邀请由管理员管理");
  if (url.pathname === "/api/assistant-access" && request.method === "GET") {
    const list = await env.DB.prepare(statements.active_invites.sql).bind().all();
    return respond({ invitations: list.results.map(mapInvitation) });
  }
  if (url.pathname === "/api/assistant-access" && request.method === "POST") {
    const body = await bodyOf(request, env);
    const label = text(body.label, "同事称呼", 50);
    const level = body.level ?? "entry";
    if (level !== "entry" && level !== "quote") throw new RequestError(400, "请选择录入员或报价员");
    const token = newSecret();
    const row = await env.DB.prepare(statements.add_invite.sql).bind(label, await hashSecret(token), level).first();
    return respond({ invitation: mapInvitation({ ...row, status: "待领取" }), token }, 201);
  }
  const revoke = /^\/api\/assistant-access\/(\d+)\/revoke$/.exec(url.pathname);
  if (revoke && request.method === "POST") {
    await bodyOf(request, env);
    const row = await env.DB.prepare(statements.revoke_invite.sql).bind(integer(Number(revoke[1]))).first();
    if (!row) throw new RequestError(404, "邀请或登录已撤销");
    return respond({ id: row.id });
  }
  throw new RequestError(404, "未找到该操作");
}

async function api(request, env, url) {
  if (request.method === "POST" && url.pathname === "/api/assistant-session") return redeemInvite(request, env);
  if (request.method === "POST" && url.pathname === "/api/assistant-session/logout") return logoutAssistant(request, env);
  if (url.pathname === "/api/assistant-access" || url.pathname.startsWith("/api/assistant-access/")) {
    return manageInvites(request, env, url);
  }
  const role = await getRole(request, env);
  if (url.pathname === "/api/queue" && request.method === "GET") {
    const week = weekValue(url.searchParams.get("week"));
    const [workspaceId, result] = await Promise.all([
      workspaceIdOf(env),
      env.DB.prepare(statements.week_queue.sql).bind(week).all(),
    ]);
    return respond({ role, workspaceId, rows: result.results.map(mapRow) }, 200, sessionHeader(assistantSecret(request), sessionSeconds));
  }

  if (url.pathname === "/api/entries" && request.method === "POST") {
    const body = await bodyOf(request, env);
    await requireWorkspace(body, env);
    const week = weekValue(body.week);
    const rows = checkList(body.rows, entry, (row) => JSON.stringify([row.sku, row.region]));
    const result = await env.DB.prepare(statements.add_entries.sql).bind(JSON.stringify(rows), week, week, JSON.stringify(initialParams)).all();
    return respond({ added: result.results.length, skipped: rows.length - result.results.length });
  }

  const skipMatch = /^\/api\/entries\/(\d+)\/no-quote$/.exec(url.pathname);
  if (skipMatch && request.method === "POST") {
    if (role !== "owner" && role !== "quoter") throw new RequestError(403, "本周报价由报价员标记");
    const body = await bodyOf(request, env);
    await requireWorkspace(body, env);
    if (typeof body.noQuote !== "boolean") throw new RequestError(400, "数据格式不正确");
    const result = await env.DB.prepare(statements.mark_quote.sql).bind(body.noQuote ? 1 : 0, integer(Number(skipMatch[1])), integer(body.version)).first();
    if (!result) throw new RequestError(409, "这条记录已更新。请检查最新清单");
    return respond({ row: mapRow(result) });
  }

  const entryMatch = /^\/api\/entries\/(\d+)$/.exec(url.pathname);
  if (entryMatch && request.method === "PATCH") {
    const body = await bodyOf(request, env);
    await requireWorkspace(body, env);
    const id = integer(Number(entryMatch[1]));
    const version = integer(body.version);
    const row = entry(body);
    const current = await env.DB.prepare(statements.entry.sql).bind(id).first();
    if (!current) throw new RequestError(404, "未找到该 SKU");
    const params = JSON.stringify({ ...current.params, ...row.params });
    const result = await env.DB.prepare(statements.edit_entry.sql).bind(row.sku, row.name, row.region, row.system_price, row.previous_quote, params, row.sku, row.region, id, version).first();
    if (!result) throw new RequestError(409, "这条记录已更新，或商品编码和区域已存在。请检查最新清单");
    return respond({ row: mapRow(result) });
  }

  if (url.pathname === "/api/quotes" && request.method === "POST") {
    if (role !== "owner" && role !== "quoter") throw new RequestError(403, "本周报价由报价员保存");
    const body = await bodyOf(request, env);
    await requireWorkspace(body, env);
    const week = weekValue(body.week);
    const rows = checkList(body.rows, priceQuote, (row) => row.id);
    const current = await env.DB.prepare(statements.check_quotes.sql).bind(week, JSON.stringify(rows)).all();
    const currentById = new Map(current.results.map((row) => [row.id, row]));
    const changedIdentity = "商品编码或竞价区域已变更";
    const missingCost = "缺成本，请补齐资料";
    const reasons = new Map();
    const applicable = [];
    for (const row of rows) {
      const currentRow = currentById.get(row.id);
      if (!currentRow || currentRow.sku !== row.sku || currentRow.region !== row.region) {
        reasons.set(row.id, changedIdentity);
      } else if (costOf(currentRow.params) === null) {
        reasons.set(row.id, missingCost);
      } else if (row.dataVersion !== currentRow.data_version) {
        reasons.set(row.id, "成本资料已更新，请重新确认");
      } else if (currentRow.no_quote === 1) {
        reasons.set(row.id, "已标记不报价");
      } else {
        applicable.push({ ...row, dataVersion: currentRow.data_version });
      }
    }
    const saved = applicable.length ? await env.DB.prepare(statements.save_quotes.sql).bind(JSON.stringify(applicable), week).all() : { results: [] };
    const ids = saved.results.map((row) => row.id);
    const success = new Set(ids);
    return respond({
      saved: ids,
      savedRows: saved.results.map(mapRow),
      skipped: rows.filter((row) => !success.has(row.id)).map((row) => ({
        id: row.id, sku: row.sku, reason: reasons.get(row.id) ?? "资料刚更新，请重试保存",
      })),
    });
  }

  throw new RequestError(404, "未找到该操作");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (env.pathname) url.pathname = env.pathname;
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(request, env, url);
      } catch (error) {
        if (error instanceof RequestError) return respond({ error: error.message }, error.status);
        if (error.code === "23505") return respond({ error: "商品编码和区域已存在" }, 409);
        console.error(error.name);
        return respond({ error: "暂时无法同步，请稍后重试" }, 500);
      }
    }
    if (url.pathname === "/quick") return Response.redirect(new URL("/functions/v1/desk/quick/", url), 302);
    const assetPath = url.pathname === "/quick/index.html" ? "/quick/" : url.pathname;
    const asset = Object.hasOwn(ASSETS, assetPath) ? ASSETS[assetPath] : null;
    if (!asset) return new Response("未找到页面", { status: 404 });
    const contents = asset.binary ? Uint8Array.from(atob(asset.body), (byte) => byte.charCodeAt(0)) : asset.body;
    return new Response(request.method === "HEAD" ? null : contents, {
      headers: {
        "Content-Type": asset.type,
        ...(url.pathname === "/quote-template.xlsx" ? {
          "Content-Disposition": `attachment; filename="quote-template.xlsx"; filename*=UTF-8''${encodeURIComponent("煜谦报价台-导入模板.xlsx")}`,
        } : {}),
        "Cache-Control": assetPath === "/" ? "no-store" : "no-cache",
        "Content-Security-Policy": "default-src 'self'; img-src 'self'; frame-ancestors 'self' https://chatgpt.com; object-src 'none'; base-uri 'none'; form-action 'self'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
};
