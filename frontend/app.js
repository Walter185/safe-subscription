const $ = (id) => document.getElementById(id);
const storageKey = "safe-subscription-demo-v1";
const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const unit = 1_000_000;
const alphabet = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const prefix = "addr_test";
const prefixCodes = Array.from(prefix, (letter) => letter.charCodeAt(0));
const expandedPrefix = [...prefixCodes.map((code) => code >> 5), 0, ...prefixCodes.map((code) => code & 31)];

function checksum(values) {
  return [...expandedPrefix, ...values].reduce((check, value) => {
    const high = check >>> 25;
    check = ((check & 0x1ffffff) << 5) ^ value;
    return generators.reduce((result, generator, index) =>
      high & (1 << index) ? result ^ generator : result, check);
  }, 1);
}

function demoAddress(marker) {
  const bits = [0x60, ...Array(28).fill(marker)].map((value) => value.toString(2).padStart(8, "0")).join("");
  const values = bits.match(/.{1,5}/g).map((value) => Number.parseInt(value.padEnd(5, "0"), 2));
  const check = checksum([...values, 0, 0, 0, 0, 0, 0]) ^ 1;
  const tail = Array.from({ length: 6 }, (_, index) => (check >>> (5 * (5 - index))) & 31);
  return prefix + "1" + [...values, ...tail].map((value) => alphabet[value]).join("");
}

function isPaymentAddress(address) {
  if (!address.startsWith(prefix + "1")) return false;
  const values = Array.from(address.slice(prefix.length + 1), (letter) => alphabet.indexOf(letter));
  if (values.length < 8 || values.includes(-1) || checksum(values) !== 1) return false;

  const payload = values.slice(0, -6);
  const header = (payload[0] << 3) | (payload[1] >> 2);
  const size = Math.floor(payload.length * 5 / 8);
  const padding = payload.length * 5 - size * 8;
  const validPadding = padding < 5 && (payload.at(-1) & ((1 << padding) - 1)) === 0;
  return validPadding && (
    (header === 0x00 || header === 0x10) && size === 57
    || header === 0x40 && size >= 32 && size <= 48
    || header === 0x60 && size === 29
  );
}

function toLovelace(value) {
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return Number(whole) * unit + Number(fraction.padEnd(6, "0")) || null;
}

const format = (amount) => amountFormat.format(amount / unit);
const ada = (amount) => format(amount) + " tADA";
const statusOf = (entry) => entry.cancelled ? "Cancelled" : entry.period >= entry.periods ? "Expired" : "Active";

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
    activity: [{ title: "Signal Studio charge approved", detail: "15 tADA · Period 1", date: Date.now() }],
  };
}

function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved?.entries) && Array.isArray(saved.activity)) return saved;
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

function record(title, detail) {
  state.activity.unshift({ title, detail, date: Date.now() });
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
      record(entry.name + " charge rejected", error);
      renderActivity();
      return;
    }
    entry.balance -= value;
    entry.paid += value;
    entry.lastPaid = entry.period;
    record(entry.name + " charge approved", ada(value) + " · Period " + (entry.period + 1));
    render("Simulated charge approved.");
    $("detail").querySelector("[type=submit]")?.focus();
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

function render(message = "") {
  document.querySelectorAll("[data-filter]").forEach((control) => {
    control.setAttribute("aria-pressed", String(control.dataset.filter === filter));
  });
  renderTotals();
  renderList();
  renderDetail(message);
  renderActivity();
}

document.querySelectorAll("[data-filter]").forEach((control) => control.addEventListener("click", () => {
  filter = control.dataset.filter;
  render();
}));

document.querySelectorAll("[data-close]").forEach((control) =>
  control.addEventListener("click", () => control.closest("dialog").close()));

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
