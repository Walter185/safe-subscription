import { balanceRisk } from "./balance-risk.js";
import { isPaymentAddress, toTestnetAddress } from "./address.js";

const $ = (id) => document.getElementById(id);
const storageKey = "safe-subscription-preprod-settings";
const walletStorageKey = "safe-subscription-lace-session";
const dialog = $("preprod-dialog");
const status = $("preprod-status");
const link = $("preprod-transaction");
const manage = $("preprod-manage");
const fund = $("preprod-fund");
const invoiceForm = $("preprod-invoice");
const invoiceEditForm = $("preprod-invoice-edit");
const topUpForm = $("preprod-top-up");
const createButton = fund.querySelector('button[type="submit"]');
const noticeKey = "safe-subscription-preprod-welcome";
const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const invoiceDateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const syncedProviderLabels = new Map();

let wallet;
let walletAddress;
let deployment;
let sharedDeployment;
let providerReady = false;
let labelsConfigured = false;
let labelSession;
let checkingPrivateAccess = false;
let restoringWallet = false;
let view;
let demoView = false;
let portfolioRequest = 0;
let walletOnly = true;
let continueToSubscription = false;
let busy = false;
let editReference;
let originalEditTerms;
let invoiceSelection;
let topUpReference;
let invoiceRequest = 0;
let historyRequest = 0;
let lastPortfolioSnapshot;
let lastInvoiceSnapshot;
let lastHistorySnapshot;
let updatingDashboard = false;
let nextPortfolioRefresh = 0;
const portfolioRefreshInterval = 30_000;
const invoiceRefreshInterval = 10_000;
const historyBackfills = new Map();
const historySyncedAt = new Map();
const historyBackfillInterval = 86_400_000;
let noticeShown = false;
const pendingKey = "safe-subscription-pending-v1";
let pending = [];
try { const saved = JSON.parse(localStorage.getItem(pendingKey)); if (Array.isArray(saved)) pending = saved; } catch {}
let checkingPending = false;
const ownPending = () => pending.filter(p => p.address === walletAddress);
function persistPending() {
  try { localStorage.setItem(pendingKey, JSON.stringify(pending)); } catch {}
}
function renderPending() {
  const panel = $("portfolio-pending");
  panel.replaceChildren();
  for (const item of ownPending()) {
    const line = document.createElement("p");
    line.className = "wallet-message";
    line.textContent = item.action + " · Pending confirmation… ";
    const receipt = document.createElement("a");
    receipt.href = "https://preprod.cardanoscan.io/transaction/" + item.hash;
    receipt.target = "_blank"; receipt.rel = "noopener noreferrer";
    receipt.textContent = "View transaction";
    line.append(receipt); panel.append(line);
  }
  $("portfolio-fund").disabled = ownPending().length > 0;
}
async function checkPending() {
  if (checkingPending || !walletAddress || !ownPending().length) return;
  checkingPending = true;
  const address = walletAddress;
  let changed = false;
  try {
    for (const item of ownPending()) {
      try {
        const result = await api("tx-status", { hash: item.hash });
        if (walletAddress !== address) return;
        if (result.status !== "confirmed" && result.status !== "failed") continue;
        // Wait for the subscription index to reflect confirmed spends/outputs.
        if (result.status === "confirmed" && item.reference && deployment) {
          const entries = await api("portfolio", { deployment, address });
          if (entries.some(e => sameReference(e.reference, item.reference))) continue;
        }
        if (walletAddress !== address) return;
        pending = pending.filter(p => p.hash !== item.hash);
        persistPending(); changed = true;
        if (result.status === "confirmed" && item.action === "cancel" && labelSession && usesSharedDeployment()) {
          void api("history-sync", { address, hash: item.hash }).then(() => {
            if (walletAddress === address && $("subscription-history").open) void refreshHistory();
          }).catch(() => {});
        }
        const submission = $("portfolio-submission");
        submission.hidden = false;
        $("portfolio-submission-link").href = "https://preprod.cardanoscan.io/transaction/" + item.hash;
        $("portfolio-submission-status").textContent = result.status === "confirmed"
          ? "Transaction confirmed on Cardano Preprod." : "Cardano reports a failed transaction. Check the explorer before retrying.";
      } catch { /* Network errors are not transaction failures. Retry. */ }
    }
  } finally {
    checkingPending = false;
    if (walletAddress === address) { renderPending(); if (changed) void refreshPortfolio(); }
  }
}
function sameReference(a, b) {
  return !!a && !!b && a.txHash === b.txHash && a.outputIndex === b.outputIndex;
}
setInterval(() => void checkPending(), 5000);
try {
  deployment = JSON.parse(localStorage.getItem(storageKey));
} catch {
  deployment = null;
}

function show(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
  if (error) status.scrollIntoView({ block: "nearest" });
}

function saveDeployment(next) {
  deployment = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // The deployment remains available in this browser session.
  }
  renderDeployment();
  void refreshPortfolio();
}

function renderDeployment() {
  const canTransact = !walletOnly && !!wallet && providerReady;
  $("preprod-setup").hidden = !canTransact || !!deployment;
  $("preprod-advanced").hidden = walletOnly || !wallet || !!view;
  $("wallet-session-actions").hidden = !walletOnly || !wallet;
  $("preprod-config").hidden = walletOnly;
  if (walletOnly) link.hidden = true;
  $("copy-settings").hidden = !deployment;
  $("settings-state").textContent = deployment
    ? "A Settings deployment is selected."
    : "Import a deployment to use an existing subscription contract.";
  setView(canTransact && deployment ? view : undefined);
}

function setView(next) {
  view = next;
  $("wallet-session").hidden = !!view;
  $("preprod-config").hidden = walletOnly || !!view;
  $("preprod-advanced").hidden = walletOnly || !wallet || !!view;
  $("preprod-title").textContent = {
    fund: editReference ? "Edit subscription" : "New subscription",
    manage: "Subscription details",
    "top-up": "Add prepaid balance",
    invoice: "Issue an invoice",
    "invoice-edit": "Edit invoice",
    "invoice-payment": "Collect an invoice",
  }[view] ?? (walletOnly ? "Preprod wallet" : "Preprod authorizations");
  $("wallet-intro").hidden = !!view;
  createButton.textContent = editReference ? "Save changes" : "Create with Lace";
  $("edit-balance-note").hidden = !editReference;
  for (const action of ["fund", "manage", "top-up", "invoice", "invoice-edit", "invoice-payment"]) {
    $("preprod-" + action + "-panel").hidden = view !== action;
  }
}

