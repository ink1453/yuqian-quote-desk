// Management commands authenticate through the existing local CLI profile.
import { spawn } from "node:child_process";
function required(name) {
  const value = process.env[name];
  if (!value) throw new Error("请设置 " + name);
  return value;
}

export function cloudConfig() {
  const workspace = required("QUOTE_WORKSPACE_ID");
  const profile = required("QUOTE_VOLC_PROFILE");
  const url = new URL(required("QUOTE_PUBLIC_URL"));
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/functions/v1/desk/" || url.search || url.hash) {
    throw new Error("QUOTE_PUBLIC_URL 必须是以 /functions/v1/desk/ 结尾的 HTTPS 入口");
  }
  return { workspace, profile, base: url.href };
}
export function query(sql) {
  const { workspace, profile } = cloudConfig();
  return new Promise((resolve, reject) => {
    const child = spawn("node_modules/.bin/byted-supabase-cli", ["db","query","--workspace-id",workspace,"--profile",profile,"--file","/dev/stdin"]);
    const out = [];
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.on("close", code => {
      if (code) return reject(new Error("数据库管理查询失败，退出码 " + code));
      try { resolve(JSON.parse(Buffer.concat(out).toString()).rows ?? []); } catch { reject(new Error("数据库响应格式异常")); }
    });
    child.stdin.end(sql);
  });
}
export function literal(value) {
  if (value == null) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "'" + String(value).replaceAll("'", "''") + "'";
}
