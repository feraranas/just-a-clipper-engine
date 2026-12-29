import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

await build({
  absWorkingDir: root,
  entryPoints: ["src/studio/index.tsx"],
  bundle: true,
  outfile: "public/studio/app.js",
  minify: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  define: {
    "process.env.NODE_ENV": '"production"',
    "process.env.REMOTION_APP_PUBLIC_DIR": '"/api/studio/sample-assets"',
  },
  loader: {
    ".css": "css",
  },
});

console.log("Built Clipper Studio web app.");