function renderWallet() {
  const address = $("lace-address");
  address.textContent = walletAddress ? walletAddress.slice(0, 18) + "…" + walletAddress.slice(-6) : "No wallet connected.";
  address.title = walletAddress ?? "";
  $("preprod-title").textContent = walletOnly ? "Preprod wallet" : "Preprod authorizations";
  $("wallet-intro").textContent = walletOnly
    ? wallet ? "Lace is connected for Cardano Preprod." : "Connect Lace to use Cardano test ADA."
    : "Review and sign testnet transactions in Lace.";
  $("connect-lace").textContent = wallet ? "Reconnect Lace" : "Connect Lace";
  const trigger = $("open-preprod");
  $("header-wallet-label").textContent = wallet ? "Lace connected" : "Connect Lace";
  const headerAddress = $("header-wallet-address");
  headerAddress.textContent = walletAddress ? address.textContent : "";
  headerAddress.hidden = !wallet;
  trigger.title = walletAddress ?? "";
  trigger.classList.toggle("button-outline", !!wallet);
  trigger.classList.toggle("button-primary", !wallet);
  renderDeployment();
  renderDashboardMode();
  $("balance-notifications").hidden = !wallet || demoView;
}

function rememberWallet(connected) {
  try {
    if (connected) localStorage.setItem(walletStorageKey, "lace");
    else localStorage.removeItem(walletStorageKey);
  } catch {
    // Wallet access remains valid for the current page.
  }
}

async function api(action, body) {
  const response = await fetch("./api/preprod/" + action, body ? {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    keepalive: action === "labels-logout",
  } : undefined);
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("This hosted preview has no Preprod backend. Start the local server to submit transactions.");
  }
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error ?? "The Preprod request failed."), { status: response.status });
  return result;
}

async function connect({ closeOnSuccess = false, newSubscription = false } = {}) {
  $("portfolio-wallet-balance").textContent = "—";
  updatePortfolioMetrics();
  ++invoiceRequest;
  $("invoice-list").replaceChildren();
  $("invoice-status").textContent = "";
  $("invoice-search").value = "";
  $("portfolio-submission").hidden = true;
  labelSession = undefined;
  syncedProviderLabels.clear();
  $("provider-label-sync-status").textContent = "";
  wallet = undefined;
  walletAddress = undefined;
  ++portfolioRequest;
  $("portfolio-list").replaceChildren();
  ++historyRequest;
  $("subscription-history").open = false;
  $("subscription-history-list").replaceChildren();
  lastHistorySnapshot = undefined;
  $("subscription-history-status").textContent = "";
  clearBalanceNotifications();
  renderWallet();
  if (!globalThis.cardano?.lace?.enable) throw new Error("Open this page in a browser with Lace installed and unlocked.");
  const candidate = await globalThis.cardano.lace.enable();
  if (await candidate.getNetworkId() !== 0) throw new Error("Switch Lace to Cardano Testnet → Preprod and connect again.");
  const address = toTestnetAddress(await candidate.getChangeAddress());
  if (!isPaymentAddress(address)) throw new Error("Use a Lace testnet address controlled by a payment key.");
  wallet = candidate;
  walletAddress = address;
  demoView = false;
  rememberWallet(true);
  checkingPrivateAccess = true;
  renderWallet();
  try {
    await refreshProvider();
    await restoreProviderLabels(candidate, address);
  } finally {
    checkingPrivateAccess = false;
    renderDashboardMode();
    if (!labelSession && wallet === candidate) void refreshInvoices();
  }
  const closed = closeOnSuccess && dialog.open;
  if (closed) {
    dialog.close();
    $("open-preprod").focus();
  }
  if (closed) {
    void (async () => {
      await showPreprodWelcome(newSubscription);
      if (newSubscription && wallet === candidate && !dialog.open) {
        await openWallet("fund");
      }
    })();
  }
}

async function showPreprodWelcome(newSubscription = false) {
  if (!wallet || !providerReady || dialog.open || noticeShown || !globalThis.Swal) return;
  try {
    if (localStorage.getItem(noticeKey)) return;
    localStorage.setItem(noticeKey, "shown");
  } catch {
    // The in-memory flag still prevents repeated prompts on this page.
  }
  noticeShown = true;
  const answer = await Swal.fire({
    icon: deployment ? "success" : "info",
    title: deployment ? "Cardano Preprod is ready" : "Set up Cardano Preprod",
    text: deployment
      ? "The project Settings are already deployed. Create and manage test subscriptions from Home."
      : "Launch the shared Settings once for this deployment. Lace will ask you to approve a testnet transaction.",
    confirmButtonText: deployment ? (newSubscription ? "Continue" : "Go to Home") : "Launch Settings",
    showCancelButton: !deployment,
    cancelButtonText: "Later",
  });
  if (answer.isConfirmed && !deployment && wallet && !dialog.open) {
    await openWallet();
    $("launch-settings").click();
  }
}

async function restoreWallet() {
  try {
    if (localStorage.getItem(walletStorageKey) !== "lace") return;
    restoringWallet = true;
    renderDashboardMode();
    const reload = performance.getEntriesByType("navigation")[0]?.type === "reload";
    for (const delay of [0, 150, 350, 700, 1300]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      if (wallet || busy || dialog.open || demoView || localStorage.getItem(walletStorageKey) !== "lace") return;
      const lace = globalThis.cardano?.lace;
      if (!lace?.enable) continue;
      const enabled = await Promise.resolve().then(() => lace.isEnabled?.()).catch(() => false);
      if (!enabled && !(reload && delay === 1300)) continue;
      if (wallet || busy || dialog.open || demoView || localStorage.getItem(walletStorageKey) !== "lace") return;
      await connect();
      await showPreprodWelcome();
      return;
    }
  } catch {
    // Leave the manual connection available if Lace cannot restore access.
  } finally {
    restoringWallet = false;
    renderDashboardMode();
  }
}

function amount(value) {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(value)) throw new Error("Use a positive amount with up to six decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const result = Number(whole) * 1_000_000 + Number(fraction.padEnd(6, "0"));
  if (!result) throw new Error("Enter a positive amount.");
  return result;
}

const ada = (lovelace) => amountFormat.format(lovelace / 1_000_000) + " tADA";

function walletLovelace(cbor) {
  // A Cardano value is a coin or [coin, multiasset]. Read only the ADA amount.
  if (typeof cbor !== "string" || !/^(?:[0-9a-f]{2})+$/i.test(cbor)) throw new Error("Invalid wallet balance.");
  const array = /^(82|9f)/i.test(cbor);
  const offset = array ? 2 : 0;
  const initial = Number.parseInt(cbor.slice(offset, offset + 2), 16);
  if (initial < 24) {
    if (!array && cbor.length !== 2) throw new Error("Invalid wallet balance.");
    return initial;
  }
  const bytes = { 24: 1, 25: 2, 26: 4, 27: 8 }[initial];
  const end = offset + 2 + 2 * bytes;
  const value = Number.parseInt(cbor.slice(offset + 2, end), 16);
  if (!bytes || cbor.length < end || (!array && cbor.length !== end) || !Number.isSafeInteger(value)) {
    throw new Error("Invalid wallet balance.");
  }
  return value;
}

