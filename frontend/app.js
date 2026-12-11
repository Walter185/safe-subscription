import { demoAddress, isPaymentAddress } from "./address.js";
import { showBalanceAlert } from "./balance-alert.js";

const $ = (id) => document.getElementById(id);
const storageKey = "safe-subscription-demo-v1";
const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const invoiceDateFormat = new Intl.DateTimeFormat("en", { dateStyle: "medium" });
const unit = 1_000_000;
function toLovelace(value) {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * unit + Number(fraction.padEnd(6, "0")) || null;
}

const format = (amount) => amountFormat.format(amount / unit);
const ada = (amount) => format(amount) + " tADA";
const statusOf = (entry) => entry.cancelled ? "Cancelled" : entry.period >= entry.periods ? "Expired" : "Active";

function sampleInvoices(date = Date.now()) {
  return [{ title: "Signal Studio monthly plan", details: "Design workspace access for the first billing period.", amount: 15 * unit, period: 1, date }];
}

function startDemo() {
  const seeds = [
    ["Orbit Cloud", 10, 11, 50, 0],
    ["Signal Studio", 14, 16, 36, 15],
    ["Archive Labs", 5, 6, 18, 0],
  ];
  return {
    entries: seeds.map(([name, min, max, balance, paid], index) => ({
      id: "demo-" + index, name, address: demoAddress(index + 1),
      min: min * unit, max: max * unit, balance: balance * unit, paid: paid * unit,
      interval: 30, periods: 6, period: 0, lastPaid: paid ? 0 : -1, cancelled: false,
    })),
    activity: [{ title: "Signal Studio charge approved", detail: "15 tADA · Period 1", date: Date.now(), outcome: "approved" }],
    invoices: sampleInvoices(),
  };
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved?.entries) && Array.isArray(saved.activity)) {
      if (!Array.isArray(saved.invoices)) {
        const firstCharge = saved.activity.find((item) => item.title === "Signal Studio charge approved" && item.detail === "15 tADA · Period 1");
        saved.invoices = firstCharge ? sampleInvoices(firstCharge.date) : [];
      }
      return saved;
    }
  } catch {
    // Browser storage is optional for the demo.
  }
  return startDemo();
}

const state = load();
let selected = state.entries[0]?.id;
let filter = "all";
let pendingCancellation;

function save() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Keep the current demo usable when storage is unavailable.
  }
}

