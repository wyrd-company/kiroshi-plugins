import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { ACTIONS, invoke, resume } from "../src/backend.mjs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const manifest = pkg.kiroshi;

test("manifest declares the signed controller-only connection and matches backend actions", () => {
  assert.equal(pkg.name, "@wyrd-company/kiroshi-plugin-broam");
  assert.ok(pkg.keywords.includes("kiroshi-plugin"));
  assert.equal(manifest.pluginId, "wyrd.broam");
  assert.deepEqual(manifest.places, ["controller"]);
  assert.deepEqual(manifest.access.required, ["connection.call:wyrd.broam.service"]);
  assert.equal(manifest.backend.backendContract, "1.5");
  assert.equal(manifest.backend.operations.length, 1);
  assert.equal(manifest.backend.operations[0].tool, undefined);

  const [conn] = manifest.connections;
  assert.deepEqual(conn, {
    name: "service",
    title: "Broam",
    actions: [...ACTIONS],
    credential: false,
    signed: true,
    personOnly: true,
    controllerOnly: true,
  });
  assert.deepEqual(manifest.backend.operations[0].input.properties.action.enum, [...ACTIONS]);
});

test("invoke passes each declared action through connection.call unchanged", () => {
  for (const action of ACTIONS) {
    const payload = { sample: action };
    const step = invoke({ operation: "wyrd.broam/v1/call", input: { action, payload } });
    assert.deepEqual(step, [
      1,
      {
        operation: "connection.call",
        input: {
          connection: "wyrd.broam.service",
          action,
          payload,
        },
      },
    ]);
  }
});

test("invoke rejects unknown operations, unknown actions, and non-object payloads", () => {
  assert.equal(invoke({ operation: "wyrd.broam/v1/other", input: { action: "overview", payload: {} } })[0], 2);
  assert.equal(invoke({ operation: "wyrd.broam/v1/call", input: { action: "not.real", payload: {} } })[0], 2);
  assert.equal(invoke({ operation: "wyrd.broam/v1/call", input: { action: "overview", payload: [] } })[0], 2);
  assert.equal(invoke({ operation: "wyrd.broam/v1/call", input: { action: "overview", payload: null } })[0], 2);
});

test("resume returns Broam result and refused bodies untouched, and maps host errors", () => {
  const ok = { result: { at: "2027-03-07T10:00:00Z" } };
  assert.deepEqual(resume({ result: ok }), [0, ok]);

  const refused = { refused: { code: "share-too-large", message: "At most 55%.", limit: { target: { kind: "budget", budget: "a/b" }, pool: null, share: 55 } } };
  assert.deepEqual(resume({ result: refused }), [0, refused]);

  assert.deepEqual(resume({ error: { code: "denied", message: "No address configured." } }), [
    2,
    { code: "wyrd.broam/denied", message: "No address configured." },
  ]);
  assert.deepEqual(resume({ error: { code: "timeout", message: "The invocation deadline has passed." } }), [
    2,
    { code: "wyrd.broam/timeout", message: "The invocation deadline has passed." },
  ]);
  assert.deepEqual(resume({ result: null }), [
    2,
    { code: "wyrd.broam/backend_failed", message: "Broam returned an unexpected response." },
  ]);
  assert.deepEqual(resume({ result: { unexpected: true } }), [
    2,
    { code: "wyrd.broam/backend_failed", message: "Broam returned an unexpected response." },
  ]);
});