async function refreshWalletBalance(request, activeWallet, address) {
  try {
    if (!activeWallet?.getBalance || toTestnetAddress(await activeWallet.getChangeAddress()) !== address) {
      throw new Error("Reconnect Lace to check its balance.");
    }
    const balance = walletLovelace(await activeWallet.getBalance());
    if (request === portfolioRequest && activeWallet === wallet) {
      $("portfolio-wallet-balance").textContent = ada(balance);
    }
  } catch {
    if (request === portfolioRequest) $("portfolio-wallet-balance").textContent = "Unavailable";
  }
}

function updatePortfolioMetrics(entries) {
  const now = Date.now();
  $("portfolio-prepaid-balance").textContent = entries
    ? ada(entries.reduce((total, entry) => total + (entry.role === "Provider" ? 0 : entry.balance), 0))
    : "—";
  $("portfolio-active-count").textContent = entries
    ? entries.filter(({ terms }) => terms && terms.startsAt <= now && now < terms.expiresAt).length
    : "—";
}

function providerLabelKey(customer, provider) {
  return "safe-subscription-provider-label:" + customer + ":" + provider;
}

function providerLabel(terms) {
  if (terms.customer !== walletAddress) return "";
  const synced = syncedProviderLabels.get(terms.provider) ?? "";
  try {
    return localStorage.getItem(providerLabelKey(terms.customer, terms.provider)) ?? synced;
  } catch {
    return synced;
  }
}

function cacheProviderLabels(records, address) {
  syncedProviderLabels.clear();
  for (const { provider_address, label } of records) {
    syncedProviderLabels.set(provider_address, label);
    try {
      localStorage.setItem(providerLabelKey(address, provider_address), label);
    } catch {
      // The session and its labels also work without browser storage.
    }
  }
}

function renderDashboardMode() {
  $("lace-restore-status").hidden = !restoringWallet;
  $("open-preprod").hidden = restoringWallet;
  $("header-disconnect-lace").hidden = restoringWallet || !wallet;
  $("guest-home").hidden = restoringWallet || !!walletAddress || demoView;
  $("wallet-dashboard").hidden = restoringWallet || !walletAddress || demoView;
  $("demo-dashboard").hidden = !demoView;
  $("return-to-wallet").hidden = !walletAddress || !demoView;
  $("portfolio-address").textContent = walletAddress ? $("lace-address").textContent : "";
  $("portfolio-address").title = walletAddress ?? "";
  renderPending();
  $("sync-provider-labels").hidden = !walletAddress || !labelsConfigured || checkingPrivateAccess || !!labelSession;
  $("invoice-portfolio").hidden = !labelsConfigured;
  $("subscription-history").hidden = !labelsConfigured || !usesSharedDeployment();
  if ($("subscription-history").open && walletAddress && !demoView) void refreshHistory();
  $("provider-name-note").textContent = labelSession
    ? "Synced privately for this wallet across browsers."
    : "Saved in this browser as a label for the provider address.";
}

async function syncProviderLabels() {
  if (!wallet?.signData || !walletAddress) throw new Error("Unlock Lace to sign a message for provider name sync.");
  const address = walletAddress;
  const signingWallet = wallet;
  const changeAddress = await signingWallet.getChangeAddress();
  if (toTestnetAddress(changeAddress) !== address) throw new Error("The Lace account changed. Reconnect it first.");
  const challenge = await api("labels-challenge", { address });
  if (wallet !== signingWallet) return;
  let timeout;
  let proof;
  try {
    proof = await Promise.race([
      signingWallet.signData(changeAddress, challenge.message),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("Lace did not respond. Dismiss its message before retrying.")), 45_000);
      }),
    ]);
  } finally {
    clearTimeout(timeout);
  }
  if (wallet !== signingWallet) return;
  await api("labels-session", { challenge: challenge.challenge, proof });
  const records = await api("labels-list", { address });
  if (wallet !== signingWallet) return;
  labelSession = true;
  cacheProviderLabels(records, address);
  renderDashboardMode();
  $("provider-label-sync-status").textContent = "Provider names synced.";
  void refreshPortfolio();
  const prefix = providerLabelKey(address, "");
  try {
    for (const key of Object.keys(localStorage)) {
      if (wallet !== signingWallet) break;
      if (!key.startsWith(prefix) || syncedProviderLabels.has(key.slice(prefix.length))) continue;
      await api("labels-save", { address, provider: key.slice(prefix.length), label: localStorage.getItem(key) });
    }
  } catch {
    // A local label can still be used if it could not be copied to the server.
  }
}

async function unlockPrivateDashboard() {
  $("provider-label-sync-status").textContent = "Approve the Lace message to unlock provider names and invoices.";
  try {
    await syncProviderLabels();
  } catch (error) {
    const message = error?.message || error?.info || "Lace did not approve access to invoices.";
    $("provider-label-sync-status").textContent = message;
  }
}

function privateSessionNeedsApproval(error) {
  return error?.status === 401 || /sign in with lace|session.*expired|session belongs to a different|invalid wallet session/i.test(error?.message ?? "");
}

async function restoreProviderLabels(activeWallet, address) {
  if (!labelsConfigured || wallet !== activeWallet) return;
  try {
    const records = await api("labels-list", { address });
    if (wallet !== activeWallet || records.authorizationRequired) return;
    cacheProviderLabels(records, address);
    labelSession = true;
    renderDashboardMode();
    $("provider-label-sync-status").textContent = "Provider names synced.";
    void refreshPortfolio();
  } catch (error) {
    if (wallet !== activeWallet) return;
    if (!privateSessionNeedsApproval(error)) {
      $("provider-label-sync-status").textContent = "Private data is temporarily unavailable.";
    }
  }
}

function clearBalanceNotifications() {
  $("balance-notification-list").replaceChildren();
  $("balance-notification-count").hidden = true;
  $("balance-notification-count").textContent = "0";
  $("balance-notifications").open = false;
}
function renderBalanceNotifications(alerts) {
  const list = $("balance-notification-list");
  list.replaceChildren();
  const count = $("balance-notification-count");
  count.textContent = String(alerts.length);
  count.hidden = !alerts.length;
  if (!alerts.length) list.textContent = "No active balance alerts.";
  for (const alert of alerts) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "balance-notification-item " + alert.level;
    button.textContent = alert.name + " — " + alert.message + " Recharge subscription.";
    button.addEventListener("click", () => {
      $("balance-notifications").open = false;
      alert.recharge();
    });
    list.append(button);
  }
}

