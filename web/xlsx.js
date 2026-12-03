const decoder = new TextDecoder();
const maxFileSize = 8 * 1024 * 1024;
const maxPartSize = 12 * 1024 * 1024;
const formatError = () => new Error("无法读取此 .xlsx，请将工作簿另存为标准 .xlsx，或改用粘贴录入");

function zipParts(buffer) {
  const view = new DataView(buffer);
  let end = buffer.byteLength - 22;
  for (; end >= Math.max(0, buffer.byteLength - 65557); end -= 1) {
    if (view.getUint32(end, true) === 0x06054b50 && end + 22 + view.getUint16(end + 20, true) === buffer.byteLength) break;
  }
  if (end < Math.max(0, buffer.byteLength - 65557) || view.getUint16(end + 4, true) || view.getUint16(end + 6, true)) {
    throw formatError();
  }
  let offset = view.getUint32(end + 16, true);
  const parts = new Map();
  const entries = view.getUint16(end + 10, true);
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw formatError();
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameSize = view.getUint16(offset + 28, true);
    const header = view.getUint32(offset + 42, true);
    const next = offset + 46 + nameSize + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    if (next > end) throw formatError();
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameSize));
    parts.set(name, { flags, method, compressedSize, size, header });
    offset = next;
  }
  return async (path) => {
    const part = parts.get(path);
    if (!part) return null;
    const { flags, method, compressedSize, size, header } = part;
    if (flags & 1 || size > maxPartSize || header + 30 > end || view.getUint32(header, true) !== 0x04034b50) {
      throw formatError();
    }
    const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
    if (start + compressedSize > end) throw formatError();
    const contents = new Uint8Array(buffer, start, compressedSize);
    if (method === 0 && compressedSize === size) return decoder.decode(contents);
    if (method !== 8 || typeof DecompressionStream === "undefined") throw formatError();
    const reader = new Blob([contents]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    const output = new Uint8Array(size);
    let cursor = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (cursor + part.value.length > size) {
        await reader.cancel();
        throw formatError();
      }
      output.set(part.value, cursor);
      cursor += part.value.length;
    }
    if (cursor !== size) throw formatError();
    return decoder.decode(output);
  };
}

const elements = (node, name) => [...node.getElementsByTagNameNS("*", name)];
const textValue = (node) => elements(node, "t").map((element) => element.textContent).join("");

function xml(string) {
  if (!string || /<!DOCTYPE/i.test(string)) throw formatError();
  const document = new DOMParser().parseFromString(string, "application/xml");
  if (elements(document, "parsererror").length) throw formatError();
  return document;
}

function sheetRows(document, strings) {
  const data = elements(document, "sheetData")[0];
  if (!data) throw formatError();
  return elements(data, "row").map((row) => {
    const output = [];
    output.sourceRow = Number(row.getAttribute("r")) || undefined;
    for (const cell of elements(row, "c")) {
      const letters = /^([A-Z]{1,3})\d+$/.exec(cell.getAttribute("r"))?.[1];
      if (!letters) continue;
      const index = [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const type = cell.getAttribute("t");
      const value = elements(cell, "v")[0]?.textContent ?? "";
      let text = value;
      if (type === "s") text = value === "" ? "" : strings[Number(value)] ?? "";
      if (type === "inlineStr") text = textValue(cell);
      if (type === "e") text = index < 5 ? value : "";
      output[index] = text.trim();
    }
    return output;
  }).filter((row) => row.some(Boolean));
}

export async function workbookTables(file, includeCost) {
  if (!file || file.size > maxFileSize) throw new Error("请选择 8 MB 以内的 .xlsx 文件");
  const part = zipParts(await file.arrayBuffer());
  const book = xml(await part("xl/workbook.xml"));
  const rels = xml(await part("xl/_rels/workbook.xml.rels"));
  const shared = await part("xl/sharedStrings.xml");
  const strings = shared ? elements(xml(shared), "si").map(textValue) : [];
  const read = async (name) => {
    const sheet = elements(book, "sheet").find((item) => item.getAttribute("name") === name);
    if (!sheet) throw new Error(`工作簿缺少「${name}」工作表`);
    const id = [...sheet.attributes].find((attr) => attr.localName === "id")?.value;
    const link = elements(rels, "Relationship").find((item) => item.getAttribute("Id") === id);
    if (!link || link.getAttribute("TargetMode") === "External") throw formatError();
    const href = new URL(link.getAttribute("Target"), "https://workbook.invalid/xl/workbook.xml");
    if (href.origin !== "https://workbook.invalid" || !href.pathname.startsWith("/xl/")) throw formatError();
    return sheetRows(xml(await part(href.pathname.slice(1))), strings);
  };
  const source = await read("竞价数据源");
  return { source, cost: includeCost ? await read("成本链路") : [] };
}
