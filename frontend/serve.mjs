import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const routes = new Map([
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/app.js", ["app.js", "text/javascript"]],
]);

const host = "127.0.0.1";
const port = Number(process.env.SAFE_SUBSCRIPTION_PORT ?? 4173);

createServer(async (request, response) => {
  const asset = routes.get(request.url?.split("?", 1)[0]);
  if (!asset || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(asset ? 405 : 404).end();
    return;
  }
  try {
    const [file, contentType] = asset;
    const contents = await readFile(new URL(file, import.meta.url));
    response.writeHead(200, { "Content-Type": contentType + "; charset=utf-8", "Cache-Control": "no-store" });
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch {
    response.writeHead(500).end("Unable to read the requested file.");
  }
}).listen(port, host, () => console.log("Safe Subscription demo: http://" + host + ":" + port));