async function refreshPortfolio({ background = false } = {}) {
  const request = ++portfolioRequest;
  const list = $("portfolio-list");
  const expiredList = $("expired-subscription-list");
  const message = $("portfolio-status");
  if (!walletAddress || demoView) return;
  $("balance-notifications").hidden = false;
  if (!background) {
    $("portfolio-wallet-balance").textContent = "—";
    updatePortfolioMetrics();
    clearBalanceNotifications();
    list.replaceChildren();
    expiredList.replaceChildren();
    $("expired-subscriptions").hidden = true;
  }
  void refreshWalletBalance(request, wallet, walletAddress);
  const invoicesRequest = refreshInvoices({ background });
  if (!providerReady) {
    message.textContent = "Preprod is unavailable on this deployment.";
    return;
  }
  if (!deployment) {
    message.textContent = "Launch or import the protocol settings to load your authorizations.";
    return;
  }
  if (!background) message.textContent = "Loading authorizations for this wallet…";
  try {
    const [entries, invoices] = await Promise.all([
      api("portfolio", { deployment, address: walletAddress, invoiceReferences: !!labelSession }), invoicesRequest,
    ]);
    if (request !== portfolioRequest) return;
    updatePortfolioMetrics(entries);
    const now = Date.now();
    const snapshot = JSON.stringify({
      address: walletAddress, entries, invoices, pending: ownPending(), labelSession,
      periods: entries.map(({ terms }) => now >= terms.expiresAt
        ? null : Math.floor((now - terms.startsAt) / terms.periodLength)),
    });
    message.textContent = entries.some((entry) => entry.terms.expiresAt > now) ? "" : "This wallet has no active subscriptions.";
    const submission = $("portfolio-submission");
    if (!submission.hidden && submission.dataset.action === "fund" && entries.some((entry) =>
      entry.reference.txHash === submission.dataset.txHash)) {
      $("portfolio-submission-status").textContent = "Subscription confirmed on Cardano Preprod.";
    }
    if (background && snapshot === lastPortfolioSnapshot) return;
    list.replaceChildren();
    expiredList.replaceChildren();
    const alerts = [];
    for (const entry of entries) {
      const row = document.createElement("article");
      row.className = "authorization portfolio-row";
      const expired = entry.terms.expiresAt <= now;
      const customer = entry.role !== "Provider";
      const provider = entry.role !== "Customer";
      const heading = document.createElement("span");
      const title = document.createElement("strong");
      title.className = "provider-name";
      title.textContent = entry.terms?.provider
        ? providerLabel(entry.terms) || (entry.terms.provider.slice(0, 17) + "…" + entry.terms.provider.slice(-6))
        : entry.role;
      if (entry.terms?.provider) title.title = entry.terms.provider;
      const reference = document.createElement("span");
      reference.className = "row-period";
      reference.textContent = entry.terms
        ? "Your role: " + entry.role + " · " + (expired ? "Expired" : now < entry.terms.startsAt ? "Scheduled" : "Active") + " · " + ada(entry.terms.minimum) + "–" + ada(entry.terms.maximum)
        : entry.reference.txHash.slice(0, 10) + "…" + entry.reference.txHash.slice(-6) + "#" + entry.reference.outputIndex;
      heading.append(title, reference);
      if (entry.terms) {
        const schedule = document.createElement("span");
        schedule.className = "row-period";
        const days = entry.terms.periodLength / 86_400_000;
        const periods = (entry.terms.expiresAt - entry.terms.startsAt) / entry.terms.periodLength;
        schedule.textContent = (days === 1 ? "Daily" : "Every " + days + " days") + " · "
          + (entry.lastPaidPeriod < 0 ? "No charges yet" : "Last paid period " + (entry.lastPaidPeriod + 1) + " of " + periods);
        heading.append(schedule);
      }
      const balance = document.createElement("span");
      balance.className = "row-cap";
      balance.textContent = ada(entry.balance);
      const label = document.createElement("small");
      label.textContent = "Prepaid balance";
      balance.append(label);
      const actions = document.createElement("div");
      actions.className = "portfolio-actions";
      function action(label, handler, style = "button-outline") {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "button " + style;
        button.textContent = label;
        button.disabled = ownPending().length > 0;
        button.addEventListener("click", handler);
        actions.append(button);
      }
      async function openDetails({ cancel = false } = {}) {
        setReference(entry.reference);
        const direct = $("direct-collection");
        direct.hidden = cancel || !provider || expired;
        direct.open = false;
        manage.elements.amount.value = provider && entry.terms ? entry.terms.minimum / 1_000_000 : "";
        if (entry.terms) renderSubscriptionTerms(entry);
        $("cancel-subscription").hidden = !cancel;
        await openWallet("manage");
      }
      action("Details", () => void openDetails());
      if (provider && !expired && labelsConfigured && usesSharedDeployment() && entry.terms) {
        const { startsAt, expiresAt, periodLength } = entry.terms;
        const period = Math.floor((now - startsAt) / periodLength);
        const currentInvoice = invoices?.find((invoice) => invoice.role === "Provider"
          && sameReference(invoice.reference, entry.invoiceReference ?? entry.reference)
          && invoice.period === period + 1);
        if (now >= expiresAt || now < startsAt || period <= entry.lastPaidPeriod) {
          const info = document.createElement("span");
          info.className = "row-period";
          const next = Math.max(startsAt, startsAt + (entry.lastPaidPeriod + 1) * periodLength);
          const paid = now >= startsAt && period <= entry.lastPaidPeriod;
          info.textContent = (paid ? "Current billing period paid. " : "")
            + (now < expiresAt && next < expiresAt
              ? "Next billing period: " + new Date(next).toLocaleString() : "No billing periods remaining.");
          heading.append(info);
          action("Issue invoice", () => {}, "button-primary");
          actions.lastElementChild.disabled = true;
        } else if (currentInvoice) {
          action("View invoice", () => focusInvoice(currentInvoice.id), "button-primary");
        } else {
          action("Issue invoice", () => {
            if (!labelSession) {
              $("provider-label-sync-status").textContent = "Sign in with Lace to issue and view invoices.";
              $("sync-provider-labels").focus();
              return;
            }
            invoiceSelection = entry;
            invoiceForm.reset();
            invoiceForm.elements.amount.min = entry.terms.minimum / 1_000_000;
            invoiceForm.elements.amount.max = entry.terms.maximum / 1_000_000;
            invoiceForm.elements.amount.value = invoiceForm.elements.amount.min;
            void openWallet("invoice");
          }, "button-primary");
        }
      }
      if (customer) {
        if (!expired) {
          const recharge = () => {
            topUpReference = entry.reference;
            topUpForm.reset();
            $("top-up-balance").textContent = "Current prepaid balance: " + ada(entry.balance);
            $("top-up-upgrade").hidden = entry.supportsTopUp;
            if (!ownPending().length) void openWallet("top-up");
          };
          action("Add prepaid balance", recharge, "button-primary");
          const risk = balanceRisk(entry);
          if (risk) {
            row.classList.add("balance-" + risk.level);
            const notice = document.createElement("span");
            notice.className = "balance-risk-label";
            notice.textContent = risk.message;
            heading.append(notice);
            alerts.push({ ...risk, name: title.textContent, recharge });
          }
        }
        if (!expired) action("Edit", () => void openEdit(entry));
        action(expired ? "Recover balance" : "Cancel", async () => {
          await openDetails({ cancel: true });
          $("cancel-subscription").focus();
        }, "button-danger");
      }
      row.append(heading, balance, actions);
      (expired ? expiredList : list).append(row);
    }
    $("expired-subscriptions").hidden = !expiredList.childElementCount;
    renderBalanceNotifications(alerts);
    lastPortfolioSnapshot = snapshot;
  } catch (error) {
    if (request === portfolioRequest && (!background || !list.childElementCount)) message.textContent = error.message;
  }
}

