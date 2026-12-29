// Kiroshi backend contract 1.5, on the Controller. Passes each action to Broam through the
// declared signed connection `wyrd.broam.service` and holds no budget rule of its own.

const PLUGIN_ID = "wyrd.broam";
const CONNECTION = `${PLUGIN_ID}.service`;
const OPERATION = `${PLUGIN_ID}/v1/call`;

export const ACTIONS = Object.freeze([
  "overview",
  "thread",
  "threads",
  "turn.check",
  "shares.preview",
  "shares.save",
  "budget.preview",
  "budget.add",
  "budget.edit",
  "budget.remove",
  "lending.save",
  "thread.label",
  "override.grant",
  "override.withdraw",
  "need.ask",
  "thread.move",
  "ready.add",
  "ready.order",
  "ready.remove",
  "promotion.save",
  "promotion.remove",
  "workspace.hold",
  "workspace.remove",
  "change.undo",
]);

const ALLOWED = new Set(ACTIONS);

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export function invoke({ operation, input }) {
  if (operation !== OPERATION) {
    return [2, { code: `${PLUGIN_ID}/unknown_operation`, message: `Unknown operation ${operation}.` }];
  }
  if (!isPlainObject(input) || typeof input.action !== "string" || !ALLOWED.has(input.action) || !isPlainObject(input.payload)) {
    return [2, { code: `${PLUGIN_ID}/invalid_input`, message: "Expected a Broam action and object payload." }];
  }
  return [
    1,
    {
      operation: "connection.call",
      input: {
        connection: CONNECTION,
        action: input.action,
        payload: input.payload,
      },
    },
  ];
}

export function resume(outcome) {
  if (outcome?.error) {
    const rawCode = typeof outcome.error.code === "string" && outcome.error.code ? outcome.error.code : "backend_failed";
    const code = rawCode.startsWith(`${PLUGIN_ID}/`) ? rawCode : `${PLUGIN_ID}/${rawCode}`;
    const message = typeof outcome.error.message === "string" && outcome.error.message ? outcome.error.message : "Broam could not be reached.";
    return [2, { code, message }];
  }
  const body = outcome?.result;
  if (!isPlainObject(body) || (!Object.hasOwn(body, "result") && !Object.hasOwn(body, "refused"))) {
    return [2, { code: `${PLUGIN_ID}/backend_failed`, message: "Broam returned an unexpected response." }];
  }
  return [0, body];
}
