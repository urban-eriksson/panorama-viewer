import "./style.css";
import { registerSW } from "virtual:pwa-register";
import { Viewer } from "./viewer";

registerSW({ immediate: true });

const home = document.getElementById("home") as HTMLElement;
const picker = document.getElementById("picker") as HTMLInputElement;
const installHint = document.getElementById("install-hint") as HTMLElement;

const viewer = new Viewer(() => {
  home.hidden = false;
  // Clearing lets the same photos be picked again straight after closing.
  picker.value = "";
});

picker.addEventListener("change", () => {
  const files = Array.from(picker.files ?? []).filter(
    (f) => f.type.startsWith("image/") || f.type === "",
  );
  if (files.length === 0) return;
  home.hidden = true;
  viewer.open(files);
});

// The install hint only helps on an iPhone that is still inside Safari.
const isIOS =
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone =
  window.matchMedia("(display-mode: standalone)").matches ||
  (navigator as unknown as { standalone?: boolean }).standalone === true;
installHint.hidden = !(isIOS && !standalone);
