import { providerLabelCookie, providerLabelSession } from "../../off-chain/provider-label-cookie.mjs";

const providerKey = (process.env.BLOCKFROST_PREPROD_PROJECT_ID ?? "").trim();
const signingSecret = process.env.SAFE_SUBSCRIPTION_SIGNING_SECRET ?? "";
const providerName = process.env.SAFE_SUBSCRIPTION_PREPROD_PROVIDER === "koios" ? "koios" : "blockfrost";
const configured = signingSecret.length >= 32
  && (providerName === "koios" || /^preprod[a-zA-Z0-9]+$/.test(providerKey));
let preprod;

export default async function handler(request, response) {
  response.setHeader("Cache-Control", "no-store");
  const origin = request.headers.origin;
  if (origin && origin !== "https://" + request.headers.host) {
    return response.status(403).json({ error: "Use the same site for the wallet and the Preprod backend." });
  }
  const action = request.query.action;
  if (action === "config" && request.method === "GET") {
    if (!configured) {
      return response.status(200).json({ configured });
    }
    const { defaultPreprodDeployment, providerLabelsConfigured } = await import("../../off-chain/preprod.mjs");
    return response.status(200).json({
      configured,
      provider: providerName,
      deployment: defaultPreprodDeployment(),
      labelsConfigured: providerLabelsConfigured(),
    });
  }
  if (request.method !== "POST" || !request.headers["content-type"]?.startsWith("application/json")) {
    return response.status(405).json({ error: "Use a JSON POST request." });
  }
  if (action === "labels-logout") {
    response.setHeader("Set-Cookie", providerLabelCookie(undefined, true));
    return response.status(200).json({ cleared: true });
  }
  if (!configured) {
    return response.status(503).json({ error: "The hosted Preprod provider is not configured. The local demo remains available." });
  }
  try {
    const body = typeof request.body === "string" ? JSON.parse(request.body) : request.body;
    if (!body || Array.isArray(body) || typeof body !== "object" || JSON.stringify(body).length > 262_144) {
      return response.status(400).json({ error: "The wallet request is invalid or too large." });
    }
    if (!preprod) {
      const { createPreprod } = await import("../../off-chain/preprod.mjs");
      preprod = createPreprod(providerKey, signingSecret, providerName);
    }
    if (action === "labels-list" || action === "labels-save" || String(action).startsWith("invoice-") || String(action).startsWith("history-")) {
      body.session = providerLabelSession(request.headers.cookie);
    }
    const result = await preprod.run(action, body, "https://" + request.headers.host);
    if (action === "labels-session") {
      response.setHeader("Set-Cookie", providerLabelCookie(result.session, true));
      return response.status(200).json({ connected: true });
    }
    return response.status(200).json(result);
  } catch (error) {
    const message = (error?.message ?? "The Preprod request failed.").split(signingSecret).join("[redacted]");
    const safeMessage = providerKey ? message.split(providerKey).join("[redacted]") : message;
    return response.status(error?.statusCode === 401 ? 401 : 400).json({ error: safeMessage.slice(0, 600) });
  }
}
