import "./styles.css";
import { mountDesktopOverlay } from "./overlay.js";
import { mountPopoverView } from "./popoverView.js";
import { mountTrayMenu } from "./trayMenu.js";

const appEl = document.getElementById("app");
if (appEl) {
  const view = new URLSearchParams(window.location.search).get("view");
  if (view === "popover") {
    void mountPopoverView(appEl);
  } else if (view === "tray-menu") {
    void mountTrayMenu(appEl);
  } else {
    void mountDesktopOverlay(appEl);
  }
}
