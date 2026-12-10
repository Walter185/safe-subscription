import { isPaymentAddress, toTestnetAddress } from "./address.js";
import { showBalanceAlert } from "./balance-alert.js";

const $ = (id) => document.getElementById(id);
const storageKey = "safe-subscription-preprod-settings";
const walletStorageKey = "safe-subscription-lace-session";
const dialog = $("preprod-dialog");
const status = $("preprod-status");
const link = $("preprod-transaction");
const manage = $("preprod-manage");
const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });

let wallet;
let walletAddress;
let deployment;
let providerReady = false;
let view;
let walletView = false;
let portfolioRequest = 0;
let walletOnly = true;
let busy = false;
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
  $("preprod-view-switcher").hidden = !canTransact || !deployment;
  $("preprod-advanced").hidden = walletOnly || !wallet;
  $("wallet-session-actions").hidden = !walletOnly || !wallet;
  $("preprod-config").hidden = walletOnly;
  if (walletOnly) link.hidden = true;
  $("copy-settings").hidden = !deployment;
  $("replace-settings").hidden = !canTransact || !deployment;
  $("settings-state").textContent = deployment
    ? "A Settings deployment is selected."
    : "Import a deployment to use an existing subscription contract.";
  setView(canTransact && deployment ? view : undefined);
}

function setView(next) {
  view = next;
  for (const action of ["fund", "manage"]) {
    const visible = view === action;
    $("preprod-" + action + "-panel").hidden = !visible;
    dialog.querySelector('[data-preprod-view="' + action + '"]').setAttribute("aria-expanded", String(visible));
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
  $("header-wallet-label").textContent = wallet ? "Lace connected" : "Connect wallet";
  const headerAddress = $("header-wallet-address");
  headerAddress.textContent = walletAddress ? address.textContent : "";
  headerAddress.hidden = !wallet;
  trigger.title = walletAddress ?? "";
  $("header-disconnect-lace").hidden = !wallet;
  trigger.classList.toggle("button-outline", !!wallet);
  trigger.classList.toggle("button-primary", !wallet);
  renderDeployment();
  renderDashboardMode();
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
  } : undefined);
  if (!response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("This hosted preview has no Preprod backend. Start the local server to submit transactions.");
  }
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? "The Preprod request failed.");
  return result;
}

async function connect({ closeOnSuccess = false } = {}) {
  wallet = undefined;
  walletAddress = undefined;
  ++portfolioRequest;
  $("portfolio-list").replaceChildren();
  renderWallet();
  if (!globalThis.cardano?.lace?.enable) throw new Error("Open this page in a browser with Lace installed and unlocked.");
  const candidate = await globalThis.cardano.lace.enable();
  if (await candidate.getNetworkId() !== 0) throw new Error("Switch Lace to Cardano Testnet → Preprod and connect again.");
  const address = toTestnetAddress(await candidate.getChangeAddress());
  if (!isPaymentAddress(address)) throw new Error("Use a Lace testnet address controlled by a payment key.");
  wallet = candidate;
  walletAddress = address;
  walletView = true;
  rememberWallet(true);
  renderWallet();
  if (closeOnSuccess && dialog.open) {
    dialog.close();
    $("open-preprod").focus();
    void refreshProvider();
    return;
  }
  await refreshProvider();
}

