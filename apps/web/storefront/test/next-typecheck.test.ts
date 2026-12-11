import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

test("standalone TypeScript checks ignore stale generated development route validators", () => {
  const appRoot = process.cwd();
  const devTypesDirectory = path.join(appRoot, ".next", "dev", "types");
  const validatorPath = path.join(devTypesDirectory, "validator.ts");
  const temporaryDirectory = mkdtempSync(path.join(os.tmpdir(), "auray-stale-route-"));
  const hadValidator = ts.sys.fileExists(validatorPath);
  const originalValidator = hadValidator ? readFileSync(validatorPath, "utf8") : null;

  mkdirSync(devTypesDirectory, { recursive: true });
  writeFileSync(
    validatorPath,
    'type DeletedRoute = typeof import("../../../src/app/deleted-route/page.js");\n',
  );

  try {
    const configPath = path.join(appRoot, "tsconfig.json");
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    assert.equal(config.error, undefined, "the storefront tsconfig should parse");

    const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, appRoot, undefined, configPath);
    const normalizedValidatorPath = path.resolve(validatorPath);
    assert.equal(
      parsed.fileNames.some((fileName) => path.resolve(fileName) === normalizedValidatorPath),
      false,
      "the generated dev validator should not be a standalone typecheck root file",
    );

    const isolatedConfigPath = path.join(temporaryDirectory, "tsconfig.json");
    writeFileSync(
      isolatedConfigPath,
      JSON.stringify({
        compilerOptions: {
          module: "esnext",
          moduleResolution: "bundler",
          noEmit: true,
          skipLibCheck: true,
          strict: true,
        },
        files: [validatorPath],
      }),
    );
    const isolatedConfig = ts.readConfigFile(isolatedConfigPath, ts.sys.readFile);
    const isolated = ts.parseJsonConfigFileContent(
      isolatedConfig.config,
      ts.sys,
      temporaryDirectory,
      undefined,
      isolatedConfigPath,
    );
    const staleDiagnostics = ts.getPreEmitDiagnostics(ts.createProgram(isolated.fileNames, isolated.options));
    assert.ok(
      staleDiagnostics.some((diagnostic) => diagnostic.code === 2307),
      "the fixture should reproduce the missing deleted-route import",
    );
  } finally {
    if (hadValidator && originalValidator !== null) {
      writeFileSync(validatorPath, originalValidator);
    } else {
      rmSync(validatorPath, { force: true });
    }
    rmSync(temporaryDirectory, { recursive: true, force: true });
  }
});
