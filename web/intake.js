export const entryFields = [
  ["sku", "商品编码", "text"],
  ["name", "商品名称", "text"],
  ["region", "竞价区域", "text"],
  ["systemPrice", "系统价格", "money"],
  ["previousQuote", "上周报价", "money"],
];

export const costFields = [
  ["boxPrice", "原箱价格", "money"],
  ["boxWeightKg", "原箱重量kg", "kg"],
  ["finishedWeightKg", "成品规格kg", "kg"],
  ["overRate", "溢秤率", "percent"],
  ["lossRate", "损耗率", "percent"],
  ["materials", "物料辅料", "money"],
  ["processing", "仓加工费", "money"],
];

export const feeFields = [
  ["warehouse", "仓固定费率", "percent"],
  ["business", "业务固定费率", "percent"],
  ["headquarters", "总部费率", "percent"],
  ["logistics", "物流费率/单位", "percent"],
  ["contract", "合同扣点", "percent"],
  ["tax", "税费率", "percent"],
  ["promotion", "推广费率", "percent"],
  ["penalty", "罚款率", "percent"],
];

export function readValue(value, type, label, fromWorkbook = false) {
  const raw = value.trim();
  if (type === "text") return raw;
  if (raw === "") return null;
  const plain = type === "percent" ? raw.replace(/[%％]$/, "").trim() : raw.replace(/^[¥￥]/, "").trim();
  const valid = /^[+-]?(?:\d+\.?\d*|\.\d+)$|^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/;
  const scientific = /^[+-]?(?:\d+\.?\d*|\.\d+)e[+-]?\d+$/i;
  const number = Number(plain.replaceAll(",", ""));
  if ((!valid.test(plain) && !(fromWorkbook && scientific.test(plain))) || !Number.isFinite(number) || number < 0) {
    throw new Error(`${label}需填写非负数字`);
  }
  return number;
}

export function readSheet(value) {
  const normalized = value.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const rows = [];
  let cells = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < normalized.length; index += 1) {
    const ch = normalized[index];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (normalized[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else quoted = false;
    } else if (ch === '"' && cell === "" && (normalized[index + 1] !== undefined)) {
      quoted = true;
    } else if (ch === "\t") {
      cells.push(cell.trim());
      cell = "";
    } else if (ch === "\n") {
      cells.push(cell.trim());
      if (cells.some(Boolean)) rows.push(cells);
      cells = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (quoted) throw new Error("粘贴内容有未闭合的引号，请从 Excel 重新复制");
  cells.push(cell.trim());
  if (cells.some(Boolean)) rows.push(cells);
  return rows;
}

const headerAliases = {
  sku: ["商品编码", "SKU", "SKU编码"],
  name: ["商品名称", "商品名称/规格", "商品", "SKU名称"],
  region: ["竞价区域", "区域"],
  logistics: ["物流费率/单位", "物流费率"],
  boxWeightKg: ["原箱重量kg", "原箱重量(kg)", "原箱重量（kg）", "原箱重量"],
  finishedWeightKg: ["成品规格kg", "成品规格(kg)", "成品规格（kg）", "成品规格"],
};

function columnIndex(header, key, label) {
  const names = headerAliases[key] ?? [label];
  const normalized = header.map((cell) => cell.replaceAll(/\s/g, "").toLowerCase());
  for (const name of names) {
    const match = normalized.indexOf(name.toLowerCase());
    if (match !== -1) return match;
  }
  return -1;
}

function readCosts(table, wanted, fromWorkbook) {
  if (!table.length) return new Map();
  const [header, ...data] = table;
  const codeColumn = columnIndex(header, "sku", "商品编码");
  if (codeColumn === -1) throw new Error("成本链路请复制含「商品编码」的表头");
  const columns = [...costFields, ...feeFields].map(([key, label, type]) => ({
    key, label, type, index: columnIndex(header, key, label),
  })).filter((column) => column.index !== -1);
  if (!columns.length) throw new Error("成本链路未找到可导入的成本字段");
  const costs = new Map();
  for (const cells of data) {
    const code = cells[codeColumn];
    if (!wanted.has(code)) continue;
    const parsed = Object.fromEntries(columns.filter(({ index }) => cells[index]).map(({ key, index, type, label }) => {
      const cell = cells[index];
      const hasPercentSign = /[%％]$/.test(cell);
      if (!fromWorkbook && type === "percent" && !hasPercentSign) {
        throw new Error(`粘贴「${label}」须带 %，或选择 .xlsx 文件读取费率原值`);
      }
      const value = readValue(cell, type, `商品 ${code} 的${label}`, fromWorkbook);
      if (key === "boxWeightKg" && value === 0) return [key, null];
      return [key, fromWorkbook && type === "percent" && !hasPercentSign ? value * 100 : value];
    }));
    if (!Object.keys(parsed).length) continue;
    if (costs.has(code) && JSON.stringify(costs.get(code)) !== JSON.stringify(parsed)) {
      throw new Error(`商品 ${code} 在成本链路里有多套参数，请保留适用的一行后再粘贴`);
    }
    costs.set(code, parsed);
  }
  return costs;
}

export function intakeSheet(data, cost, fromWorkbook = false) {
  if (!data.length) throw new Error("请粘贴本周 SKU 清单");
  const hasHeaders = columnIndex(data[0], "sku", "商品编码") !== -1;
  const columns = entryFields.map(([key, label, type], index) => ({
    key, label, type, index: hasHeaders ? columnIndex(data[0], key, label) : index,
  }));
  if (hasHeaders && columns[1].index === -1) throw new Error("表头缺少商品名称");
  const records = (hasHeaders ? data.slice(1) : data).map((cells, index) => {
    const record = Object.fromEntries(columns.map(({ key, label, type, index: column }) => [
      key, readValue(cells[column] ?? "", type, `第 ${index + 1} 条的${label}`, fromWorkbook),
    ]));
    if (!record.sku || !record.name) throw new Error(`第 ${index + 1} 条缺商品编码或商品名称`);
    return record;
  });
  if (!records.length) throw new Error("表头下方还没有 SKU");
  const costs = readCosts(cost, new Set(records.map((record) => record.sku)), fromWorkbook);
  return records.map((record) => ({ ...record, params: costs.get(record.sku) ?? {} }));
}

export function intakeRows(source, cost) {
  return intakeSheet(readSheet(source), readSheet(cost));
}

export function intakeWorkbook(source, cost) {
  const [header, ...data] = source;
  if (!header) throw new Error("竞价数据源是空的");
  const codeColumn = columnIndex(header, "sku", "商品编码");
  if (codeColumn === -1) throw new Error("竞价数据源表头缺少商品编码");
  const missingCodes = [];
  const complete = data.filter((row, index) => {
    if (row[codeColumn]) return true;
    missingCodes.push(row.sourceRow ?? index + 2);
    return false;
  });
  return { rows: intakeSheet([header, ...complete], cost, true), missingCodes };
}
