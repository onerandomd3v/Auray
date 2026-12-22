import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const scope = process.argv[2] ?? "workspace";
const required = {
  workspace: ["README.md","AGENTS.md","docs/README.md","docs/env-guide.md","docs/features/product-requirements.md","docs/architecture/system-architecture.md","docs/development/local-development.md","docs/security/security-boundaries.md","docs/operations/deployment-and-recovery.md","docs/testing/testing-and-verification.md","docs/development/agent-workflow.md"],
  storefront: ["apps/web/storefront/AGENTS.md","apps/web/storefront/README.md"],
  admin: ["apps/web/admin/AGENTS.md","apps/web/admin/README.md"],
  api: ["apps/api/AGENTS.md","apps/api/README.md"]
};
if (!Object.hasOwn(required, scope)) { console.error("Unknown scope",scope); process.exit(2); }
for (const file of required[scope]) {
  if (!existsSync(resolve(file))) { console.error("Missing:",file); process.exitCode=1; }
  else if (!readFileSync(resolve(file),"utf8").trim()) { console.error("Empty:",file); process.exitCode=1; }
}
console.log("BOOTSTRAP ONLY:",scope,"documentation/structure checked. No application tests, build, or lint were run.");