function record(title, detail, outcome) {
  state.activity.unshift({ title, detail, date: Date.now(), outcome });
  state.activity = state.activity.slice(0, 30);
  save();
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function button(label, className, onClick) {
  const element = node("button", className, label);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

function renderTotals() {
  $("active-count").textContent = state.entries.filter((entry) => statusOf(entry) === "Active").length;
  for (const [id, field] of [["funded-total", "balance"], ["paid-total", "paid"]]) {
    const total = state.entries.reduce((sum, entry) => sum + entry[field], 0);
    $(id).replaceChildren(document.createTextNode(format(total) + " "), node("small", "", "tADA"));
  }
}

function focusSelection() {
  $("authorizations").querySelector("[aria-pressed=true]")?.focus();
}

function renderList() {
  const entries = state.entries.filter((entry) => filter === "all" || statusOf(entry).toLowerCase() === filter);
  if (!entries.some((entry) => entry.id === selected)) selected = entries[0]?.id;
  const rows = entries.map((entry) => {
    const row = button("", "authorization", () => {
      selected = entry.id;
      render();
      focusSelection();
    });
    row.setAttribute("aria-pressed", String(selected === entry.id));
    const initials = entry.name.split(/\s+/).slice(0, 2).map((word) => word[0]).join("").toUpperCase();
    const icon = node("span", "provider-icon", initials);
    icon.setAttribute("aria-hidden", "true");
    const description = node("span");
    const status = statusOf(entry);
    description.append(node("span", "provider-name", entry.name),
      node("span", "row-period", status === "Active" ? "Every " + entry.interval + " days" : status));
    const cap = node("span", "row-cap", ada(entry.max));
    cap.append(node("small", "", "Price cap"));
    row.append(icon, description, cap);
    return row;
  });
  $("authorizations").replaceChildren(...(rows.length ? rows : [node("p", "empty", "No authorizations in this view.")]));
}

function chargeError(entry, amount, address) {
  if (statusOf(entry) !== "Active") return "This authorization is closed.";
  if (address !== entry.address) return "This destination does not match the approved provider.";
  if (amount === null) return "Enter a positive amount with up to six decimal places.";
  if (amount < entry.min || amount > entry.max) return "The charge must be between " + ada(entry.min) + " and " + ada(entry.max) + ".";
  if (entry.lastPaid === entry.period) return "The provider has already collected in this billing period.";
  if (amount > entry.balance) return "The prepaid balance is too low for this charge.";
  return "";
}

function balanceAlert(entry) {
  if (statusOf(entry) !== "Active") return;
  showBalanceAlert({ name: entry.name, balance: entry.balance, minimum: entry.min, maximum: entry.max });
}

function chargeForm(entry, message) {
  const form = node("form", "charge");
  const destination = node("input");
  Object.assign(destination, { name: "destination", value: entry.address, required: true, spellcheck: false });
  const destinationLabel = node("label", "", "Charge destination");
  destinationLabel.append(destination);
  const amount = node("input");
  Object.assign(amount, {
    name: "amount", type: "number", min: "0.000001", step: "0.000001", value: String(entry.min / unit), required: true,
  });
  const amountLabel = node("label", "", "Amount (tADA)");
  amountLabel.append(amount);
  const actions = node("div", "charge-actions");
  const submit = node("button", "button button-primary", "Test charge");
  submit.type = "submit";
  actions.append(amountLabel, submit);
  const feedback = node("p", "feedback" + (message ? " success" : ""), message);
  feedback.setAttribute("role", "status");
  form.append(destinationLabel, actions, feedback);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = toLovelace(amount.value);
    const error = chargeError(entry, value, destination.value.trim());
    if (error) {
      feedback.className = "feedback";
      feedback.textContent = error;
      record(entry.name + " charge rejected", error, "rejected");
      renderActivity();
      return;
    }
    entry.balance -= value;
    entry.paid += value;
    entry.lastPaid = entry.period;
    state.invoices.unshift({
      title: entry.name + " subscription",
      details: "Recurring service charge for the selected billing period.",
      amount: value, period: entry.period + 1, date: Date.now(),
    });
    if (state.invoices.length > 50) state.invoices.length = 50;
    record(entry.name + " charge approved", ada(value) + " · Period " + (entry.period + 1), "approved");
    render("Simulated charge approved.");
    $("detail").querySelector("[type=submit]")?.focus();
    balanceAlert(entry);
  });
  return form;
}

function renderDetail(message) {
  const details = $("detail");
  const entry = state.entries.find((item) => item.id === selected);
  details.replaceChildren();
  if (!entry) {
    details.append(node("h2", "", "Authorization details"), node("p", "empty", "Select an authorization to see its terms."));
    return;
  }
  const status = statusOf(entry);
  const head = node("div", "detail-head");
  const badge = node("span", "status", status);
  badge.dataset.status = status.toLowerCase();
  head.append(node("h2", "", entry.name), badge);
  const terms = node("dl", "terms");
  const values = [
    ["Charge range", format(entry.min) + "–" + ada(entry.max)],
    ["Prepaid balance", ada(entry.balance)],
    ["Billing period", status === "Expired" ? "Ended" : (entry.period + 1) + " of " + entry.periods],
    ["Interval", "Every " + entry.interval + " days"],
  ];
  for (const [label, value] of values) {
    const term = node("div");
    term.append(node("dt", "", label), node("dd", "", value));
    terms.append(term);
  }
  const address = node("code", "detail-address", entry.address);
  address.title = "Approved provider address";
  details.append(head, address, terms);
  if (status === "Active") {
    details.append(chargeForm(entry, message), button("Advance demo period", "text-button period-button", () => {
      entry.period += 1;
      save();
      render("Demo advanced by one billing period.");
      ($("detail").querySelector(".period-button") ?? $("detail").querySelector(".text-button"))?.focus();
      balanceAlert(entry);
    }));
  } else if (status === "Expired") {
    details.append(node("p", "empty", "This authorization has expired. Cancel it to recover the unused balance."));
  }
  if (!entry.cancelled) {
    details.append(button("Cancel authorization", "text-button", () => {
      pendingCancellation = entry.id;
      $("cancel-summary").textContent = ada(entry.balance) + " in unused demo funds will be returned to the customer.";
      $("cancel-dialog").showModal();
    }));
  }
}

