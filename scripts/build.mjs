import { build } from "esbuild";
const publicUrl = process.env.QUOTE_PUBLIC_URL;
const origin = publicUrl ? new URL(publicUrl).origin : null;
await build({
  entryPoints: ["worker/edge.mjs"],
  outfile: "supabase/functions/desk/index.ts",
  bundle: true,
  format: "esm",
  platform: "neutral",
  external: ["npm:*"],
  define: { QUOTE_PUBLIC_ORIGIN: JSON.stringify(origin) },
});
