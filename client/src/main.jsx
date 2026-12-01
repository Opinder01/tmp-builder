import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import ErrorBoundary from "./ErrorBoundary.jsx";
import { registerSW } from "virtual:pwa-register";

// Register service worker with user-prompted updates.
// When a new version is detected the user gets a toast — not a forced reload
// that could disrupt an active editing session.
const updateSW = registerSW({
  onNeedRefresh() {
    // Show a non-intrusive banner at the bottom of the screen
    const banner = document.createElement("div");
    banner.id = "pwa-update-banner";
    banner.style.cssText = [
      "position:fixed", "bottom:20px", "left:50%", "transform:translateX(-50%)",
      "background:#0f172a", "color:#fff", "padding:12px 20px", "border-radius:10px",
      "display:flex", "align-items:center", "gap:14px", "font-family:Inter,sans-serif",
      "font-size:14px", "font-weight:500", "z-index:99999",
      "box-shadow:0 4px 20px rgba(0,0,0,0.3)",
    ].join(";");
    banner.innerHTML =
      '<span>A new version of TMP Builder is available.</span>' +
      '<button id="pwa-update-btn" style="background:#f97316;color:#fff;border:none;' +
      'border-radius:6px;padding:6px 14px;font-size:13px;font-weight:700;cursor:pointer;' +
      'font-family:inherit">Update now</button>' +
      '<button id="pwa-dismiss-btn" style="background:transparent;color:#94a3b8;border:none;' +
      'font-size:18px;cursor:pointer;padding:0 4px;line-height:1" title="Dismiss">×</button>';
    document.body.appendChild(banner);
    document.getElementById("pwa-update-btn").onclick = () => updateSW(true);
    document.getElementById("pwa-dismiss-btn").onclick = () => banner.remove();
  },
  onOfflineReady() {
    // No-op — TMP Builder requires an internet connection; don't claim offline support
  },
});

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
