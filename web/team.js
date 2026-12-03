import { costFields, entryFields, feeFields, intakeRows, intakeWorkbook, readValue } from "./intake.js";
import { workbookTables } from "./xlsx.js";
import { setupAccess } from "./access.js";
import { isQuoteDate, quoteDateOfWeek } from "./week-picker.js";

const $ = (id) => document.getElementById(id);
const money = new Intl.NumberFormat("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });
const formatMoney = (value) => value === null || value === undefined ? "—" : "¥" + money.format(value);
const currentWeek = mondayOf(new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date()));
const selectedDateKey = "yq-quote-date";
let week = restoreWeek();
let role = null;
let workspaceId = null;
let filter = "待报价";
let rows = [];
let syncing = false;
let refreshQueued = false;
let saving = false;
let pendingPaint = false;
let currentEdit = null;
let editorTrigger = null;
const drafts = new Map();
const access = setupAccess({ api, onSessionChange: () => sync(true) });
const canQuote = () => role === "owner" || role === "quoter";
const sameSku = (first, second) => first?.sku === second.sku && first?.region === second.region;

function mondayOf(date) {
  const day = new Date(date + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

function restoreWeek() {
  try {
    const savedDate = sessionStorage.getItem(selectedDateKey);
    if (isQuoteDate(savedDate)) return mondayOf(savedDate);
  } catch {
    // Keep the picker usable in a browser that blocks session storage.
  }
  return currentWeek;
}

function showWeek() {
  $("week").value = quoteDateOfWeek(week);
  const end = new Date(week + "T00:00:00Z");
  end.setUTCDate(end.getUTCDate() + 6);
  const endDate = end.toISOString().slice(0, 10);
  $("week-context").textContent = week === currentWeek ? "本周竞价" : "竞价周次";
  $("week-range").textContent = `周次范围 ${week.replaceAll("-", ".")} — ${endDate.slice(5).replace("-", ".")}`;
}

function message(id, text, tone = "") {
  const target = $(id);
  target.textContent = text;
  target.hidden = !text;
  target.dataset.tone = tone;
}

async function api(path, method = "GET", payload) {
  const headers = {};
  if (payload) headers["Content-Type"] = "application/json";
  const response = await fetch(`/functions/v1/desk/api/${path}`, {
    method, headers, cache: "no-store", body: payload ? JSON.stringify(payload) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error ?? "暂时无法连接，请重试");
    error.status = response.status;
    throw error;
  }
  return data;
}

function showAccess(error) {
  access.showRole(null);
  $("access").hidden = false;
  $("workspace").hidden = true;
  $("retry").hidden = false;
  $("access-title").textContent = error.status === 401 ? "登录团队报价台" : "暂时无法打开报价台";
  $("access-info").textContent = error.message;
}

async function sync(force = false) {
  if (syncing) {
    refreshQueued ||= force;
    return;
  }
  syncing = true;
  const requestedWeek = week;
  $("refresh").disabled = true;
  try {
    const data = await api(`queue?week=${encodeURIComponent(requestedWeek)}`);
    if (requestedWeek !== week) return;
    const switched = workspaceId !== null && workspaceId !== data.workspaceId;
    workspaceId = data.workspaceId;
    if (switched) {
      rows = [];
      drafts.clear();
      closeEditor(false);
      $("intake").close();
      $("intake-form").reset();
      $("include-cost").disabled = true;
      $("search").value = "";
      filter = data.role === "assistant" ? "全部" : "待报价";
      message("notice", "清单已切换。请按当前商品编码填写报价。", "problem");
    }
    const localById = new Map(rows.map((row) => [row.id, row]));
    const receivedRows = data.rows.map((row) => {
      const local = localById.get(row.id);
      return sameSku(local, row) && local.version > row.version ? local : row;
    });
    const digest = (items) => JSON.stringify(items.map((row) => [row.id, row.sku, row.region, row.version]));
    const changed = digest(rows) !== digest(receivedRows) || role !== data.role;
    if (role === null && data.role === "assistant") filter = "全部";
    role = data.role;
    access.showRole(role);
    rows = receivedRows;
    const receivedById = new Map(rows.map((row) => [row.id, row]));
    const removedDrafts = [];
    for (const [id, draft] of drafts) {
      if (sameSku(receivedById.get(id), draft) && receivedById.get(id).dataVersion === draft.dataVersion && !receivedById.get(id).noQuote) continue;
      drafts.delete(id);
      removedDrafts.push(draft.sku);
    }
    if (removedDrafts.length) {
      message("notice", `已清除资料或报价状态已变更的草稿（${removedDrafts.join("、")}）。`, "problem");
    }
    $("access").hidden = true;
    $("workspace").hidden = false;
    message("live-state", "已同步", "online");
    if (force || switched || changed) {
      const active = document.activeElement;
      const activeId = Number(active?.closest(".item[data-id]")?.dataset.id);
      const activeRow = receivedById.get(activeId);
      if (!force && !switched && activeRow && localById.get(activeId)?.dataVersion === activeRow.dataVersion && sameSku(localById.get(activeId), activeRow) &&
          active?.matches(".price-input input")) pendingPaint = true;
      else render();
    }
    updateDock();
  } catch (error) {
    if (requestedWeek !== week) return;
    if ([401, 403].includes(error.status)) {
      drafts.clear();
      role = null;
      rows = [];
      $("items").replaceChildren();
      $("intake").close();
      closeEditor(false);
    }
    if (!role || [401, 403].includes(error.status)) showAccess(error);
    message("live-state", "同步中断", "offline");
    updateDock();
  } finally {
    syncing = false;
    $("refresh").disabled = false;
    if (refreshQueued || requestedWeek !== week) {
      refreshQueued = false;
      void sync(true);
    }
  }
}

function updateDock() {
  $("save-dock").hidden = drafts.size === 0 || !canQuote() || $("workspace").hidden;
  $("draft-count").textContent = `${drafts.size} 笔待保存`;
  $("save-quotes").textContent = saving ? "保存中…" : "保存报价";
  $("save-quotes").disabled = saving || drafts.size === 0;
}

function paintMargin(card, row, value) {
  let price = null;
  try {
    price = readValue(String(value), "money", "本周报价");
  } catch {
    // Keep incomplete or invalid drafts editable while the margin stays blank.
  }
  const margin = row.cost !== null && price > 0 ? 1 - row.cost / price : null;
  const output = card.querySelector(".margin strong");
  output.textContent = margin === null ? "—" : percent.format(margin);
  output.classList.toggle("negative", margin !== null && margin < 0);
}

function itemCard(row) {
  const card = $("item-template").content.firstElementChild.cloneNode(true);
  card.dataset.id = row.id;
  const draft = drafts.get(row.id);
  const input = card.querySelector(".price-input input");
  const showInput = canQuote() && !row.noQuote && (row.cost !== null || Boolean(draft));
  const tag = card.querySelector(".tag");
  tag.classList.toggle("ready", row.status === "待报价");
  tag.classList.toggle("attention", row.status === "缺成本");
  tag.classList.toggle("skipped", row.status === "不报价");
  tag.textContent = row.status;
  card.querySelector("h3").textContent = row.name;
  card.querySelector(".item-name p").textContent = [`商品编码 ${row.sku}`, row.region].filter(Boolean).join("  /  ");
  for (const metric of card.querySelectorAll("[data-metric]")) {
    metric.textContent = formatMoney(row[metric.dataset.metric]);
  }
  card.querySelector(".price-field").hidden = !showInput;
  card.querySelector(".saved-price").hidden = showInput;
  card.querySelector(".saved-price strong").textContent = formatMoney(row.quote);
  input.value = draft?.value ?? row.quote ?? "";
  input.setAttribute("aria-label", `${row.name}本周报价`);
  input.disabled = saving;
  paintMargin(card, row, input.value);
  input.addEventListener("input", () => {
    const value = input.value.trim();
    const latest = rows.find((item) => item.id === row.id);
    if (!sameSku(latest, row)) return;
    if (String(latest.quote ?? "") === value) {
      drafts.delete(row.id);
    } else {
      drafts.set(row.id, { value, dataVersion: row.dataVersion, sku: row.sku, region: row.region });
    }
    paintMargin(card, latest, value);
    updateDock();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    const visible = [...$("items").querySelectorAll(".price-field:not([hidden]) input:not(:disabled)")];
    const next = visible[visible.indexOf(input) + 1];
    if (next) next.focus();
    else if (!$("save-dock").hidden) $("save-quotes").focus();
    else input.blur();
  });
  input.addEventListener("blur", () => {
    if (!pendingPaint) return;
    setTimeout(() => {
      if (!document.activeElement?.matches(".price-input input")) render();
    }, 0);
  });
  card.querySelector(".edit").addEventListener("click", (event) => {
    openEditor(rows.find((item) => item.id === row.id) ?? row, event.currentTarget);
  });
  const skip = card.querySelector(".skip");
  skip.hidden = !canQuote();
  skip.textContent = row.noQuote ? "恢复报价" : "不报价";
  skip.addEventListener("click", () => void toggleNoQuote(rows.find((item) => item.id === row.id) ?? row));
  return card;
}

function render() {
  pendingPaint = false;
  const search = $("search").value.trim().toLocaleLowerCase();
  const list = rows.filter((row) => {
    return (filter === "全部" || row.status === filter) &&
      `${row.name} ${row.sku} ${row.region}`.toLocaleLowerCase().includes(search);
  });
  $("queue-meta").textContent = `${rows.length} 个 SKU`;
  for (const button of $("filters").querySelectorAll("button")) {
    const status = button.dataset.status;
    button.setAttribute("aria-pressed", String(status === filter));
    button.querySelector("b").textContent = status === "全部" ? rows.length : rows.filter((row) => row.status === status).length;
  }
  $("items").replaceChildren(...list.map(itemCard));
  $("empty").hidden = list.length > 0;
  $("empty").textContent = rows.length ? (search ? "没有匹配的商品" : `当前没有${filter === "全部" ? "" : "「" + filter + "」"}的 SKU`) : "这一周还没有 SKU。点「批量导入」加入清单。";
  updateDock();
}

function changeWeek(value) {
  if (!isQuoteDate(value)) return "请选择周三。";
  const nextWeek = mondayOf(value);
  if (nextWeek === week) return;
  if (drafts.size || saving) {
    return "请先保存或清除报价草稿，再切换报价日期。";
  }
  if (!$("editor").hidden) return "请先保存或关闭 SKU 表单，再切换报价日期。";
  week = nextWeek;
  try {
    sessionStorage.setItem(selectedDateKey, value);
  } catch {
    // The active week still changes when this browser does not allow storage.
  }
  rows = [];
  $("search").value = "";
  message("notice", "");
  showWeek();
  render();
  void sync(true);
}

$("week").addEventListener("change", (event) => {
  const reason = event.target.validity.valid ? changeWeek(event.target.value) : "请选择周三。";
  if (reason) showWeek();
  message("date-notice", reason ?? "");
});
$("search").addEventListener("input", render);
$("filters").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-status]");
  if (!button) return;
  filter = filter === button.dataset.status ? "全部" : button.dataset.status;
  render();
});
$("refresh").addEventListener("click", () => void sync(true));

