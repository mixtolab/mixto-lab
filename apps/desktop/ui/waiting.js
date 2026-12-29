// What is seen while the installation starts. The window calls `window.mixto` with what
// `runtime/main.mjs` says.
const TEXTS = {
  en: {
    start: "Opening Mixto Lab",
    database: "Opening the database",
    migrations: "Bringing the database up to date",
    server: "Starting the server",
    failed: "Mixto Lab could not start. Close it and open it again.",
    logs: "The logs are in",
  },
  es: {
    start: "Abriendo Mixto Lab",
    database: "Abriendo la base de datos",
    migrations: "Poniendo la base de datos al día",
    server: "Iniciando el servidor",
    failed: "Mixto Lab no pudo iniciar. Ciérralo y vuelve a abrirlo.",
    logs: "Los registros están en",
  },
};
const locale = navigator.language.toLowerCase().startsWith("es") ? "es" : "en";
const texts = TEXTS[locale];
const status = document.getElementById("status");
const detail = document.getElementById("detail");
document.documentElement.lang = locale;
status.textContent = texts.start;

window.mixto = (message) => {
  if (message.event === "step") status.textContent = texts[message.step] ?? texts.start;
  if (message.event !== "failed") return;
  status.textContent = texts.failed;
  detail.textContent = message.log
    ? `${message.reason}. ${texts.logs} ${message.log}`
    : message.reason;
  detail.hidden = false;
};