function syncHistoryIfDue(address) {
  if (historyBackfills.has(address)) return historyBackfills.get(address);
  const key = "safe-subscription-history-sync:" + address;
  let lastSync = historySyncedAt.get(address) ?? 0;
  try { lastSync = Math.max(lastSync, Number(localStorage.getItem(key)) || 0); } catch {}
  if (Date.now() - lastSync < historyBackfillInterval) return undefined;
  const syncing = api("history-sync", { address }).then(() => {
    const syncedAt = Date.now();
    historySyncedAt.set(address, syncedAt);
    try { localStorage.setItem(key, String(syncedAt)); } catch {}
  }).finally(() => historyBackfills.delete(address));
  historyBackfills.set(address, syncing);
  return syncing;
}

async function refreshHistory() {
  const request = ++historyRequest;
  const address = walletAddress;
  const list = $("subscription-history-list");
  const status = $("subscription-history-status");
  if (!address || !labelSession) {
    list.replaceChildren();
    lastHistorySnapshot = undefined;
    status.textContent = "Unlock names and invoices to view your private subscription history.";
    return;
  }
  if (!list.childElementCount) status.textContent = "Loading past subscriptions…";
  try {
    let rows = await api("history-list", { address });
    if (request !== historyRequest || address !== walletAddress) return;
    const syncing = syncHistoryIfDue(address);
    if (syncing) {
      if (!rows.length) status.textContent = "Checking recent cancellations on Cardano…";
      const synced = await syncing.then(() => true, () => false);
      if (synced) rows = await api("history-list", { address });
      else if (!rows.length) throw new Error("The history is temporarily unavailable. It will retry automatically.");
    }
    if (request !== historyRequest || address !== walletAddress) return;
    status.textContent = rows.length ? "" : "No recent cancellations found.";
    const snapshot = JSON.stringify({ address, rows });
    if (snapshot === lastHistorySnapshot) return;
    list.replaceChildren();
    lastHistorySnapshot = snapshot;
    for (const entry of rows) {
      const row = document.createElement("article");
      row.className = "authorization portfolio-row";
      const heading = document.createElement("div");
      const title = document.createElement("strong");
      title.className = "provider-name";
      title.textContent = entry.customer && providerLabel({ customer: address, provider: entry.provider })
        || "Cancelled subscription";
      const date = document.createElement("span");
      date.className = "row-period";
      date.textContent = "Cancelled · " + invoiceDateFormat.format(new Date(entry.cancelledAt));
      heading.append(title, date);
      const refunded = document.createElement("span");
      refunded.className = "row-cap";
      refunded.textContent = ada(entry.refunded);
      const label = document.createElement("small");
      label.textContent = entry.customer ? "Refund received" : "Refunded to customer";
      refunded.append(label);
      const proof = document.createElement("a");
      proof.className = "portfolio-actions transaction-link";
      proof.href = "https://preprod.cardanoscan.io/transaction/" + entry.hash;
      proof.target = "_blank";
      proof.rel = "noopener noreferrer";
      proof.textContent = "View Cardano refund";
      row.append(heading, refunded, proof);
      list.append(row);
    }
  } catch (error) {
    if (request === historyRequest && address === walletAddress) {
      status.textContent = privateSessionNeedsApproval(error)
        ? "Unlock names and invoices to restore access." : error.message;
    }
  }
}

$("subscription-history").addEventListener("toggle", (event) => {
  if (event.currentTarget.open) void refreshHistory();
});
async function refreshVisibleDashboard({ forcePortfolio = false } = {}) {
  if (document.hidden || !walletAddress || demoView || dialog.open || busy || updatingDashboard) return;
  updatingDashboard = true;
  try {
    const now = Date.now();
    if (!forcePortfolio && now < nextPortfolioRefresh && providerReady) {
      if (labelSession) await refreshInvoices({ background: true });
      return;
    }
    nextPortfolioRefresh = now + portfolioRefreshInterval;
    if (!providerReady) await refreshProvider();
    else await refreshPortfolio({ background: true });
    if ($("subscription-history").open) await refreshHistory();
  } finally {
    updatingDashboard = false;
  }
}

setInterval(() => void refreshVisibleDashboard(), invoiceRefreshInterval);
document.addEventListener("visibilitychange", () => void refreshVisibleDashboard({ forcePortfolio: true }));