async function restoreWallet() {
  try {
    if (localStorage.getItem(walletStorageKey) === "lace" && await globalThis.cardano?.lace?.isEnabled?.()) {
      await connect();
    }
  } catch {
    // Restoring a session must not request wallet access from the user.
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

function renderDashboardMode() {
  const visible = !!walletAddress && walletView;
  $("wallet-dashboard").hidden = !visible;
  $("demo-dashboard").hidden = visible;
  $("return-to-wallet").hidden = !walletAddress || visible;
  $("portfolio-address").textContent = walletAddress ? $("lace-address").textContent : "";
  $("portfolio-address").title = walletAddress ?? "";
}

async function refreshPortfolio() {
  const request = ++portfolioRequest;
  const list = $("portfolio-list");
  const message = $("portfolio-status");
  if (!walletAddress || !walletView) return;
  list.replaceChildren();
  if (!providerReady) {
    message.textContent = "Preprod is unavailable on this deployment.";
    return;
  }
  if (!deployment) {
    message.textContent = "Launch or import the protocol settings to load your authorizations.";
    return;
  }
  message.textContent = "Loading authorizations for this wallet…";
  try {
    const entries = await api("portfolio", { deployment, address: walletAddress });
    if (request !== portfolioRequest) return;
    message.textContent = entries.length ? "" : "This wallet has no unspent authorizations on this contract.";
    for (const entry of entries) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "authorization portfolio-row";
      const heading = document.createElement("span");
      const title = document.createElement("strong");
      title.className = "provider-name";
      title.textContent = entry.role;
      const reference = document.createElement("span");
      reference.className = "row-period";
      reference.textContent = entry.reference.txHash.slice(0, 10) + "…" + entry.reference.txHash.slice(-6) + "#" + entry.reference.outputIndex;
      heading.append(title, reference);
      const balance = document.createElement("span");
      balance.className = "row-cap";
      balance.textContent = ada(entry.balance);
      const label = document.createElement("small");
      label.textContent = "Prepaid balance";
      balance.append(label);
      row.append(heading, balance);
      row.addEventListener("click", () => {
        setReference(entry.reference);
        void openWallet("manage");
      });
      list.append(row);
    }
  } catch (error) {
    if (request === portfolioRequest) message.textContent = error.message;
  }
}

async function transact(action, data) {
  if (!wallet) throw new Error("Connect Lace first.");
  if (await wallet.getNetworkId() !== 0) throw new Error("Switch Lace to Cardano Preprod.");
  link.hidden = true;
  show("Building the Preprod transaction…");
  const changeAddress = await wallet.getChangeAddress();
  if (toTestnetAddress(changeAddress) !== walletAddress) {
    throw new Error("The Lace account changed. Reconnect it before building the transaction.");
  }
  const utxos = await wallet.getUtxos();
  const staged = await api(action, { ...data, wallet: { changeAddress, utxos }, deployment });
  show("Review the transaction in Lace and approve it to submit.");
  const witness = await wallet.signTx(staged.transaction, true);
  show("Submitting the signed transaction to Cardano Preprod…");
  const result = await api("submit", { id: staged.id, witness });
  link.href = "https://preprod.cardanoscan.io/transaction/" + result.txHash;
  link.hidden = false;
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
    if (!deployment && config.deployment) saveDeployment(config.deployment);
    const providerStatus = config.provider === "koios"
      ? "Preprod connected via Koios."
      : "Preprod provider configured.";
    $("preprod-config").textContent = config.configured
      ? providerStatus
      : "Preprod transactions are unavailable on this deployment.";
  } catch (error) {
    providerReady = false;
    $("preprod-config").textContent = error.message;
  } finally {
    renderDeployment();
    void refreshPortfolio();
  }
}

async function openWallet(initialView, { connectionOnly = false } = {}) {
  walletOnly = connectionOnly;
  setView(undefined);
  $("preprod-advanced").open = false;
  show("");
  dialog.showModal();
  renderWallet();
  if (walletOnly) return;
  await refreshProvider();
  if (dialog.open && !walletOnly && providerReady && deployment) setView(initialView);
}

