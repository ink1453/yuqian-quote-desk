import { execFileSync } from "node:child_process";
import {readFile} from "node:fs/promises";
import {apiKey} from "./remote.mjs";
import { cloudConfig } from "./cloud.mjs";
const { base } = cloudConfig();
execFileSync("npm", ["run", "build"], { stdio: "inherit" });
const key = apiKey("Service");
const content = await readFile("supabase/functions/desk/index.ts","utf8");
const r = await fetch(new URL("/functions/v1/deploy?slug=desk",base),{
  method:"POST", headers:{apikey:key, Authorization:"Bearer "+key, "Content-Type":"application/json"},
  body:JSON.stringify({files:[{name:"index.ts",content}], metadata:{entrypoint_path:"index.ts",name:"desk",verify_jwt:false}}),
});
if (!r.ok) throw new Error("函数部署失败 " + r.status);
console.log("正式函数部署成功");