async function refreshInvoices({ background = false } = {}) {
  const request = ++invoiceRequest;
  const list = $("invoice-list");
  const status = $("invoice-status");
  const receiptButton = $("invoice-link-receipt");
  if (!background) {
    receiptButton.hidden = true;
    list.replaceChildren();
    $("invoice-search").disabled = true;
    $("invoice-search-empty").hidden = true;
  }
  if (!walletAddress || !labelsConfigured || demoView) return;
  if (!labelSession) {
    status.textContent = checkingPrivateAccess ? "Checking invoice access…" : "Unlock names and invoices to view private invoices.";
    return;
  }
  if (!background) status.textContent = "Loading invoices…";
  try {
    const invoices = await api("invoice-list", { address: walletAddress });
    if (request !== invoiceRequest) return;
    status.textContent = invoices.length ? "" : "This wallet has no invoices yet.";
    const snapshot = JSON.stringify({ address: walletAddress, invoices, pending: ownPending() });
    if (background && snapshot === lastInvoiceSnapshot) return invoices;
    list.replaceChildren();
    for (const invoice of invoices) {
      const row = document.createElement("article");
      row.className = "authorization portfolio-row";
      row.dataset.invoiceId = invoice.id;
      row.dataset.invoiceSearch = [invoice.description, invoice.details, invoice.id].filter(Boolean).join(" ").toLowerCase();
      const heading = document.createElement("span");
      const title = document.createElement("strong");
      title.className = "provider-name";
      title.textContent = invoice.description;
      const period = document.createElement("span");
      period.className = "row-period";
      period.textContent = (invoice.role === "Provider" ? "Issued" : "Received") + " · Period " + invoice.period + " · " + invoice.id.slice(0, 8);
      heading.append(title, period);
      const displayDate = invoice.paymentDate ?? invoice.issuedAt;
      if (displayDate && Number.isFinite(Date.parse(displayDate))) {
        const issued = document.createElement("time");
        issued.className = "row-period";
        issued.dateTime = displayDate;
        issued.textContent = (invoice.paymentDate ? "Paid " : "Issued ") + invoiceDateFormat.format(new Date(displayDate));
        heading.append(issued);
      }
      if (invoice.details) {
        const details = document.createElement("span");
        details.className = "row-period invoice-details";
        details.textContent = invoice.details;
        heading.append(details);
      }
      const amount = document.createElement("span");
      amount.className = "row-cap";
      amount.textContent = ada(invoice.amount);
      const state = document.createElement("small");
      state.textContent = invoice.status === "Submitted" || ownPending().some(p => p.invoiceId === invoice.id) ? "Pending confirmation" : invoice.status;
      amount.append(state);
      row.append(heading, amount);
      const actions = document.createElement("div");
      actions.className = "portfolio-actions";
      if (invoice.paymentHash && /^[a-f0-9]{64}$/.test(invoice.paymentHash)) {
        const receipt = document.createElement("a");
        receipt.className = "transaction-link";
        receipt.target = "_blank";
        receipt.rel = "noopener noreferrer";
        receipt.href = "https://preprod.cardanoscan.io/transaction/" + invoice.paymentHash;
        receipt.textContent = invoice.status === "Paid" ? "View Cardano receipt" : "View Cardano transaction";
        actions.append(receipt);
      }
      if (invoice.role === "Provider" && invoice.status === "Open" && !ownPending().length) {
        const edit = document.createElement("button");
        edit.type = "button";
        edit.className = "button button-outline";
        edit.textContent = "Edit invoice";
        edit.addEventListener("click", () => {
          invoiceSelection = invoice;
          invoiceEditForm.elements.description.value = invoice.description;
          invoiceEditForm.elements.details.value = invoice.details ?? "";
          $("invoice-edit-amount").textContent = "Invoice amount: " + ada(invoice.amount);
          void openWallet("invoice-edit");
        });
        actions.append(edit);
        const collect = document.createElement("button");
        collect.type = "button";
        collect.className = "button button-outline";
        collect.textContent = "Collect invoice";
        collect.addEventListener("click", () => {
          invoiceSelection = invoice;
          $("invoice-payment-details").textContent = invoice.description + " · " + ada(invoice.amount) + " · Period " + invoice.period;
          $("invoice-collect").disabled = false;
          void openWallet("invoice-payment");
        });
        actions.append(collect);
      }
      if (actions.childElementCount) row.append(actions);
      list.append(row);
    }
    $("invoice-search").disabled = false;
    filterInvoices();
    lastInvoiceSnapshot = snapshot;
    void api("invoice-link-receipt", { address: walletAddress, preview: true }).then(({ available }) => {
      if (request === invoiceRequest) receiptButton.hidden = !available;
    }).catch(() => {});
    return invoices;
  } catch (error) {
    if (request !== invoiceRequest) return;
    if (privateSessionNeedsApproval(error)) {
      labelSession = undefined;
      list.replaceChildren();
      receiptButton.hidden = true;
      $("invoice-search").disabled = true;
      $("provider-label-sync-status").textContent = "";
      renderDashboardMode();
      status.textContent = "Unlock names and invoices to restore access.";
    } else {
      status.textContent = error.message;
    }
  }
}

function focusInvoice(id) {
  $("invoice-search").value = "";
  filterInvoices();
  const row = $("invoice-list").querySelector('[data-invoice-id="' + CSS.escape(id) + '"]');
  (row ?? $("invoice-title")).scrollIntoView({ block: "nearest" });
  if (row) row.tabIndex = -1;
  (row ?? $("invoice-title")).focus({ preventScroll: true });
}

function filterInvoices() {
  const query = $("invoice-search").value.trim().toLowerCase();
  const entries = [...$("invoice-list").children];
  for (const row of entries) row.hidden = !row.dataset.invoiceSearch.includes(query);
  $("invoice-search-empty").hidden = !entries.length || entries.some((row) => !row.hidden);
}

async function transact(action, data) {
  if (!wallet) throw new Error("Connect Lace first.");
  if (ownPending().length) throw new Error("Wait for your pending transaction to confirm before submitting another.");
  const sender = walletAddress;
  if (await wallet.getNetworkId() !== 0) throw new Error("Switch Lace to Cardano Preprod.");
  link.hidden = true;
  show("Building the Preprod transaction…");
  const changeAddress = await wallet.getChangeAddress();
  if (toTestnetAddress(changeAddress) !== walletAddress) {
    throw new Error("The Lace account changed. Reconnect it before building the transaction.");
  }
  const utxos = await wallet.getUtxos();
  const staged = await api(action, { ...data, wallet: { changeAddress, utxos }, deployment });
  show("Awaiting signature in Lace…");
  const witness = await wallet.signTx(staged.transaction, true);
  show("Submitting the signed transaction to Cardano Preprod…");
  const result = await api("submit", { id: staged.id, witness });
  link.href = "https://preprod.cardanoscan.io/transaction/" + result.txHash;
  link.hidden = false;
  if (/^[a-f0-9]{64}$/.test(result.txHash)) {
    pending.push({ address: sender, hash: result.txHash, action, reference: data.reference, invoiceId: data.invoiceId });
    persistPending(); renderPending();
  }
  return result;
}

function run(work) {
  return async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    try {
      await work(event);
    } catch (error) {
      show(error?.message || error?.info || "Lace declined the request or the Preprod operation failed.", true);
    } finally {
      busy = false;
    }
  };
}

async function refreshProvider() {
  try {
    const config = await api("config");
    providerReady = config.configured;
    labelsConfigured = !!config.labelsConfigured;
    sharedDeployment = config.deployment;
    if (!deployment && sharedDeployment) saveDeployment(sharedDeployment);
    const providerStatus = config.provider === "koios"
      ? "Preprod connected via Koios."
      : "Preprod provider configured.";
    $("preprod-config").textContent = config.configured
      ? providerStatus
      : "Preprod transactions are unavailable on this deployment.";
  } catch (error) {
    providerReady = false;
    labelsConfigured = false;
    sharedDeployment = undefined;
    $("preprod-config").textContent = error.message;
  } finally {
    renderDeployment();
    renderDashboardMode();
    void refreshPortfolio();
  }
}

function usesSharedDeployment() {
  return !!sharedDeployment && deployment?.seedUtxo?.txHash === sharedDeployment.seedUtxo.txHash
    && deployment.seedUtxo.outputIndex === sharedDeployment.seedUtxo.outputIndex
    && deployment.authKeyHash === sharedDeployment.authKeyHash
    && deployment.applyDelay === sharedDeployment.applyDelay;
}

async function openWallet(initialView, { connectionOnly = false, newSubscription = false } = {}) {
  walletOnly = connectionOnly;
  continueToSubscription = newSubscription;
  setView(undefined);
  $("preprod-advanced").open = false;
  show("");
  dialog.showModal();
  renderWallet();
  if (walletOnly) return;
  await refreshProvider();
  if (dialog.open && !walletOnly && providerReady && deployment) setView(initialView);
}

