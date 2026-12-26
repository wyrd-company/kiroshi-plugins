// The stand-in for OpenBao that `startBao` in support.mjs runs on a thread of its own.
import { createServer } from "node:http";
import { parentPort, workerData } from "node:worker_threads";

const { routes, listen } = workerData;
const requests = [];
const server = createServer(({ url, headers }, response) => {
  requests.push({ url, headers });
  const { status = 200, body } = routes[url] ?? routes["*"] ?? { status: 404, body: { errors: [] } };
  response.writeHead(status, { "Content-Type": "application/json" }).end(typeof body === "string" ? body : JSON.stringify(body));
});
server.listen(...(listen ? [listen] : [0, "127.0.0.1"]), () => {
  parentPort.postMessage(listen ? `unix://${listen}` : `http://127.0.0.1:${server.address().port}`);
});
parentPort.on("message", () => parentPort.postMessage(requests));
