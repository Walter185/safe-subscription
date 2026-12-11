import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { checkSignature, cst } from "@meshsdk/core";
import { subscriptionPaymentKey } from "./dist/index.js";
import { providerLabelSessionSeconds } from "./provider-label-cookie.mjs";

export const providerLabelsConfigured = () =>
  /^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(process.env.SUPABASE_URL ?? "")
  && /^(sb_secret_|eyJ)/.test(process.env.SUPABASE_SECRET_KEY ?? "");

export function createProviderLabels(secret) {
  const mac = (data) => createHmac("sha256", secret).update("provider-labels:" + data).digest();
  const issue = (claims) => {
    const data = Buffer.from(JSON.stringify(claims)).toString("base64url");
    return data + "." + mac(data).toString("base64url");
  };
  function claimsFor(token, purpose, origin) {
    if (typeof token !== "string" || !/^[\w-]{1,1024}\.[\w-]{43}$/.test(token)) {
      throw new Error("Sign in with Lace to sync provider names.");
    }
    const [data, signature] = token.split(".");
    if (!timingSafeEqual(mac(data), Buffer.from(signature, "base64url"))) throw new Error("Invalid wallet session.");
    const claims = JSON.parse(Buffer.from(data, "base64url").toString());
    if (claims.purpose !== purpose || claims.origin !== origin || claims.expires <= Date.now()) {
      throw new Error("The wallet session or challenge expired. Sign in with Lace again.");
    }
    return claims;
  }

  function messageFor(claims) {
    return [
      "Safe Subscription — enable private provider names and invoices",
      "This message gives access to off-chain dashboard data and does not authorize spending.",
      "Site: " + claims.origin,
      "Preprod address: " + claims.address,
      "Challenge: " + claims.nonce,
      "Expires: " + new Date(claims.expires).toISOString(),
    ].join("\n");
  }

  async function request(path, options = {}) {
    const key = process.env.SUPABASE_SECRET_KEY;
    const response = await fetch(process.env.SUPABASE_URL + "/rest/v1/" + path, {
      ...options,
      signal: AbortSignal.timeout(8000),
      headers: {
        apikey: key,
        ...(key.startsWith("eyJ") ? { Authorization: "Bearer " + key } : {}),
        "Content-Type": "application/json",
        ...options.headers,
      },
    });
    if (options.method === "POST" && path === "wallet_label_challenges" && response.status === 409) {
      throw new Error("This wallet challenge has already been used.");
    }
    if (!response.ok) throw new Error("Provider name storage is unavailable.");
    return response;
  }

  function requireWalletSession(body, origin) {
    try {
      const { owner } = claimsFor(body.session, "dashboard-session", origin);
      if (typeof body.address !== "string" || body.address.length > 120 || subscriptionPaymentKey(body.address) !== owner) {
        throw new Error("The signed session belongs to a different Lace account.");
      }
      return owner;
    } catch (error) {
      error.statusCode = 401;
      throw error;
    }
  }

  async function run(action, body, origin) {
    if (!providerLabelsConfigured()) throw new Error("Provider name sync is not configured.");
    if (!origin) throw new Error("A trusted site origin is required.");
    if (action === "labels-challenge") {
      if (typeof body.address !== "string" || body.address.length > 120) throw new Error("Use a Preprod payment address.");
      const owner = subscriptionPaymentKey(body.address);
      const claims = {
        purpose: "challenge", address: body.address, owner, origin,
        nonce: randomBytes(24).toString("hex"), expires: Date.now() + 120_000,
      };
      return { challenge: issue(claims), message: Buffer.from(messageFor(claims)).toString("hex") };
    }
    if (action === "labels-session") {
      const claims = claimsFor(body.challenge, "challenge", origin);
      const { key, signature } = body.proof ?? {};
      if (![key, signature].every((part) => typeof part === "string" && part.length <= 4096 && /^(?:[a-f0-9]{2})+$/i.test(part))) {
        throw new Error("Lace returned an invalid signature.");
      }
      // Require the payment key even when the original address has a stake credential.
      const paymentAddress = cst.serializeAddress({ pubKeyHash: claims.owner }, 0);
      const verified = await checkSignature(messageFor(claims), { key, signature }, paymentAddress).catch(() => false);
      if (!verified || claims.expires <= Date.now()) throw new Error("Lace could not prove ownership of this payment address.");
      await request("wallet_label_challenges", {
        method: "POST",
        body: JSON.stringify({ nonce: claims.nonce, expires_at: new Date(claims.expires).toISOString() }),
      });
      void request("wallet_label_challenges?" + new URLSearchParams({
        expires_at: "lt." + new Date().toISOString(),
      }), { method: "DELETE" }).catch(() => {});
      return { session: issue({
        purpose: "dashboard-session", owner: claims.owner, origin,
        expires: Date.now() + providerLabelSessionSeconds * 1000,
      }) };
    }
    if (action === "labels-list" && !body.session) return { authorizationRequired: true };
    const owner = requireWalletSession(body, origin);
    if (action === "labels-list") {
      const params = new URLSearchParams({ owner_key: "eq." + owner, select: "provider_address,label" });
      return (await request("wallet_provider_labels?" + params)).json();
    }
    if (action !== "labels-save") throw new Error("Unknown provider name action.");
    const label = typeof body.label === "string" ? body.label.trim() : "";
    if (!label || label.length > 60 || typeof body.provider !== "string" || body.provider.length > 120) {
      throw new Error("Enter a provider name of up to 60 characters and a Preprod address.");
    }
    subscriptionPaymentKey(body.provider);
    await request("wallet_provider_labels", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates" },
      body: JSON.stringify({ owner_key: owner, provider_address: body.provider, label }),
    });
    return { saved: true };
  }
  return { run, request, requireWalletSession };
}
