// Test-only: lets Node import the image files Next.js normally handles (static imports of .webp, .svg, …)
// as a small stub with the same shape as Next's static image object. Loaded with `--import`.
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
const ASSET = /\\.(webp|png|jpe?g|gif|avif|svg)$/i;
export async function load(url, context, next) {
  if (ASSET.test(new URL(url).pathname)) {
    const name = new URL(url).pathname.split("/").pop();
    return { format: "module", shortCircuit: true, source: "export default { src: '/test-assets/" + name + "', width: 1200, height: 1600 };" };
  }
  return next(url, context);
}
`),
  import.meta.url,
);

// tsx compiles the tests to CommonJS, so image imports also arrive through require().
import Module from "node:module";
for (const ext of [".webp", ".png", ".jpg", ".jpeg", ".gif", ".avif", ".svg"]) {
  Module._extensions[ext] = (module, filename) => {
    const name = filename.split(/[\\/]/).pop();
    module.exports = { __esModule: true, default: { src: `/test-assets/${name}`, width: 1200, height: 1600 } };
  };
}
