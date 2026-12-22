#!/usr/bin/env node
// Offline dependency license policy check across the pnpm workspace.
// Reads installed package manifests from the root `node_modules/.pnpm` store
// (no network access) and rejects missing or non-permissive licenses that are
// incompatible with this repository's Apache-2.0 license.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Permissive licenses compatible with Apache-2.0.
export const ALLOWED_LICENSES = new Set([
  "0BSD",
  "Apache-2.0",
  "BlueOak-1.0.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "CC0-1.0",
  "ISC",
  "MIT",
  "Python-2.0",
  "Unlicense",
]);

function normalizeLicenseField(raw) {
  if (typeof raw === "string") return raw.trim();
  if (raw && typeof raw === "object" && typeof raw.type === "string") return raw.type.trim();
  return "";
}

function tokenizeSpdx(expression) {
  const tokens = [];
  const pattern = /\s*([()]|[A-Za-z0-9.+-]+)\s*/gyu;
  let index = 0;
  while (index < expression.length) {
    pattern.lastIndex = index;
    const match = pattern.exec(expression);
    if (!match) return null;
    const raw = match[1];
    if (raw === "(" || raw === ")") {
      tokens.push({ kind: raw });
    } else if (raw === "AND" || raw === "OR") {
      tokens.push({ kind: raw });
    } else if (raw === "WITH") {
      // License exceptions are not evaluated; fail closed so they require explicit review.
      return null;
    } else {
      tokens.push({ kind: "ID", value: raw });
    }
    index = pattern.lastIndex;
  }
  return tokens;
}

function parseSpdx(tokens) {
  let cursor = 0;

  function parseOr() {
    let left = parseAnd();
    if (!left) return null;
    while (tokens[cursor]?.kind === "OR") {
      cursor += 1;
      const right = parseAnd();
      if (!right) return null;
      left = { kind: "OR", left, right };
    }
    return left;
  }

  function parseAnd() {
    let left = parsePrimary();
    if (!left) return null;
    while (tokens[cursor]?.kind === "AND") {
      cursor += 1;
      const right = parsePrimary();
      if (!right) return null;
      left = { kind: "AND", left, right };
    }
    return left;
  }

  function parsePrimary() {
    const token = tokens[cursor];
    if (!token) return null;
    if (token.kind === "(") {
      cursor += 1;
      const inner = parseOr();
      if (!inner || tokens[cursor]?.kind !== ")") return null;
      cursor += 1;
      return inner;
    }
    if (token.kind === "ID") {
      cursor += 1;
      return token;
    }
    return null;
  }

  const ast = parseOr();
  if (!ast || cursor !== tokens.length) return null;
  return ast;
}

function evalSpdx(node, allowed) {
  if (node.kind === "ID") return allowed.has(node.value);
  if (node.kind === "AND") return evalSpdx(node.left, allowed) && evalSpdx(node.right, allowed);
  if (node.kind === "OR") return evalSpdx(node.left, allowed) || evalSpdx(node.right, allowed);
  return false;
}

// Evaluates SPDX license expressions with proper parenthesization and precedence (`AND` binds tighter than `OR`), failing closed on unsupported or malformed forms.
export function isLicenseAllowed(expression, allowed = ALLOWED_LICENSES) {
  const cleaned = expression.trim();
  if (!cleaned) return false;
  const tokens = tokenizeSpdx(cleaned);
  if (!tokens || tokens.length === 0) return false;
  const ast = parseSpdx(tokens);
  if (!ast) return false;
  return evalSpdx(ast, allowed);
}

function listWorkspaceManifests(root) {
  const manifests = [];
  const rootManifest = join(root, "package.json");
  if (existsSync(rootManifest)) manifests.push(rootManifest);
  const packagesDir = join(root, "packages");
  if (existsSync(packagesDir) && lstatSync(packagesDir).isDirectory()) {
    for (const entry of readdirSync(packagesDir)) {
      const pkgDir = join(packagesDir, entry);
      if (!lstatSync(pkgDir).isDirectory()) continue;
      const manifestPath = join(pkgDir, "package.json");
      if (existsSync(manifestPath)) manifests.push(manifestPath);
    }
  }
  return manifests;
}

function hasRequiredExternalDependencies(manifestPaths) {
  for (const manifestPath of manifestPaths) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const peerMeta = manifest.peerDependenciesMeta && typeof manifest.peerDependenciesMeta === "object" ? manifest.peerDependenciesMeta : {};
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const deps = manifest[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== "string") continue;
        if (spec.startsWith("workspace:") || spec.startsWith("link:")) continue;
        if (field === "peerDependencies" && peerMeta[name]?.optional === true) continue;
        return true;
      }
    }
  }
  return false;
}

function collectInstalledPackages(root) {
  const virtualStore = join(root, "node_modules", ".pnpm");
  if (!existsSync(virtualStore)) {
    return null;
  }
  const found = [];
  for (const storeEntry of readdirSync(virtualStore)) {
    if (storeEntry === "node_modules" || storeEntry.startsWith(".")) continue;
    const nestedModules = join(virtualStore, storeEntry, "node_modules");
    if (!existsSync(nestedModules)) continue;
    for (const entry of readdirSync(nestedModules)) {
      const fullPath = join(nestedModules, entry);
      if (entry.startsWith("@")) {
        if (!lstatSync(fullPath).isDirectory()) continue;
        for (const scoped of readdirSync(fullPath)) {
          const pkgPath = join(fullPath, scoped);
          if (lstatSync(pkgPath).isSymbolicLink()) continue;
          const manifestPath = join(pkgPath, "package.json");
          if (existsSync(manifestPath)) found.push(manifestPath);
        }
      } else {
        if (lstatSync(fullPath).isSymbolicLink()) continue;
        const manifestPath = join(fullPath, "package.json");
        if (existsSync(manifestPath)) found.push(manifestPath);
      }
    }
  }
  return found;
}

export function checkWorkspaceLicenses(root = REPO_ROOT) {
  const workspaceManifests = listWorkspaceManifests(root);
  const requiresExternalDeps = hasRequiredExternalDependencies(workspaceManifests);
  const manifests = collectInstalledPackages(root);

  if (manifests === null) {
    if (!requiresExternalDeps) {
      return { checked: 0, violations: [] };
    }
    const virtualStore = join(root, "node_modules", ".pnpm");
    throw new Error(`Missing ${virtualStore}; run pnpm install --frozen-lockfile first.`);
  }

  const violations = [];
  if (manifests.length === 0) {
    if (requiresExternalDeps) {
      violations.push("workspace: external dependencies declared, but no installed dependencies found under node_modules/.pnpm");
    }
    return { checked: 0, violations };
  }

  let checked = 0;
  for (const manifestPath of manifests) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const name = manifest.name ?? manifestPath;
    const version = manifest.version ?? "unknown";
    const license = normalizeLicenseField(manifest.license);
    checked += 1;
    if (!isLicenseAllowed(license)) {
      violations.push(`${name}@${version} has disallowed or missing license ${JSON.stringify(license || "(missing)")}`);
    }
  }
  return { checked, violations };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { checked, violations } = checkWorkspaceLicenses();
  if (violations.length > 0) {
    for (const violation of violations) console.error(`FAIL ${violation}`);
    process.exit(1);
  }
  if (checked === 0) {
    console.log("PASS 0 external dependencies declared across workspace manifests");
  } else {
    console.log(`PASS ${checked} installed dependency manifests use allowed Apache-2.0-compatible licenses`);
  }
}