function openEdit(entry) {
  editReference = entry.reference;
  const { terms, balance } = entry;
  const days = terms.periodLength / 86_400_000;
  const periods = Math.ceil((terms.expiresAt - terms.startsAt) / terms.periodLength);
  fund.reset();
  createButton.disabled = false;
  fund.elements.providerName.value = providerLabel(terms);
  fund.elements.provider.value = terms.provider;
  fund.elements.minimum.value = terms.minimum / 1_000_000;
  fund.elements.maximum.value = terms.maximum / 1_000_000;
  fund.elements.balance.value = balance / 1_000_000;
  fund.elements.balance.min = String(balance / 1_000_000);
  $("edit-balance-note").textContent = entry.supportsTopUp
    ? "You can increase the prepaid balance here."
    : "For this original subscription, keep enough tADA in Lace to cover the full new prepaid balance and fee.";
  fund.elements.interval.value = String(days);
  fund.elements.periods.value = Math.max(1, periods);
  originalEditTerms = JSON.stringify(fundTerms(new FormData(fund)));
  return openWallet("fund").then(() => {
    if (dialog.open && view === "fund") {
      show("You can save a provider name without signing. Sign once in Lace to save changes to the subscription terms or balance.");
    }
  });
}

$("open-preprod").addEventListener("click", () => void openWallet(undefined, { connectionOnly: true }));
function startSubscription() {
  editReference = undefined;
  fund.elements.balance.min = "0.000001";
  fund.reset();
  createButton.disabled = false;
  if (!wallet) {
    void openWallet(undefined, { connectionOnly: true, newSubscription: true });
    return;
  }
  demoView = false;
  renderDashboardMode();
  void openWallet("fund");
}
$("portfolio-fund").addEventListener("click", startSubscription);
$("demo-new-subscription").addEventListener("click", startSubscription);
$("invoice-search").addEventListener("input", filterInvoices);
$("invoice-link-receipt").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.disabled || !walletAddress) return;
  const address = walletAddress;
  button.disabled = true;
  try {
    const { id } = await api("invoice-link-receipt", { address });
    if (walletAddress !== address) return;
    await refreshInvoices();
    if (walletAddress === address) focusInvoice(id);
  } catch (error) {
    if (walletAddress === address) $("invoice-status").textContent = error.message;
  } finally {
    button.disabled = false;
  }
});
$("sync-provider-labels").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (busy || button.disabled) return;
  button.disabled = true;
  try {
    await unlockPrivateDashboard();
  } finally {
    button.disabled = false;
  }
});
for (const control of document.querySelectorAll("[data-home]")) {
  control.addEventListener("click", (event) => {
    if (control.matches("a") && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    demoView = false;
    renderDashboardMode();
    if (walletAddress) void refreshPortfolio();
    $(walletAddress ? "wallet-dashboard-title" : "guest-title").focus();
  });
}
for (const button of [$("guest-demo"), $("portfolio-demo")]) {
  button.addEventListener("click", () => {
    demoView = true;
    $("balance-notifications").hidden = true;
    ++portfolioRequest;
    renderDashboardMode();
    $("page-title").focus();
  });
}
$("return-to-wallet").addEventListener("click", () => {
  demoView = false;
  renderDashboardMode();
  void refreshPortfolio();
  $("portfolio-title").focus();
});

$("close-preprod").addEventListener("click", () => dialog.close());
$("connect-lace").addEventListener("click", run(() => connect({
  closeOnSuccess: walletOnly,
  newSubscription: continueToSubscription,
})));
function disconnectWallet() {
  if (busy) return;
  wallet = undefined;
  walletAddress = undefined;
  $("portfolio-submission").hidden = true;
  labelSession = undefined;
  syncedProviderLabels.clear();
  ++invoiceRequest;
  $("invoice-list").replaceChildren();
  $("invoice-status").textContent = "";
  $("invoice-search").value = "";
  $("provider-label-sync-status").textContent = "";
  demoView = false;
  ++portfolioRequest;
  $("portfolio-list").replaceChildren();
  ++historyRequest;
  $("subscription-history").open = false;
  $("subscription-history-list").replaceChildren();
  lastHistorySnapshot = undefined;
  $("subscription-history-status").textContent = "";
  clearBalanceNotifications();
  manage.reset();
  link.hidden = true;
  link.removeAttribute("href");
  rememberWallet(false);
  renderWallet();
  show("");
  $("open-preprod").focus();
}
$("header-disconnect-lace").addEventListener("click", disconnectWallet);
$("copy-lace-address").addEventListener("click", run(async () => {
  if (!walletAddress) throw new Error("Connect Lace first.");
  await navigator.clipboard.writeText(walletAddress);
  show("Wallet address copied.");
}));
const launchSettings = run(async () => {
  if (deployment) return;
  const result = await transact("setup", {});
  saveDeployment(result.deployment);
  $("preprod-advanced").open = false;
  show("Settings submitted. Wait for confirmation before collecting a charge.");
});
$("launch-settings").addEventListener("click", launchSettings);

$("copy-settings").addEventListener("click", run(async () => {
  await navigator.clipboard.writeText(JSON.stringify(deployment));
  show("Public Settings deployment copied.");
}));

$("import-settings").addEventListener("submit", run((event) => {
  const input = new FormData(event.currentTarget).get("deployment");
  const candidate = JSON.parse(input);
  if (!/^[0-9a-f]{64}$/.test(candidate?.seedUtxo?.txHash ?? "")
      || !Number.isInteger(candidate.seedUtxo.outputIndex)
      || candidate.seedUtxo.outputIndex < 0 || candidate.seedUtxo.outputIndex > 65535
      || !/^[0-9a-f]{56}$/.test(candidate.authKeyHash ?? "") || candidate.applyDelay !== 0) {
    throw new Error("Paste a valid Settings deployment from this app.");
  }
  saveDeployment(candidate);
  $("preprod-advanced").open = false;
  show("Settings deployment selected.");
}));

function requireDeployment() {
  if (!deployment) throw new Error("Launch or import the protocol Settings first.");
}

function setReference(result) {
  manage.elements.hash.value = result.txHash;
  manage.elements.index.value = result.outputIndex;
  $("preprod-details").textContent = "Output reference: " + result.txHash + "#" + result.outputIndex;
  $("preprod-terms").textContent = "";
}

function returnToPortfolio(action, result, message) {
  const submission = $("portfolio-submission");
  submission.dataset.action = action;
  submission.dataset.txHash = result.txHash;
  $("portfolio-submission-status").textContent = "Pending confirmation · " + message;
  $("portfolio-submission-link").href = link.href;
  submission.hidden = false;
  dialog.close();
  $("portfolio-title").focus();
}

topUpForm.addEventListener("submit", run(async () => {
  const amountToAdd = amount(new FormData(topUpForm).get("amount"));
  const result = await transact("top-up", { reference: topUpReference, amount: amountToAdd });
  returnToPortfolio("top-up", result, "Top-up submitted. The prepaid balance updates when Preprod confirms it.");
  void refreshPortfolio();
}));

invoiceForm.addEventListener("submit", run(async () => {
  const fields = new FormData(invoiceForm);
  const { id } = await api("invoice-issue", {
    address: walletAddress,
    deployment,
    reference: invoiceSelection.reference,
    description: fields.get("description"),
    details: fields.get("details"),
    amount: amount(fields.get("amount")),
  });
  dialog.close();
  await refreshPortfolio();
  focusInvoice(id);
}));

invoiceEditForm.addEventListener("submit", run(async () => {
  const fields = new FormData(invoiceEditForm);
  await api("invoice-edit", {
    address: walletAddress,
    invoiceId: invoiceSelection.id,
    description: fields.get("description"),
    details: fields.get("details"),
  });
  dialog.close();
  $("invoice-title").focus();
  void refreshInvoices();
}));

$("invoice-collect").addEventListener("click", run(async () => {
  const button = $("invoice-collect");
  button.disabled = true;
  let result;
  try { result = await transact("invoice-pay", { address: walletAddress, invoiceId: invoiceSelection.id }); }
  catch (error) { button.disabled = false; throw error; }
  returnToPortfolio("invoice-pay", result, result.receiptPending
    ? "Payment submitted. Save the Cardano transaction link because the invoice could not be updated."
    : "Payment submitted. The invoice updates when Preprod confirms payment.");
  void refreshPortfolio();
}));

function renderSubscriptionTerms({ terms, lastPaidPeriod, balance }) {
  const name = providerLabel(terms);
  const days = terms.periodLength / 86_400_000;
  const periods = (terms.expiresAt - terms.startsAt) / terms.periodLength;
  const schedule = Number.isInteger(periods) && Number.isInteger(days) && days > 0
    ? " · " + periods + " billing periods (" + (days === 1 ? "daily" : "every " + days + " days") + ")"
    : "";
  $("preprod-terms").textContent = "Provider: " + (name ? name + " (" + terms.provider + ")" : terms.provider)
    + " · Prepaid balance: " + ada(balance)
    + " · Approved range: " + ada(terms.minimum) + "–" + ada(terms.maximum) + schedule
    + (lastPaidPeriod < 0 ? " · No period charged yet." : " · Last collected period: " + (lastPaidPeriod + 1) + ".");
}

function fundTerms(fields) {
  const provider = fields.get("provider").trim();
  if (!isPaymentAddress(provider)) throw new Error("Enter a valid provider testnet payment address.");
  return {
    provider,
    minimum: amount(fields.get("minimum")), maximum: amount(fields.get("maximum")),
    balance: amount(fields.get("balance")), interval: Number(fields.get("interval")), periods: Number(fields.get("periods")),
  };
}

async function saveProviderName(provider, name) {
  syncedProviderLabels.set(provider, name);
  try {
    localStorage.setItem(providerLabelKey(walletAddress, provider), name);
  } catch {
    // The name remains available in the current dashboard.
  }
  if (labelSession) {
    try {
      await api("labels-save", { address: walletAddress, provider, label: name });
    } catch {
      $("provider-label-sync-status").textContent = "The provider name could not be stored online.";
    }
  }
}

const submitFunding = run(async (event) => {
  requireDeployment();
  const fields = new FormData(event.currentTarget);
  const providerName = fields.get("providerName").trim();
  const terms = fundTerms(fields);
  if (terms.minimum > terms.maximum || !editReference && terms.balance < terms.maximum) {
    throw new Error("Set a price cap at or above the minimum and cover it with the prepaid balance.");
  }
  const action = editReference ? "amend" : "fund";
  const result = await transact(action, { ...terms, reference: editReference });
  createButton.disabled = true;
  returnToPortfolio(action, result, action === "amend"
    ? "Changes submitted. Home updates when Preprod confirms it."
    : "Subscription submitted. Home updates when Preprod confirms it.");
  if (providerName) await saveProviderName(terms.provider, providerName);
  void refreshPortfolio();
});

fund.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = new FormData(fund);
  try {
    const terms = fundTerms(fields);
    if (!editReference || JSON.stringify(terms) !== originalEditTerms) {
      if (busy) {
        show("Complete or dismiss the pending Lace request before changing on-chain terms.", true);
        return;
      }
      await submitFunding(event);
      return;
    }
    const name = fields.get("providerName").trim();
    const nameChanged = name && name !== providerLabel({ customer: walletAddress, provider: terms.provider });
    createButton.disabled = true;
    try {
      if (nameChanged) await saveProviderName(terms.provider, name);
      dialog.close();
      $("portfolio-title").focus();
      if (nameChanged) void refreshPortfolio();
    } finally {
      createButton.disabled = false;
    }
  } catch (error) {
    show(error.message, true);
  }
});

