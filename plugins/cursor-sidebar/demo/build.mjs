// Builds demo/dist/inbox-demo.html: one self-contained file with the Inbox
// page on synthetic data, for design review and screenshots. Needs
// `npm run build` first (for dist/app.css):
//
//   npm run build && node demo/build.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const esbuild = createRequire(import.meta.url)("esbuild");

const result = await esbuild.build({
  entryPoints: [join(here, "main.tsx")],
  bundle: true,
  write: false,
  format: "iife",
  platform: "browser",
  target: "es2022",
  minify: true,
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
  // The page reaches BB only through InboxHost; its one direct import is the icon.
  alias: { "@get-bb/plugin-sdk/app": join(here, "sdk-stub.tsx") },
  tsconfig: join(root, "tsconfig.json"),
  logLevel: "warning",
});
const js = result.outputFiles[0].text.replaceAll("</script", "<\\/script");
// The layer order puts the demo's base reset under the plugin's utilities, as in BB.
const css = "@layer properties, theme, base, utilities;\n" + readFileSync(join(root, "dist/app.css"), "utf8") + "\n" + readFileSync(join(here, "theme.css"), "utf8");
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inbox demo</title>
<style>${css}</style>
</head>
<body>
<div id="root"></div>
<script>${js}</script>
</body>
</html>
`;
mkdirSync(join(here, "dist"), { recursive: true });
const out = join(here, "dist/inbox-demo.html");
writeFileSync(out, html);
console.log(`${out} (${Math.round(html.length / 1024)} KB)`);
