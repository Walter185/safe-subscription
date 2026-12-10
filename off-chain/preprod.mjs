import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { addWitnesses, BlockfrostProvider, KoiosProvider, TxBuilder } from "@meshsdk/core";
import { createProviderLabels, providerLabelsConfigured } from "./provider-labels.mjs";
import { createSubscriptionInvoices } from "./subscription-invoices.mjs";
import {
  SubscriptionContract, chainTime, launchSettings, settingsRefFor, subscriptionPaymentKey,
} from "./dist/index.js";

const network = "preprod";
export { providerLabelsConfigured };
const day = 86_400_000;
const hex = (value, length) => typeof value === "string" && value.length === length && /^[0-9a-f]+$/.test(value);
const validIndex = (index) => Number.isInteger(index) && index >= 0 && index <= 65535;
const positiveAmount = (amount) => Number.isSafeInteger(amount) && amount > 0;

function validateDeployment(deployment) {
  if (!hex(deployment?.seedUtxo?.txHash, 64) || !validIndex(deployment.seedUtxo.outputIndex)
      || !hex(deployment.authKeyHash, 56) || deployment.applyDelay !== 0) {
    throw new Error("Launch or import a valid Settings deployment first.");
  }
  return deployment;
}

const publishedSettings = {
  seedUtxo: { txHash: "1b945698786a23002cac3c9a88b151c3c46f40ba849d782a597a408cbb9ad3f4", outputIndex: 0 },
  authKeyHash: "e598a976fa6102db0a466f9493a166f587014225b484ee281759f39b",
  applyDelay: 0,
};

export function defaultPreprodDeployment(value = process.env.SAFE_SUBSCRIPTION_SETTINGS_DEPLOYMENT) {
  try {
    return value ? validateDeployment(JSON.parse(value)) : validateDeployment(publishedSettings);
  } catch {
    return null;
  }
}

class KoiosPreprodProvider extends KoiosProvider {
  constructor() {
    super("preprod");
  }

  async get(path) {
    if (path !== "blocks/latest") return super.get(path);
    const [tip] = await super.get("tip");
    if (!Number.isSafeInteger(tip?.block_time)) throw new Error("Koios did not return a Preprod block time.");
    return { time: tip.block_time, height: tip.block_no, slot: tip.abs_slot };
  }
}

