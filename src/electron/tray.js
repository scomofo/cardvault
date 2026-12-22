import { Tray, Menu, nativeImage } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";

let tray = null;
const isMac = process.platform === "darwin";

export function setupTray({ buildResourcesDir, ...actions }) {
  if (tray) return tray;

  const iconPath = path.join(buildResourcesDir, isMac ? "tray-iconTemplate.png" : "icon.ico");
  const image = existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();
  if (!isMac && image.isEmpty()) return null;
  if (isMac && !image.isEmpty()) image.setTemplateImage(true);

  tray = new Tray(image);
  if (isMac && image.isEmpty()) tray.setTitle("CV");
  if (!isMac) tray.on("click", actions.onOpenWindow);
  tray.setToolTip("CardVault");
  refreshTray(actions);
  return tray;
}

export function refreshTray({ cvAvailable, onOpenWindow, onStartCv, onStopCv, isCvRunning, onQuit }) {
  if (!tray) return;
  const running = isCvRunning();
  const menu = Menu.buildFromTemplate([
    { label: "Open CardVault", click: onOpenWindow },
    ...(cvAvailable ? [{ type: "separator" }, {
      label: running ? "Stop Card Detection Service" : "Start Card Detection Service",
      click: () => (running ? onStopCv() : onStartCv()),
    }] : []),
    { type: "separator" },
    { label: "Quit CardVault", click: onQuit },
  ]);
  tray.setContextMenu(menu);
}

export function setTrayBadge(count) {
  if (!tray) return;
  const suffix = Number.isFinite(count) && count > 0 ? ` ${count}` : "";
  if (isMac) tray.setTitle(`CV${suffix}`);
  else tray.setToolTip(`CardVault${suffix}`);
}

export function destroyTray() {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
