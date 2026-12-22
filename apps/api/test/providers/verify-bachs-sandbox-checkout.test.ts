import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { saveCheckoutUrl } from "../../scripts/development/verify-bachs-sandbox-checkout.js";

test("checkout URL output requires trusted parents and creates a private file exclusively", {
  skip: process.geteuid === undefined,
}, async (t) => {
  const originalTmpdir = process.env.TMPDIR;
  const root = await mkdtemp(join(await realpath(tmpdir()), "auray-checkout-test-"));
  process.env.TMPDIR = root;
  t.after(async () => {
    if (originalTmpdir === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = originalTmpdir;
    await rm(root, { recursive: true, force: true });
  });

  const checkoutUrl = "https://example.com/synthetic-checkout";
  const privateParent = join(root, "private");
  await mkdir(privateParent, { mode: 0o700 });
  const output = join(privateParent, "checkout-url");
  await saveCheckoutUrl(output, checkoutUrl);
  assert.equal(await readFile(output, "utf8"), checkoutUrl);
  assert.equal((await stat(output)).mode & 0o777, 0o600);
  await assert.rejects(saveCheckoutUrl(output, checkoutUrl), { code: "EEXIST" });

  const target = join(root, "target");
  await mkdir(target, { mode: 0o700 });
  const alias = join(root, "alias");
  await symlink(target, alias, "dir");
  await assert.rejects(saveCheckoutUrl(join(alias, "checkout-url"), checkoutUrl), /trusted, non-symlink parent directories/);
  assert.deepEqual(await readdir(target), []);

  const shared = join(root, "shared");
  await mkdir(shared);
  await chmod(shared, 0o777);
  await assert.rejects(saveCheckoutUrl(join(shared, "checkout-url"), checkoutUrl), /trusted, non-symlink parent directories/);
  assert.deepEqual(await readdir(shared), []);

  await chmod(shared, 0o1777);
  await saveCheckoutUrl(join(shared, "checkout-url"), checkoutUrl);
  assert.equal(await readFile(join(shared, "checkout-url"), "utf8"), checkoutUrl);
});
