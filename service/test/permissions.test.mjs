import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  PermissionStore,
  Repository,
  reloadPermissions,
  verifyChain,
} from "@sc/nest-common";
import { AuthService } from "../dist/auth.js";

let dir, repo, auth;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "identity-permissions-"));
  Object.assign(process.env, {
    REPO_ROOT: fileURLToPath(new URL("../..", import.meta.url)),
    DATA_DIR: dir,
    STORAGE_DRIVER: "file",
  });
  reloadPermissions();
  repo = new Repository();
  await repo.init();
  auth = new AuthService(repo);
  await auth.seed();
});
afterEach(async () => {
  await repo.onModuleDestroy();
  reloadPermissions();
  await rm(dir, { recursive: true, force: true });
});

test("existing identity sessions see edited permissions immediately and reset keeps their token valid", async () => {
  const admin = await auth.login({
    email: "sysadmin@scw.vn",
    password: "Passw0rd!",
  });
  const signedIn = await auth.login({
    email: "supplier@phuminh.vn",
    password: "Passw0rd!",
  });
  assert.ok(signedIn.user.permissions.includes("contracts:read"));
  const store = new PermissionStore(repo, true);
  await store.update(
    admin.user,
    "SUPPLIER",
    "contracts:read",
    "none",
    "Revoke supplier contract access",
    0,
  );
  assert.equal(
    (await auth.authenticate(signedIn.accessToken)).permissions.includes(
      "contracts:read",
    ),
    false,
  );
  await store.reset(admin.user, "Restore the reviewed defaults", 1);
  assert.equal(
    (await auth.authenticate(signedIn.accessToken)).permissions.includes(
      "contracts:read",
    ),
    true,
  );
  assert.equal((await store.history()).length, 2);
  assert.equal(verifyChain(await repo.list("audit")).ok, true);
});

test("a company administrator cannot change matrix grants", async () => {
  const session = await auth.register({
    organization: { name: "Permission Test", code: "PERMTEST", kind: "BUYER" },
    admin: {
      displayName: "Organization Admin",
      email: "permission@example.test",
      password: "ReviewedWorkflow2026!",
    },
  });
  await assert.rejects(
    new PermissionStore(repo, true).update(
      session.user,
      "ORG_ADMIN",
      "users:read",
      "all",
      "Attempt elevation",
      0,
    ),
    /PERMISSION_DENIED/,
  );
  assert.equal((await repo.list("permission-versions")).length, 0);
});
