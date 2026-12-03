// 把页面资源与本目录的手算页打包成 Worker 可导入的模块（worker/assets.generated.mjs）。
// 资源由 worker/handler.mjs 统一响应，不走 Vite 的 public/ 静态目录，保证响应头与行为不变。
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const quickFiles = [
  ["/quick/", "./quick/index.html", "text/html; charset=utf-8"],
  ["/quick/styles.css", "./quick/styles.css", "text/css; charset=utf-8"],
  ["/quick/calc.js", "./quick/calc.js", "text/javascript; charset=utf-8"],
  ["/quick/app.js", "./quick/app.js", "text/javascript; charset=utf-8"],
  ["/quick/sw.js", "./quick/sw.js", "text/javascript; charset=utf-8"],
  ["/quick/manifest.webmanifest", "./quick/manifest.webmanifest", "application/manifest+json"],
  ...["brand-logo", "icon-192", "icon-512", "apple-touch-icon"].map((name) => [
    `/quick/icons/${name}.png`, `./quick/icons/${name}.png`, "image/png", true,
  ]),
];

const sources = [
  ["/", "./web/index.html", "text/html; charset=utf-8"],
  ["/team.css", "./web/team.css", "text/css; charset=utf-8"],
  ["/team.js", "./web/team.js", "text/javascript; charset=utf-8"],
  ["/access.js", "./web/access.js", "text/javascript; charset=utf-8"],
  ["/intake.js", "./web/intake.js", "text/javascript; charset=utf-8"],
  ["/xlsx.js", "./web/xlsx.js", "text/javascript; charset=utf-8"],
  ["/week-picker.js", "./web/week-picker.js", "text/javascript; charset=utf-8"],
  ["/week-picker.css", "./web/week-picker.css", "text/css; charset=utf-8"],
  ["/sw.js", "./web/sw.js", "text/javascript; charset=utf-8"],
  ["/quote-template.xlsx", "./web/quote-template.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", true],
  ["/calc.js", "./quick/calc.js", "text/javascript; charset=utf-8"],
  ["/brand.png", "./quick/icons/brand-logo.png", "image/png", true],
  ...quickFiles,
];

const assets = Object.fromEntries(await Promise.all(sources.map(async ([path, file, type, binary]) => {
  let body = await readFile(new URL(file, root), binary ? "base64" : "utf8");
  if (path === "/quick/") {
    body = body.replace('<div class="app-shell">', '<div class="app-shell">\n    <nav class="team-return" aria-label="报价台"><a href="../">返回团队报价</a></nav>');
  }
  if (path === "/quick/styles.css") {
    body += "\n.team-return { margin: 0 4px 10px; }\n.team-return a { display: inline-flex; align-items: center; min-height: 44px; color: var(--green-dark); font-size: 0.9rem; font-weight: 650; }\n";
  }
  return [path, { type, body, binary: Boolean(binary) }];
})));
// 将邀请弹窗和入口一起打包，依赖改变时浏览器也会请求新的脚本地址。
const team = await build({
  entryPoints: ["web/team.js"], bundle: true, format: "esm", charset: "utf8", write: false,
});
assets["/team.js"].body = team.outputFiles[0].text;
const version = createHash("sha256").update(assets["/team.js"].body).digest("hex").slice(0, 16);
const entry = "/functions/v1/desk/team.js";
if (!assets["/"].body.includes(entry)) throw new Error("未找到报价台入口脚本");
assets["/"].body = assets["/"].body.replace(entry, entry + "?v=" + version);

// 浏览器版 calc.js 是 UMD：打包器会把它识别成 CommonJS，导致全局 FreshQuoteCalc 不再赋值。
// Worker 侧改为显式的 ESM 工厂，页面下发的 /calc.js 保持原文件不变。
const umdHead = '(function (root, factory) {\n  const api = factory();\n  if (typeof module === "object" && module.exports) {\n    module.exports = api;\n  } else {\n    root.FreshQuoteCalc = api;\n  }\n})(typeof globalThis !== "undefined" ? globalThis : this, function () {';
const umdTail = "});";
const calcSource = assets["/calc.js"].body.trimEnd();
if (!calcSource.startsWith(umdHead) || !calcSource.endsWith(umdTail)) {
  throw new Error("quick/calc.js 的 UMD 包装已变化，请同步更新 scripts/embed-assets.mjs");
}
const factoryBody = calcSource.slice(umdHead.length, calcSource.length - umdTail.length);
const target = new URL("../worker/assets.generated.mjs", import.meta.url);
await writeFile(target,
  "const FreshQuoteCalc = (function () {" + factoryBody + "})();\n"
  + "const { calculate, feeKeys } = FreshQuoteCalc;\n"
  + "const ASSETS = " + JSON.stringify(assets) + ";\n"
  + "export { ASSETS, calculate, feeKeys };\n");
console.log(`已生成 ${new URL("worker/assets.generated.mjs", root).pathname}`);