$("open-preprod").addEventListener("click", () => void openWallet(undefined, { connectionOnly: true }));
$("portfolio-fund").addEventListener("click", () => void openWallet("fund"));
$("portfolio-manage").addEventListener("click", () => void openWallet("manage"));
$("portfolio-refresh").addEventListener("click", () => void refreshProvider());
for (const control of document.querySelectorAll("[data-home]")) {
  control.addEventListener("click", (event) => {
    if (control.matches("a") && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    event.preventDefault();
    walletView = !!walletAddress;
    renderDashboardMode();
    $(walletView ? "wallet-dashboard-title" : "page-title").focus();
  });
}
$("portfolio-demo").addEventListener("click", () => {
  walletView = false;
  ++portfolioRequest;
  renderDashboardMode();
  $("return-to-wallet").focus();
});
$("return-to-wallet").addEventListener("click", () => {
  walletView = true;
  renderDashboardMode();
  void refreshPortfolio();
  $("portfolio-refresh").focus();
});

$("close-preprod").addEventListener("click", () => dialog.close());
$("connect-lace").addEventListener("click", run(() => connect({ closeOnSuccess: walletOnly })));
function disconnectWallet() {
  if (busy) return;
  wallet = undefined;
  walletAddress = undefined;
  walletView = false;
  ++portfolioRequest;
  $("portfolio-list").replaceChildren();
  manage.reset();
  link.hidden = true;
  link.removeAttribute("href");
  rememberWallet(false);
  renderWallet();
  show("");
  (dialog.open ? $("connect-lace") : $("open-preprod")).focus();
}
$("disconnect-lace").addEventListener("click", disconnectWallet);
$("header-disconnect-lace").addEventListener("click", disconnectWallet);
$("copy-lace-address").addEventListener("click", run(async () => {
  if (!walletAddress) throw new Error("Connect Lace first.");
  await navigator.clipboard.writeText(walletAddress);
  show("Wallet address copied.");
}));
for (const control of dialog.querySelectorAll("[data-preprod-view]")) {
  control.addEventListener("click", () => setView(view === control.dataset.preprodView ? undefined : control.dataset.preprodView));
}
const launchSettings = run(async () => {
  if (deployment && !window.confirm("Launch a different Settings deployment? Existing authorizations still use their original deployment.")) return;
  const result = await transact("setup", {});
  saveDeployment(result.deployment);
  $("preprod-advanced").open = false;
  show("Settings submitted. Wait for confirmation before collecting a charge.");
});
$("launch-settings").addEventListener("click", launchSettings);
$("replace-settings").addEventListener("click", launchSettings);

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
}

$("preprod-fund").addEventListener("submit", run(async (event) => {
  requireDeployment();
  const fields = new FormData(event.currentTarget);
  const provider = fields.get("provider").trim();
  if (!isPaymentAddress(provider)) throw new Error("Enter a valid provider testnet payment address.");
  const result = await transact("fund", {
    provider,
    minimum: amount(fields.get("minimum")), maximum: amount(fields.get("maximum")),
    balance: amount(fields.get("balance")), interval: fields.get("interval"), periods: fields.get("periods"),
  });
  setReference(result);
  setView("manage");
  show("Authorization submitted. Wait for confirmation before collecting or cancelling.");
  void refreshPortfolio();
}));

void restoreWallet();

manage.addEventListener("submit", run(async (event) => {
  requireDeployment();
  const action = event.submitter?.value ?? "inspect";
  const fields = new FormData(event.currentTarget);
  const reference = { txHash: fields.get("hash").toLowerCase(), outputIndex: Number(fields.get("index")) };
  if (action === "inspect") {
    const result = await api(action, { deployment, reference });
    const { terms, lastPaidPeriod, balance } = result;
    $("preprod-details").textContent = "Provider: " + terms.provider + " · " + ada(balance)
      + " available · Approved range: " + ada(terms.minimum) + "–" + ada(terms.maximum)
      + (lastPaidPeriod < 0 ? " · No period charged yet." : " · Last collected period: " + (lastPaidPeriod + 1) + ".");
    show("Unspent subscription output confirmed on Preprod.");
    if (Date.now() < terms.expiresAt) {
      showBalanceAlert({ name: "This authorization", balance, minimum: terms.minimum, maximum: terms.maximum }, dialog);
    }
    return;
  }
  const data = action === "collect" ? { reference, amount: amount(fields.get("amount")) } : { reference };
  const result = await transact(action, data);
  if (action === "collect") setReference(result);
  else $("preprod-details").textContent = "Cancellation submitted for the selected authorization.";
  show(action === "collect" ? "Charge submitted. Use the new output reference after confirmation." : "Cancellation submitted.");
  void refreshPortfolio();
}));
