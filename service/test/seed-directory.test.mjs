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

test("the demo companies carry every contract role and a second supplier", () => {
  const { organizations, accounts } = buildDirectory();
  const of = (org) =>
    accounts.filter((a) => a.organizationId === org).map((a) => a.role);
  for (const role of [
    "CONTRACT_OWNER",
    "FINANCE_APPROVER",
    "SECONDARY_APPROVER",
    "LEGAL_REVIEWER",
    "ADMIN_AUDITOR",
    "ORG_ADMIN",
  ])
    assert.ok(of("B010").includes(role), `B010 has ${role}`);
  assert.ok(of("S015").filter((r) => r === "SUPPLIER").length >= 2);
  assert.ok(of("S015").includes("ORG_ADMIN"));
  assert.ok(
    organizations.some((o) => o.id === "S020" && o.kind === "SUPPLIER"),
  );
  assert.ok(of("S020").includes("SUPPLIER"));
});
