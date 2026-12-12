import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import { fileURLToPath } from "node:url";
import { providerLabelCookie, providerLabelSession } from "../off-chain/provider-label-cookie.mjs";

const routes = new Map([
  ["/", ["index.html", "text/html"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/styles.css", ["styles.css", "text/css"]],
  ["/demo-poster.jpg", ["demo-poster.jpg", "image/jpeg"]],
  ["/safe-subscription-demo.mp4", ["safe-subscription-demo.mp4", "video/mp4"]],
  ["/subscription-cards.css", ["subscription-cards.css", "text/css"]],
  ["/balance-risk.js", ["balance-risk.js", "text/javascript"]],
  ["/app.js", ["app.js", "text/javascript"]],
  ["/address.js", ["address.js", "text/javascript"]],
  ["/balance-alert.js", ["balance-alert.js", "text/javascript"]],
  ["/preprod.js", ["preprod.js", "text/javascript"]],
  ["/vendor/sweetalert2.all.min.js", ["node_modules/sweetalert2/dist/sweetalert2.all.min.js", "text/javascript"]],
]);

const host = "127.0.0.1";
const port = Number(process.env.SAFE_SUBSCRIPTION_PORT ?? 4173);

try {
  loadEnvFile(fileURLToPath(new URL("../.env", import.meta.url)));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const projectId = (process.env.BLOCKFROST_PREPROD_PROJECT_ID ?? "").trim();
const providerName = process.env.SAFE_SUBSCRIPTION_PREPROD_PROVIDER === "koios" ? "koios" : "blockfrost";
const preprodConfigured = providerName === "koios" || /^preprod[a-zA-Z0-9]+$/.test(projectId);
let preprod;
let sharedDeployment;
let labelsConfigured = false;

function json(response, status, data) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 262_144) throw new Error("The wallet request is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function preprodRequest(request, response, action) {
  const hostname = request.headers.host;
  const validHost = hostname === host + ":" + port || hostname === "localhost:" + port;
  if (!validHost || request.headers.origin && request.headers.origin !== "http://" + hostname) {
    json(response, 403, { error: "Use the local frontend to access the Preprod backend." });
    return;
  }
  if (action === "config" && request.method === "GET" && !preprodConfigured) {
    json(response, 200, { configured: false });
    return;
  }
  const isConfig = action === "config" && request.method === "GET";
  if (!isConfig && (request.method !== "POST" || !request.headers["content-type"]?.startsWith("application/json"))) {
    json(response, 405, { error: "Use a JSON POST request." });
    return;
  }
  if (action === "labels-logout") {
    response.setHeader("Set-Cookie", providerLabelCookie(undefined, false));
    json(response, 200, { cleared: true });
    return;
  }
  if (!preprodConfigured) {
    json(response, 503, { error: "Set BLOCKFROST_PREPROD_PROJECT_ID to a Preprod project key in the local .env." });
    return;
  }
  try {
    if (!preprod) {
      const { createPreprod, defaultPreprodDeployment, providerLabelsConfigured } = await import("../off-chain/preprod.mjs").catch(() => {
        throw new Error("Build the project with just build before using the Preprod wallet.");
      });
      preprod = createPreprod(projectId, undefined, providerName);
      sharedDeployment = defaultPreprodDeployment();
      labelsConfigured = providerLabelsConfigured();
    }
    if (isConfig) {
      const { height } = await preprod.run("tip");
      json(response, 200, { configured: true, provider: providerName, height, deployment: sharedDeployment, labelsConfigured });
      return;
    }
    const body = await readBody(request);
    if (action === "labels-list" || action === "labels-save" || action.startsWith("invoice-") || action.startsWith("history-")) {
      body.session = providerLabelSession(request.headers.cookie);
    }
    const result = await preprod.run(action, body, "http://" + hostname);
    if (action === "labels-session") {
      response.setHeader("Set-Cookie", providerLabelCookie(result.session, false));
      json(response, 200, { connected: true });
      return;
    }
    json(response, 200, result);
  } catch (error) {
    const message = error?.message ?? "The Preprod request failed.";
    const safeMessage = projectId ? message.split(projectId).join("[redacted]") : message;
    json(response, error?.statusCode === 401 ? 401 : 400, { error: safeMessage.slice(0, 600) });
  }
}

createServer(async (request, response) => {
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  const pathname = request.url?.split("?", 1)[0];
  if (pathname?.startsWith("/api/preprod/")) {
    await preprodRequest(request, response, pathname.slice("/api/preprod/".length));
    return;
  }
  const asset = routes.get(pathname);
  if (!asset || !["GET", "HEAD"].includes(request.method)) {
    response.writeHead(asset ? 405 : 404).end();
    return;
  }
  try {
    const [file, contentType] = asset;
    const contents = await readFile(new URL(file, import.meta.url));
    const headers = {
      "Content-Type": contentType.startsWith("video/") || contentType.startsWith("image/")
        ? contentType
        : contentType + "; charset=utf-8",
      "Content-Length": contents.length,
      "Cache-Control": "no-store",
    };
    if (contentType === "video/mp4") {
      headers["Accept-Ranges"] = "bytes";
      const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? "");
      if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, contents.length - Number(range[2]));
        const end = range[1] && range[2] ? Math.min(Number(range[2]), contents.length - 1) : contents.length - 1;
        if (start > end) {
          response.writeHead(416, { "Content-Range": "bytes */" + contents.length }).end();
          return;
        }
        headers["Content-Range"] = "bytes " + start + "-" + end + "/" + contents.length;
        headers["Content-Length"] = end - start + 1;
        response.writeHead(206, headers);
        response.end(request.method === "HEAD" ? undefined : contents.subarray(start, end + 1));
        return;
      }
    }
    response.writeHead(200, headers);
    response.end(request.method === "HEAD" ? undefined : contents);
  } catch {
    response.writeHead(500).end("Unable to read the requested file.");
  }
}).listen(port, host, () => console.log("Safe Subscription demo: http://" + host + ":" + port));