function renderActivity() {
  const rows = state.activity.slice(0, 5).map((entry) => {
    const row = node("div", "activity-row");
    // Older demo records only stored the outcome in their title.
    const legacyOutcome = entry.title.match(/ charge (approved|rejected)$/)?.[1];
    row.dataset.outcome = entry.outcome ?? legacyOutcome ?? "";
    const heading = node("div");
    heading.append(node("strong", "", entry.title), node("p", "", entry.detail));
    const date = new Date(entry.date);
    const time = node("time", "", dateFormat.format(date));
    time.dateTime = date.toISOString();
    row.append(heading, time);
    return row;
  });
  $("activity-list").replaceChildren(...(rows.length ? rows : [node("p", "empty", "No activity yet.")]));
}

function renderInvoices() {
  const rows = state.invoices.map((invoice) => {
    const row = node("article", "authorization portfolio-row");
    const heading = node("span");
    const date = new Date(invoice.date);
    const issued = node("time", "row-period", "Issued " + invoiceDateFormat.format(date));
    issued.dateTime = date.toISOString();
    heading.append(node("strong", "provider-name", invoice.title),
      node("span", "row-period", "Received · Period " + invoice.period),
      issued, node("span", "row-period invoice-details", invoice.details),
      node("span", "row-period", "Simulated payment"));
    const amount = node("span", "row-cap", ada(invoice.amount));
    amount.append(node("small", "", "Paid"));
    row.append(heading, amount);
    return row;
  });
  $("demo-invoice-list").replaceChildren(...(rows.length ? rows : [node("p", "empty", "Test a charge to see a paid demo invoice.")]));
}

function render(message = "") {
  document.querySelectorAll("[data-filter]").forEach((control) => {
    control.setAttribute("aria-pressed", String(control.dataset.filter === filter));
  });
  renderTotals();
  renderList();
  renderDetail(message);
  renderInvoices();
  renderActivity();
}

document.querySelectorAll("[data-filter]").forEach((control) => control.addEventListener("click", () => {
  filter = control.dataset.filter;
  render();
}));

document.querySelectorAll("[data-close]").forEach((control) =>
  control.addEventListener("click", () => control.closest("dialog").close()));

$("low-balance-demo").addEventListener("click", () => {
  const entry = {
    id: crypto.randomUUID(),
    name: "Balance Demo",
    address: demoAddress(4),
    min: 5 * unit,
    max: 6 * unit,
    balance: 10 * unit,
    paid: 0,
    interval: 30,
    periods: 6,
    period: 0,
    lastPaid: -1,
    cancelled: false,
  };
  state.entries.unshift(entry);
  filter = "all";
  selected = entry.id;
  record(entry.name + " authorization created", ada(entry.balance) + " prepaid");
  render("Advance the demo period to check the balance. Then test a 6 tADA charge.");
  $("detail").querySelector(".period-button")?.focus();
});

const form = $("authorization-form");
$("new-authorization").addEventListener("click", () => {
  form.reset();
  $("form-error").textContent = "";
  $("authorization-dialog").showModal();
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const fields = new FormData(form);
  const name = fields.get("provider").trim();
  const address = fields.get("address").trim();
  const min = toLovelace(fields.get("minimum"));
  const max = toLovelace(fields.get("maximum"));
  const balance = toLovelace(fields.get("balance"));
  if (!name || !isPaymentAddress(address) || min === null || max === null || balance === null || min > max || balance < max) {
    $("form-error").textContent = "Use a provider name, a valid testnet payment address, and a prepaid balance that covers the price cap.";
    return;
  }
  const id = crypto.randomUUID();
  state.entries.unshift({
    id, name, address, min, max, balance, interval: Number(fields.get("interval")),
    periods: Number(fields.get("periods")), period: 0, paid: 0, lastPaid: -1, cancelled: false,
  });
  filter = "all";
  selected = id;
  record(name + " authorization created", ada(balance) + " prepaid");
  $("authorization-dialog").close();
  render();
  focusSelection();
});

$("cancel-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const entry = state.entries.find((item) => item.id === pendingCancellation);
  if (entry && !entry.cancelled) {
    const refund = entry.balance;
    entry.balance = 0;
    entry.cancelled = true;
    record(entry.name + " authorization cancelled", ada(refund) + " returned");
  }
  pendingCancellation = undefined;
  $("cancel-dialog").close();
  render();
  focusSelection();
});

render();
