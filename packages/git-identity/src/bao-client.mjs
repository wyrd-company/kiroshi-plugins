// Reads paths from the OpenBao or Vault HTTP API. A plugin backend may not wait for the network, so
// catalog.mjs runs this file as a process of its own: the request comes in on stdin, which keeps the token
// out of the process list, and the answer goes out on stdout.
import http from "node:http";
import https from "node:https";
import { text } from "node:stream/consumers";

const CONCURRENT_REQUESTS = 8;
const UNIX = "unix://";

const { address, token, namespace, ca, paths } = JSON.parse(await text(process.stdin));

const socketPath = address.startsWith(UNIX) ? address.slice(UNIX.length) : undefined;
const base = new URL(socketPath ? "http://localhost" : address);
const { request, Agent } = base.protocol === "https:" ? https : http;
const agent = new Agent({ keepAlive: true, maxSockets: CONCURRENT_REQUESTS });
const headers = { "X-Vault-Request": "true", ...(token && { "X-Vault-Token": token }), ...(namespace && { "X-Vault-Namespace": namespace }) };

function read(path) {
  const { promise, resolve, reject } = Promise.withResolvers();
  request(new URL(`${base.pathname.replace(/\/+$/u, "")}/v1/${path}`, base), { agent, headers, ca, socketPath }, (response) => {
    text(response).then((body) => resolve({ status: response.statusCode, body }), reject);
  })
    .on("error", reject)
    .end();
  return promise;
}

let answer;
try {
  answer = { responses: await Promise.all(paths.map(read)) };
} catch (error) {
  answer = { failure: error.code ?? "UNKNOWN" };
}
process.stdout.write(JSON.stringify(answer), () => process.exit());
