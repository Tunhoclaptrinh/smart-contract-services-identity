import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDirectory } from "../dist/seed-directory.js";

test("the demo directory has a finance approver and a buyer outside the demo parties", () => {
  const { organizations, accounts } = buildDirectory();
  const finance = accounts.find((a) => a.role === "FINANCE_APPROVER");
  assert.equal(finance?.organizationId, "B010");
  const outsider = accounts.find((a) => a.id === "u-hoabinh-owner");
  assert.equal(outsider?.role, "CONTRACT_OWNER");
  assert.equal(outsider?.organizationId, "B020");
  assert.equal(outsider?.partyId, "B020");
  assert.ok(organizations.some((o) => o.id === "B020" && o.kind === "BUYER"));
  assert.equal(new Set(accounts.map((a) => a.id)).size, accounts.length);
  assert.equal(new Set(accounts.map((a) => a.email)).size, accounts.length);
});