function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (typeof value === "string" && /^(?:\s*[=+@-]|[\t\r\n])/.test(text)) text = "'" + text;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

$("export-csv").addEventListener("click", () => {
  const head = ["商品编码", "商品名称", "竞价区域", "状态", "系统价格", "上周报价", "本周报价", "成品成本", "毛利率"];
  const lines = rows.map((row) => {
    const price = row.quote;
    const margin = row.cost !== null && price > 0 ? 1 - row.cost / price : null;
    return ["'" + row.sku, row.name, row.region, row.status, row.systemPrice, row.previousQuote, price,
      row.cost === null ? null : row.cost.toFixed(4), margin === null ? null : margin.toFixed(4)].map(csvCell).join(",");
  });
  const blob = new Blob(["\uFEFF" + [head.join(","), ...lines].join("\r\n")], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `煜谦报价清单-${quoteDateOfWeek(week)}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  message("notice", `已导出 ${rows.length} 个 SKU（含全部状态）。`, "success");
});

async function toggleNoQuote(row) {
  if (drafts.has(row.id)) {
    message("notice", "请先保存或清除该 SKU 的报价草稿。", "problem");
    return;
  }
  const targetWorkspace = workspaceId;
  try {
    const data = await api(`entries/${row.id}/no-quote`, "POST", {
      workspaceId: targetWorkspace, version: row.version, noQuote: !row.noQuote,
    });
    if (workspaceId !== targetWorkspace) return;
    rows = rows.map((item) => (item.id === row.id ? data.row : item));
    message("notice", data.row.noQuote ? `${row.name} 已标记不报价。` : `${row.name} 已恢复报价。`, "success");
    render();
  } catch (error) {
    message("notice", error.message, "problem");
    if (error.status === 409) await sync(true);
  }
}
$("retry").addEventListener("click", () => void sync(true));

$("save-quotes").addEventListener("click", async () => {
  if (saving || !drafts.size) return;
  const targetWorkspace = workspaceId;
  let payload;
  try {
    payload = [...drafts].map(([id, draft]) => {
      const price = readValue(draft.value, "money", "本周报价");
      if (!price || price < 0.01) {
        const row = rows.find((item) => item.id === id);
        throw new Error(`${row?.name ?? "该 SKU"}的报价须至少为 0.01 元`);
      }
      return { id, sku: draft.sku, region: draft.region, dataVersion: draft.dataVersion, price };
    });
  } catch (error) {
    message("notice", error.message, "problem");
    $("notice").scrollIntoView({ block: "nearest" });
    return;
  }
  saving = true;
  render();
  let showSaved = false;
  try {
    const data = await api("quotes", "POST", { workspaceId: targetWorkspace, week, rows: payload });
    if (workspaceId !== targetWorkspace) return;
    const savedById = new Map(data.savedRows.map((row) => [row.id, row]));
    rows = rows.map((row) => {
      const saved = savedById.get(row.id);
      return saved && sameSku(saved, row) && saved.version >= row.version ? saved : row;
    });
    for (const id of data.saved) drafts.delete(id);
    showSaved = data.saved.length > 0;
    if (showSaved) {
      filter = "已报价";
      $("search").value = "";
    }
    const skipped = data.skipped.map(({ sku, reason }) => `商品编码 ${sku}（${reason}）`);
    const result = `已保存 ${data.saved.length} 笔报价。`;
    message("notice", skipped.length ? `${result}未保存 ${skipped.length} 笔。${skipped.join("、")}。` : result,
      skipped.length ? "problem" : "success");
  } catch (error) {
    if (workspaceId === targetWorkspace) message("notice", error.message, "problem");
  } finally {
    saving = false;
    render();
    if (showSaved) $("notice").scrollIntoView({ block: "nearest" });
    await sync(true);
  }
});

for (const button of document.querySelectorAll("[data-close]")) {
  button.addEventListener("click", () => $(button.dataset.close).close());
}
$("open-import").addEventListener("click", () => {
  $("intake-week").textContent = `报价日期 ${quoteDateOfWeek(week).replaceAll("-", "/")} 周三`;
  message("intake-error", "");
  $("intake").showModal();
});
$("source-file").addEventListener("change", () => {
  $("include-cost").disabled = !$("source-file").files.length;
  if ($("include-cost").disabled) $("include-cost").checked = false;
});
$("intake-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const targetWorkspace = workspaceId;
  const targetWeek = week;
  const button = event.submitter;
  button.disabled = true;
  try {
    const file = $("source-file").files[0];
    const pasted = $("source-paste").value;
    if (file && pasted.trim()) throw new Error("请选择 Excel 文件或粘贴清单；一次使用一种录入方式");
    let entries;
    let missingCodes = [];
    if (file) {
      const { source, cost } = await workbookTables(file, $("include-cost").checked);
      const parsed = intakeWorkbook(source, cost);
      entries = parsed.rows;
      missingCodes = parsed.missingCodes;
    } else {
      entries = intakeRows(pasted, $("cost-paste").value);
    }
    if (workspaceId !== targetWorkspace || week !== targetWeek || !$("intake").open) return;
    const result = await api("entries", "POST", { workspaceId: targetWorkspace, week: targetWeek, rows: entries });
    if (workspaceId !== targetWorkspace || week !== targetWeek) return;
    event.target.reset();
    $("include-cost").disabled = true;
    $("intake").close();
    filter = "全部";
    $("search").value = "";
    const duplicates = result.skipped ? `，略过 ${result.skipped} 条已有记录` : "";
    const missing = missingCodes.length
      ? `。竞价数据源第 ${missingCodes.slice(0, 5).join("、")}${missingCodes.length > 5 ? " 等" : ""}行缺编码，已略过 ${missingCodes.length} 条`
      : "";
    message("notice", `已加入 ${result.added} 个 SKU${duplicates}${missing}。`, missing ? "problem" : "success");
    await sync(true);
  } catch (error) {
    if (workspaceId === targetWorkspace && week === targetWeek) message("intake-error", error.message, "problem");
    if (error.status === 409) await sync(true);
  } finally {
    button.disabled = false;
  }
});

function editorFields(target, definitions, values) {
  target.replaceChildren(...definitions.map(([key, label, type]) => {
    const field = document.createElement("label");
    const input = document.createElement("input");
    field.textContent = label;
    input.name = key;
    input.type = "text";
    input.value = values[key] ?? "";
    input.required = key === "sku" || key === "name";
    if (type !== "text") input.inputMode = "decimal";
    if (type === "percent") field.textContent += " (%)";
    field.append(input);
    return field;
  }));
}

function openEditor(row, trigger) {
  const editor = $("editor");
  if (!editor.hidden) {
    if (currentEdit.id !== row.id) message("edit-error", "请先保存或关闭当前 SKU 表单。", "problem");
    editor.scrollIntoView({ block: "nearest" });
    return;
  }
  editorTrigger = trigger;
  currentEdit = row;
  $("edit-caption").textContent = [row.sku, row.region].filter(Boolean).join("  /  ");
  editorFields($("entry-fields"), entryFields, row);
  editorFields($("cost-fields"), costFields, row.params);
  editorFields($("fee-fields"), feeFields, row.params);
  $("fee-fields").closest("details").open = false;
  message("edit-error", "");
  editorPreview();
  editor.hidden = false;
  editor.scrollIntoView({ block: "start" });
  $("edit-title").focus({ preventScroll: true });
}

function closeEditor(restoreFocus = true) {
  if ($("editor").hidden) return;
  $("editor").hidden = true;
  currentEdit = null;
  message("date-notice", "");
  if (restoreFocus) (editorTrigger?.isConnected ? editorTrigger : $("open-import")).focus();
  editorTrigger = null;
}

function formValues(definitions) {
  const form = $("edit-form");
  return Object.fromEntries(definitions.map(([key, label, type]) => [
    key, readValue(form.elements.namedItem(key).value, type, label),
  ]));
}

function editorPreview() {
  try {
    const params = formValues([...costFields, ...feeFields]);
    const result = globalThis.FreshQuoteCalc.calculate({ ...params, fees: params });
    $("edit-cost").textContent = result.values.fullCost === null
      ? result.messages[0] ?? "请补齐成本参数"
      : `成品成本 ${formatMoney(result.values.fullCost)}`;
  } catch (error) {
    $("edit-cost").textContent = error.message;
  }
}

$("edit-form").addEventListener("input", editorPreview);
$("edit-close").addEventListener("click", () => closeEditor());
$("edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentEdit) return;
  const targetWorkspace = workspaceId;
  const editedRow = currentEdit;
  const button = event.submitter;
  button.disabled = true;
  try {
    const params = formValues([...costFields, ...feeFields]);
    const fields = formValues(entryFields);
    const unchanged = (values, source) => Object.entries(values).every(([key, value]) => value === (source[key] ?? null));
    if (unchanged(fields, editedRow) && unchanged(params, editedRow.params)) {
      closeEditor();
      return;
    }
    await api(`entries/${editedRow.id}`, "PATCH", { ...fields, params, version: editedRow.version, workspaceId: targetWorkspace });
    if (workspaceId !== targetWorkspace) return;
    if (currentEdit === editedRow) closeEditor();
    message("notice", "SKU 资料已更新。", "success");
    await sync(true);
  } catch (error) {
    if (currentEdit === editedRow) message("edit-error", error.message, "problem");
    if (error.status === 409) await sync(true);
  } finally {
    button.disabled = false;
  }
});

showWeek();
await sync(true);
setInterval(() => {
  if (document.visibilityState === "visible" && !saving) void sync();
}, 12000);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") void sync();
});
window.addEventListener("beforeunload", (event) => {
  if (!drafts.size) return;
  event.preventDefault();
  event.returnValue = true;
});
