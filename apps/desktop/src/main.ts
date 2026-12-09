import "./styles.css";
import { mountDesktopOverlay } from "./overlay.js";

const appEl = document.getElementById("app");
if (appEl) {
  void mountDesktopOverlay(appEl);
}
