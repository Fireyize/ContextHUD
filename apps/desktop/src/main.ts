import "./styles.css";
import { mountDesktopOverlay } from "./overlay.js";
import { mountPopoverView } from "./popoverView.js";
import { mountSubDockView } from "./subDock.js";
import { mountTrayMenu } from "./trayMenu.js";
import { mountWelcomeCard } from "./welcomeCard.js";

const appEl = document.getElementById("app");
if (appEl) {
  const view = new URLSearchParams(window.location.search).get("view");
  if (view === "popover") {
    void mountPopoverView(appEl);
  } else if (view === "sub-dock") {
    void mountSubDockView(appEl);
  } else if (view === "tray-menu") {
    void mountTrayMenu(appEl);
  } else if (view === "welcome") {
    void mountWelcomeCard(appEl);
  } else {
    void mountDesktopOverlay(appEl);
  }
}