export function createPreprod(projectId, signingSecret = randomBytes(32), providerName = "blockfrost") {
  if (providerName !== "koios" && !/^preprod[a-zA-Z0-9]+$/.test(projectId)) {
    throw new Error("Set BLOCKFROST_PREPROD_PROJECT_ID to a Preprod project key in the local .env.");
  }
  const provider = providerName === "koios" ? new KoiosPreprodProvider() : new BlockfrostProvider(projectId);
  const builder = new TxBuilder({ network, provider });
  const sign = (payload) => createHmac("sha256", signingSecret).update(payload).digest();
  const runLabels = createProviderLabels(signingSecret);
  const invoices = createSubscriptionInvoices({ ...runLabels, provider, chainTime });

  function contract(deployment) {
    return new SubscriptionContract({ provider, network, settings: settingsRefFor(validateDeployment(deployment), 0) });
  }

  function invoiceContract() {
    const deployment = defaultPreprodDeployment();
    if (!deployment) throw new Error("The shared Preprod deployment is unavailable for invoicing.");
    return contract(deployment);
  }

  async function readWallet(data) {
    if (!Array.isArray(data?.utxos) || data.utxos.length === 0 || data.utxos.length > 100
        || typeof data.changeAddress !== "string" || data.changeAddress.length > 120
        || data.utxos.some((utxo) => typeof utxo !== "string" || utxo.length > 32_768 || !/^(?:[0-9a-f]{2})+$/i.test(utxo))) {
      throw new Error("Lace must have spendable Preprod funds to build this transaction.");
    }
    const snapshot = await builder.readPayer({
      getChangeAddress: async () => data.changeAddress,
      getUtxos: async () => data.utxos,
      getNetworkId: async () => 0,
    });
    subscriptionPaymentKey(snapshot.changeAddress);
    // CIP-30 reports the same network ID for Preview and Preprod. Verify
    // wallet inputs using the configured Preprod provider before building.
    const addresses = [...new Set(snapshot.utxos.map((utxo) => utxo.address))];
    if (addresses.length > 24) throw new Error("Use a dedicated Preprod test wallet with fewer payment addresses.");
    const available = (await Promise.all(addresses.map((address) => provider.fetchAddressUTxOs(address)))).flat();
    const outRef = (address, txHash, outputIndex) => address + ":" + txHash + "#" + outputIndex;
    const references = new Set(snapshot.utxos.map((utxo) => outRef(utxo.address, utxo.txHash, utxo.outputIndex)));
    const verified = available.filter(({ input, output }) => references.has(outRef(output.address, input.txHash, input.outputIndex)));
    if (verified.length === 0) throw new Error("No wallet inputs were confirmed on Preprod. Check the Lace network and funding.");
    const wallet = {
      getChangeAddress: async () => snapshot.changeAddress,
      getUtxos: async () => verified,
      getNetworkId: async () => 0,
    };
    return { address: snapshot.changeAddress, wallet };
  }

  async function findOutput(instance, reference) {
    if (!hex(reference?.txHash, 64) || !validIndex(reference.outputIndex)) throw new Error("Enter a valid transaction hash and output index.");
    const candidates = await provider.fetchAddressUTxOs(instance.address);
    const utxo = candidates.find(({ input }) =>
      input.txHash === reference.txHash && input.outputIndex === reference.outputIndex);
    if (!utxo) throw new Error("No unspent subscription output matches that reference. Wait for confirmation or check the reference.");
    return utxo;
  }

  function stage(built, result) {
    const payload = Buffer.from(JSON.stringify({ tx: built.tx, result, expires: Date.now() + 180_000 })).toString("base64url");
    return { id: payload + "." + sign(payload).toString("base64url"), transaction: built.tx };
  }

  function verify(id) {
    if (typeof id !== "string" || id.length > 200_000 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(id)) {
      throw new Error("Build a new transaction before signing.");
    }
    const [payload, signature] = id.split(".");
    const provided = Buffer.from(signature, "base64url");
    const expected = sign(payload);
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw new Error("The unsigned transaction changed. Build a new transaction before signing.");
    }
    const entry = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (entry.expires < Date.now()) throw new Error("The unsigned transaction expired. Build it again.");
    return entry;
  }

  return {
    async run(action, body, origin) {
      if (action === "tip") {
        const block = await provider.get("blocks/latest");
        return { height: Number(block.height), slot: Number(block.slot) };
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("The wallet request must be a JSON object.");
      if (typeof action === "string" && action.startsWith("labels-")) return runLabels.run(action, body, origin);
      if (action === "invoice-list") return invoices.list(body, origin);
      if (action === "invoice-issue") return invoices.issue(body, origin, invoiceContract(), findOutput);
      if (action === "invoice-pay") {
        const invoice = await invoices.payable(body, origin);
        const instance = invoiceContract();
        const reference = { txHash: invoice.subscription_hash, outputIndex: invoice.subscription_index };
        const { address, wallet } = await readWallet(body.wallet);
        const output = await findOutput(instance, reference);
        const { terms } = instance.read(output);
        if (subscriptionPaymentKey(address) !== invoice.provider_key
          || subscriptionPaymentKey(terms.provider) !== invoice.provider_key
          || subscriptionPaymentKey(terms.customer) !== invoice.customer_key) {
          throw new Error("The connected provider and invoice must match the on-chain subscription.");
        }
        const built = await instance.collect(wallet, output, invoice.amount_lovelace, invoice.billing_period);
        return stage(built, { invoiceId: invoice.id });
      }

      if (action === "submit") {
        const entry = verify(body.id);
        if (typeof body.witness !== "string" || body.witness.length > 32_768 || !/^(?:[0-9a-f]{2})+$/i.test(body.witness)) {
          throw new Error("Lace did not return a valid witness set.");
        }
        const signed = await addWitnesses(entry.tx, body.witness);
        const txHash = await provider.submitTx(signed);
        if (entry.result.invoiceId) {
          try {
            await invoices.recordPayment(entry.result.invoiceId, txHash);
          } catch {
            return { ...entry.result, txHash, receiptPending: true };
          }
        }
        return { ...entry.result, txHash };
      }

      if (action === "inspect") {
        const instance = contract(body.deployment);
        const utxo = await findOutput(instance, body.reference);
        return { ...instance.read(utxo), scriptAddress: instance.address };
      }

      if (action === "portfolio") {
        const instance = contract(body.deployment);
        return instance.portfolio(body.address);
      }

      if (!["setup", "fund", "collect", "cancel"].includes(action)) throw new Error("Unknown Preprod action.");
      const instance = action === "setup" ? null : contract(body.deployment);
      const days = Number(body.interval);
      const periods = Number(body.periods);
      if (action === "fund") {
        if (![1, 7, 30, 90].includes(days) || !Number.isInteger(periods) || periods < 1 || periods > 120) {
          throw new Error("Choose a supported interval and between 1 and 120 periods.");
        }
        if (!positiveAmount(body.minimum) || !positiveAmount(body.maximum) || !positiveAmount(body.balance)
          || body.minimum > body.maximum || body.maximum > body.balance) {
          throw new Error("Set a positive minimum and cap, and cover the cap with the prepaid balance.");
        }
        subscriptionPaymentKey(body.provider);
      }
      if (action === "collect" && !positiveAmount(body.amount)) throw new Error("Enter a positive charge amount.");
      const { address, wallet } = await readWallet(body.wallet);
      if (action === "setup") {
        const { built, deployment } = await launchSettings({ network, provider, wallet, applyDelay: 0 });
        const settings = settingsRefFor(deployment, 0);
        const scriptAddress = contract(deployment).address;
        return stage(built, { deployment, settings, scriptAddress });
      }

      if (action === "fund") {
        const block = await provider.get("blocks/latest");
        const startsAt = Number(block.time) * 1000;
        const terms = {
          customer: address, provider: body.provider, minimum: body.minimum, maximum: body.maximum,
          startsAt, periodLength: days * day, expiresAt: startsAt + days * day * periods,
        };
        const built = await instance.fund(wallet, terms, body.balance);
        const output = built.outputs.find((candidate) => candidate.label === "subscription");
        if (!output) throw new Error("The transaction has no subscription output.");
        return stage(built, { outputIndex: output.outputIndex, scriptAddress: instance.address });
      }

      const utxo = await findOutput(instance, body.reference);
      const { terms } = instance.read(utxo);
      const signer = action === "collect" ? terms.provider : terms.customer;
      if (subscriptionPaymentKey(address) !== subscriptionPaymentKey(signer)) {
        throw new Error(action === "collect" ? "Connect the approved provider in Lace." : "Connect the subscription customer in Lace.");
      }
      const built = action === "collect"
        ? await instance.collect(wallet, utxo, body.amount)
        : await instance.cancel(wallet, utxo);
      const output = built.outputs.find((candidate) => candidate.label === "subscription");
      if (action === "collect" && !output) throw new Error("The transaction has no continuing subscription output.");
      return stage(built, { outputIndex: output?.outputIndex ?? null, scriptAddress: instance.address });
    },
  };
}
