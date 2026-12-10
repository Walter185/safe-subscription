const format = new Intl.NumberFormat("en", { maximumFractionDigits: 6 });
const ada = (lovelace) => format.format(lovelace / 1_000_000) + " tADA";

export function showBalanceAlert({ name, balance, minimum, maximum }, target) {
  const available = name + " has " + ada(balance) + " left.";
  let alert;
  if (balance < minimum) {
    alert = {
      icon: "error",
      title: "Insufficient prepaid balance",
      text: available + " The minimum charge is " + ada(minimum) + ", so no charge can go through.",
    };
  } else if (balance < 2 * maximum) {
    const coverage = balance < maximum
      ? " A smaller charge may fit, but the " + ada(maximum) + " price cap is no longer covered."
      : " Only one more charge at the " + ada(maximum) + " price cap is covered.";
    alert = { icon: "warning", title: "Low prepaid balance", text: available + coverage };
  }

  if (!alert) return;
  if (globalThis.Swal) {
    void globalThis.Swal.fire({
      ...alert,
      ...(target ? { target } : {}),
      confirmButtonText: "Got it",
      confirmButtonColor: "#0033ad",
      customClass: { popup: "balance-alert" },
    });
  } else {
    const message = document.createElement("p");
    message.className = "feedback";
    message.setAttribute("role", "alert");
    message.textContent = alert.title + ". " + alert.text;
    const container = target ?? document.getElementById("detail");
    container.querySelector(".balance-alert-fallback")?.remove();
    message.classList.add("balance-alert-fallback");
    container.append(message);
  }
}
