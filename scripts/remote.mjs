import { execFileSync } from "node:child_process";
import { cloudConfig } from "./cloud.mjs";
let keys;
export function apiKey(type) {
  const { workspace, profile } = cloudConfig();
  keys ??= JSON.parse(execFileSync("node_modules/.bin/byted-supabase-cli", [
    "projects","api-keys","--workspace-id",workspace,"--profile",profile,"--reveal","-o","json",
  ], {stdio:["ignore","pipe","pipe"]}));
  return keys.find(k => k.type === type).api_key;
}
export async function remoteQuery(sql) {
  const { base } = cloudConfig();
  const key = apiKey("Service");
  const response = await fetch(new URL("/postgres/query",base), {
    method:"POST", headers:{apikey:key, Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify({query:sql}),
  });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error("云端 SQL 失败 " + response.status + " " + (data.code ?? "")), {code:data.code});
  return data;
}
