import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { addWitnesses, BlockfrostProvider, KoiosProvider, resolveTxHash, TxBuilder } from "@meshsdk/core";
import { createProviderLabels, providerLabelsConfigured } from "./provider-labels.mjs";
import { createSubscriptionInvoices } from "./subscription-invoices.mjs";
import {
  SubscriptionContract, chainTime, launchSettings, settingsRefFor, subscriptionPaymentKey,
} from "./dist/index.js";

const network = "preprod";
const historicalReceipt = {
  hash: "8481722f56afef03095e506c5ba9239d9fb7d9c77beca50a847dc775bff53950",
  providerKey: "26b134e126be75a6862b6f798e1c4247681703c89e090f98f37679c4",
  priorHash: "0bfa7f76fc9d2a18e0a01b7247066ef3911075f329768db352c48c027e21fe8c",
  amount: 10_000_000,
  confirmedAt: "2026-12-11T14:13:04.000Z",
};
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

  async subscriptionInputs(hash) {
    const response = await fetch("https://preprod.koios.rest/api/v1/tx_info", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ _tx_hashes: [hash], _inputs: true }),
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) throw new Error("Preprod could not load the subscription history.");
    const [tx] = await response.json();
    if (tx?.tx_hash !== hash || !Array.isArray(tx.inputs)) {
      throw new Error("Preprod has not indexed the subscription history.");
    }
    return tx.inputs.map((input) => ({
      address: input.payment_addr.bech32, txHash: input.tx_hash, outputIndex: input.tx_index,
    }));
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

  function contract(deployment, legacy = false) {
    return new SubscriptionContract({ provider, network, settings: settingsRefFor(validateDeployment(deployment), 0), legacy });
  }

  async function cancellationHistory(action, body, origin) {
    const owner = runLabels.requireWalletSession(body, origin);
    const table = "subscription_cancellation_history";
    if (action === "history-list") {
      const params = new URLSearchParams({
        or: "(customer_key.eq." + owner + ",provider_key.eq." + owner + ")",
        order: "cancelled_at.desc,tx_hash.desc",
        limit: "100",
      });
      const response = await runLabels.request(table + "?" + params);
      return (await response.json()).map((row) => ({
        hash: row.tx_hash, provider: row.provider_address, refunded: row.refund_lovelace,
        customer: row.customer_key === owner, cancelledAt: row.cancelled_at,
        closedState: row.closed_state ?? "Cancelled",
      }));
    }

    async function koios(path, data) {
      const response = await fetch("https://preprod.koios.rest/api/v1/" + path, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data), signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) throw new Error("Preprod could not sync the cancellation history. Try again later.");
      return response.json();
    }
    const selected = invoiceDeployment();
    const instances = [contract(selected), contract(selected, true)];
    const addresses = instances.map((instance) => instance.address);
    if (body.hash != null && !hex(body.hash, 64)) throw new Error("Enter a valid cancellation hash.");
    const refs = body.hash ? [{ tx_hash: body.hash }] : await koios("address_txs?order=block_height.desc,tx_hash.desc&limit=40", {
      _addresses: addresses,
    });
    if (!refs.length) return { saved: 0 };
    const transactions = await koios("tx_info", {
      _tx_hashes: refs.map((ref) => ref.tx_hash), _inputs: true, _scripts: true,
    });
    const rows = [];
    for (const tx of transactions) {
      if (!hex(tx.tx_hash, 64) || !Number.isSafeInteger(tx.tx_timestamp)
        || tx.outputs?.some((output) => addresses.includes(output.payment_addr?.bech32))) continue;
      const input = tx.inputs?.find((entry) => addresses.includes(entry.payment_addr?.bech32));
      if (!input || !tx.plutus_contracts?.some((script) => script.valid_contract === true
        && script.address === input.payment_addr.bech32 && script.spends_input?.tx_hash === input.tx_hash
        && script.spends_input?.tx_index === input.tx_index && script.input?.redeemer?.datum?.value?.constructor === 1)) continue;
      const instance = instances.find((candidate) => candidate.address === input.payment_addr.bech32);
      const [spent] = await provider.fetchUTxOs(input.tx_hash, input.tx_index);
      if (!spent || spent.input.txHash !== input.tx_hash || spent.input.outputIndex !== input.tx_index) {
        throw new Error("Preprod has not indexed a cancellation input yet. Try again later.");
      }
      try {
        const { terms, balance, lastPaidPeriod } = instance.read(spent);
        const totalPeriods = Math.ceil((terms.expiresAt - terms.startsAt) / terms.periodLength);
        const closedState = lastPaidPeriod >= totalPeriods - 1 ? "Completed"
          : tx.tx_timestamp * 1000 >= terms.expiresAt ? "Expired" : "Cancelled";
        const customerKey = subscriptionPaymentKey(terms.customer);
        const providerKey = subscriptionPaymentKey(terms.provider);
        if ((owner !== customerKey && owner !== providerKey) || !tx.outputs?.some((output) =>
          output.payment_addr?.bech32 === terms.customer && Number(output.value) === balance)) continue;
        rows.push({
          tx_hash: tx.tx_hash, customer_key: customerKey, provider_key: providerKey,
          provider_address: terms.provider, refund_lovelace: balance,
          cancelled_at: new Date(tx.tx_timestamp * 1000).toISOString(), closed_state: closedState,
        });
      } catch {
        // Outputs at the script address can contain unrelated data.
      }
    }
    if (body.hash && !rows.length) throw new Error("This confirmed cancellation is not yet available in the history index.");
    if (rows.length) await runLabels.request(table + "?on_conflict=tx_hash", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify(rows),
    });
    return { saved: rows.length };
  }

  function invoiceDeployment() {
    const deployment = defaultPreprodDeployment();
    if (!deployment) throw new Error("The shared Preprod deployment is unavailable for invoicing.");
    return deployment;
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

  async function findOutput(deployment, reference) {
    if (!hex(reference?.txHash, 64) || !validIndex(reference.outputIndex)) throw new Error("Enter a valid transaction hash and output index.");
    const output = (await provider.fetchUTxOs(reference.txHash, reference.outputIndex)).find(({ input }) =>
      input.txHash === reference.txHash && input.outputIndex === reference.outputIndex);
    const instance = [contract(deployment), contract(deployment, true)].find((candidate) => candidate.address === output?.output.address);
    const utxo = instance && (await provider.fetchAddressUTxOs(instance.address)).find(({ input }) =>
      input.txHash === reference.txHash && input.outputIndex === reference.outputIndex);
    if (!utxo) throw new Error("No unspent subscription output matches that reference. Wait for confirmation or check the reference.");
    return { instance, utxo };
  }

  async function transactionInputs(hash) {
    return provider instanceof KoiosPreprodProvider
        ? await provider.subscriptionInputs(hash)
        : (await provider.fetchTxInfo(hash)).inputs
          .filter((input) => !input.collateral && !input.reference)
          .map((input) => ({
            address: input.output?.address ?? input.address,
            txHash: input.input?.txHash ?? input.tx_hash,
            outputIndex: input.input?.outputIndex ?? input.output_index,
          }));
  }

  async function subscriptionRoot(instance, reference, deployment) {
    if (!instance.supportsTopUp) return reference;
    const legacy = contract(deployment, true);
    for (let step = 0; step < 256; step++) {
      const inputs = await transactionInputs(reference.txHash);
      const parent = inputs.find((input) => input.address === instance.address);
      if (!parent) {
        const original = inputs.find((input) => input.address === legacy.address);
        if (!original) return reference;
        const [[previous], [current]] = await Promise.all([
          provider.fetchUTxOs(original.txHash, original.outputIndex),
          provider.fetchUTxOs(reference.txHash, reference.outputIndex),
        ]);
        const former = legacy.read(previous);
        const migrated = instance.read(current);
        if (migrated.balance >= former.balance && migrated.lastPaidPeriod === former.lastPaidPeriod
          && migrated.terms.customer === former.terms.customer
          && migrated.terms.startsAt === former.terms.startsAt) {
          return { txHash: original.txHash, outputIndex: original.outputIndex };
        }
        return reference;
      }
      if (!hex(parent.txHash, 64) || !validIndex(parent.outputIndex)) {
        throw new Error("Preprod returned an invalid subscription history.");
      }
      reference = { txHash: parent.txHash, outputIndex: parent.outputIndex };
    }
    throw new Error("The subscription history could not be verified.");
  }

  async function findInvoiceOutput(deployment, invoice, address) {
    const reference = { txHash: invoice.subscription_hash, outputIndex: invoice.subscription_index };
    try {
      return await findOutput(deployment, reference);
    } catch {
      // A recharge replaces the funding output while leaving the invoice attached to the subscription.
      const instance = contract(deployment);
      const portfolio = await instance.portfolio(address);
      for (const entry of portfolio) {
        if (subscriptionPaymentKey(entry.terms.provider) !== invoice.provider_key
          || subscriptionPaymentKey(entry.terms.customer) !== invoice.customer_key
          || entry.lastPaidPeriod >= invoice.billing_period) continue;
        const root = await subscriptionRoot(instance, entry.reference, deployment);
        if (root.txHash === reference.txHash && root.outputIndex === reference.outputIndex) {
          return findOutput(deployment, entry.reference);
        }
      }
      throw new Error("No current subscription output matches this invoice.");
    }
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
      if (action === "tx-status") {
        if (!hex(body.hash, 64)) throw new Error("Invalid transaction hash.");
        const tx = await provider.fetchTxInfo(body.hash).catch(() => null);
        if (tx?.hash !== body.hash || !(Number(tx.blockHeight) > 0)) return { status: "pending" };
        return { status: tx.validContract === true ? "confirmed" : tx.validContract === false ? "failed" : "pending" };
      }
      if (action === "history-list" || action === "history-sync") return cancellationHistory(action, body, origin);
      if (action === "invoice-list") return invoices.list(body, origin, historicalReceipt.hash);
      if (action === "invoice-link-receipt") {
        return invoices.linkReceipt(body, origin, historicalReceipt, async () => {
          const { hash, priorHash, amount, confirmedAt, providerKey } = historicalReceipt;
          const deployment = invoiceDeployment();
          const instance = contract(deployment);
          const [tx, inputs, outputs, priorOutputs] = await Promise.all([
            provider.fetchTxInfo(hash), transactionInputs(hash), provider.fetchUTxOs(hash), provider.fetchUTxOs(priorHash, 0),
          ]);
          const prior = priorOutputs.find(({ input }) => input.txHash === priorHash && input.outputIndex === 0);
          const continuation = outputs.find(({ input }) => input.outputIndex === 1);
          const payout = outputs.find(({ input }) => input.outputIndex === 0);
          if (tx?.hash !== hash || tx.validContract !== true || Number(tx.blockHeight) !== 5516810
            || !inputs.some((input) => input.txHash === priorHash && input.outputIndex === 0 && input.address === instance.address)
            || !prior || !continuation || !payout) throw new Error("The confirmed Preprod payment could not be verified.");
          const before = instance.read(prior);
          const after = instance.read(continuation);
          const { terms } = before;
          const period = after.lastPaidPeriod;
          const paidAt = Date.parse(confirmedAt);
          if (subscriptionPaymentKey(terms.provider) !== providerKey || payout.output.address !== terms.provider
            || !payout.output.amount.some(({ unit, quantity }) => unit === "lovelace" && Number(quantity) === amount)
            || before.balance - after.balance !== amount || JSON.stringify(terms) !== JSON.stringify(after.terms)
            || period !== Math.floor((paidAt - terms.startsAt) / terms.periodLength) || period <= before.lastPaidPeriod
            || paidAt >= terms.expiresAt) throw new Error("The historic payment does not match its subscription.");
          const root = await subscriptionRoot(instance, prior.input, deployment);
          return {
            customer_key: subscriptionPaymentKey(terms.customer),
            provider_key: providerKey,
            subscription_hash: root.txHash,
            subscription_index: root.outputIndex,
            billing_period: period,
            period_ends_at: new Date(Math.min(terms.expiresAt, terms.startsAt + (period + 1) * terms.periodLength)).toISOString(),
            description: "Historical subscription payment",
            details: "Confirmed Cardano payment linked to the invoice history.",
            amount_lovelace: amount,
            issued_at: confirmedAt,
            payment_hash: hash,
            confirmed_at: confirmedAt,
          };
        });
      }
      if (action === "invoice-edit") return invoices.edit(body, origin);
      if (action === "invoice-issue") {
        const deployment = invoiceDeployment();
        return invoices.issue(body, origin, async (reference) => {
          const { instance, utxo } = await findOutput(deployment, reference);
          return { ...instance.read(utxo), root: await subscriptionRoot(instance, reference, deployment) };
        });
      }
      if (action === "invoice-pay") {
        const { invoice, payment } = await invoices.payable(body, origin);
        if (payment) return payment;
        try {
          const { instance, utxo } = await findInvoiceOutput(invoiceDeployment(), invoice, body.address);
          const { address, wallet } = await readWallet(body.wallet);
          const { terms } = instance.read(utxo);
          if (subscriptionPaymentKey(address) !== invoice.provider_key
            || subscriptionPaymentKey(terms.provider) !== invoice.provider_key
            || subscriptionPaymentKey(terms.customer) !== invoice.customer_key) {
            throw new Error("The connected provider and invoice must match the on-chain subscription.");
          }
          const built = await instance.collect(wallet, utxo, invoice.amount_lovelace, invoice.billing_period);
          return stage(built, { invoiceId: invoice.id, invoiceProvider: invoice.provider_key });
        } catch (error) {
          const existing = await invoices.existingPayment(invoice.id, invoice.provider_key).catch(() => null);
          if (existing) return existing;
          throw error;
        }
      }

      if (action === "submit") {
        const entry = verify(body.id);
        if (typeof body.witness !== "string" || body.witness.length > 32_768 || !/^(?:[0-9a-f]{2})+$/i.test(body.witness)) {
          throw new Error("Lace did not return a valid witness set.");
        }
        const { invoiceProvider, ...result } = entry.result;
        const signed = await addWitnesses(entry.tx, body.witness);
        let txHash;
        try {
          txHash = await provider.submitTx(signed);
        } catch (error) {
          const expectedHash = resolveTxHash(signed);
          const existing = await provider.fetchTxInfo(expectedHash).catch(() => null);
          if (existing?.hash !== expectedHash || existing.validContract !== true
            || !(Number(existing.blockHeight) > 0)) {
            const payment = result.invoiceId && invoiceProvider
              && await invoices.existingPayment(result.invoiceId, invoiceProvider).catch(() => null);
            if (payment) return payment;
            throw error;
          }
          txHash = expectedHash;
        }
        if (entry.result.invoiceId) {
          try {
            await invoices.recordPayment(entry.result.invoiceId, txHash);
          } catch {
            return { ...result, txHash, receiptPending: true };
          }
        }
        return { ...result, txHash };
      }

      if (action === "inspect") {
        const { instance, utxo } = await findOutput(body.deployment, body.reference);
        return { ...instance.read(utxo), scriptAddress: instance.address };
      }

      if (action === "portfolio") {
        const entries = await Promise.all([contract(body.deployment), contract(body.deployment, true)]
          .map((instance) => instance.portfolio(body.address)));
        const portfolio = entries.flat();
        if (body.invoiceReferences === true) {
          const instance = contract(body.deployment);
          await Promise.all(portfolio.filter((entry) => entry.role.includes("Provider") && entry.supportsTopUp)
            .map(async (entry) => {
              entry.invoiceReference = await subscriptionRoot(instance, entry.reference, body.deployment).catch(() => null);
            }));
        }
        return portfolio.sort((left, right) => right.terms.startsAt - left.terms.startsAt);
      }

      if (!["setup", "fund", "collect", "cancel", "top-up", "amend"].includes(action)) throw new Error("Unknown Preprod action.");
      const days = Number(body.interval);
      const periods = Number(body.periods);
      if (action === "fund" || action === "amend") {
        if (![1, 7, 30, 90].includes(days) || !Number.isInteger(periods) || periods < 1 || periods > 120) {
          throw new Error("Choose a supported interval and between 1 and 120 periods.");
        }
        if (!positiveAmount(body.minimum) || !positiveAmount(body.maximum)
          || body.minimum > body.maximum || (action === "fund" && (!positiveAmount(body.balance) || body.maximum > body.balance))) {
          throw new Error("Set a positive minimum and a cap at or above it. Funding also requires covering the cap.");
        }
        subscriptionPaymentKey(body.provider);
      }
      if (action === "collect" && !positiveAmount(body.amount)) throw new Error("Enter a positive charge amount.");
      if (action === "top-up" && !positiveAmount(body.amount)) throw new Error("Enter a positive top-up amount.");
      const { address, wallet } = await readWallet(body.wallet);
      if (action === "setup") {
        const { built, deployment } = await launchSettings({ network, provider, wallet, applyDelay: 0 });
        const settings = settingsRefFor(deployment, 0);
        const scriptAddress = contract(deployment).address;
        return stage(built, { deployment, settings, scriptAddress });
      }

      if (action === "fund") {
        const instance = contract(body.deployment);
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

      const { instance, utxo } = await findOutput(body.deployment, body.reference);
      const { terms } = instance.read(utxo);
      const signer = action === "collect" ? terms.provider : terms.customer;
      if (subscriptionPaymentKey(address) !== subscriptionPaymentKey(signer)) {
        throw new Error(action === "collect" ? "Connect the approved provider in Lace." : "Connect the subscription customer in Lace.");
      }
      const built = action === "collect" ? await instance.collect(wallet, utxo, body.amount)
        : action === "top-up" ? await instance.topUp(wallet, utxo, body.amount, contract(body.deployment))
          : action === "amend" ? await instance.amend(wallet, utxo, {
            provider: body.provider, minimum: body.minimum, maximum: body.maximum,
            periodLength: days * day, expiresAt: terms.startsAt + days * day * periods,
          }, body.balance, contract(body.deployment))
            : await instance.cancel(wallet, utxo);
      const output = built.outputs.find((candidate) => candidate.label === "subscription");
      if (action !== "cancel" && !output) throw new Error("The transaction has no continuing subscription output.");
      return stage(built, { outputIndex: output?.outputIndex ?? null, scriptAddress: output?.address ?? instance.address });
    },
  };
}