void restoreWallet();

const motion = matchMedia("(prefers-reduced-motion: no-preference)");
for (const hero of document.querySelectorAll(".hero, .wallet-dashboard-heading")) {
  const art = hero.querySelector(".hero-art");
  hero.addEventListener("pointermove", (event) => {
    if (!motion.matches || event.pointerType !== "mouse") return;
    const bounds = hero.getBoundingClientRect();
    const x = (event.clientX - bounds.left) / bounds.width - 0.5;
    const y = (event.clientY - bounds.top) / bounds.height - 0.5;
    art.style.translate = (x * 32) + "px " + (y * 22) + "px";
  });
  hero.addEventListener("pointerleave", () => {
    art.style.translate = "";
  });
}

manage.addEventListener("submit", run(async (event) => {
  requireDeployment();
  const action = event.submitter?.value;
  if (action !== "collect" && action !== "cancel") return;
  if (action === "collect" && (!$("direct-collection").open || $("direct-collection").hidden)) return;
  if (action === "cancel" && $("cancel-subscription").hidden) return;
  const fields = new FormData(event.currentTarget);
  const reference = { txHash: fields.get("hash").toLowerCase(), outputIndex: Number(fields.get("index")) };
  const data = action === "collect" ? { reference, amount: amount(fields.get("amount")) } : { reference };
  if (action === "cancel") {
    const answer = await Swal.fire({
      target: dialog,
      icon: "warning",
      title: "Cancel this subscription?",
      text: "Lace will ask you to sign a transaction that returns the remaining balance to the customer.",
      confirmButtonText: "Continue to Lace",
      showCancelButton: true,
    });
    if (!answer.isConfirmed) return;
  }
  const result = await transact(action, data);
  if (action === "cancel") {
    returnToPortfolio("cancel", result, "Cancellation submitted. Follow the Cardano transaction to check the refund.");
  } else {
    returnToPortfolio(action, result, "Charge submitted.");
  }
  void refreshPortfolio();
}));
