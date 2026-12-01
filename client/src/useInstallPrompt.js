import { useEffect, useState } from "react";

/**
 * Captures the browser's beforeinstallprompt event and exposes:
 *   canInstall   — true when the native install prompt is available
 *   isInstalled  — true when already running as a standalone PWA
 *   isSafariMac  — true on Safari/macOS (manual Add to Dock flow)
 *   install()    — trigger the native prompt (Chrome / Edge)
 */
export function useInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [canInstall,     setCanInstall]     = useState(false);
  const [isInstalled,    setIsInstalled]    = useState(false);
  const [isSafariMac,    setIsSafariMac]    = useState(false);

  useEffect(() => {
    // Already running as installed PWA?
    const standalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    if (standalone) { setIsInstalled(true); return; }

    // Detect Safari on macOS (no beforeinstallprompt support)
    const ua = navigator.userAgent;
    const isSafari = /Safari/.test(ua) && !/Chrome|CriOS|Chromium|Edg/.test(ua);
    const isMac    = /Macintosh/.test(ua);
    if (isSafari && isMac) setIsSafariMac(true);

    function handler(e) {
      e.preventDefault();
      setDeferredPrompt(e);
      setCanInstall(true);
    }

    window.addEventListener("beforeinstallprompt", handler);

    // If the app is installed while this component is mounted
    window.addEventListener("appinstalled", () => {
      setIsInstalled(true);
      setCanInstall(false);
      setDeferredPrompt(null);
    });

    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  async function install() {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const result = await deferredPrompt.userChoice;
    if (result.outcome === "accepted") {
      setIsInstalled(true);
      setCanInstall(false);
    }
    setDeferredPrompt(null);
  }

  return { canInstall, isInstalled, isSafariMac, install };
}
