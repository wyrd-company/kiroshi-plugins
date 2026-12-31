// Kiroshi's own contract packages, for tests that hold a plugin to them. They are not on npm, so the root
// package.json takes them from Kiroshi's repository, at the version after `#`. They hold TypeScript, which
// Node.js does not run from node_modules without this hook.
import { readFileSync } from "node:fs";
import { registerHooks, stripTypeScriptTypes } from "node:module";

registerHooks({
  load(url, context, nextLoad) {
    if (!/\/node_modules\/.*\.ts$/u.test(url)) return nextLoad(url, context);
    return { format: "module", source: stripTypeScriptTypes(readFileSync(new URL(url), "utf8")), shortCircuit: true };
  },
});

export const frontendExtensions = await import("@wyrd-company/kiroshi-frontend-extensions");
export const serviceContract = await import("@wyrd-company/kiroshi-service-contract");
