import { subscriptionPaymentKey } from "./dist/index.js";

export function createSubscriptionInvoices({ request, requireWalletSession, provider, chainTime }) {
  const table = "subscription_invoices";
  const url = (params) => table + "?" + new URLSearchParams(params);
  const currentPeriod = (terms, now) => Math.floor((now - terms.startsAt) / terms.periodLength);

  async function issue(body, origin, readOutput) {
    const owner = requireWalletSession(body, origin);
    const { reference, amount } = body;
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const details = typeof body.details === "string" ? body.details.trim() : "";
    if (!description || description.length > 120 || !Number.isSafeInteger(amount) || amount < 1) {
      throw new Error("Enter a description and a positive invoice amount.");
    }
    if (details.length > 500 || (body.details != null && typeof body.details !== "string")) {
      throw new Error("Enter up to 500 characters of invoice details.");
    }
    const { terms, lastPaidPeriod, balance, root } = await readOutput(reference);
    if (owner !== subscriptionPaymentKey(terms.provider)) throw new Error("Only the approved provider can issue this invoice.");
    const now = await chainTime(provider);
    const period = currentPeriod(terms, now);
    if (now < terms.startsAt || now >= terms.expiresAt || period <= lastPaidPeriod) {
      throw new Error("The current billing period is no longer available.");
    }
    if (amount < terms.minimum || amount > terms.maximum || amount >= balance) {
      throw new Error("The invoice must be within the approved range and leave a prepaid balance.");
    }
    const result = await request(url({ on_conflict: "subscription_hash,subscription_index,billing_period" }), {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify({
        customer_key: subscriptionPaymentKey(terms.customer),
        provider_key: owner,
        subscription_hash: root.txHash,
        subscription_index: root.outputIndex,
        billing_period: period,
        period_ends_at: new Date(Math.min(terms.expiresAt, terms.startsAt + (period + 1) * terms.periodLength)).toISOString(),
        description,
        ...(details && { details }),
        amount_lovelace: amount,
      }),
    });
    const [invoice] = await result.json();
    if (invoice) return { id: invoice.id };
    const duplicate = await request(url({
      subscription_hash: "eq." + root.txHash,
      subscription_index: "eq." + root.outputIndex,
      billing_period: "eq." + period,
      provider_key: "eq." + owner,
      payment_hash: "is.null",
      confirmed_at: "is.null",
      select: "id",
    }));
    const [existing] = await duplicate.json();
    if (existing) return { id: existing.id };
    throw new Error("An invoice already exists for this subscription and billing period.");
  }

  async function list(body, origin, historicalHash) {
    const owner = requireWalletSession(body, origin);
    const response = await request(url({
      or: "(customer_key.eq." + owner + ",provider_key.eq." + owner + ")",
      order: "issued_at.desc",
      limit: "50",
    }));
    let checks = 0;
    return Promise.all((await response.json()).map(async (row) => {
      let failed = false;
      if (row.payment_hash && !row.confirmed_at && checks < 5) {
        checks++;
        failed = await checkPayment(row) === "Failed";
      }
      const recoveredReceipt = row.payment_hash === historicalHash
        && row.description === "Historical subscription payment"
        && row.details === "Confirmed Cardano payment linked to the invoice history.";
      return {
        id: row.id,
        description: recoveredReceipt ? "Subscription payment" : row.description,
        ...(recoveredReceipt && { paymentDate: row.confirmed_at }),
        details: row.details ?? null,
        issuedAt: row.issued_at,
        amount: row.amount_lovelace,
        period: row.billing_period + 1,
        reference: { txHash: row.subscription_hash, outputIndex: row.subscription_index },
        role: row.provider_key === owner ? "Provider" : "Customer",
        status: row.confirmed_at ? "Paid" : failed ? "Failed" : row.payment_hash ? "Submitted"
          : Date.parse(row.period_ends_at) <= Date.now() ? "Expired" : "Open",
        paymentHash: row.payment_hash,
      };
    }));
  }

  async function edit(body, origin) {
    const owner = requireWalletSession(body, origin);
    if (typeof body.invoiceId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.invoiceId)) {
      throw new Error("Select a valid invoice.");
    }
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const details = typeof body.details === "string" ? body.details.trim() : "";
    if (!description || description.length > 120) throw new Error("Enter an invoice title of up to 120 characters.");
    if (details.length > 500 || (body.details != null && typeof body.details !== "string")) {
      throw new Error("Enter up to 500 characters of invoice details.");
    }
    const response = await request(url({
      id: "eq." + body.invoiceId,
      provider_key: "eq." + owner,
      payment_hash: "is.null",
      confirmed_at: "is.null",
      period_ends_at: "gt." + new Date().toISOString(),
    }), {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ description, details: details || null }),
    });
    const [invoice] = await response.json();
    if (!invoice) throw new Error("Only the approved provider can edit an open invoice.");
    return { id: invoice.id };
  }

  async function checkPayment(invoice) {
    if (invoice.confirmed_at) return "Paid";
    const tx = await provider.fetchTxInfo(invoice.payment_hash).catch(() => null);
    if (tx?.hash !== invoice.payment_hash || !(Number(tx.blockHeight) > 0)) return "Submitted";
    if (tx.validContract === false) return "Failed";
    if (tx.validContract !== true) return "Submitted";
    const confirmedAt = new Date().toISOString();
    await request(url({ id: "eq." + invoice.id, payment_hash: "eq." + invoice.payment_hash, confirmed_at: "is.null" }), {
      method: "PATCH",
      body: JSON.stringify({ confirmed_at: confirmedAt }),
    });
    invoice.confirmed_at = confirmedAt;
    return "Paid";
  }

  async function paymentResult(invoice) {
    if (!invoice?.payment_hash) return null;
    const status = await checkPayment(invoice);
    return status === "Failed" ? null : { invoiceId: invoice.id, txHash: invoice.payment_hash, existingPayment: status };
  }

  async function providerInvoice(id, owner) {
    const response = await request(url({ id: "eq." + id, provider_key: "eq." + owner }));
    const [invoice] = await response.json();
    return invoice;
  }

  async function existingPayment(id, owner) {
    return paymentResult(await providerInvoice(id, owner));
  }

  async function payable(body, origin) {
    const owner = requireWalletSession(body, origin);
    if (typeof body.invoiceId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(body.invoiceId)) {
      throw new Error("Select a valid invoice.");
    }
    const invoice = await providerInvoice(body.invoiceId, owner);
    const payment = await paymentResult(invoice);
    if (payment) return { payment };
    if (!invoice || invoice.payment_hash || Date.parse(invoice.period_ends_at) <= Date.now()) {
      throw new Error("This invoice is unavailable for collection.");
    }
    return { invoice };
  }

  async function recordPayment(id, hash) {
    await request(url({ id: "eq." + id, payment_hash: "is.null" }), {
      method: "PATCH",
      body: JSON.stringify({ payment_hash: hash }),
    });
  }

  async function linkReceipt(body, origin, receipt, verifyReceipt) {
    const owner = requireWalletSession(body, origin);
    if (owner !== receipt.providerKey) {
      if (body.preview === true) return { available: false };
      throw new Error("Only the original provider can link this payment.");
    }
    const byHash = { payment_hash: "eq." + receipt.hash, provider_key: "eq." + owner, select: "id" };
    const [existing] = await (await request(url(byHash))).json();
    if (body.preview === true) return { available: !existing };
    if (existing) return { id: existing.id };

    const payment = await verifyReceipt();
    const period = {
      subscription_hash: "eq." + payment.subscription_hash,
      subscription_index: "eq." + payment.subscription_index,
      billing_period: "eq." + payment.billing_period,
    };
    const response = await request(url({ on_conflict: "subscription_hash,subscription_index,billing_period" }), {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
      body: JSON.stringify(payment),
    });
    const [inserted] = await response.json();
    if (inserted) return { id: inserted.id };

    const existingInvoice = await request(url({
      ...period,
      provider_key: "eq." + owner,
      customer_key: "eq." + payment.customer_key,
      amount_lovelace: "eq." + payment.amount_lovelace,
      payment_hash: "is.null",
      confirmed_at: "is.null",
    }), {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ payment_hash: payment.payment_hash, confirmed_at: payment.confirmed_at }),
    });
    const [linked] = await existingInvoice.json();
    const [concurrent] = linked ? [] : await (await request(url(byHash))).json();
    if (linked || concurrent) return { id: (linked ?? concurrent).id };
    throw new Error("An invoice for that period has a different amount or payment.");
  }

  return { issue, list, edit, payable, existingPayment, recordPayment, linkReceipt };
}
