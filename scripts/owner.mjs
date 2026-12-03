import { mkdir, writeFile, chmod } from "node:fs/promises";
import { randomBytes, createHash } from "node:crypto";
import { cloudConfig, query } from "./cloud.mjs";
const { base } = cloudConfig();
const token = randomBytes(32).toString("hex");
const digest = createHash("sha256").update(token).digest("hex");
await mkdir(".private", {recursive:true, mode:0o700});
await query(`BEGIN; LOCK TABLE quote_desk.assistant_access IN SHARE ROW EXCLUSIVE MODE;
  UPDATE quote_desk.assistant_access SET invitation_hash=NULL, revoked_at=now()
    WHERE access_level='owner' AND invitation_hash IS NOT NULL AND revoked_at IS NULL;
  INSERT INTO quote_desk.assistant_access(label,access_level,invitation_hash,invitation_expires_at)
  VALUES ('管理员','owner','${digest}',now() + interval '30 minutes'); COMMIT;`);
const path = ".private/管理员首次登录.txt";
await writeFile(path, base + "#invite=" + token + "\n", {mode:0o600});
await chmod(path, 0o600);
console.log("管理员链接已写入本机私密文件，30 分钟内领取");
