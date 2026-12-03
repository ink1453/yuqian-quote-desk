import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
import { database } from "./worker/database.mjs";
export const schema = await readFile(new URL("./db/init.sql", import.meta.url), "utf8");
export async function localDatabase() {
  if (process.env.QUOTE_TEST_CLOUD === "1") return cloudDatabase();
  const db = new PGlite();
  await db.exec("BEGIN;\n" + schema + "\nCOMMIT; SET search_path TO quote_desk");
  return { ...database(async (sql, args) => (await db.query(sql, args)).rows), close: () => db.close() };
}

async function cloudDatabase() {
  const { randomUUID } = await import("node:crypto");
  const { remoteQuery: query } = await import("./scripts/remote.mjs");
  const { literal } = await import("./scripts/cloud.mjs");
  const name = "quote_test_" + randomUUID().replaceAll("-", "");
  await query("BEGIN;\n" + schema.replaceAll("quote_desk", name) + "\nCOMMIT;");
  return {
    ...database((sql, args) => query("BEGIN; SET LOCAL search_path TO " + name + "; " +
      sql.replace(/\$(\d+)/g, (_, n) => literal(args[Number(n) - 1])) + "; COMMIT;")),
    close: () => query("DROP SCHEMA " + name + " CASCADE"),
  };
}
