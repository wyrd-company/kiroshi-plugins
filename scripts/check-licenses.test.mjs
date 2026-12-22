import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { checkWorkspaceLicenses, isLicenseAllowed } from "./check-licenses.mjs";

test("isLicenseAllowed accepts permissive licenses and SPDX OR/AND expressions", () => {
  for (const license of [
    "MIT",
    "Apache-2.0",
    "BlueOak-1.0.0",
    "BSD-3-Clause",
    "ISC",
    "(MIT OR GPL-3.0-only)",
    "MIT AND BSD-3-Clause",
    "(ISC OR MIT) AND BSD-3-Clause",
    "MIT AND (GPL-3.0-only OR Apache-2.0)",
    "GPL-3.0-only OR MIT AND BSD-3-Clause",
  ]) {
    assert.equal(isLicenseAllowed(license), true, license);
  }
});

test("isLicenseAllowed rejects missing, unknown, malformed, and copyleft-required licenses", () => {
  for (const license of [
    "",
    "GPL-3.0-only",
    "AGPL-3.0-only",
    "SSPL-1.0",
    "MIT AND GPL-3.0-only",
    "(GPL-3.0-only OR MIT OR ISC) AND GPL-3.0-only",
    "MIT AND (GPL-3.0-only OR AGPL-3.0-only)",
    "MIT OR (unclosed",
    "(MIT))",
    "MIT WITH LLVM-exception",
    "UNLICENSED",
  ]) {
    assert.equal(isLicenseAllowed(license), false, JSON.stringify(license));
  }
});

test("checkWorkspaceLicenses passes when no external dependencies are declared", () => {
  const scratch = mkdtempSync(join(tmpdir(), "kiroshi-plugins-licenses-empty-"));
  try {
    writeFileSync(join(scratch, "package.json"), JSON.stringify({ name: "root", private: true }), "utf8");
    const pkgDir = join(scratch, "packages", "demo");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "@wyrd-company/kiroshi-plugin-demo", dependencies: { "@wyrd-company/internal": "workspace:*" } }),
      "utf8",
    );
    const result = checkWorkspaceLicenses(scratch);
    assert.equal(result.checked, 0);
    assert.deepEqual(result.violations, []);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("checkWorkspaceLicenses fails closed when external dependencies lack node_modules/.pnpm", () => {
  const scratch = mkdtempSync(join(tmpdir(), "kiroshi-plugins-licenses-missing-"));
  try {
    writeFileSync(
      join(scratch, "package.json"),
      JSON.stringify({ name: "root", private: true, devDependencies: { foo: "1.0.0" } }),
      "utf8",
    );
    assert.throws(() => checkWorkspaceLicenses(scratch), /Missing .*node_modules\/\.pnpm/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test("checkWorkspaceLicenses passes for allowed manifests and reports violations", () => {
  const scratch = mkdtempSync(join(tmpdir(), "kiroshi-plugins-licenses-"));
  try {
    writeFileSync(join(scratch, "package.json"), JSON.stringify({ name: "root", private: true }), "utf8");
    const pkgDir = join(scratch, "packages", "demo");
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "@wyrd-company/kiroshi-plugin-demo", dependencies: { foo: "1.0.0" } }),
      "utf8",
    );

    const okPkg = join(scratch, "node_modules", ".pnpm", "foo@1.0.0", "node_modules", "foo");
    mkdirSync(okPkg, { recursive: true });
    writeFileSync(join(okPkg, "package.json"), JSON.stringify({ name: "foo", version: "1.0.0", license: "MIT" }), "utf8");

    const pass = checkWorkspaceLicenses(scratch);
    assert.equal(pass.checked, 1);
    assert.deepEqual(pass.violations, []);

    const badPkg = join(scratch, "node_modules", ".pnpm", "bar@2.0.0", "node_modules", "@scope", "bar");
    mkdirSync(badPkg, { recursive: true });
    writeFileSync(join(badPkg, "package.json"), JSON.stringify({ name: "@scope/bar", version: "2.0.0", license: "AGPL-3.0-only" }), "utf8");

    const fail = checkWorkspaceLicenses(scratch);
    assert.equal(fail.checked, 2);
    assert.equal(fail.violations.length, 1);
    assert.match(fail.violations[0], /@scope\/bar@2\.0\.0.*AGPL-3\.0-only/u);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
