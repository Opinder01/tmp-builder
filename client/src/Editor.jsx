// src/Editor.jsx
import React, { useMemo, useRef, useState, useEffect, useCallback } from "react";
import { flushSync } from "react-dom";
import { jsPDF } from "jspdf";
import { useNavigate, useLocation } from "react-router-dom";
import AiAssistant from "./AiAssistant";
import {
  Undo2, Redo2, ZoomIn, ZoomOut, LocateFixed,
  Cone, Signpost, Ruler, PenLine, ArrowRight, Route,
  LayoutList, ClipboardList, FileText, Compass, SlidersHorizontal,
  TextCursorInput, Minus, Square, Type, Table2, Image as ImageIcon,
  FilePlus, FolderOpen, Save as SaveIcon, Printer, Download, Share2,
  ChevronDown, ChevronUp, Plus, Eraser,
} from "lucide-react";



import {
  GoogleMap,
  useLoadScript,
  OverlayViewF,
  PolylineF,
  PolygonF,
} from "@react-google-maps/api";
import SignSupportActions from "./components/SignSupportActions";
import SignSupportConnector from "./components/SignSupportConnector";
import SignSupportItem from "./components/SignSupportItem";
import {
  getSignCatalog,
  getSignById,
  DEFAULT_SIGN_WIDTH_PX,
  DEFAULT_SIGN_HEIGHT_PX,
} from "./signCatalog";
import {
  getArrowCatalog,
  getArrowById,
  DEFAULT_ARROW_WIDTH_PX,
  DEFAULT_ARROW_HEIGHT_PX,
} from "./arrowCatalog";
import {
  normalizeExportLatLngBounds,
  latLngToWorldPx,
  EXPORT_PDF_TILE_GRID,
  computeExportTileSpec,
  stitchExportMapTiles,
} from "./export/googleStaticMapStitch";
import {
  collectLegendItems,
  measureLegendNaturalBase,
  legendCanvasPixelHeight,
  buildLegendCanvas,
  buildManifestCanvas,
  manifestCanvasPixelHeight,
  measureManifestNaturalWidth,
} from "./legend/legendShared";

const GMAP_LIBRARIES = ["places", "geometry"];

/** Normalize pasted / cross-platform line endings for Comments (editor + PDF canvas). */
function normalizeCommentLineBreaks(raw) {
  return String(raw ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u2028/g, "\n")
    .replace(/\u2029/g, "\n")
    .replace(/\u000b/g, "\n")
    .replace(/\f/g, "\n");
}

/**
 * Pointer delta in map-div / CSS pixels → local sign axes (local +x = right, +y = down
 * before rotate). Matches inverse of CSS rotate(rotDeg) ([[cos,-sin],[sin,cos]]).
 */
function signPointerDeltaToLocalDxDy(dx, dy, rotDeg) {
  const th = (Number(rotDeg) || 0) * (Math.PI / 180);
  const cos = Math.cos(th);
  const sin = Math.sin(th);
  return {
    dlx: cos * dx + sin * dy,
    dly: -sin * dx + cos * dy,
  };
}

/**
 * Opposite-corner-pinned resize: if visual size changes by (dW, dH) px, center shifts by
 * this offset in the same pixel space (for translate / latLngToPx commit). Works for any aspect ratio.
 */
function signResizeCenterOffsetPx(corner, dW, dH, rotDeg) {
  const c = corner ?? "se";
  const xS = { se: 1, sw: -1, ne: 1, nw: -1, e: 1, w: -1, n: 0, s: 0 }[c] ?? 0;
  const yS = { se: 1, sw: 1, ne: -1, nw: -1, e: 0, w: 0, n: -1, s: 1 }[c] ?? 0;
  const lx = (xS * dW) / 2;
  const ly = (yS * dH) / 2;
  const th = (Number(rotDeg) || 0) * (Math.PI / 180);
  const co = Math.cos(th);
  const si = Math.sin(th);
  return { x: lx * co - ly * si, y: lx * si + ly * co };
}

/** Corner drag in local axes: return new visual width/height in float map px. */
function signApplyCornerDeltaToVisualWH(corner, w0f, h0f, dlx, dly) {
  const k = corner ?? "se";
  let wf = w0f;
  let hf = h0f;
  if (k === "se") {
    wf = w0f + dlx;
    hf = h0f + dly;
  } else if (k === "sw") {
    wf = w0f - dlx;
    hf = h0f + dly;
  } else if (k === "ne") {
    wf = w0f + dlx;
    hf = h0f - dly;
  } else if (k === "nw") {
    wf = w0f - dlx;
    hf = h0f - dly;
  } else if (k === "e") wf = w0f + dlx;
  else if (k === "w") wf = w0f - dlx;
  else if (k === "s") hf = h0f + dly;
  else if (k === "n") hf = h0f - dly;
  return { wf, hf };
}

/**
 * Aspect-ratio-locked corner resize for signs.
 * Projects the cursor movement onto the sign's diagonal to get a single
 * uniform scale factor applied to both w and h.
 */
function signApplyCornerDeltaUniform(corner, w0, h0, dlx, dly) {
  const k = corner ?? "se";
  const sx = { se: 1, sw: -1, ne: 1, nw: -1 }[k] ?? 1;
  const sy = { se: 1, sw: 1, ne: -1, nw: -1 }[k] ?? 1;
  const diagSq = w0 * w0 + h0 * h0;
  if (diagSq < 1) return { wf: w0, hf: h0 };
  const proj = sx * w0 * dlx + sy * h0 * dly;
  const s = 1 + 2 * proj / diagSq;
  return { wf: w0 * s, hf: h0 * s };
}

function svgDataUrl(svg) {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function standMarkerIcon(type, selected) {
  const stroke = selected ? "#2563EB" : "#000";
  const fill = "#000";

  if (type === "windmaster") {
    const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 64">
  <circle cx="22" cy="42" r="18" fill="${fill}"/>
  <circle cx="74" cy="42" r="18" fill="${fill}"/>
  <rect x="10" y="56" width="76" height="8" fill="${fill}"/>
  ${selected ? `<rect x="2" y="18" width="92" height="48" rx="3" fill="none" stroke="${stroke}" stroke-width="2" opacity="0.9"/>` : ""}
</svg>`;
    return {
      url: svgDataUrl(svg),
      scaledSize: new window.google.maps.Size(40, 28),
      anchor: new window.google.maps.Point(20, 14),
    };
  }

  // tripod (default)
  const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="10" y="10" width="44" height="10" rx="1.5" fill="${fill}"/>
  <rect x="30" y="20" width="4" height="30" fill="${fill}"/>
  ${selected ? `<rect x="9" y="9" width="46" height="48" rx="3" fill="none" stroke="${stroke}" stroke-width="2" opacity="0.9"/>` : ""}
</svg>`;
  return {
    url: svgDataUrl(svg),
    scaledSize: new window.google.maps.Size(28, 28),
    anchor: new window.google.maps.Point(14, 14),
  };
}


function NorthArrowSVG() {
  return (
    <svg viewBox="23 8 54 54" width="100%" height="100%">
      <path d="M50 10 L75 60 L50 48 L25 60 Z" fill="#000" />
    </svg>
  );
}
function metersPerPixelAtLat(lat, zoom) {
  // Web Mercator ground resolution (meters per pixel) at given latitude & zoom
  const latRad = (lat * Math.PI) / 180;
  return (156543.03392 * Math.cos(latRad)) / Math.pow(2, zoom);
}

function pickNiceMeters(maxMeters) {
  if (!isFinite(maxMeters) || maxMeters <= 0) return 20;

  const exp = Math.floor(Math.log10(maxMeters));
  const base = Math.pow(10, exp);
  const candidates = [1, 2, 5, 10];

  let best = candidates[0] * base;
  for (const c of candidates) {
    const v = c * base;
    if (v <= maxMeters) best = v;
  }
  return best;
}

// Plan Scale bar (transparent background — map visible through)
function ScaleBarSVG() {
  return (
    <img
      src="/scale-bar.svg"
      alt="Plan Scale"
      style={{
        display: "block",
        width: "100%",
        height: "100%",
        objectFit: "fill",
        background: "transparent",
      }}
    />
  );
}
function MapScrollbars({ mapRef }) {
  const K = 14; // ✅ virtual canvas size = 10x viewport (change 8–14 if needed)

  const [ui, setUi] = React.useState({
    trackW: 0,
    trackH: 0,
    thumbW: 80,
    thumbH: 80,
    thumbX: 0,
    thumbY: 0,
  });

  const dragRef = React.useRef(null);
  // Stable reference for thumb position: set once, not on every recalc, so dx/dy change as user pans
  const displayOriginRef = React.useRef(null); // { lat, lng }

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const worldSize = (z) => 256 * Math.pow(2, z);

  // Mercator helpers
  const latLngToWorld = (lat, lng, z) => {
    const s = worldSize(z);
    const x = ((lng + 180) / 360) * s;
    const sin = Math.sin((lat * Math.PI) / 180);
    const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s;
    return { x, y };
  };

  const worldToLatLng = (x, y, z) => {
    const s = worldSize(z);
    const lng = (x / s) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * y) / s;
    const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
    return { lat, lng };
  };

  const recalc = React.useCallback(() => {
    const map = mapRef.current;
    if (!map) return;

    const div = map.getDiv?.();
    if (!div) return;

    const c = map.getCenter?.();
    if (!c) return;

    const z = map.getZoom?.() ?? 18;

    const viewW = div.clientWidth;
    const viewH = div.clientHeight;

    const trackW = Math.max(0, viewW - 18 - 34);
    const trackH = Math.max(0, viewH - 18 - 34);

    const docW = viewW * K;
    const docH = viewH * K;

    const thumbW = clamp((viewW / docW) * trackW, 40, trackW || 40);
    const thumbH = clamp((viewH / docH) * trackH, 40, trackH || 40);

    // Set or re-anchor origin. Re-anchor whenever the map has jumped further
    // than half the virtual canvas from the stored origin (e.g. after loading
    // a saved project that moves the map to a completely different location).
    const maxDx = (docW - viewW) / 2;
    const maxDy = (docH - viewH) / 2;
    if (!displayOriginRef.current) {
      displayOriginRef.current = { lat: c.lat(), lng: c.lng() };
    } else {
      const wo0 = latLngToWorld(displayOriginRef.current.lat, displayOriginRef.current.lng, z);
      const wc0 = latLngToWorld(c.lat(), c.lng(), z);
      if (Math.abs(wc0.x - wo0.x) > maxDx || Math.abs(wc0.y - wo0.y) > maxDy) {
        // Map jumped outside the virtual canvas — re-anchor to current center
        displayOriginRef.current = { lat: c.lat(), lng: c.lng() };
      }
    }
    const origin = displayOriginRef.current;

    // center delta in "world pixels" at current zoom
    const wo = latLngToWorld(origin.lat, origin.lng, z);
    const wc = latLngToWorld(c.lat(), c.lng(), z);

    const dx = wc.x - wo.x;
    const dy = wc.y - wo.y;

    // clamp motion to virtual doc range
    const dxClamped = clamp(dx, -maxDx, maxDx);
    const dyClamped = clamp(dy, -maxDy, maxDy);

    // Convert doc position -> thumb position
    const rangeX = Math.max(1, trackW - thumbW);
    const rangeY = Math.max(1, trackH - thumbH);

    const thumbX = ((dxClamped + maxDx) / (2 * maxDx)) * rangeX;
    const thumbY = ((dyClamped + maxDy) / (2 * maxDy)) * rangeY;

    setUi({ trackW, trackH, thumbW, thumbH, thumbX, thumbY });
  }, [mapRef]);

  React.useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    recalc();

    const idle = map.addListener("idle", recalc);
    const zoom = map.addListener("zoom_changed", recalc);

    const div = map.getDiv?.();
    let ro;
    if (div && "ResizeObserver" in window) {
      ro = new ResizeObserver(() => recalc());
      ro.observe(div);
    }

    return () => {
      idle?.remove?.();
      zoom?.remove?.();
      if (ro) ro.disconnect();
    };
  }, [mapRef, recalc]);

  const setCenterFromThumb = (axis, newThumbPos) => {
    const map = mapRef.current;
    if (!map) return;

    const div = map.getDiv?.();
    if (!div) return;

    const c = map.getCenter?.();
    if (!c) return;
    if (!displayOriginRef.current) displayOriginRef.current = { lat: c.lat(), lng: c.lng() };
    const origin = displayOriginRef.current;

    const z = map.getZoom?.() ?? 18;

    const viewW = div.clientWidth;
    const viewH = div.clientHeight;

    const docW = viewW * K;
    const docH = viewH * K;

    const maxDx = (docW - viewW) / 2;
    const maxDy = (docH - viewH) / 2;

    const rangeX = Math.max(1, ui.trackW - ui.thumbW);
    const rangeY = Math.max(1, ui.trackH - ui.thumbH);

    const wo = latLngToWorld(origin.lat, origin.lng, z);
    const wcCurrent = latLngToWorld(c.lat(), c.lng(), z);
    // Preserve the axis we're not changing so we don't snap back
    let wc = { x: wcCurrent.x, y: wcCurrent.y };

    if (axis === "x") {
      const t = clamp(newThumbPos, 0, rangeX) / rangeX; // 0..1
      const dx = -maxDx + t * (2 * maxDx);
      wc.x = wo.x + dx;
    } else {
      const t = clamp(newThumbPos, 0, rangeY) / rangeY;
      const dy = -maxDy + t * (2 * maxDy);
      wc.y = wo.y + dy;
    }

    const ll = worldToLatLng(wc.x, wc.y, z);
    map.setCenter(ll);
  };

  const onThumbDown = (axis, e) => {
    e.preventDefault();
    e.stopPropagation();

    dragRef.current = { axis, lastX: e.clientX, lastY: e.clientY };

    const onMove = (ev) => {
      const d = dragRef.current;
      if (!d || !mapRef.current) return;
      // Each thumb pixel = K map pixels (thumb is 1/K the virtual canvas width).
      // panBy is always relative so a stale origin can never cause a large jump.
      if (d.axis === "x") {
        const dx = ev.clientX - d.lastX;
        d.lastX = ev.clientX;
        mapRef.current.panBy(dx * K, 0);
      } else {
        const dy = ev.clientY - d.lastY;
        d.lastY = ev.clientY;
        mapRef.current.panBy(0, dy * K);
      }
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      dragRef.current = null;
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  const page = (axis, dir) => {
    const map = mapRef.current;
    if (!map) return;

    const div = map.getDiv?.();
    if (!div) return;

    const amt = axis === "x" ? div.clientWidth * 0.8 : div.clientHeight * 0.8;
    if (axis === "x") map.panBy(dir * amt, 0);
    else map.panBy(0, dir * amt);
  };

  const onTrackDown = (axis, e) => {
    // don't page if clicking thumb
    if (e.target?.dataset?.thumb === "1") return;

    const rect = e.currentTarget.getBoundingClientRect();
    if (axis === "x") {
      const clickX = e.clientX - rect.left;
      const thumbCenter = ui.thumbX + ui.thumbW / 2;
      page("x", clickX < thumbCenter ? -1 : 1);
    } else {
      const clickY = e.clientY - rect.top;
      const thumbCenter = ui.thumbY + ui.thumbH / 2;
      page("y", clickY < thumbCenter ? -1 : 1);
    }
  };

return (
  <div
    style={{
      position: "absolute",
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,

      // ✅ IMPORTANT: overlay itself must NOT steal clicks
      pointerEvents: "none",
      zIndex: 500,
    }}
  >
    {/* bottom scrollbar */}
    <div
      onMouseDown={(e) => onTrackDown("x", e)}
      style={{
        position: "absolute",
        left: 18,
        right: 34,
        bottom: 10,
        height: 14,
        background: "rgba(255,255,255,0.75)",
        border: "1px solid rgba(0,0,0,0.25)",
        borderRadius: 8,
        userSelect: "none",

        // ✅ bar itself is clickable
        pointerEvents: "auto",
      }}
    >
      <div
        data-thumb="1"
        onMouseDown={(e) => onThumbDown("x", e)}
        style={{
          position: "absolute",
          left: ui.thumbX,
          top: 2,
          height: 10,
          width: ui.thumbW,
          background: "rgba(0,0,0,0.35)",
          borderRadius: 6,
          cursor: "ew-resize",
        }}
        title="Drag to pan left/right"
      />
    </div>

    {/* right scrollbar */}
    <div
      onMouseDown={(e) => onTrackDown("y", e)}
      style={{
        position: "absolute",
        top: 18,
        bottom: 34,
        right: 10,
        width: 14,
        background: "rgba(255,255,255,0.75)",
        border: "1px solid rgba(0,0,0,0.25)",
        borderRadius: 8,
        userSelect: "none",

        // ✅ bar itself is clickable
        pointerEvents: "auto",
      }}
    >
      <div
        data-thumb="1"
        onMouseDown={(e) => onThumbDown("y", e)}
        style={{
          position: "absolute",
          top: ui.thumbY,
          left: 2,
          width: 10,
          height: ui.thumbH,
          background: "rgba(0,0,0,0.35)",
          borderRadius: 6,
          cursor: "ns-resize",
        }}
        title="Drag to pan up/down"
      />
    </div>
  </div>
);
} 


/** =========================
 * Plan Elements → Cones grid
 * ========================= */
const CONE_ITEMS = [
  { id: "barrel", label: "Barrel" },
  { id: "barrier", label: "Barrier" },
  { id: "bollard", label: "Bollard" },
  { id: "cone", label: "Cone" },
  { id: "ped_tape", label: "Pedestrian Tape" },
  { id: "type1", label: "Type 1 Barricade" },
  { id: "type2", label: "Type 2 Barricade" },
];

// Centralized sizing / spacing for cones‑section tools so they look natural on the map.
const CONE_VISUAL = {
  barrel: {
    // larger than a cone, but not huge
    markerSize: 8, // px in icon wrapper
    spacingPx: 22,
  },
  bollard: {
    // slim / small vertical marker
    markerSize: 5,
    spacingPx: 14,
  },
  cone: {
    // standard traffic cone
    markerSize: 8,
    spacingPx: 18,
  },
  type1: {
    // Type 1 barricade, wider than cone but not dominating
    markerSize: 11,
    spacingPx: 24,
  },
  type2: {
    // slightly more substantial than Type 1
    markerSize: 12,
    spacingPx: 26,
  },
  default: {
    markerSize: 7,
    spacingPx: 18,
  },
  barrier: {
    // dashed barrier line styling
    repeatPx: 12,
    strokeWeight: 1.8,
  },
  ped_tape: {
    // pedestrian tape line styling
    repeatPx: 10,
    redStrokeWeight: 2.4,
    whiteStrokeWeight: 2.0,
  },
};

/** =========================
 * Plan Elements → Work Area
 * ========================= */
const WORK_AREA_ITEMS = [
  { id: "work_area", label: "Work Area" },
];

/** =========================
 * Measurements panel items
 * ========================= */
const MEAS_ITEMS = [
  { id: "distance", label: "Distance Marker" },
  { id: "combined", label: "Combined Distance Marker" },
];

/** =========================
 * Signs: generated from central catalog (signCatalog.js)
 * ========================= */
const SIGN_ITEMS = getSignCatalog();

/** =========================
 * Arrows: from arrowCatalog.js
 * ========================= */
const ARROW_ITEMS = getArrowCatalog();

/** =========================
 * Cones spacing (real‑world meters)
 * ========================= */
// Default spacing for cones, barrels, bollards: 2.9 m. If speed known, BC TMM: speed(km/h)/10.
const DEFAULT_CONE_SPACING_M = 2.9;

// Per‑tool multipliers. cone/barrel/bollard use 2.9 m; barricades use wider spacing.
const CONE_SPACING_MULTIPLIER = {
  cone: 1,        // 2.9 m
  bollard: 1,     // 2.9 m
  barrel: 5 / DEFAULT_CONE_SPACING_M,  // 5 m
  type1: 2.0,     // barricades spaced wider
  type2: 2.2,
  default: 1,
};

const getConeSpacingMeters = (typeId, speedKmH) => {
  const base =
    Number.isFinite(speedKmH) && speedKmH > 0
      ? Math.max(1, speedKmH / 10)
      : DEFAULT_CONE_SPACING_M;
  const mult = CONE_SPACING_MULTIPLIER[typeId] ?? CONE_SPACING_MULTIPLIER.default;
  return base * mult;
};
const MIN_MOVE_PX = 2;

const WORKAREA_STROKE = "#39D353";  // parrot green
const WORKAREA_FILL_OPACITY = 0.3;
const WORKAREA_STROKE_OPACITY = 0.9;
const WORKAREA_STROKE_WEIGHT = 3;
const WORKAREA_POLY_OPTS = {
  strokeColor: WORKAREA_STROKE,
  strokeOpacity: WORKAREA_STROKE_OPACITY,
  strokeWeight: WORKAREA_STROKE_WEIGHT,
  fillColor: WORKAREA_STROKE,       // ✅ IMPORTANT (if missing → you get default blue)
  fillOpacity: WORKAREA_FILL_OPACITY,
  clickable: false,
  draggable: false,
  editable: false,
  zIndex: 5,
};


/** =========================
 * Click vs double click guard
 * ========================= */
const CLICK_DELAY_MS = 220;

/** =========================
 * Measurements: skip tiny segments
 * ========================= */
const MIN_SEGMENT_METERS = 0.001;
/** =========================
 * Fonts for Insert text
 * ========================= */
const FONT_FAMILIES = [
  "Arial",
  "Calibri",
  "Times New Roman",
  "Georgia",
  "Verdana",
  "Trebuchet MS",
  "Courier New",
];

/** =========================
 * Title Box layout constants
 * ========================= */
const TITLE_HEADER_H = 44; // ✅ controls the header height (where vertical line can exist)

/** =========================
 * Cursor: Pencil (data URL SVG)
 * ========================= */
const PENCIL_CURSOR = (() => {
  const svg = encodeURIComponent(`
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">
      <g transform="translate(6,3) rotate(25 10 10)">
        <path d="M3 19 L5 21 L18 8 L16 6 Z" fill="#f4c542" stroke="#111" stroke-width="1"/>
        <path d="M16 6 L18 8 L20 6 L18 4 Z" fill="#111"/>
        <path d="M3 19 L2 22 L5 21 Z" fill="#e2e2e2" stroke="#111" stroke-width="1"/>
      </g>
    </svg>
  `);
  return `url("data:image/svg+xml,${svg}") 3 26, crosshair`;
})();

/** =========================
 * Canvas-like rotate icon (neutral → blue when active)
 * ========================= */
function RotateIcon({ active = false, style }) {
  const stroke = active ? "#2563EB" : "#111827";
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" style={{ pointerEvents: "none", ...style }}>
      <path
        d="M7.5 7.5A6.5 6.5 0 0 1 18 10"
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M18 10V6.7M18 10h-3.3"
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M16.5 16.5A6.5 6.5 0 0 1 6 14"
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
      />
      <path
        d="M6 14v3.3M6 14h3.3"
        fill="none"
        stroke={stroke}
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** =========================
 * Geometry helpers
 * ========================= */
function toRad(d) {
  return (d * Math.PI) / 180;
}
function haversineMeters(a, b) {
  const R = 6371000;
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(s));
}
const __LL_CACHE = new Map();

function cachedLatLng(lat, lng) {
  const key = `${lat.toFixed(7)},${lng.toFixed(7)}`;
  const hit = __LL_CACHE.get(key);
  if (hit) return hit;
  const obj = { lat, lng };
  __LL_CACHE.set(key, obj);
  return obj;
}

function midpointLatLng(a, b) {
  const lat = (a.lat + b.lat) / 2;
  const lng = (a.lng + b.lng) / 2;
  return cachedLatLng(lat, lng);
}

function formatMeters(m) {
  if (m < 10) return `${m.toFixed(2)} m`;
  if (m < 100) return `${m.toFixed(1)} m`;
  return `${Math.round(m)} m`;
}
function nearlySameLatLng(a, b, epsMeters = MIN_SEGMENT_METERS) {
  if (!a || !b) return false;
  return haversineMeters(a, b) < epsMeters;
}

/** pixel helpers */
function distPx(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}
function lerpPx(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}
function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}
function resamplePolylinePx(points, spacingPx) {
  if (points.length < 2) return [];
  const out = [];
  let carry = 0;
  out.push(points[0]);

  for (let i = 1; i < points.length; i++) {
    let a = points[i - 1];
    const b = points[i];
    let segLen = distPx(a, b);
    if (segLen < 0.0001) continue;

    while (carry + segLen >= spacingPx) {
      const need = spacingPx - carry;
      const t = need / segLen;
      const p = lerpPx(a, b, t);
      out.push(p);
      a = p;
      segLen = distPx(a, b);
      carry = 0;
    }

    carry += segLen;
  }

  return out;
}

// Great‑circle distance in meters between two lat/lng points.
function distMetersLL(a, b) {
  if (!a || !b) return 0;
  const gm = window.google?.maps;
  if (gm?.geometry?.spherical?.computeDistanceBetween) {
    return gm.geometry.spherical.computeDistanceBetween(
      new gm.LatLng(a.lat, a.lng),
      new gm.LatLng(b.lat, b.lng)
    );
  }
  const R = 6378137; // Earth radius in meters
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const la1 = toRad(a.lat);
  const la2 = toRad(b.lat);
  const sin1 = Math.sin(dLat / 2);
  const sin2 = Math.sin(dLng / 2);
  const h = sin1 * sin1 + Math.cos(la1) * Math.cos(la2) * sin2 * sin2;
  const c = 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  return R * c;
}

// Resample a polyline in real‑world meters, returning new lat/lng points.
function resamplePolylineMetersLL(points, spacingMeters) {
  if (!points || points.length < 2 || !Number.isFinite(spacingMeters) || spacingMeters <= 0) {
    return [];
  }
  const out = [];
  let carry = 0;
  out.push(points[0]);

  for (let i = 1; i < points.length; i++) {
    let a = points[i - 1];
    const b = points[i];
    let segLen = distMetersLL(a, b);
    if (segLen < 0.001) continue;

    while (carry + segLen >= spacingMeters) {
      const need = spacingMeters - carry;
      const t = need / segLen;
      const p = {
        lat: a.lat + (b.lat - a.lat) * t,
        lng: a.lng + (b.lng - a.lng) * t,
      };
      out.push(p);
      a = p;
      segLen = distMetersLL(a, b);
      carry = 0;
    }

    carry += segLen;
  }

  return out;
}

/** =========================
 * Icons / Shapes
 * ========================= */
function TriangleCone({ strokeScale = 1 }) {
  return (
    <svg viewBox="0 0 24 24" width="100%" height="100%">
      <path
        d="M12 4 L20 20 H4 L12 4Z"
        fill="#F59E0B"
        stroke="#111"
        strokeWidth={1.1 * strokeScale}
      />
    </svg>
  );
}
function BarricadeType1({ strokeScale = 1 }) {
  return (
    <svg viewBox="0 0 32 32" width="100%" height="100%">
      <rect
        x="7"
        y="12"
        width="18"
        height="10"
        rx="2"
        fill="#ffffff"
        stroke="#111"
        strokeWidth={1.1 * strokeScale}
      />
      <path d="M10 14 L14 12" stroke="#F59E0B" strokeWidth={2.6 * strokeScale} />
      <path d="M16 16 L22 13" stroke="#F59E0B" strokeWidth={2.6 * strokeScale} />
      <path
        d="M10 20 L22 14"
        stroke="#F59E0B"
        strokeWidth={2.6 * strokeScale}
        opacity="0.95"
      />
      <path
        d="M11 22 L9 28"
        stroke="#111"
        strokeWidth={1.8 * strokeScale}
        strokeLinecap="round"
      />
      <path
        d="M21 22 L23 28"
        stroke="#111"
        strokeWidth={1.8 * strokeScale}
        strokeLinecap="round"
      />
    </svg>
  );
}
function BarricadeType2({ strokeScale = 1 }) {
  return (
    <svg viewBox="0 0 32 32" width="100%" height="100%">
      <rect
        x="6"
        y="12"
        width="20"
        height="10"
        rx="2"
        fill="#ffffff"
        stroke="#111"
        strokeWidth={1.2 * strokeScale}
      />
      <rect
        x="8"
        y="10"
        width="16"
        height="3"
        rx="1.5"
        fill="#E5E7EB"
        stroke="#111"
        strokeWidth={1.0 * strokeScale}
      />
      <path d="M9 16 L15 13" stroke="#F59E0B" strokeWidth={2.6 * strokeScale} />
      <path d="M13 20 L23 14" stroke="#F59E0B" strokeWidth={2.6 * strokeScale} />
      <path
        d="M8 18 L12 16"
        stroke="#F59E0B"
        strokeWidth={2.6 * strokeScale}
        opacity="0.95"
      />
      <path
        d="M11 22 L9 28"
        stroke="#111"
        strokeWidth={1.8 * strokeScale}
        strokeLinecap="round"
      />
      <path
        d="M21 22 L23 28"
        stroke="#111"
        strokeWidth={1.8 * strokeScale}
        strokeLinecap="round"
      />
    </svg>
  );
}
function Dot({ size = 8, strokeScale = 1, fillColor = "#F97316" }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="10.5" fill={fillColor} stroke="#111111" strokeWidth={1.4 * strokeScale} />
    </svg>
  );
}
function MarkerVisual({ typeId, strokeScale = 1, scale = 1 }) {
  const cfg = CONE_VISUAL[typeId] || CONE_VISUAL.default;
  // Render at the target pixel size directly so SVG re-rasterizes at correct
  // resolution instead of being CSS-scaled from a cached small bitmap.
  const sz = Math.max(2, Math.round(cfg.markerSize * scale));

  if (typeId === "barrel") return <Dot size={sz} strokeScale={strokeScale} fillColor="#F97316" />;
  if (typeId === "bollard") return <Dot size={sz} strokeScale={strokeScale} fillColor="#FCD34D" />;
  if (typeId === "cone") {
    return (
      <div style={{ width: sz, height: sz }}>
        <TriangleCone strokeScale={strokeScale} />
      </div>
    );
  }
  if (typeId === "type1") {
    return (
      <div style={{ width: sz, height: sz }}>
        <BarricadeType1 strokeScale={strokeScale} />
      </div>
    );
  }
  if (typeId === "type2") {
    return (
      <div style={{ width: sz, height: sz }}>
        <BarricadeType2 strokeScale={strokeScale} />
      </div>
    );
  }
  return <Dot size={sz} strokeScale={strokeScale} />;
}

/** =========================
 * Dimension line helpers
 * ========================= */
function DimensionSegment({
  a,
  b,
  opacity = 1,
  zIndex = 20,
  scale = 1,       // kept for API compatibility — no longer used for sizing
  pixelLen = null,
  showTickA = true,
  showTickB = true,
}) {
  const lineOptions = {
    strokeColor: "#000000",
    strokeOpacity: opacity,
    strokeWeight: 1.5,
    clickable: false,
    zIndex,
  };

  // Engineering-style perpendicular tick: "M -1,0 1,0" in symbol space is
  // perpendicular to the polyline direction (Google Maps symbol Y = forward).
  const tickIcon = {
    path: "M -1,0 1,0",
    strokeColor: "#000000",
    strokeOpacity: opacity,
    strokeWeight: 1.5,
    scale: 7, // 7 * 2 = 14 px total tick length
  };

  const icons = [
    showTickA && { icon: tickIcon, offset: "0%" },
    showTickB && { icon: tickIcon, offset: "100%" },
  ].filter(Boolean);

  return (
    <PolylineF
      path={[a, b]}
      options={{ ...lineOptions, icons }}
    />
  );
}
function SmallDimensionSegment({
  a,
  b,
  opacity = 1,
  zIndex = 20,
  scale = 1,
}) {
  return (
    <PolylineF
      path={[a, b]}
      options={{
        strokeColor: "#000000",
        strokeOpacity: opacity,
        strokeWeight: 1.5,
        clickable: false,
        zIndex,
      }}
    />
  );
}
function MeasureLabel({
  position,
  text,
  opacity = 1,
  fontScale = 1,
  rotateDeg = 0,
  offsetY = 0,
 useTopAnchor = false,
  onDblClick,
  isEditing = false,
  editValue = "",
  onEditChange,
  onEditCommit,
  onEditCancel,
}) {
  const inputRef = React.useRef(null);
  React.useEffect(() => {
  if (!isEditing) return;
  const el = inputRef.current;
  if (!el) return;

  // Only move caret to end when editing first opens, not on every keystroke
  const raf = requestAnimationFrame(() => {
    el.focus();
    const n = el.value?.length ?? 0;
    try { el.setSelectionRange(n, n); } catch {}
  });

  return () => cancelAnimationFrame(raf);
}, [isEditing]);
  return (
    <OverlayViewF position={position} mapPaneName="overlayMouseTarget">
      <div
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (!isEditing) onDblClick?.();
        }}
        style={{
  transform: useTopAnchor
  ? `translate(-50%, ${offsetY}px) rotate(${rotateDeg}deg)`
  : `translate(-50%, calc(-50% + ${offsetY}px)) rotate(${rotateDeg}deg)`,
  
  transformOrigin: "center",
  background: "#fff",
  border: `${Math.max(0.5, fontScale)}px solid #777`,
  borderRadius: "1px",
  padding: `${Math.max(0.5, 2 * fontScale)}px ${Math.max(1, 6 * fontScale)}px`,
  fontSize: `${Math.max(10, Math.round(11 * fontScale))}px`,
  fontWeight: 500,
  lineHeight: 1,
  color: "#111",
  position: "relative",
  zIndex: 9999,
  whiteSpace: "nowrap",
  pointerEvents: "auto",
  opacity,
  display: "inline-block",
  userSelect: "none",
  WebkitFontSmoothing: "antialiased",
  MozOsxFontSmoothing: "grayscale",
}}
      >

        {!isEditing ? (
          text
        ) : (
          <input
            ref={inputRef}
            value={editValue}
            onChange={(e) => {
  e.stopPropagation();
  onEditChange?.(e.target.value);
}}
onKeyDownCapture={(e) => {
  // ✅ stop events before Google Maps sees them
  e.stopPropagation();
  e.nativeEvent?.stopImmediatePropagation?.();
}}
onKeyUpCapture={(e) => {
  e.stopPropagation();
  e.nativeEvent?.stopImmediatePropagation?.();
}}
onKeyDown={(e) => {
  // ✅ block Google Maps from seeing ANY typing keys
  e.stopPropagation();
  e.nativeEvent?.stopImmediatePropagation?.();

  if (e.key === "Enter") {
    e.preventDefault();
    onEditCommit?.();
  }
  if (e.key === "Escape") {
    e.preventDefault();
    onEditCancel?.();
  }
}}
onKeyUp={(e) => e.stopPropagation()}
onKeyPress={(e) => e.stopPropagation()}
            // ✅ IMPORTANT: do NOT auto-commit on blur (prevents "one letter only" issue)
            onBlur={() => {
  // If we are still editing, immediately regain focus (prevents "one letter only")
  if (!isEditing) return;
  setTimeout(() => inputRef.current?.focus(), 0);
}}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            // ✅ keep focus even if map tries to steal it
           
            style={{
              fontSize: 9,
              fontWeight: 600,
              border: "1px solid #999",
              borderRadius: 3,
              padding: "0px 3px",
              outline: "none",
              width: "auto",
            }}
          />
        )}
      </div>
    </OverlayViewF>
  );
}



/** =========================
 * Lines for cones (Barrier + Ped Tape)
 * ========================= */
function BarrierPolyline({ path, preview = false }) {
  return (
    <PolylineF
      path={path}
      options={{
        strokeOpacity: 0,
        strokeWeight: CONE_VISUAL.barrier.strokeWeight,
        clickable: false,
        zIndex: preview ? 999 : 10,
        icons: [
          {
            icon: {
              path: "M 0,-1 0,1",
              strokeOpacity: 1,
              strokeWeight: CONE_VISUAL.barrier.strokeWeight,
              strokeColor: "#9CA3AF",
            },
            offset: "0",
            repeat: `${CONE_VISUAL.barrier.repeatPx}px`,
          },
        ],
      }}
    />
  );
}
function PedTapePolyline({ path, preview = false }) {
  return (
    <>
      <PolylineF
        path={path}
        options={{
          strokeOpacity: 1,
          strokeWeight: CONE_VISUAL.ped_tape.whiteStrokeWeight,
          strokeColor: "#ffffff",
          clickable: false,
          zIndex: preview ? 999 : 10,
        }}
      />
      <PolylineF
        path={path}
        options={{
          strokeOpacity: 0,
          strokeWeight: 2,
          clickable: false,
          zIndex: preview ? 1000 : 11,
          icons: [
            {
              icon: {
                path: "M 0,-1 0,1",
                strokeOpacity: 1,
                strokeWeight: CONE_VISUAL.ped_tape.redStrokeWeight,
                strokeColor: "#DC2626",
              },
              offset: "0",
              repeat: `${CONE_VISUAL.ped_tape.repeatPx}px`,
            },
          ],
        }}
      />
    </>
  );
}

// ─── Custom connector overlay ─────────────────────────────────────────────────
// One instance per sign.  draw() is called by Google Maps on *every* animation
// frame (zoom, pan, tilt) so the SVG coordinates are always in sync with the
// map projection – no React render needed for zoom correctness.
let _ConnectorOverlayClass = null;
function getConnectorOverlayClass() {
  if (_ConnectorOverlayClass) return _ConnectorOverlayClass;
  if (!window.google?.maps?.OverlayView) return null;
  _ConnectorOverlayClass = class SignConnectorOverlay extends window.google.maps.OverlayView {
    constructor() { super(); this._sign = null; this._div = null; this._svg = null; }
    update(sign) { this._sign = sign; if (this.getMap()) this.draw(); }
    onAdd() {
      this._div = document.createElement("div");
      this._div.style.cssText = "position:absolute;left:0;top:0;pointer-events:none;";
      this._svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      this._svg.style.cssText =
        "position:absolute;left:0;top:0;width:1px;height:1px;overflow:visible;pointer-events:none;";
      this._div.appendChild(this._svg);
      this.getPanes().overlayLayer.appendChild(this._div);
    }
    draw() {
      if (!this._sign || !this._div || !this._svg) return;
      const proj = this.getProjection();
      if (!proj) return;
      const s = this._sign;
      const sCtr = proj.fromLatLngToDivPixel(
        new window.google.maps.LatLng(s.pos.lat, s.pos.lng)
      );
      if (!sCtr) return;
      const currentZoom = this.getMap()?.getZoom?.() ?? 18;
      const signZRef    = s.zRef ?? 18;
      const signW = Math.round((s.wPx ?? 64) * Math.pow(2, currentZoom - signZRef));
      const signH = Math.round((s.hPx ?? 64) * Math.pow(2, currentZoom - signZRef));
      const halfW = signW / 2;
      const halfH = signH / 2;
      // Reproduce centerOverlayOffset() behavior:
      // getPixelPositionOffset uses Math.round(-w/2) and Math.round(-h/2).
      // If w/h are odd, that causes a +/-0.5px shift vs the raw projection center.
      const centerShiftX = halfW - Math.round(halfW);
      const centerShiftY = halfH - Math.round(halfH);
      const sCtrX = sCtr.x + centerShiftX;
      const sCtrY = sCtr.y + centerShiftY;
      // Position container div exactly at the sign visual center (overlay-pane coords)
      this._div.style.left = sCtrX + "px";
      this._div.style.top  = sCtrY + "px";

      const th    = ((s.rotDeg ?? 0) * Math.PI) / 180;
      const stands = s.stands || [];
      // Keep exactly the right number of <line> elements
      while (this._svg.children.length > stands.length)
        this._svg.removeChild(this._svg.lastChild);
      while (this._svg.children.length < stands.length) {
        const ln = document.createElementNS("http://www.w3.org/2000/svg", "line");
        ln.setAttribute("stroke", "#111");
        ln.setAttribute("stroke-width", "2");
        ln.setAttribute("stroke-dasharray", "0.01 8");
        ln.setAttribute("stroke-linecap", "round");
        this._svg.appendChild(ln);
      }
      for (let i = 0; i < stands.length; i++) {
        const st   = stands[i];
        const stPx = proj.fromLatLngToDivPixel(
          new window.google.maps.LatLng(st.pos.lat, st.pos.lng)
        );
        const ln = this._svg.children[i];
        if (!stPx) { ln.setAttribute("visibility", "hidden"); continue; }
        ln.setAttribute("visibility", "visible");
        const side = st.type === "tripod" ? -1 : 1;
        ln.setAttribute("x1", (side * halfW * Math.cos(th)).toString());
        ln.setAttribute("y1", (side * halfW * Math.sin(th)).toString());
        // Use sign-aligned center so connector stays attached during zoom.
        ln.setAttribute("x2", (stPx.x - sCtrX).toString());
        ln.setAttribute("y2", (stPx.y - sCtrY).toString());
      }
    }
    onRemove() {
      if (this._div?.parentNode) this._div.parentNode.removeChild(this._div);
      this._div = null; this._svg = null;
    }
  };
  return _ConnectorOverlayClass;
}
// ──────────────────────────────────────────────────────────────────────────────

/* =========================
 * AI Banner component
 * ========================= */
const AI_STEPS = [
  "Reading MOTI 2020 layout requirements…",
  "Calculating sign spacing for posted speed…",
  "Selecting advance warning signs…",
  "Placing merge taper and buffer zone…",
  "Positioning TCPs and STOP/SLOW paddles…",
  "Adding downstream End Road Work sign…",
  "Verifying sign sequence against BC TMM…",
  "Placing signs on the map…",
];

function AiBanner({ aiSetup, aiGenerating, aiGenError, onGenerate, onDismiss, aiAnswers, setAiAnswers }) {
  const [stepIdx, setStepIdx] = React.useState(0);
  const [dotCount, setDotCount] = React.useState(1);

  React.useEffect(() => {
    if (!aiGenerating) { setStepIdx(0); return; }
    const stepTimer = setInterval(() => setStepIdx(i => (i + 1) % AI_STEPS.length), 1800);
    const dotTimer  = setInterval(() => setDotCount(d => (d % 3) + 1), 500);
    return () => { clearInterval(stepTimer); clearInterval(dotTimer); };
  }, [aiGenerating]);

  const questionsComplete = aiAnswers.flaggers !== null && aiAnswers.duration !== null;

  function ChoiceBtn({ value, selected, onClick, children }) {
    return (
      <button onClick={onClick} style={{
        background: selected ? "#fff" : "rgba(255,255,255,0.15)",
        color: selected ? "#7c3aed" : "#fff",
        border: selected ? "2px solid #fff" : "2px solid rgba(255,255,255,0.3)",
        borderRadius: 8, padding: "6px 14px", fontSize: 12, fontWeight: selected ? 700 : 500,
        cursor: "pointer", transition: "all 0.15s",
      }}>{children}</button>
    );
  }

  if (aiGenerating) return (
    <div className="no-print" style={{ background: "linear-gradient(90deg,#7c3aed 0%,#5b21b6 100%)", color: "#fff", flexShrink: 0, fontFamily: "Inter,sans-serif", padding: "12px 18px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
        <div style={{ width: 20, height: 20, border: "2.5px solid rgba(255,255,255,0.4)", borderTopColor: "#fff", borderRadius: "50%", animation: "ai-spin 0.8s linear infinite", flexShrink: 0 }} />
        <span style={{ fontSize: 13, fontWeight: 700 }}>AI is generating your TMP{".".repeat(dotCount)}</span>
      </div>
      <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
        {AI_STEPS.map((s, i) => (
          <div key={i} style={{
            fontSize: 11, padding: "3px 10px", borderRadius: 20,
            background: i < stepIdx ? "rgba(255,255,255,0.3)" : i === stepIdx ? "#fff" : "rgba(255,255,255,0.1)",
            color: i === stepIdx ? "#7c3aed" : i < stepIdx ? "rgba(255,255,255,0.7)" : "rgba(255,255,255,0.4)",
            fontWeight: i === stepIdx ? 700 : 400, transition: "all 0.4s", whiteSpace: "nowrap",
          }}>{i < stepIdx ? "✓ " : ""}{s}</div>
        ))}
      </div>
      <div style={{ height: 3, background: "rgba(255,255,255,0.15)", borderRadius: 2, overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${((stepIdx + 1) / AI_STEPS.length) * 100}%`, background: "#fff", borderRadius: 2, transition: "width 1.8s ease" }} />
      </div>
      <style>{`@keyframes ai-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );

  return (
    <div className="no-print" style={{ background: "linear-gradient(135deg,#7c3aed 0%,#5b21b6 100%)", color: "#fff", flexShrink: 0, fontFamily: "Inter,sans-serif" }}>
      {/* Header row */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 16px 6px", borderBottom: "1px solid rgba(255,255,255,0.15)" }}>
        <span style={{ fontSize: 18 }}>✨</span>
        <div style={{ flex: 1, fontSize: 13, fontWeight: 700 }}>
          AI Setup — {aiSetup.details?.speedLimit} km/h · {aiSetup.details?.workType} · {aiSetup.details?.lanesAffected} lane
        </div>
        <button onClick={onDismiss} style={{ background: "none", border: "none", color: "rgba(255,255,255,0.7)", cursor: "pointer", fontSize: 16, padding: "2px 6px" }} title="Dismiss">✕</button>
      </div>

      {/* Questions row */}
      <div style={{ display: "flex", alignItems: "flex-start", gap: 24, padding: "10px 16px", flexWrap: "wrap" }}>

        {/* Q1: Flaggers */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.85, letterSpacing: "0.03em" }}>FLAGGERS / TCPs REQUIRED?</div>
          <div style={{ display: "flex", gap: 6 }}>
            <ChoiceBtn selected={aiAnswers.flaggers === true}  onClick={() => setAiAnswers(a => ({...a, flaggers: true}))}>✅ Yes — with flaggers</ChoiceBtn>
            <ChoiceBtn selected={aiAnswers.flaggers === false} onClick={() => setAiAnswers(a => ({...a, flaggers: false}))}>❌ No flaggers</ChoiceBtn>
          </div>
        </div>

        {/* Q2: Duration */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          <div style={{ fontSize: 11, fontWeight: 600, opacity: 0.85, letterSpacing: "0.03em" }}>WORK DURATION?</div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <ChoiceBtn selected={aiAnswers.duration === "brief"}  onClick={() => setAiAnswers(a => ({...a, duration: "brief"}))}>⚡ Brief (&lt;15 min)</ChoiceBtn>
            <ChoiceBtn selected={aiAnswers.duration === "short"}  onClick={() => setAiAnswers(a => ({...a, duration: "short"}))}>🕐 Short (1 day)</ChoiceBtn>
            <ChoiceBtn selected={aiAnswers.duration === "long"}   onClick={() => setAiAnswers(a => ({...a, duration: "long"}))}>📅 Long (&gt;1 day)</ChoiceBtn>
          </div>
        </div>

        {/* Generate button + error */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginLeft: "auto", alignItems: "flex-end", justifyContent: "center", alignSelf: "center" }}>
          {aiGenError && (
            <div style={{ fontSize: 11, background: "rgba(255,80,80,0.3)", border: "1px solid rgba(255,100,100,0.5)", borderRadius: 6, padding: "4px 10px", maxWidth: 260, lineHeight: 1.3 }}>
              ⚠ {aiGenError}
            </div>
          )}
          <button
            onClick={onGenerate}
            disabled={!questionsComplete}
            style={{
              background: questionsComplete ? "#fff" : "rgba(255,255,255,0.3)",
              color: questionsComplete ? "#7c3aed" : "rgba(255,255,255,0.5)",
              border: "none", borderRadius: 8, padding: "9px 22px",
              fontWeight: 700, fontSize: 13, cursor: questionsComplete ? "pointer" : "not-allowed",
              whiteSpace: "nowrap", boxShadow: questionsComplete ? "0 2px 10px rgba(0,0,0,0.25)" : "none",
              transition: "all 0.2s",
            }}
          >✨ Generate AI Draft</button>
        </div>
      </div>
      <style>{`@keyframes ai-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

/** =========================
 * Main Editor
 * ========================= */
export default function Editor() {

const { isLoaded, loadError } = useLoadScript({
  id: "gmap-script",
  googleMapsApiKey: import.meta.env.VITE_GOOGLE_MAPS_API_KEY,
  libraries: GMAP_LIBRARIES,
});

const nav = useNavigate();
const location = useLocation();

  // Key used to force a clean Google Map remount when the saved location changes.
  // Must be declared before any hooks that reference its setter.
  const [mapKey, setMapKey] = useState(0);

  const savedLocation = JSON.parse(
    localStorage.getItem("tmp_new_location") || "{}"
  );
useEffect(() => {
  setMapKey((k) => k + 1);
}, [
  savedLocation?.lat,
  savedLocation?.lng,
  savedLocation?.latitude,
  savedLocation?.longitude,
  savedLocation?.position?.lat,
  savedLocation?.position?.lng,
]);



  const center = useMemo(
    () => ({
      lat:
        savedLocation.lat ??
        savedLocation.latitude ??
        savedLocation.position?.lat ??
        49.2827,
      lng:
        savedLocation.lng ??
        savedLocation.longitude ??
        savedLocation.position?.lng ??
        -123.1207,
    }),
    [savedLocation]
  );


const sumBefore = (arr, idx) => {
  let s = 0;
  for (let i = 0; i < idx; i++) s += arr[i];
  return s;
};
function TitleBoxContent({ data, scale: s = 1 }) {
  const logoScale = data?.logoScale ?? 1;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: "#fff",
        border: `${Math.max(1, 2 * s)}px solid #111`,
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        padding: 10 * s,
        gap: 6 * s,
        overflow: "hidden",
      }}
    >
      {/* Top row */}
      <div style={{ display: "flex", gap: 12 * s, alignItems: "flex-start" }}>
        {/* Left logo area */}
        <div
          style={{
            width: 90 * s,
            height: 70 * s,
            border: `${Math.max(1, 1 * s)}px solid #ddd`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            flex: "0 0 auto",
            overflow: "hidden",
            background: "#fff",
          }}
        >
          {data?.logoDataUrl ? (
            <img
              src={data.logoDataUrl}
              alt="Logo"
              draggable={false}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "contain",
                display: "block",
                transform: `scale(${logoScale})`,
                transformOrigin: "center center",
                pointerEvents: "none",
              }}
            />
          ) : (
            <div style={{ fontSize: Math.max(8, 11 * s), color: "#666" }}>Logo</div>
          )}
        </div>

        {/* Right text */}
        <div style={{ flex: 1, minWidth: 0 }}>
          {/* ✅ Project label must NEVER disappear */}
          <div style={{ fontWeight: 800, fontSize: Math.max(8, 14 * s), marginBottom: 4 * s }}>
            <span style={{ fontWeight: 900 }}>Project:</span>{" "}
            {data?.project || ""}
          </div>

          <div style={{ fontSize: Math.max(8, 12 * s), lineHeight: 1.3, color: "#111" }}>
            <div>
              <b>Date:</b> {data?.date || ""}
              {"  "} <b>Author:</b> {data?.author || ""}
            </div>
            <div>
              <b>Job Location:</b> {data?.jobLocation || ""}
            </div>
          </div>
        </div>

        {/* ✅ REMOVED: Plan Scale box */}
      </div>

      {/* Divider */}
      <div style={{ height: Math.max(1, 1 * s), background: "#111", opacity: 0.2 }} />

      {/* Comments: one block per physical line (newline-separated), mirrors PDF canvas wrapping */}
      {(() => {
        const lines = normalizeCommentLineBreaks(data?.comments ?? "").split("\n");
        return (
          <div
            style={{
              fontSize: Math.max(8, 12 * s),
              color: "#111",
              wordBreak: "break-word",
              lineHeight: 1.35,
            }}
          >
            <div>
              <b>Comments:</b> {lines[0] ?? ""}
            </div>
            {lines.slice(1).map((line, i) => (
              <div key={i}>{line}</div>
            ))}
          </div>
        );
      })()}

    </div>
  );
}

const [editingLabel, setEditingLabel] = useState(null);
// editingLabel = { kind: "measure", id: "<measureId>", value: "text" }
  /* ================= MAP CONTROLS ================= */
  const mapRef = useRef(null);
  const mapHostRef = useRef(null);
  const lastMapViewRef = React.useRef({ center: null, zoom: null });
  const [mapReady, setMapReady] = useState(false);
  // mapKey declared near top of component

  // Stand movement uses uiDrag (like signs); no marker-native drag.

  const dblClickGuardRef = useRef(false);

  const pictureInputRef = useRef(null);
const [pendingPictureTool, setPendingPictureTool] = useState(null);
// Disable map gestures while dragging overlays (prevents jumpiness)
const lockMapInteractions = React.useCallback((locked) => {
  const m = mapRef.current;
  if (!m) return;

  if (locked) {
    m.setOptions({
      draggable: false,
      gestureHandling: "none",
      scrollwheel: false,
      disableDoubleClickZoom: true,
      keyboardShortcuts: false,
    });
  } else {
    m.setOptions({
      draggable: true,
      gestureHandling: "auto",
      scrollwheel: true,
      disableDoubleClickZoom: false,
      keyboardShortcuts: false,
    });
  }
}, []);
const onPickPicture = (e) => {
  const file = e.target.files?.[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    setPendingPictureTool({
      dataUrl: reader.result,
      wPx: 260,
      hPx: 180,
    });
    setActiveTool("insert:picture");
  };
  reader.readAsDataURL(file);

  e.target.value = "";
};

const titleLogoInputRef = useRef(null);

const uploadInsertTitleLogo = (insertId, file) => {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || "");
    setInsertObjects((prev) =>
      prev.map((o) => {
        if (o.id !== insertId) return o;
        const nextData = { ...(o.data || {}) };
        nextData.logoDataUrl = dataUrl;
        if (nextData.logoScale == null) nextData.logoScale = 1;
        return { ...o, data: nextData };
      })
    );
  };
  reader.readAsDataURL(file);
};


  const [mapView, setMapView] = useState(() => ({
    center: center,  // your existing center variable
    zoom: 18,
  }));

  const zoomIn = () => {
    const map = mapRef.current;
    if (!map) return;
    map.setZoom(Math.round(((map.getZoom() ?? 18) + 0.1) * 10) / 10);
  };
  const zoomOut = () => {
    const map = mapRef.current;
    if (!map) return;
    map.setZoom(Math.round(((map.getZoom() ?? 18) - 0.1) * 10) / 10);
  };
  const userDidManualResetRef = useRef(false);
  const resetToLocation = () => {
  const map = mapRef.current;
  if (!map) return;

  setMapView({ center, zoom: 18 }); // ✅ makes reset persistent
  map.panTo(center);
  map.setZoom(18);
};
useEffect(() => {
  const el = mapHostRef.current;
  if (!el) return;

  const ro = new ResizeObserver(() => {
    const map = mapRef.current;
    if (!map) return;

    try { window.google?.maps?.event?.trigger?.(map, "resize"); } catch {}

    const c = map.getCenter?.();
    if (c) map.panTo(c);
  });

  ro.observe(el);
  return () => ro.disconnect();
}, []);
const [mapLayer, setMapLayer] = useState("roadmap"); // roadmap | satellite | hybrid | terrain

  // ================= Zoom scaling helpers (ground-anchored overlays) =================
  const zoomNow = mapView?.zoom ?? 18;
  // Use integer zoom for plan elements to avoid subpixel jitter during zoom
  const zoomForPlan = Number.isFinite(zoomNow) ? Math.round(zoomNow) : 18;
  const zoomScale = (zRef) => {
  if (!Number.isFinite(zoomNow)) return 1;        // ✅ prevents NaN
  const zr = Number.isFinite(zRef) ? zRef : zoomNow;
  return Math.pow(2, zoomNow - zr);
};
// Plan elements use rounded zoom so scale snaps cleanly and overlays don't jitter
const zoomScalePlan = (zRef) => {
  if (!Number.isFinite(zoomForPlan)) return 1;
  const zr = Number.isFinite(zRef) ? zRef : ELEMENT_BASE_ZOOM;
  return Math.pow(2, zoomForPlan - zr);
};
// ================= Plan element scale: ground-anchored, principal size at zRef =================
const ELEMENT_BASE_ZOOM = 18;
const elementScaleRaw = zoomScale(ELEMENT_BASE_ZOOM);

// Cones: scale with map, cap growth at 1.2x when zoomed in, floor 0.35 when zoomed far out
const elementScale = Math.max(0.35, Math.min(1.2, elementScaleRaw));

// Plan elements (legend, manifest, title, inserts, north arrow): scale WITH the map exactly like signs/buildings.
// Principal size = pixel size at zRef zoom. Uses fractional zoomNow for smooth continuous animation.
// Floor 0.05 prevents zero-px CSS layout when zoomed very far out. No growth cap → "paint on the wall".
const planElementZoomScale = (zRef) => Math.max(0.05, zoomScale(zRef ?? ELEMENT_BASE_ZOOM));
const scalePxPlan = (px, zRef) => (px ?? 0) * planElementZoomScale(zRef ?? ELEMENT_BASE_ZOOM);
// Rounded pixel dimensions for overlay tools to eliminate subpixel jitter during zoom
const scalePxPlanRounded = (px, zRef) => Math.round(scalePxPlan(px, zRef));
const uiScaleFromZRefPlan = (basePx, zRef) => (!basePx ? 1 : scalePxPlan(basePx, zRef) / basePx);
// Content scale: zoom × (box size / ref). When user resizes box, text/inside scales with it.
const contentScalePlan = (wPx, zRef, refW = 200) =>
  planElementZoomScale(zRef ?? ELEMENT_BASE_ZOOM) * ((wPx ?? refW) / refW);

// Center overlays on their lat/lng anchor; use integer pixel offset to prevent vibration/jitter
const centerOverlayOffset = (w, h) => ({
  x: w != null && h != null ? Math.round(-Number(w) / 2) : 0,
  y: w != null && h != null ? Math.round(-Number(h) / 2) : 0,
});

// Same as centerOverlayOffset, but without rounding. Use for the sign support system
// so zoom keeps the visual anchor perfectly stable ("paint on a wall").
const centerOverlayOffsetFloat = (w, h) => ({
  x: w != null && h != null ? -Number(w) / 2 : 0,
  y: w != null && h != null ? -Number(h) / 2 : 0,
});
// ✅ Natural visual behavior on zoom out (prevents dark stacking)
const fx = (() => {
  // tune thresholds if you want
  if (zoomNow >= 18) {
    return {
  shadow: "drop-shadow(0px 2px 2px rgba(0,0,0,0.25))",
  strokeScale: 1,
  ghost: 1
};
  }
  if (zoomNow >= 16) {
    return { shadow: "none", strokeScale: 0.85, ghost: 0.9 };
  }
  return { shadow: "none", strokeScale: 0.7, ghost: 0.85 };
})();
  const scalePx = (px, zRef) => (px ?? 0) * zoomScale(zRef);
  const uiScaleFromZRef = (basePx, zRef) =>
  !basePx ? 1 : scalePx(basePx, zRef) / basePx;
  const unscalePx = (px, zRef) => (px ?? 0) / zoomScale(zRef);
  const MEASURE_BASE_ZOOM = 18;
const measureScale = zoomScale(MEASURE_BASE_ZOOM); // zoom out => <1, zoom in => >1
const getMeasLabelPlacement = (a, b, px = 12) => {
  const map = mapRef.current;
  const proj = map?.getProjection?.();
  if (!map || !proj) return { pos: midpointLatLng(a, b), rotateDeg: 0 };

  const z = map.getZoom?.() ?? mapView.zoom;
  const scale = Math.pow(2, z);

  const aLL = new google.maps.LatLng(a.lat, a.lng);
  const bLL = new google.maps.LatLng(b.lat, b.lng);

  const aW = proj.fromLatLngToPoint(aLL); // world coords
  const bW = proj.fromLatLngToPoint(bLL);

  // convert to pixel coords at current zoom
  const ax = aW.x * scale;
  const ay = aW.y * scale;
  const bx = bW.x * scale;
  const by = bW.y * scale;

  const dx = bx - ax;
  const dy = by - ay;

  const isHorizontal = Math.abs(dx) >= Math.abs(dy);

  const axI = Math.round(ax);
const ayI = Math.round(ay);
const bxI = Math.round(bx);
const byI = Math.round(by);

const mx = (axI + bxI) / 2;
const my = (ayI + byI) / 2;

const outX = mx;
const outY = my + (isHorizontal ? -px : 0);

  // back to world coords, then to latlng
  const outW = new google.maps.Point(outX / scale, outY / scale);
  const outLL = proj.fromPointToLatLng(outW);

  return {
    pos: { lat: outLL.lat(), lng: outLL.lng() },
    rotateDeg: isHorizontal ? -90 : 0,
  };
};
const getSmallDistanceLabelPlacement = (a, b, offsetBelowPx = 10) => {
  const map = mapRef.current;
  const proj = map?.getProjection?.();
  if (!map || !proj) return { pos: midpointLatLng(a, b) };

  const z = map.getZoom?.() ?? mapView.zoom;
  const scale = Math.pow(2, z);
  const aW = proj.fromLatLngToPoint(new google.maps.LatLng(a.lat, a.lng));
  const bW = proj.fromLatLngToPoint(new google.maps.LatLng(b.lat, b.lng));
  const mx = (aW.x + bW.x) / 2 * scale;
  const my = (aW.y + bW.y) / 2 * scale;
  const dx = (bW.x - aW.x) * scale;
  const dy = (bW.y - aW.y) * scale;
  const len = Math.hypot(dx, dy) || 1;
  let perpX = -dy / len, perpY = dx / len;
  if (perpY < 0) { perpX = -perpX; perpY = -perpY; }
  const outX = mx + perpX * offsetBelowPx;
  const outY = my + perpY * offsetBelowPx;
  const outW = new google.maps.Point(outX / scale, outY / scale);
  const outLL = proj.fromPointToLatLng(outW);
  return { pos: { lat: outLL.lat(), lng: outLL.lng() } };
};
const getMeasSegPixelLen = (a, b) => {
  const map = mapRef.current;
  const proj = map?.getProjection?.();
  if (!map || !proj) return null;

  const z = map.getZoom?.() ?? mapView.zoom;
  const scale = Math.pow(2, z);

  const aW = proj.fromLatLngToPoint(new google.maps.LatLng(a.lat, a.lng));
  const bW = proj.fromLatLngToPoint(new google.maps.LatLng(b.lat, b.lng));

  const ax = aW.x * scale, ay = aW.y * scale;
  const bx = bW.x * scale, by = bW.y * scale;

  return Math.hypot(bx - ax, by - ay);
};
const getPixelLen = (a, b) => {
  const map = mapRef.current;
  const proj = map?.getProjection?.();
  if (!map || !proj) return null;

  const z = map.getZoom?.() ?? mapView.zoom;
  const scale = Math.pow(2, z);

  const aW = proj.fromLatLngToPoint(new google.maps.LatLng(a.lat, a.lng));
  const bW = proj.fromLatLngToPoint(new google.maps.LatLng(b.lat, b.lng));

  const ax = aW.x * scale, ay = aW.y * scale;
  const bx = bW.x * scale, by = bW.y * scale;

  return Math.hypot(bx - ax, by - ay);
};
  /* ================= MENU / RIBBON ================= */
  const [activeTab, setActiveTab] = useState("View");
  const [openFileMenu, setOpenFileMenu] = useState(false);
  const [ribbonCollapsed, setRibbonCollapsed] = useState(false);
  const fileMenuRef = useRef(null);
  // ✅ Close File menu when clicking OR right-clicking outside
useEffect(() => {
  if (!openFileMenu) return;

  const onDocMouseDown = (e) => {
    const el = fileMenuRef.current;
    if (!el) return;
    if (!el.contains(e.target)) setOpenFileMenu(false);
  };

  const onDocContextMenu = (e) => {
    const el = fileMenuRef.current;
    if (!el) return;
    // ✅ Right-click outside closes the menu
    if (!el.contains(e.target)) setOpenFileMenu(false);
  };

  const onDocKeyDown = (e) => {
    if (e.key === "Escape") setOpenFileMenu(false);
  };

  // capture=true so it still works even if map stops bubbling
  document.addEventListener("mousedown", onDocMouseDown, true);
  document.addEventListener("contextmenu", onDocContextMenu, true);
  document.addEventListener("keydown", onDocKeyDown, true);

  return () => {
    document.removeEventListener("mousedown", onDocMouseDown, true);
    document.removeEventListener("contextmenu", onDocContextMenu, true);
    document.removeEventListener("keydown", onDocKeyDown, true);
  };
}, [openFileMenu]);
// ================= PROJECT SAVE / OPEN (localStorage, per user) =================
function getProjectsKey() {
  try {
    const user = JSON.parse(localStorage.getItem("loggedInUser") || "null");
    const email = (user?.email || "anonymous").replace(/[^a-zA-Z0-9@._-]/g, "_");
    return `tmp_projects_v1_${email}`;
  } catch {
    return "tmp_projects_v1_anonymous";
  }
}
const PROJECTS_KEY = getProjectsKey();

const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [shareModalOpen, setShareModalOpen] = useState(false);
const [saveAsName, setSaveAsName] = useState("");

const [openDialog, setOpenDialog] = useState(false);
const importFileInputRef = useRef(null);
const [savedProjects, setSavedProjects] = useState([]); // list from localStorage / cloud
const [plansLoading, setPlansLoading] = useState(false);

function getAuthHeaders() {
  try {
    const token = localStorage.getItem("sessionToken") || "";
    return { "Content-Type": "application/json", "Authorization": `Bearer ${token}` };
  } catch { return { "Content-Type": "application/json" }; }
}

function loadProjectsList() {
  try {
    const arr = JSON.parse(localStorage.getItem(PROJECTS_KEY) || "[]");
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function writeProjectsList(arr) {
  try {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(arr));
  } catch (err) {
    console.error("[TMP Save] localStorage write failed:", err);
    alert("Save failed: storage quota exceeded. Try deleting old projects to free space.");
    throw err;
  }
}

async function refreshProjectsList() {
  const local = loadProjectsList();
  setSavedProjects(local); // show immediately from localStorage
  try {
    setPlansLoading(true);
    const r = await fetch("/api/plans", { headers: getAuthHeaders() });
    if (!r.ok) return;
    const { plans } = await r.json();
    if (!Array.isArray(plans)) return;
    const localById = new Map(local.map(p => [p.id, p]));
    const cloudIds = new Set(plans.map(p => p.id));
    const localOnly = local.filter(p => !cloudIds.has(p.id));

    // Auto-migrate any local plans that haven't been synced to cloud yet
    for (const p of localOnly) {
      if (p.snapshot) {
        fetch("/api/plans", {
          method: "POST",
          headers: getAuthHeaders(),
          body: JSON.stringify({ id: p.id, name: p.name, data: p.snapshot }),
        }).catch(() => {});
      }
    }

    const merged = [
      ...plans.map(p => ({
        id: p.id,
        name: p.name,
        updatedAt: new Date(p.updated_at).getTime(),
        isCloud: true,
        snapshot: localById.get(p.id)?.snapshot, // attach local copy if available
      })),
      ...localOnly,
    ].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    setSavedProjects(merged);
  } catch { /* silent fail — localStorage plans are already shown */ } finally {
    setPlansLoading(false);
  }
}

useEffect(() => {
  if (openDialog) refreshProjectsList();
}, [openDialog]);

// color like your reference (teal/blue)
const WORK_AREA_STYLE = {
  strokeColor: "#2AA6B8",
  strokeOpacity: 1,
  strokeWeight: 3,
  fillColor: "#2AA6B8",
  fillOpacity: 0,
};

// ─── Road drawing constants & helpers ────────────────────────────────────────
const ROAD_TYPES = [
  { id: "one_way",            label: "One-Way",            lanes: 1, defaultWidth: 3.7 },
  { id: "two_way_dashed",     label: "Two-Way Dashed",     lanes: 2, defaultWidth: 7.4 },
  { id: "two_way_solid_yellow", label: "Solid Yellow",     lanes: 2, defaultWidth: 7.4 },
  { id: "two_way_double_yellow", label: "Double Yellow",   lanes: 2, defaultWidth: 7.4 },
  { id: "two_way_dashed_yellow", label: "Dashed Yellow",   lanes: 2, defaultWidth: 7.4 },
  { id: "multi_lane",         label: "Multi-Lane",          lanes: 4, defaultWidth: 14.8 },
];

// BC MUTCD pavement marking types — white marking on dark asphalt background
const ROAD_MARKING_TYPES = [
  {
    id: "marking_left",
    label: "Left Arrow",
    defaultW: 44,
    defaultH: 100,
    viewBox: "0 0 60 110",
    // render function called inside component JSX — avoids module-level JSX pitfalls
    renderSvg: () => (
      <>
        <rect x="0" y="0" width="60" height="110" rx="6" fill="rgba(32,32,32,0.88)"/>
        <path d="M 30,106 L 30,62 Q 30,28 8,28" fill="none" stroke="white" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round"/>
        <polygon points="0,28 20,11 20,45" fill="white"/>
      </>
    ),
    renderPanel: () => (
      <>
        <rect x="0" y="0" width="60" height="110" rx="4" fill="#2a2a2a"/>
        <path d="M 30,106 L 30,62 Q 30,28 8,28" fill="none" stroke="white" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round"/>
        <polygon points="0,28 20,11 20,45" fill="white"/>
      </>
    ),
  },
  {
    id: "marking_right",
    label: "Right Arrow",
    defaultW: 44,
    defaultH: 100,
    viewBox: "0 0 60 110",
    renderSvg: () => (
      <>
        <rect x="0" y="0" width="60" height="110" rx="6" fill="rgba(32,32,32,0.88)"/>
        <path d="M 30,106 L 30,62 Q 30,28 52,28" fill="none" stroke="white" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round"/>
        <polygon points="60,28 40,11 40,45" fill="white"/>
      </>
    ),
    renderPanel: () => (
      <>
        <rect x="0" y="0" width="60" height="110" rx="4" fill="#2a2a2a"/>
        <path d="M 30,106 L 30,62 Q 30,28 52,28" fill="none" stroke="white" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round"/>
        <polygon points="60,28 40,11 40,45" fill="white"/>
      </>
    ),
  },
  {
    id: "marking_straight",
    label: "Straight Arrow",
    defaultW: 36,
    defaultH: 100,
    viewBox: "0 0 48 110",
    renderSvg: () => (
      <>
        <rect x="0" y="0" width="48" height="110" rx="6" fill="rgba(32,32,32,0.88)"/>
        <line x1="24" y1="106" x2="24" y2="34" stroke="white" strokeWidth="12" strokeLinecap="round"/>
        <polygon points="24,4 6,38 42,38" fill="white"/>
      </>
    ),
    renderPanel: () => (
      <>
        <rect x="0" y="0" width="48" height="110" rx="4" fill="#2a2a2a"/>
        <line x1="24" y1="106" x2="24" y2="34" stroke="white" strokeWidth="12" strokeLinecap="round"/>
        <polygon points="24,4 6,38 42,38" fill="white"/>
      </>
    ),
  },
];

function rdpSimplify(pts, eps = 0.000003) {
  if (pts.length < 3) return pts;
  const last = pts.length - 1;
  let maxD = 0, idx = 0;
  const ax = pts[0].lng, ay = pts[0].lat, bx = pts[last].lng, by = pts[last].lat;
  const dx = bx - ax, dy = by - ay;
  const len2 = dx*dx + dy*dy;
  for (let i = 1; i < last; i++) {
    const px = pts[i].lng - ax, py = pts[i].lat - ay;
    const d = len2 === 0 ? Math.sqrt(px*px+py*py)
      : Math.abs(dy*pts[i].lng - dx*pts[i].lat + bx*ay - by*ax) / Math.sqrt(len2);
    if (d > maxD) { maxD = d; idx = i; }
  }
  if (maxD > eps) {
    const l = rdpSimplify(pts.slice(0, idx+1), eps);
    const r = rdpSimplify(pts.slice(idx), eps);
    return [...l.slice(0,-1), ...r];
  }
  return [pts[0], pts[last]];
}

function perpOffsetEdge(edge, widthMeters, side = 1) {
  const n = edge.length;
  if (n < 2) return [];
  function segPerp(a, b) {
    const cos = Math.cos(((a.lat + b.lat)/2) * Math.PI / 180);
    const dx = (b.lng - a.lng) * cos * 111320;
    const dy = (b.lat - a.lat) * 111320;
    const len = Math.sqrt(dx*dx + dy*dy) || 1;
    return { x: -dy/len, y: dx/len };
  }
  return edge.map((pt, i) => {
    let perp;
    if (i === 0) perp = segPerp(edge[0], edge[1]);
    else if (i === n-1) perp = segPerp(edge[n-2], edge[n-1]);
    else {
      const p1 = segPerp(edge[i-1], edge[i]);
      const p2 = segPerp(edge[i], edge[i+1]);
      const ax = (p1.x+p2.x)/2, ay = (p1.y+p2.y)/2;
      const al = Math.sqrt(ax*ax+ay*ay) || 1;
      const candidate = { x: ax/al, y: ay/al };
      // If averaged direction has flipped relative to both segment normals
      // (very sharp bend > 180°), fall back to entry segment normal to prevent
      // the offset vertex crossing to the wrong side of the polygon.
      const dotCheck = candidate.x * p1.x + candidate.y * p1.y;
      perp = dotCheck >= 0 ? candidate : p1;
    }
    const cos = Math.cos(pt.lat * Math.PI / 180);
    return {
      lat: pt.lat + side * perp.y * widthMeters / 111320,
      lng: pt.lng + side * perp.x * widthMeters / (111320 * cos),
    };
  });
}

function computeRoadPolygon(edge, widthMeters) {
  const other = perpOffsetEdge(edge, widthMeters, 1);
  return [...edge, ...other.slice().reverse()];
}

function computeRoadCenterLine(edge, widthMeters) {
  const offsets = perpOffsetEdge(edge, widthMeters * 0.5, 1);
  return offsets;
}

  /* ================= Projection overlay ================= */
  const projectionOverlayRef = useRef(null);
  const [projectionReady, setProjectionReady] = useState(false);
  const connectorOverlaysRef = useRef(new Map()); // signId → SignConnectorOverlay

  // ✅ Create page frame once projection is ready
useEffect(() => {
  if (!projectionReady) return;
  if (!pageFrameBounds) initPageFrameRect();
}, [projectionReady]);

  // Load project when opening from Dashboard (must be after projectionReady is declared)
useEffect(() => {
  if (!projectionReady) return;
  try {
    const raw = localStorage.getItem("currentProjectSnapshot");
    const id  = localStorage.getItem("currentProjectId");
    if (!raw || !id) {
      console.log("[TMP Load] No pending project snapshot to restore.");
      return;
    }
    let snap;
    try {
      snap = JSON.parse(raw);
    } catch (e) {
      console.error("[TMP Load] Failed to parse snapshot JSON:", e);
      return;
    }

    // Backward compat: very old saves stored only { center, zoom } at top level
    // with no editorState or mapView wrapper.
    if (snap && !snap.editorState && !snap.mapView) {
      if (snap.center || snap.lat) {
        snap = { mapView: { center: snap.center ?? { lat: snap.lat, lng: snap.lng }, zoom: snap.zoom ?? 14, mapTypeId: "roadmap" } };
      }
    }

    if (snap && (snap.editorState || snap.mapView)) {
      console.log("[TMP Load] Restoring project id:", id, {
        hasEditorState: !!snap.editorState,
        workAreas:      snap.editorState?.workAreas?.length      ?? "—",
        conesFeatures:  snap.editorState?.conesFeatures?.length  ?? "—",
        measurements:   snap.editorState?.measurements?.length   ?? "—",
        placedSigns:    snap.editorState?.placedSigns?.length    ?? "—",
        placedArrows:   snap.editorState?.placedArrows?.length   ?? "—",
        legendBoxes:    snap.editorState?.legendBoxes?.length    ?? "—",
        manifestBoxes:  snap.editorState?.manifestBoxes?.length  ?? "—",
        titleBoxes:     snap.editorState?.titleBoxes?.length     ?? "—",
        northArrows:    snap.editorState?.northArrows?.length    ?? "—",
        scales:         snap.editorState?.scales?.length         ?? "—",
        insertObjects:  snap.editorState?.insertObjects?.length  ?? "—",
        mapView:        snap.mapView,
      });
      // Clear stale "new TMP" location so it doesn't interfere with the restored map view
      localStorage.removeItem("tmp_new_location");
      applyProjectSnapshot(snap);
    } else {
      console.warn("[TMP Load] Snapshot missing editorState and mapView — nothing to restore:", snap);
    }
  } finally {
    localStorage.removeItem("currentProjectId");
    localStorage.removeItem("currentProjectSnapshot");
  }
}, [projectionReady, location.key]);

  function ensureProjectionOverlay(map) {
    if (!window.google?.maps) return;
    if (projectionOverlayRef.current) return;

    const ov = new window.google.maps.OverlayView();
    ov.onAdd = () => {};
    ov.draw = () => {};
    ov.onRemove = () => {};
    ov.setMap(map);
    projectionOverlayRef.current = ov;

    setTimeout(() => setProjectionReady(true), 0);
  }

  function getProjection() {
    return projectionOverlayRef.current?.getProjection?.() || null;
  }

  function latLngToPx(ll) {
    const proj = getProjection();
    if (!proj || !window.google?.maps) return null;
    // fromLatLngToContainerPixel returns pixels relative to the visible map
    // container (0,0 = top-left of the viewport).  This stays correct after
    // panning, unlike fromLatLngToDivPixel which uses the panning-div origin.
    const p = proj.fromLatLngToContainerPixel(
      new window.google.maps.LatLng(ll.lat, ll.lng)
    );
    return { x: p.x, y: p.y };
  }

  function pxToLatLng(p) {
    const proj = getProjection();
    if (!proj || !window.google?.maps) return null;
    // fromContainerPixelToLatLng is the exact inverse of fromLatLngToContainerPixel.
    const ll = proj.fromContainerPixelToLatLng(
      new window.google.maps.Point(p.x, p.y)
    );
    return { lat: ll.lat(), lng: ll.lng() };
  }
function rectFromTwoPts(a, b) {
  const x1 = Math.min(a.x, b.x);
  const y1 = Math.min(a.y, b.y);
  const x2 = Math.max(a.x, b.x);
  const y2 = Math.max(a.y, b.y);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
function boundsToRectPx(bounds) {
  if (!bounds) return null;
  const a = latLngToPx(bounds.nw);
  const b = latLngToPx(bounds.se);
  if (!a || !b) return null;
  return rectFromTwoPts(a, b);
}

function rectPxToBounds(rect) {
  if (!rect) return null;
  // Top-left pixel (smaller y) = NW, bottom-right (larger y) = SE
  const nw = pxToLatLng({ x: rect.x, y: rect.y });
  const se = pxToLatLng({ x: rect.x + rect.w, y: rect.y + rect.h });
  if (!nw || !se) return null;
  return { nw, se };
}

/**
 * Recompute a 4-point rectangle when dragging one corner.
 * Uses ONLY: originalGeometryAtDragStart + currentPointerPosition.
 * Opposite corner stays fixed. No use of mutated state.
 *
 * Rectangle corners 0,1,2,3. Opposite pairs: 0↔2, 1↔3.
 * When dragging corner d, fixed = (d+2)%4. Adjacents = (d±1)%4.
 * New rectangle: drag=cursor, fixed=unchanged, adj1/adj2 = (drag.lng, fixed.lat) and (fixed.lng, drag.lat).
 */
function recomputeRectangleFromCornerDrag(originalCorners, dragIdx, cursorLatLng) {
  if (!originalCorners || originalCorners.length !== 4) return null;
  const fixedIdx = (dragIdx + 2) % 4;
  const adj1Idx = (dragIdx + 1) % 4;
  const adj2Idx = (dragIdx + 3) % 4;

  const pDrag = cursorLatLng;
  const pFixed = originalCorners[fixedIdx];

  // Prevent collapse: ensure diagonal has minimum length
  const diagLng = Math.abs(pDrag.lng - pFixed.lng);
  const diagLat = Math.abs(pDrag.lat - pFixed.lat);
  if (diagLng < 1e-10 && diagLat < 1e-10) return null;

  // The two adjacent corners are (fixed.lng, drag.lat) and (drag.lng, fixed.lat).
  // For dragIdx 0 or 2: adj1=(fixed.lng,drag.lat), adj2=(drag.lng,fixed.lat)
  // For dragIdx 1 or 3: adj1=(drag.lng,fixed.lat), adj2=(fixed.lng,drag.lat)
  const cornerA = { lng: pFixed.lng, lat: pDrag.lat };
  const cornerB = { lng: pDrag.lng, lat: pFixed.lat };
  const [adj1, adj2] = (dragIdx === 0 || dragIdx === 2) ? [cornerA, cornerB] : [cornerB, cornerA];

  const nextPath = new Array(4);
  nextPath[dragIdx] = pDrag;
  nextPath[fixedIdx] = { ...pFixed };
  nextPath[adj1Idx] = adj1;
  nextPath[adj2Idx] = adj2;
  return nextPath;
}

async function fetchAsDataUrl(url) {
  const res = await fetch(url);
  const blob = await res.blob();
  return await new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.readAsDataURL(blob);
  });
}

/** Fetch Google Maps Static API image as data URL. Throws with clear 403/API errors. */
async function fetchStaticMapAsDataUrl(url) {
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    throw new Error("Network error loading map image. Check your connection.");
  }
  if (res.status === 403) {
    const msg =
      "Google Maps Static API returned 403 (Forbidden). Common causes:\n\n" +
      "• Maps Static API is not enabled (enable it in Google Cloud Console)\n" +
      "• Billing is not enabled (Maps APIs require a billing account)\n" +
      "• API key restrictions block this request\n" +
      "• API key is invalid or revoked\n\n" +
      "Required API: Maps Static API";
    throw new Error(msg);
  }
  if (!res.ok) {
    throw new Error(`Map API error ${res.status}: ${res.statusText}`);
  }
  const blob = await res.blob();
  return await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error("Failed to read map image data"));
    r.readAsDataURL(blob);
  });
}

  function clientToDivPx(clientX, clientY) {
    const map = mapRef.current;
    if (!map) return null;
    const rect = map.getDiv().getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }


  /* ================= Active tool ================= */
  const [activeTool, setActiveTool] = useState(null); // "cones" | "measurements" | "signs" | "arrows" | "legend" | "manifest" | "title" | null
  const isConesToolActive = activeTool === "cones";
  const isMeasToolActive = activeTool === "measurements";
  const isSignsToolActive = activeTool === "signs";
  const isArrowToolActive = activeTool === "arrows";
  const isTitleToolActive = activeTool === "title";
  const isNorthArrowToolActive = activeTool === "northArrow";
  const isInsertToolActive = typeof activeTool === "string" && activeTool.startsWith("insert:");
  const [workAreas, setWorkAreas] = useState([]);     // saved polygons
  const [selectedWorkAreaId, setSelectedWorkAreaId] = useState(null);
const [isDrawingWorkArea, setIsDrawingWorkArea] = useState(false);
const [workDraft, setWorkDraft] = useState([]);     // points while drawing
const [workHover, setWorkHover] = useState(null);
const [workAreaColor, setWorkAreaColor] = useState("#00c853");

  /* ================= Cones tool ================= */
  const [conesPanelOpen, setConesPanelOpen] = useState(false);
  const [selectedConeType, setSelectedConeType] = useState("cone");

  const [conesIsDrawing, setConesIsDrawing] = useState(false);
  const conesVerticesRef = useRef([]);
  const [conesVerticesState, setConesVerticesState] = useState([]);
  const [conesHoverPoint, setConesHoverPoint] = useState(null);
  const [conesPreviewSamples, setConesPreviewSamples] = useState([]);
  const [conesFeatures, setConesFeatures] = useState([]); // {id,typeId,path:[latlng...]}
  const [selectedConeId, setSelectedConeId] = useState(null); // id of selected drawn cone (for vertex editing)
  const coneSelectionGuardRef = useRef(false); // true = next map click came from a cone polyline, skip it
  const roadPolygonClickGuardRef = useRef(false); // true = next map click came from a road polygon, skip road-draw start
  const markingOverlayClickGuardRef = useRef(false); // true = next map click came from a placed marking overlay, skip all road logic

  /* ================= Measurements tool ================= */
  const [measPanelOpen, setMeasPanelOpen] = useState(false);
  const [measMode, setMeasMode] = useState("distance"); // "distance" | "combined"
  const [measEdit, setMeasEdit] = useState(null); // { mid: string, segIndex: number | null }
const [measEditValue, setMeasEditValue] = useState("");
const startEditMeasureLabel = (mid, segIndex, currentText) => {
  // ✅ If already editing this same label, do NOT reset the input value
  if (measEdit?.mid === mid && measEdit?.segIndex === segIndex) return;

  setMeasEdit({ mid, segIndex });
  setMeasEditValue(currentText || "");
};

const cancelEditMeasureLabel = () => {
  setMeasEdit(null);
  setMeasEditValue("");
};

const commitEditMeasureLabel = () => {
  if (!measEdit) return;

  const nextText = (measEditValue || "").trim();

  setMeasurements((prev) =>
    prev.map((m) => {
      if (m.id !== measEdit.mid) return m;

      // Distance mode: store single override
      if (measEdit.segIndex == null) {
        const next = { ...m };
        if (!nextText) {
          delete next.labelOverride;
        } else {
          next.labelOverride = nextText;
        }
        return next;
      }

      // Combined mode: store per-segment override
      const i = measEdit.segIndex;
      const next = { ...m, segOverrides: { ...(m.segOverrides || {}) } };
      if (!nextText) {
        delete next.segOverrides[i];
      } else {
        next.segOverrides[i] = nextText;
      }
      return next;
    })
  );

  cancelEditMeasureLabel();
};
useEffect(() => {
  const map = mapRef.current;
  if (!map) return;

  // ✅ When editing a measurement label, stop Google Map from stealing keyboard focus
  map.setOptions({
    keyboardShortcuts: !measEdit,     // disable while editing
    gestureHandling: measEdit ? "none" : "auto", // optional but helps a lot
  });
}, [measEdit]);
  const [measIsDrawing, setMeasIsDrawing] = useState(false);
  const measVerticesRef = useRef([]);
  const [measVerticesState, setMeasVerticesState] = useState([]);
  const [measHoverPoint, setMeasHoverPoint] = useState(null);
  const [measurements, setMeasurements] = useState([]); // {id, mode, path:[latlng...]}
  const [selectedMeasId, setSelectedMeasId] = useState(null); // id of selected measurement (for move/context)

  /* ================= Signs tool ================= */
  const [signsPanelOpen, setSignsPanelOpen] = useState(false);
  const [signSearch, setSignSearch] = useState("");
  const [showSignCodes, setShowSignCodes] = useState(false);
  const [selectedSignCode, setSelectedSignCode] = useState(
    getSignCatalog()[0]?.code ?? "C-001-1"
  );

  const [placedSigns, setPlacedSigns] = useState([]);
  const [signHoveredId, setSignHoveredId] = useState(null);

  const importedGeometryKey = useRef(null);
  useEffect(() => {
    const draft = location.state?.workGeometry;
    if (!draft || importedGeometryKey.current === location.key) return;
    importedGeometryKey.current = location.key;
    pushHistory();
    setWorkAreas(prev => [...prev, {id:crypto.randomUUID(),path:draft.polygon,color:"#00c853",
      draftStatus:"requires_review",regularPostedSpeedKmh:draft.speedKmh,confirmedRoadPath:draft.road}]);
    setMeasurements(prev => [...prev, {id:crypto.randomUUID(),mode:"combined",path:draft.path,zRef:18}]);
    nav(location.pathname, {replace:true,state:null});
  }, [location.key, location.pathname, location.state, nav]);

  /* ================= AI layout loader (?ai=1) ================= */
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("ai") !== "1") return;
    const raw = localStorage.getItem("tmp_ai_layout");
    // Always clear — fresh generation only, never load stale sessions
    localStorage.removeItem("tmp_ai_layout");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      // Reject data older than 10 minutes (stale session guard)
      if (parsed.timestamp && Date.now() - parsed.timestamp > 10 * 60 * 1000) {
        console.warn("[AI layout] Stale layout rejected (>10 min old)");
        return;
      }
      applyAiLayout(parsed.layout);
    } catch (e) {
      console.warn("[AI layout] Failed to apply:", e);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ================= AI wizard setup (legacy ?ai=setup — retired) ======== */
  // Old path retired — new pipeline uses ?ai=1 with pre-generated layout from Dashboard
  // Clear any stale old-wizard data so it cannot auto-load
  const [aiSetup]       = useState(null);
  const [aiGenerating]  = useState(false);
  const [aiGenError]    = useState("");
  const [aiDismissed]   = useState(true);
  const [aiAnswers]     = useState({ flaggers: null, duration: null });
  const [aiMeasurements, setAiMeasurements] = useState([]);

  useEffect(() => {
    // Clean up any stale legacy data from old wizard sessions
    localStorage.removeItem("tmp_ai_setup");
  }, []);

  function applyAiLayout(layout) {
    if (!layout?.signs?.length) return;
    const { bearing = 0, workAreaCenter } = layout;
    if (!workAreaCenter?.lat || !workAreaCenter?.lng) return;
    const bearingRad = (bearing * Math.PI) / 180;
    const centerLat  = workAreaCenter.lat;
    const centerLng  = workAreaCenter.lng;
    const cosLat     = Math.cos(centerLat * Math.PI / 180);

    function offsetLatLng(distMeters, sideOffset = 0) {
      const perpRad = bearingRad + Math.PI / 2;
      const dLat = (distMeters * Math.cos(bearingRad) + sideOffset * Math.cos(perpRad)) / 111320;
      const dLng = (distMeters * Math.sin(bearingRad) + sideOffset * Math.sin(perpRad)) / (111320 * cosLat);
      return { lat: centerLat + dLat, lng: centerLng + dLng };
    }

    // Signs face toward approaching traffic: rotDeg = (bearing + 180) % 360 for right-side signs
    // Left-side (opposing) signs face the other way: rotDeg = bearing % 360
    const SIDE_OFFSET = 18; // metres off centreline for sign visibility
    const now = Date.now();
    const newSigns = layout.signs.map((s, i) => {
      const item = getSignById(s.code);
      if (!item) {
        console.warn(`[applyAiLayout] Unknown sign code "${s.code}" — skipped`);
        return null;
      }
      // Side street signs have direct lat/lng; main road signs use distanceMeters
      let pos;
      if (s.lat != null && s.lng != null) {
        pos = { lat: s.lat, lng: s.lng };
      } else {
        const sideMultiplier = s.side === "left" ? -1 : s.side === "center" ? 0 : 1;
        pos = offsetLatLng(s.distanceMeters, sideMultiplier * SIDE_OFFSET);
      }
      const signW = Math.round((item.defaultWidth ?? 64) * 0.55);
      const signH = Math.round((item.defaultHeight ?? 64) * 0.55);
      // Side street signs carry explicit rotDeg; main road signs computed from bearing
      const rotDeg = s.rotDeg != null
        ? s.rotDeg
        : s.side === "left"
          ? Math.round(bearing % 360)
          : Math.round((bearing + 180) % 360);
      return {
        id: `ai_${i}_${now}`,
        code: item.code,
        src: item.src,
        pos,
        wPx: signW,
        hPx: signH,
        defWPx: signW,
        defHPx: signH,
        rotDeg,
        zRef: 17,
        stands: [],
        _aiNote: s.note || "",
        _aiGenerated: true,
      };
    }).filter(Boolean);
    if (!newSigns.length) return;

    // Build measurement annotations from layout.measurements (midpoint positions on map)
    if (Array.isArray(layout.measurements)) {
      const annots = layout.measurements.map((m) => {
        const midDist = (m.fromDist + m.toDist) / 2;
        const sideMultiplier = m.side === "left" ? -1 : 1;
        const pos = offsetLatLng(midDist, sideMultiplier * (SIDE_OFFSET + 14));
        return { pos, label: m.label, zone: m.zone || false };
      });
      setAiMeasurements(annots);
    }

    // PHASE 2: Native cone polylines, work area polygon, measurement lines
    const LANE_EDGE_M = 3.7;

    if (Array.isArray(layout.cones)) {
      const newCones = layout.cones.map((seg, i) => {
        const sideM = seg.side === "left" ? -1 : 1;
        let path;
        if (seg.role === "taper") {
          // Diagonal: starts at centreline, ends at lane edge
          path = [
            offsetLatLng(seg.startDistM, 0),
            offsetLatLng(seg.endDistM, sideM * LANE_EDGE_M),
          ];
        } else {
          // Buffer: straight along lane edge
          path = [
            offsetLatLng(seg.startDistM, sideM * LANE_EDGE_M),
            offsetLatLng(seg.endDistM,   sideM * LANE_EDGE_M),
          ];
        }
        return { id: `ai_cone_${i}_${now}`, typeId: seg.typeId || "cone", path, _aiGenerated: true };
      });
      if (newCones.length > 0) setConesFeatures(prev => [...prev, ...newCones]);
    }

    if (layout.workAreaPolygon) {
      const wa = layout.workAreaPolygon;
      const sideM = wa.side === "left" ? -1 : 1;
      const inner = sideM * LANE_EDGE_M;
      const outer = sideM * (LANE_EDGE_M + 3.0);
      const waPath = [
        offsetLatLng(wa.startDistM, inner),
        offsetLatLng(wa.endDistM,   inner),
        offsetLatLng(wa.endDistM,   outer),
        offsetLatLng(wa.startDistM, outer),
      ];
      setWorkAreas(prev => [...prev, {
        id: `ai_wa_${now}`,
        path: waPath,
        color: wa.color ?? "#ffcc0066",
        _aiGenerated: true,
      }]);
    }

    if (Array.isArray(layout.measurements)) {
      const measLineOff = SIDE_OFFSET + 14;
      const newMeas = layout.measurements
        .filter(m => m.fromDist != null && m.toDist != null)
        .map((m, i) => {
          const sideM = m.side === "left" ? -1 : 1;
          return {
            id: `ai_meas_${i}_${now}`,
            mode: "distance",
            path: [
              offsetLatLng(m.fromDist, sideM * measLineOff),
              offsetLatLng(m.toDist,   sideM * measLineOff),
            ],
            labelOverride: m.label,
            _aiGenerated: true,
          };
        });
      if (newMeas.length > 0) setMeasurements(prev => [...prev, ...newMeas]);
    }

    // Stagger sign placement so they appear one-by-one on the map
    setPlacedSigns([]);
    newSigns.forEach((sign, i) => {
      setTimeout(() => setPlacedSigns(prev => [...prev, sign]), i * 220);
    });

    // Auto-populate title box comments with layout reference and MOTI notes
    if (layout.suggestedComments || layout.layoutRef) {
      const comments = layout.suggestedComments || layout.layoutRef || "";
      setInsertObjects(prev =>
        prev.map(o =>
          o.kind === "title_box"
            ? { ...o, data: { ...o.data, comments } }
            : o
        )
      );
    }
  }

  function clearAiObjects() {
    pushHistory();
    setPlacedSigns(prev => prev.filter(s => !s._aiGenerated));
    setConesFeatures(prev => prev.filter(f => !f._aiGenerated));
    setWorkAreas(prev => prev.filter(w => !w._aiGenerated));
    setMeasurements(prev => prev.filter(m => !m._aiGenerated));
    setAiMeasurements([]);
  }

  async function handleGenerateAiDraft() {
    if (!aiSetup) return;
    const today = new Date().toISOString().slice(0, 10);
    const rlKey = `tmp_ai_rl_${today}`;
    const count = parseInt(localStorage.getItem(rlKey) || "0", 10);
    if (count >= 10) {
      setAiGenError("You've reached the 10 AI generations limit for today. Try again tomorrow.");
      return;
    }
    setAiGenerating(true);
    setAiGenError("");
    try {
      const token = localStorage.getItem("sessionToken") || "";
      const { workArea, details, planInfo } = aiSetup;
      const res = await fetch("/api/ai-assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
        body: JSON.stringify({
          action: "generate-tmp",
          workArea,
          details: { ...details, needsFlaggers: aiAnswers.flaggers, workDuration: aiAnswers.duration },
          planInfo,
        }),
      });
      const layout = await res.json();
      if (!res.ok) throw new Error(layout.error || "Generation failed");
      localStorage.setItem(rlKey, String(count + 1));
      applyAiLayout(layout);
      localStorage.removeItem("tmp_ai_setup");
      setAiSetup(null);
      setAiDismissed(true);
    } catch (err) {
      setAiGenError(err.message || "Something went wrong. Please try again.");
    } finally {
      setAiGenerating(false);
    }
  }

  /* ================= Arrow tool ================= */
  const [arrowPanelOpen, setArrowPanelOpen]       = useState(false);
  const [selectedArrowId, setSelectedArrowId]     = useState(ARROW_ITEMS[0]?.id ?? "arrow_1");
  const [placedArrows, setPlacedArrows]           = useState([]);
  const [arrowHoveredId, setArrowHoveredId]       = useState(null);

  /* ================= Roads tool ================= */
  const [roadsPanelOpen, setRoadsPanelOpen]         = useState(false);
  const [selectedRoadType, setSelectedRoadType]     = useState(ROAD_TYPES[0].id);
  const [roads, setRoads]                           = useState([]);
  const [placedRoadMarkings, setPlacedRoadMarkings] = useState([]);
  const [selectedRoadMarkingId, setSelectedRoadMarkingId] = useState(null);
  const [selectedRoadMarkingType, setSelectedRoadMarkingType] = useState(null);
  const [selectedRoadId, setSelectedRoadId]       = useState(null);
  const [roadIsDrawing, setRoadIsDrawing]         = useState(false);
  const roadVerticesRef                           = useRef([]);
  const [roadVerticesState, setRoadVerticesState] = useState([]);
  const [roadHoverPoint, setRoadHoverPoint]       = useState(null);
  const [editingRoadWidth, setEditingRoadWidth]   = useState("");

  // ── Sync custom connector overlays whenever sign/stand data changes ─────────
  // Must be after placedSigns is declared.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !projectionReady || !window.google?.maps?.OverlayView) return;
    const ConnectorOverlay = getConnectorOverlayClass();
    if (!ConnectorOverlay) return;
    const overlays = connectorOverlaysRef.current;
    const liveIds  = new Set();
    for (const s of placedSigns) {
      liveIds.add(s.id);
      if (!s.stands?.length) {
        if (overlays.has(s.id)) { overlays.get(s.id).setMap(null); overlays.delete(s.id); }
        continue;
      }
      if (!overlays.has(s.id)) {
        const ov = new ConnectorOverlay();
        ov.setMap(map);
        overlays.set(s.id, ov);
      }
      overlays.get(s.id).update(s);
    }
    for (const [id, ov] of overlays) {
      if (!liveIds.has(id)) { ov.setMap(null); overlays.delete(id); }
    }
  }, [placedSigns, projectionReady]);

  // Cleanup all connector overlays on unmount
  useEffect(() => () => {
    for (const ov of connectorOverlaysRef.current.values()) ov.setMap(null);
    connectorOverlaysRef.current.clear();
  }, []);
  // ────────────────────────────────────────────────────────────────────────────

  /* ================= Legend / Manifest / Title Boxes ================= */
  const [legendBoxes, setLegendBoxes] = useState([]);
  const [manifestBoxes, setManifestBoxes] = useState([]);
  // Canvas-rendered legend images for editor (same pipeline as PDF)
  const [_editorSignDataUrls, _setEditorSignDataUrls] = useState({});
  const [_legendCanvasUrls, _setLegendCanvasUrls] = useState({});
  const [_manifestCanvasUrls, _setManifestCanvasUrls] = useState({});


  const [northArrows, setNorthArrows] = useState([]); // {id, pos:{lat,lng}, wPx, hPx, rotDeg}
  const [scales, setScales] = useState([]); // {id,pos,wPx,hPx,rotDeg}
  // ================= Insert Objects =================
const [insertObjects, setInsertObjects] = useState([]);
const [editingInsertId, setEditingInsertId] = useState(null);
const [editingCell, setEditingCell] = useState(null);
const editingOriginalTextRef = React.useRef(null); // captures text before edit for Escape-cancel
const INSERT_PLACEHOLDER = "Double click to edit";

const [selectedInsertId, setSelectedInsertId] = useState(null);
const [lineDraft, setLineDraft] = useState(null);
const [pictureGhostPos, setPictureGhostPos] = useState(null);
const [gridOn, setGridOn] = useState(false);

// lineDraft: { points: LatLngLiteral[], end: LatLngLiteral } — points = committed vertices, end = live cursor


  // Title box uses pixel coords relative to map div
  const [titleBoxes, setTitleBoxes] = useState([]); // {id,x,y,w,h,logoW,locked}
  const [titleBoxDataById, setTitleBoxDataById] = useState({}); // { [id]: {project,job,date,author,revision,comments,logoDataUrl,logoScale} }

  // ================= EXPORT TO PDF (Print Area + Sheet Preview) =================
const [exportMode, setExportMode] = useState(false);
// Export area bounds in lat/lng; auto-initialized from viewport when entering export mode
const [printAreaBounds, setPrintAreaBounds] = useState(null);
// During resize drag, exact pixel rect so handles don't jump (no round-trip through lat/lng)
const [exportLiveRect, setExportLiveRect] = useState(null);
// Export panel options
const [exportIncludeTitle, setExportIncludeTitle] = useState(true);
const [exportIncludeLegend, setExportIncludeLegend] = useState(true);
const [exportIncludeNotes, setExportIncludeNotes] = useState(true);
const [exportIncludeNorthArrow, setExportIncludeNorthArrow] = useState(true);
const [exportIncludeScaleBar, setExportIncludeScaleBar] = useState(true);
const exportOverlayRef = useRef(null); // map wrapper ref
const [exportCaptureInProgress, setExportCaptureInProgress] = useState(false);
const exportResizeRef = useRef(null);  // single source of truth during export resize: { handle, startClientX, startClientY, originalRect }
// Synchronous ref for Generate PDF: always holds the final export bounds (avoids stale React state)
const exportBoundsForPdfRef = useRef(null);
// Ref for export: ensures async exportSelectionToPdf always uses current plan data (avoids stale closure)
const exportPlanDataRef = useRef({});
// Must be declared before the exportPlanDataRef useEffect that lists it in its dependency array
const [legendExclusions, setLegendExclusions] = useState(new Set()); // Set of typeId strings hidden from legend
useEffect(() => {
  exportPlanDataRef.current = {
    workAreas,
    conesFeatures,
    measurements,
    placedSigns,
    placedArrows,
    legendBoxes,
    manifestBoxes,
    titleBoxes,
    titleBoxDataById,
    northArrows,
    scales,
    insertObjects,
    legendExclusions: Array.from(legendExclusions ?? []),
  };
}, [workAreas, conesFeatures, measurements, placedSigns, placedArrows, legendBoxes, manifestBoxes, titleBoxes, titleBoxDataById, northArrows, scales, insertObjects, legendExclusions]);

const legendPlanItems = useMemo(
  () => collectLegendItems(placedSigns, conesFeatures, workAreas, legendExclusions),
  [placedSigns, conesFeatures, workAreas, legendExclusions]
);
const legendNaturalDims = useMemo(
  () => measureLegendNaturalBase(legendPlanItems),
  [legendPlanItems]
);

// Load sign images as data URLs for editor legend canvas rendering
useEffect(() => {
  const srcMap = {};
  for (const sg of placedSigns) {
    const code = sg.typeId ?? sg.code ?? sg.id;
    if (srcMap[code]) continue;
    srcMap[code] = sg.src || getSignById(code)?.src || null;
  }
  const newUrls = {};
  Promise.allSettled(
    Object.entries(srcMap).filter(([, src]) => !!src).map(([code, src]) =>
      new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          try {
            const sz = Math.max(img.naturalWidth || 64, img.naturalHeight || 64, 32);
            const cv = document.createElement("canvas");
            cv.width = sz; cv.height = sz;
            cv.getContext("2d").drawImage(img, 0, 0, sz, sz);
            newUrls[code] = cv.toDataURL("image/png");
          } catch { }
          resolve();
        };
        img.onerror = resolve;
        img.crossOrigin = "anonymous";
        img.src = src;
      })
    )
  ).then(() => _setEditorSignDataUrls(newUrls));
}, [placedSigns]);

// Render legend canvases for editor (same buildLegendCanvas + sizing as PDF)
useEffect(() => {
  if (legendBoxes.length === 0) {
    _setLegendCanvasUrls({});
    return;
  }
  const allItems = legendPlanItems;
  const naturalW0 = legendNaturalDims.naturalW0;
  const newUrls = {};
  Promise.allSettled(
    legendBoxes.map(async (lb) => {
      const wPx = lb.wPx ?? naturalW0;
      const cv = await buildLegendCanvas(allItems, wPx, naturalW0, _editorSignDataUrls);
      newUrls[lb.id] = cv.toDataURL("image/png");
    })
  ).then(() => _setLegendCanvasUrls({ ...newUrls }));
}, [
  legendBoxes,
  legendPlanItems,
  legendNaturalDims.naturalW0,
  _editorSignDataUrls,
]);

// ================= PAGE FRAME (Permanent export boundary) =================
// ✅ page frame stored in LAT/LNG (so it sticks to the map)
const [pageFrameBounds, setPageFrameBounds] = useState(null); 
// { nw:{lat,lng}, se:{lat,lng} }

// ================= IMPORTED AERIAL LAYER (Invarion-style workflow) =================
// When user clicks "Import Aerial Photo", we fetch a Static Maps image for the current
// page frame and store it here so it can be shown on-screen and reused for export.
const [importedAerial, setImportedAerial] = useState(null);
// importedAerial: { dataUrl, imgW, imgH, center: {lat,lng}, zoom, bounds }

async function importAerialPhotoForFrame() {
  const rect = boundsToRectPx(pageFrameBounds);
  if (!rect) {
    alert("Blue export box is not ready yet. Please wait 1 second and try again.");
    return;
  }

  const map = mapRef.current;
  if (!map) {
    alert("Map not ready. Please wait a moment and try again.");
    return;
  }

  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!key) {
    alert("Missing VITE_GOOGLE_MAPS_API_KEY for Static Maps import.");
    return;
  }

  const zoom = map.getZoom?.() ?? 18;
  const centerPx = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  const selCenter = pxToLatLng(centerPx);
  if (!selCenter) {
    alert("Map projection not ready. Wait a second and try again.");
    return;
  }

  const STATIC_MAP_MAX = 640;
  const rawW = Math.max(120, Math.round(rect.w));
  const rawH = Math.max(120, Math.round(rect.h));
  const scaleFit = Math.min(STATIC_MAP_MAX / rawW, STATIC_MAP_MAX / rawH, 1);
  const imgW = Math.max(120, Math.min(STATIC_MAP_MAX, Math.round(rawW * scaleFit)));
  const imgH = Math.max(120, Math.min(STATIC_MAP_MAX, Math.round(rawH * scaleFit)));

  const maptype = ["satellite", "hybrid", "roadmap", "terrain"].includes(mapLayer) ? mapLayer : "satellite";
  const staticUrl =
    "https://maps.googleapis.com/maps/api/staticmap" +
    `?maptype=${maptype}` +
    `&format=png` +
    `&scale=2` +
    `&size=${imgW}x${imgH}` +
    `&center=${selCenter.lat},${selCenter.lng}` +
    `&zoom=${zoom}` +
    `&key=${encodeURIComponent(key)}`;

  try {
    const baseDataUrl = await fetchStaticMapAsDataUrl(staticUrl);
    // Touch the image once so we know it's valid
    await new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(true);
      img.onerror = () => reject(new Error("Failed to load imported aerial image."));
      img.src = baseDataUrl;
    });

    setImportedAerial({
      dataUrl: baseDataUrl,
      imgW,
      imgH,
      center: selCenter,
      zoom,
      bounds: pageFrameBounds,
      createdAt: Date.now(),
    });
  } catch (err) {
    console.error("Import Aerial Photo failed:", err);
    const msg = err instanceof Error ? err.message : (err?.message || String(err));
    alert("Failed to import aerial photo:\n\n" + msg);
  }
}


  /* ================= Selection / Drag ================= */
  const [selectedEntity, setSelectedEntity] = useState(null);
  const [uiDrag, setUiDrag] = useState(null);
  const [selectionMenu, setSelectionMenu] = useState(null); // { x, y, entityType, entityId, typeId }
  // legendExclusions declared earlier (before exportPlanDataRef useEffect) to avoid TDZ
  const [clipboard, setClipboard] = useState(null); // { kind, data }
  // Live rotation accumulator for signs (avoids stale closures + reattaching listeners)
  const rotationLiveRef = useRef(null); // { lastAngleDeg: number, accumulatedDeg: number } | null — shared by all rotation drags
  const lastPointerMoveTsRef = useRef(0);
  const lastMousePosRef = useRef({ x: 0, y: 0 }); // tracks cursor for paste-at-cursor
  // ================= SCALE SMOOTH DRAG (RAF throttle) =================
const rafScaleRef = React.useRef(null);
const pendingScaleUpdateRef = React.useRef(null);
  const workAreaResizeRafRef = React.useRef(null);
  const workAreaResizePendingRef = React.useRef(null);

function scheduleScaleUpdate(applyFn) {
  pendingScaleUpdateRef.current = applyFn;
  if (rafScaleRef.current) return;

  rafScaleRef.current = requestAnimationFrame(() => {
    rafScaleRef.current = null;
    const fn = pendingScaleUpdateRef.current;
    pendingScaleUpdateRef.current = null;
    if (fn) fn();
  });
}
  // ================= UNDO / REDO HISTORY =================
const undoStackRef = useRef([]);
const redoStackRef = useRef([]);
const isRestoringRef = useRef(false);
const MAX_HISTORY = 80;

const makeSnapshot = () => ({
  // Plan Elements
  workAreas,
  conesFeatures,
  measurements,
  placedSigns,
  placedArrows,
  roads,
  placedRoadMarkings,

  // Tools / Inserts
  legendBoxes,
  manifestBoxes,
  titleBoxes,
  titleBoxDataById,
  northArrows,
  scales,
  insertObjects,

  // selection (optional but nice)
  selectedEntity,
  selectedInsertId,
  selectedWorkAreaId,
});

const applySnapshot = (s) => {
  isRestoringRef.current = true;
  try {
    setWorkAreas(s.workAreas ?? []);
    setConesFeatures(s.conesFeatures ?? []);
    setMeasurements(s.measurements ?? []);
    setPlacedSigns(s.placedSigns ?? []);
    setRoads(s.roads ?? []);
    setPlacedRoadMarkings(s.placedRoadMarkings ?? []);
    // Migrate legacy arrow data: point → points[], absolute pos → relative dLat/dLng
    setPlacedArrows((s.placedArrows ?? []).map((a) => {
      let pts = a.points ?? null;
      // Legacy single point field
      if (!pts && a.point) {
        const p = a.point;
        if (p.dLat !== undefined) {
          pts = [{ id: p.id ?? String(Date.now()), dLat: p.dLat, dLng: p.dLng }];
        } else if (p.pos) {
          pts = [{ id: p.id ?? String(Date.now()), dLat: p.pos.lat - a.pos.lat, dLng: p.pos.lng - a.pos.lng }];
        }
      }
      // Migrate any points that still have absolute pos
      if (pts) {
        pts = pts.map((p) =>
          p.dLat !== undefined ? p
            : p.pos ? { id: p.id, dLat: p.pos.lat - a.pos.lat, dLng: p.pos.lng - a.pos.lng }
            : p
        );
      }
      return { ...a, points: pts ?? [], point: undefined };
    }));

    setLegendBoxes(s.legendBoxes ?? []);
    setManifestBoxes(s.manifestBoxes ?? []);
    setTitleBoxes(s.titleBoxes ?? []);
    setTitleBoxDataById(s.titleBoxDataById ?? {});
    setNorthArrows(s.northArrows ?? []);
    setScales(s.scales ?? []);
    setInsertObjects(s.insertObjects ?? []);

    setSelectedEntity(s.selectedEntity ?? null);
    setSelectedInsertId(s.selectedInsertId ?? null);
    setSelectedWorkAreaId(s.selectedWorkAreaId ?? null);
  } finally {
    isRestoringRef.current = false;
  }
};

const pushHistory = () => {
  if (isRestoringRef.current) return;
  undoStackRef.current.push(makeSnapshot());
  if (undoStackRef.current.length > MAX_HISTORY) undoStackRef.current.shift();
  redoStackRef.current = []; // new action clears redo
};

const doUndo = React.useCallback(() => {
  if (undoStackRef.current.length === 0) return;
  const current = makeSnapshot();
  const prev = undoStackRef.current.pop();
  redoStackRef.current.push(current);
  applySnapshot(prev);
}, [makeSnapshot, applySnapshot]);

const doRedo = React.useCallback(() => {
  if (redoStackRef.current.length === 0) return;
  const current = makeSnapshot();
  const next = redoStackRef.current.pop();
  undoStackRef.current.push(current);
  applySnapshot(next);
}, [makeSnapshot, applySnapshot]);
// ================= PROJECT SNAPSHOT (Save/Open) =================
function makeProjectSnapshot() {
  const map = mapRef.current;
  const c = map?.getCenter?.();
  const z = map?.getZoom?.();

  // Read directly from React state (closure) — not from exportPlanDataRef which can
  // lag one render behind if the user saves immediately after making a change.
  const es = {
    workAreas,
    conesFeatures,
    measurements,
    placedSigns,
    placedArrows,
    legendBoxes,
    manifestBoxes,
    titleBoxes,
    titleBoxDataById,
    northArrows,
    scales,
    insertObjects,
  };

  const snap = {
    version: 1,
    savedAt: Date.now(),
    mapView: {
      center: c ? c.toJSON() : mapView.center,
      zoom: z ?? mapView.zoom,
      mapTypeId: mapLayer,
    },
    pageFrameBounds: pageFrameBounds,
    editorState: es,
  };

  console.log("[TMP Save] snapshot built:", {
    workAreas: es.workAreas.length,
    conesFeatures: es.conesFeatures.length,
    measurements: es.measurements.length,
    placedSigns: es.placedSigns.length,
    placedArrows: es.placedArrows.length,
    legendBoxes: es.legendBoxes.length,
    manifestBoxes: es.manifestBoxes.length,
    titleBoxes: es.titleBoxes.length,
    northArrows: es.northArrows.length,
    scales: es.scales.length,
    insertObjects: es.insertObjects.length,
    mapView: snap.mapView,
  });

  return snap;
}

function applyProjectSnapshot(snap) {
  if (!snap) return;

  // Support both editorState and legacy top-level format (elements at root level)
  const es = snap.editorState ?? (snap.workAreas || snap.conesFeatures || snap.legendBoxes ? {
    workAreas:        snap.workAreas        ?? [],
    conesFeatures:    snap.conesFeatures    ?? [],
    measurements:     snap.measurements     ?? [],
    placedSigns:      snap.placedSigns      ?? [],
    placedArrows:     snap.placedArrows     ?? [],
    legendBoxes:      snap.legendBoxes      ?? [],
    manifestBoxes:    snap.manifestBoxes    ?? [],
    titleBoxes:       snap.titleBoxes       ?? [],
    titleBoxDataById: snap.titleBoxDataById ?? {},
    northArrows:      snap.northArrows      ?? [],
    scales:           snap.scales           ?? [],
    insertObjects:    snap.insertObjects    ?? [],
  } : null);
  const mv = snap.mapView;
  const pf = snap.pageFrameBounds;

  console.log("[TMP Load] applyProjectSnapshot:", {
    hasEditorState: !!es,
    workAreas:     es?.workAreas?.length      ?? 0,
    conesFeatures: es?.conesFeatures?.length  ?? 0,
    measurements:  es?.measurements?.length   ?? 0,
    placedSigns:   es?.placedSigns?.length    ?? 0,
    placedArrows:  es?.placedArrows?.length   ?? 0,
    legendBoxes:   es?.legendBoxes?.length    ?? 0,
    manifestBoxes: es?.manifestBoxes?.length  ?? 0,
    titleBoxes:    es?.titleBoxes?.length     ?? 0,
    northArrows:   es?.northArrows?.length    ?? 0,
    scales:        es?.scales?.length         ?? 0,
    insertObjects: es?.insertObjects?.length  ?? 0,
    mapView: mv,
  });

  // 1) Restore drawings AND zoom together in one flushSync commit.
  //    Restoring mapView.zoom here means zoomNow is already the saved value
  //    when signs/cones first render — preventing a blurry frame at the wrong scale.
  if (es) {
    flushSync(() => {
      applySnapshot(es);
      // Restore zoom in the same synchronous commit so the first render uses
      // the correct zoom level and elements scale correctly from the start.
      if (mv?.center && typeof mv.zoom === "number") {
        setMapView({ center: mv.center, zoom: mv.zoom });
        setMapLayer(mv.mapTypeId || "roadmap");
      }
    });
    exportPlanDataRef.current = {
      workAreas: es.workAreas ?? [],
      conesFeatures: es.conesFeatures ?? [],
      measurements: es.measurements ?? [],
      placedSigns: es.placedSigns ?? [],
      placedArrows: es.placedArrows ?? [],
      legendBoxes: es.legendBoxes ?? [],
      manifestBoxes: es.manifestBoxes ?? [],
      titleBoxes: es.titleBoxes ?? [],
      titleBoxDataById: es.titleBoxDataById ?? {},
      northArrows: es.northArrows ?? [],
      scales: es.scales ?? [],
      insertObjects: es.insertObjects ?? [],
      legendExclusions: Array.from(legendExclusions ?? []),
    };
  }

  // 2) Restore blue box
  if (pf?.nw && pf?.se) {
    setPageFrameBounds(pf);
  } else if (snap.pageFrameRect) {
    const b2 = rectPxToBounds(snap.pageFrameRect);
    if (b2) setPageFrameBounds(b2);
  }

  // 3) Sync the actual Google Maps instance to the restored zoom/center
  if (mv?.center && typeof mv.zoom === "number") {
    requestAnimationFrame(() => {
      const map = mapRef.current;
      if (map) {
        map.setMapTypeId?.(mv.mapTypeId || "roadmap");
        map.panTo(mv.center);
        map.setZoom(mv.zoom);
      }
    });
  }
}

const doDelete = React.useCallback(() => {
  // delete selected insert
  if (selectedInsertId) {
    pushHistory();
    setInsertObjects((prev) => prev.filter((o) => o.id !== selectedInsertId));
    setSelectedInsertId(null);
    return;
  }

  // delete selected work area
  if (selectedWorkAreaId) {
    pushHistory();
    setWorkAreas((prev) => prev.filter((w) => w.id !== selectedWorkAreaId));
    setSelectedWorkAreaId(null);
    return;
  }

  // delete selected road marking
  if (selectedRoadMarkingId) {
    pushHistory();
    setPlacedRoadMarkings((prev) => prev.filter((m) => m.id !== selectedRoadMarkingId));
    setSelectedRoadMarkingId(null);
    return;
  }

  // delete selected road
  if (selectedRoadId) {
    pushHistory();
    setRoads((prev) => prev.filter((r) => r.id !== selectedRoadId));
    setSelectedRoadId(null);
    return;
  }

  // delete selected cone path
  if (selectedConeId) {
    pushHistory();
    setConesFeatures((prev) => prev.filter((c) => c.id !== selectedConeId));
    setSelectedConeId(null);
    return;
  }

  // delete selected measurement
  if (selectedMeasId) {
    pushHistory();
    setMeasurements((prev) => prev.filter((m) => m.id !== selectedMeasId));
    setSelectedMeasId(null);
    return;
  }

  // delete "Tools / Signs / Arrow / Scale" via selectedEntity
  if (!selectedEntity) return;

  pushHistory();

  if (selectedEntity.kind === "legend") {
    setLegendBoxes((prev) => prev.filter((b) => b.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "manifest") {
    setManifestBoxes((prev) => prev.filter((b) => b.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "title") {
    const id = selectedEntity.id;
    setTitleBoxes((prev) => prev.filter((b) => b.id !== id));
    setTitleBoxDataById((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  } else if (selectedEntity.kind === "northArrow") {
    setNorthArrows((prev) => prev.filter((x) => x.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "scale") {
    setScales((prev) => prev.filter((x) => x.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "sign") {
    setPlacedSigns((prev) => prev.filter((s) => s.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "arrow") {
    setPlacedArrows((prev) => prev.filter((a) => a.id !== selectedEntity.id));
  } else if (selectedEntity.kind === "stand") {
    setPlacedSigns((prev) => prev.map((s) => ({
      ...s,
      stands: (s.stands || []).filter((st) => st.id !== selectedEntity.id),
    })));
  }

  setSelectedEntity(null);
}, [selectedInsertId, selectedWorkAreaId, selectedEntity, selectedRoadMarkingId, selectedRoadId, selectedConeId, selectedMeasId]);



  const clickTimerRef = useRef(null);
  const rafRef = useRef(null);
  const pendingMoveRef = useRef(null);
  const tableResizeRef = useRef(null);
  // Stand drag no longer needs extra refs; we use uiDrag + pointermove like signs
  const lastDblClickTsRef = useRef(0);
  const rotateStandGuardRef = useRef(false);
  const addArrowPointGuardRef = useRef(false); // true = next map click is from the add-point button, ignore it
  const toolElementSelectionGuardRef = useRef(false); // true = next map click came from a placed tool element (legend/manifest/title/northArrow/scale)


const lastTapRef = useRef({ id: null, t: 0 });

function isDoubleTap(id) {
  const now = Date.now();
  const last = lastTapRef.current;
  const ok = last.id === id && (now - last.t) < 320;
  lastTapRef.current = { id, t: now };
  return ok;
}

function promptEditInsertText(obj) {
  const next = prompt("Edit text:", obj.text || "");
  if (next === null) return;
  setInsertObjects((prev) =>
    prev.map((it) => (it.id === obj.id ? { ...it, text: next } : it))
  );
}


  /* ================= Tool open/close ================= */
  function cancelConesDrawing() {
    setConesIsDrawing(false);
    conesVerticesRef.current = [];
    setConesVerticesState([]);
    setConesHoverPoint(null);
    setConesPreviewSamples([]);
  }

  function cancelMeasDrawing() {
    setMeasIsDrawing(false);
    measVerticesRef.current = [];
    setMeasVerticesState([]);
    setMeasHoverPoint(null);
  }

  function deactivateAllTools() {
    if (conesIsDrawing) cancelConesDrawing();
    if (measIsDrawing) cancelMeasDrawing();
    setRoadIsDrawing(false);
    roadVerticesRef.current = [];
    setRoadVerticesState([]);
    setRoadHoverPoint(null);
    setIsDrawingWorkArea(false);
    setWorkDraft([]);
    setWorkHover(null);
    setLineDraft(null);
    setActiveTool(null);
    setConesPanelOpen(false);
    setMeasPanelOpen(false);
    setSignsPanelOpen(false);
    setArrowPanelOpen(false);
    setRoadsPanelOpen(false);
  }
  function initExportAreaFromViewport() {
  const map = mapRef.current;
  if (!map || !getProjection()) return null;
  const div = map.getDiv?.();
  if (!div) return null;
  const rect = div.getBoundingClientRect();
  const w = Math.max(200, Math.round(rect.width * 0.85));
  const h = Math.max(150, Math.round(rect.height * 0.85));
  const centerX = rect.width / 2;
  const centerY = rect.height / 2;
  const x = Math.round(centerX - w / 2);
  const y = Math.round(centerY - h / 2);
  return rectPxToBounds({ x, y, w, h });
}

  // Compute export bounds that enclose every placed plan element (cones, signs,
  // measurements, work areas, legend, title box, etc.) plus a small margin.
  // Works entirely in lat/lng — no screen projection needed — so it is safe
  // to call while the map is mid-pan (e.g. right after loading a saved file).
  function fitBoundsToAllPlanElements() {
  const allLatLngs = [];
  const push = (ll) => { if (ll?.lat != null && ll?.lng != null) allLatLngs.push(ll); };

  conesFeatures?.forEach((f)    => push(f.pos));
  placedSigns?.forEach((s)      => { push(s.pos); s.stands?.forEach((st) => push(st.pos)); });
  measurements?.forEach((m)     => m.path?.forEach(push));
  workAreas?.forEach((wa)       => wa.path?.forEach(push));
  placedArrows?.forEach((a)     => a.points?.forEach(push));
  roads?.forEach((r)            => r.edge?.forEach(push));
  placedRoadMarkings?.forEach((m) => push(m.pos));
  northArrows?.forEach((na)     => push(na.pos));
  scales?.forEach((sc)          => push(sc.pos));
  legendBoxes?.forEach((lb)     => push(lb.pos));
  manifestBoxes?.forEach((mb)   => push(mb.pos));
  insertObjects?.forEach((o)    => push(o.pos));

  if (allLatLngs.length === 0) return null;

  let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
  for (const ll of allLatLngs) {
    if (ll.lat < minLat) minLat = ll.lat;
    if (ll.lat > maxLat) maxLat = ll.lat;
    if (ll.lng < minLng) minLng = ll.lng;
    if (ll.lng > maxLng) maxLng = ll.lng;
  }

  // Add ~10% padding directly in lat/lng — no screen projection required.
  const latSpan = Math.max(maxLat - minLat, 0.0005);
  const lngSpan = Math.max(maxLng - minLng, 0.0005);
  const padLat = Math.max(latSpan * 0.10, 0.0003);
  const padLng = Math.max(lngSpan * 0.10, 0.0003);
  return {
    nw: { lat: maxLat + padLat, lng: minLng - padLng },
    se: { lat: minLat - padLat, lng: maxLng + padLng },
  };
}

  function beginExportToPdf() {
  if (!mapRef.current) return;
  setOpenFileMenu(false);
  setExportMode(true);
  setUiDrag(null);
  setPrintAreaBounds(null);
  setExportLiveRect(null);
  exportBoundsForPdfRef.current = null;
  // fitBoundsToAllPlanElements works in pure lat/lng (no projection needed).
  // Only fall back to initExportAreaFromViewport when there are truly no elements,
  // and that fallback requires the projection — retry until ready.
  const elemBounds = fitBoundsToAllPlanElements();
  if (elemBounds) {
    // We have element bounds immediately — no retry needed.
    exportBoundsForPdfRef.current = elemBounds;
    setPrintAreaBounds(elemBounds);
    const map = mapRef.current;
    if (map) {
      const centerLat = (elemBounds.nw.lat + elemBounds.se.lat) / 2;
      const centerLng = (elemBounds.nw.lng + elemBounds.se.lng) / 2;
      map.panTo({ lat: centerLat, lng: centerLng });
    }
  } else {
    // No plan elements — wait for projection, then use viewport or pageFrameBounds.
    let tryInitAttempts = 0;
    const tryInit = () => {
      const b = pageFrameBounds ?? initExportAreaFromViewport();
      if (b) {
        exportBoundsForPdfRef.current = b;
        setPrintAreaBounds(b);
        const map = mapRef.current;
        if (map) {
          const centerLat = (b.nw.lat + b.se.lat) / 2;
          const centerLng = (b.nw.lng + b.se.lng) / 2;
          map.panTo({ lat: centerLat, lng: centerLng });
        }
      } else if (++tryInitAttempts < 200) {
        setTimeout(tryInit, 50);
      } else {
        setExportMode(false);
        alert("Could not start export: map not ready. Please wait a moment and try again.");
      }
    };
    requestAnimationFrame(() => { tryInit(); });
  }
}

function cancelExportToPdf() {
  setExportMode(false);
  setPrintAreaBounds(null);
  setExportLiveRect(null);
  setUiDrag(null);
  setExportCaptureInProgress(false);
}

function resetExportAreaToViewport() {
  const viewportBounds = initExportAreaFromViewport();
  if (viewportBounds) {
    exportBoundsForPdfRef.current = viewportBounds;
    setPrintAreaBounds(viewportBounds);
    setExportLiveRect(null);
  }
}
function initPageFrameRect() {
  if (!getProjection()) {
    setTimeout(initPageFrameRect, 50);
    return;
  }
  const map = mapRef.current;
  if (!map) return;

  const center = map.getCenter?.();
  if (!center) return;

  const centerPx = latLngToPx({ lat: center.lat(), lng: center.lng() });
  if (!centerPx) return;

  const w = 600;
  const h = 450;
  const x = Math.round(centerPx.x - w / 2);
  const y = Math.round(centerPx.y - h / 2);

  const b = rectPxToBounds({ x, y, w, h });
  if (b) setPageFrameBounds(b);
}

async function exportSelectionToPdf(boundsOverride = null, rectOverride = null) {
  const map = mapRef.current;
  if (!map) {
    alert("Map not ready.");
    return;
  }

  setExportCaptureInProgress(true);
  try {
  // ── STEP 2: resolve export bounds + screen rect ──────────────────────────
  let bounds;
  let selectedRectPx;
  if (rectOverride) {
    selectedRectPx = {
      x: Math.round(rectOverride.x),
      y: Math.round(rectOverride.y),
      w: Math.round(rectOverride.w),
      h: Math.round(rectOverride.h),
    };
    // Prefer exact stored bounds (recorded when blue selection rectangle was drawn).
    // Fall back to viewport pixel interpolation only when the ref is null.
    const storedBounds = exportBoundsForPdfRef.current;
    if (storedBounds) {
      bounds = storedBounds;
    } else {
      const mapBounds = map.getBounds?.();
      const div      = map.getDiv?.();
      const divRect  = div?.getBoundingClientRect?.();
      const r  = selectedRectPx;
      const vw = divRect?.width  ?? 0;
      const vh = divRect?.height ?? 0;
      const ok = mapBounds && vw > 0 && vh > 0 && r.x >= 0 && r.y >= 0 && r.x + r.w <= vw && r.y + r.h <= vh;
      if (ok) {
        const ne = mapBounds.getNorthEast();
        const sw = mapBounds.getSouthWest();
        bounds = {
          nw: { lat: ne.lat() - (r.y / vh) * (ne.lat() - sw.lat()),         lng: sw.lng() + (r.x / vw) * (ne.lng() - sw.lng()) },
          se: { lat: ne.lat() - ((r.y + r.h) / vh) * (ne.lat() - sw.lat()), lng: sw.lng() + ((r.x + r.w) / vw) * (ne.lng() - sw.lng()) },
        };
      } else {
        bounds = rectPxToBounds(selectedRectPx);
      }
    }
    if (!bounds) { alert("Export area not ready — could not resolve map coordinates."); return; }
  } else {
    bounds = boundsOverride ?? exportBoundsForPdfRef.current ?? printAreaBounds ?? pageFrameBounds;
    selectedRectPx = bounds ? boundsToRectPx(bounds) : null;
    if (!selectedRectPx || !bounds) { alert("Export area not ready."); return; }
  }

  // ── STEP 3: normalize bounds ─────────────────────────────────────────────
  bounds = normalizeExportLatLngBounds(bounds);

  // ── STEP 4: API key + plan data ──────────────────────────────────────────
  const key = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  if (!key) { alert("Missing VITE_GOOGLE_MAPS_API_KEY."); return; }

  // Read live React state (not exportPlanDataRef): ref updates in useEffect and can lag one frame behind the UI.
  const legendExclusionsForExport = new Set(Array.from(legendExclusions ?? []));

  // ── STEP 5: stitch Static Maps tiles (high tile budget → sharper imagery & labels) ──
  const mapFracZoom = map.getZoom?.() ?? 18;
  const maptypeRaw = mapLayer === "hybrid_clean" ? "hybrid" : mapLayer;
  const maptype = ["satellite", "hybrid", "roadmap", "terrain"].includes(maptypeRaw) ? maptypeRaw : "satellite";

  const exportTileSpec = computeExportTileSpec(bounds, mapFracZoom, EXPORT_PDF_TILE_GRID);

  let canvas, ctx, imgW, imgH, zoom, nwWorld, seWorld;
  try {
    const st = await stitchExportMapTiles(exportTileSpec, maptype, key, fetchStaticMapAsDataUrl);
    canvas = st.canvas;
    ctx = canvas.getContext("2d");
    imgW = st.imgW;
    imgH = st.imgH;
    zoom = st.zoom;
    nwWorld = st.nwWorld;
    seWorld = st.seWorld;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    alert("Export failed — map tiles: " + msg);
    cancelExportToPdf();
    return;
  }
  if (!ctx) {
    alert("Export failed — canvas context unavailable.");
    cancelExportToPdf();
    return;
  }

  const outW = canvas.width;
  const outH = canvas.height;

  // ── STEP 6: projection helpers ────────────────────────────────────────────
  const toPlainLL = (p) => {
    if (!p) return null;
    if (typeof p.lat === "function") return { lat: p.lat(), lng: p.lng() };
    if (typeof p.lat === "number")   return { lat: p.lat,   lng: p.lng   };
    if (typeof p.latitude === "number") return { lat: p.latitude, lng: p.longitude };
    if (Array.isArray(p) && p.length >= 2) return { lat: p[1], lng: p[0] };
    return null;
  };

  // project: lat/lng → imgW×imgH CSS-px coordinate space
  const project = (p) => {
    const ll = toPlainLL(p);
    if (!ll) return null;
    const wp = latLngToWorldPx(ll.lat, ll.lng, zoom);
    const fracX = (seWorld.x - nwWorld.x) !== 0 ? (wp.x - nwWorld.x) / (seWorld.x - nwWorld.x) : 0.5;
    const fracY = (seWorld.y - nwWorld.y) !== 0 ? (wp.y - nwWorld.y) / (seWorld.y - nwWorld.y) : 0.5;
    const px = { x: fracX * imgW, y: fracY * imgH };
    return Number.isFinite(px.x) && Number.isFinite(px.y) ? px : null;
  };

  // ── STEP 7: scale / coordinate helpers ───────────────────────────────────
  // scaleToCanvas: project() returns coords in imgW×imgH CSS-px space;
  // multiply by scaleToCanvas to get actual canvas pixels.
  const scaleToCanvas = outW / imgW;
  const toCanvas = (px) => px && { x: px.x * scaleToCanvas, y: px.y * scaleToCanvas };
  const IN_BOUNDS_TOLERANCE = 8;
  const inBounds = (px) => px && px.x >= -IN_BOUNDS_TOLERANCE && px.x <= imgW + IN_BOUNDS_TOLERANCE && px.y >= -IN_BOUNDS_TOLERANCE && px.y <= imgH + IN_BOUNDS_TOLERANCE;

  // editorZoom drives plan-element sizing, same zoom the editor uses on screen.
  const editorZoom = map.getZoom?.() ?? mapFracZoom;
  // exportCssW: width of the blue selection box in editor CSS px.
  // exportCanvasScale: ratio of canvas px per editor CSS px (width axis only).
  const exportCssW = Math.max(1, selectedRectPx.w);
  const exportCssH = Math.max(1, selectedRectPx.h);
  const exportCanvasScale = outW / exportCssW;

  const planElementZoomForExport = (zRef) => Math.max(0.05, Math.pow(2, editorZoom - (zRef ?? ELEMENT_BASE_ZOOM)));
  const cssPlanPx        = (px, zRef) => (px ?? 0) * planElementZoomForExport(zRef);
  const cssPlanPxRounded = (px, zRef) => Math.max(1, Math.round(cssPlanPx(px, zRef)));
  const cssSignPx        = (px, zRef) => (px ?? 0) * Math.pow(2, editorZoom - (zRef ?? ELEMENT_BASE_ZOOM));
  const cssToCanvas      = (cssLen) => cssLen * exportCanvasScale;
  const MEASURE_BASE_Z   = 18;
  const measureScaleExport = Math.pow(2, editorZoom - MEASURE_BASE_Z);

  // ── STEP 8: clip canvas to export area ───────────────────────────────────
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, outW, outH);
  ctx.clip();

  const loadRasterForExport = (url) => {
    if (!url || typeof url !== "string") return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  };
  // Cones / barriers / ped_tape, measurements, north arrow, scale bar and attribution rendered as PDF vectors below (Step 10)

  // Placed signs: load images and draw with rotation; fallback to placeholder on load failure
  const loadSignImage = (url) => {
    if (!url || typeof url !== "string") return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  };
  const signImages = await Promise.all((placedSigns || []).map((s) => loadSignImage(s?.src)));

  // Stand connectors rendered as PDF vectors below (Step 10). Tripods still on canvas.
  // Stand icons (tripod / windmaster) — canvas only
  for (const s of placedSigns || []) {
    const signZRef = s?.zRef ?? ELEMENT_BASE_ZOOM;
    // sc = canvas px per 1 CSS px of the stand icon (tracks sign zoom scale)
    const sc = cssToCanvas(cssSignPx(1, signZRef));
    for (const st of s?.stands || []) {
      const p1 = project(s.pos);
      const p2 = project(st?.pos);
      if (!inBounds(p1) || !inBounds(p2)) continue;
      const c1 = toCanvas(p1);
      const c2 = toCanvas(p2);
      // Stand icon centered at st.pos
      const rotDeg = st?.rotDeg ?? st?.rotationDeg ?? 0;
      ctx.save();
      ctx.translate(c2.x, c2.y);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.fillStyle = "#000000";
      if (st.type === "windmaster") {
        // Windmaster SVG: viewBox 96×64, scaledSize 40×28 CSS px, anchor center (20,14)
        // viewBox anchor = (48, 32); scale x = 40/96, scale y = 28/64
        // Circle 1: cx=22,cy=42,r=18  → offset from anchor: (-10.83, +4.375), r=7.875 CSS px
        // Circle 2: cx=74,cy=42,r=18  → offset from anchor: (+10.83, +4.375), r=7.875 CSS px
        // Bar: x=10,y=56,w=76,h=8     → offset: (-15.83, +10.5), w=31.67, h=3.5 CSS px
        const R = Math.max(2, 7.875 * sc);
        const cxL = -10.83 * sc; const cxR = 10.83 * sc; const cyC = 4.375 * sc;
        ctx.beginPath(); ctx.arc(cxL, cyC, R, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(cxR, cyC, R, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(cxL - R * 0.1, cyC + R - Math.max(1, 1.5 * sc), (cxR - cxL) + R * 0.2, Math.max(1, 3.5 * sc));
      } else {
        // Tripod SVG: viewBox 64×64, scaledSize 28×28 CSS px, anchor center (14,14)
        // viewBox anchor = (32,32); scale = 28/64 = 0.4375
        // Bar rect(10,10,44,10) → offset: (-9.625, -9.625), w=19.25, h=4.375 CSS px
        // Stem rect(30,20,4,30) → offset: (-0.875, -5.25), w=1.75, h=13.125 CSS px
        const barW = Math.max(4, 19.25 * sc); const barH = Math.max(1.5, 4.375 * sc);
        const stemW = Math.max(1, 1.75 * sc); const stemH = Math.max(4, 13.125 * sc);
        ctx.fillRect(-barW / 2, -9.625 * sc, barW, barH);          // horizontal bar
        ctx.fillRect(-stemW / 2, -5.25 * sc, stemW, stemH);         // vertical stem
      }
      ctx.restore();
    }
  }

  for (let i = 0; i < (placedSigns || []).length; i++) {
    const s = placedSigns[i];
    const p = project(s?.pos);
    if (!inBounds(p)) continue;
    const sc = toCanvas(p);
    const zRef = s?.zRef ?? ELEMENT_BASE_ZOOM;
    const w = cssToCanvas(cssSignPx(s?.wPx || 64, zRef));
    const h = cssToCanvas(cssSignPx(s?.hPx || 64, zRef));
    const rotDeg = s?.rotDeg ?? s?.rotationDeg ?? 0;
    const img = signImages[i];
    // Actual sign images are added to PDF as separate high-res overlays below.
    // Only draw a placeholder on canvas when image failed to load.
    if (!img) {
      ctx.save();
      ctx.translate(sc.x, sc.y);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.translate(-w / 2, -h / 2);
      ctx.strokeStyle = "#111111";
      ctx.lineWidth = Math.max(1, 1.5 * exportCanvasScale);
      ctx.strokeRect(0, 0, w, h);
      ctx.font = `${Math.max(10, 10 * exportCanvasScale)}px sans-serif`;
      ctx.fillStyle = "#111";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("SIGN", w / 2, h / 2 + 4);
      ctx.restore();
    }
  }

  // Arrow boards: tripod connectors first (same layering rule as signs), then arrow artwork.
  const arrowImages = await Promise.all((placedArrows || []).map((a) => loadSignImage(a?.src)));
  for (let i = 0; i < placedArrows.length; i++) {
    const a = placedArrows[i];
    const p = project(a?.pos);
    if (!inBounds(p)) continue;
    const sc = toCanvas(p);
    const zRef = a?.zRef ?? ELEMENT_BASE_ZOOM;
    const w = cssToCanvas(cssSignPx(a?.wPx || DEFAULT_ARROW_WIDTH_PX, zRef));
    const h = cssToCanvas(cssSignPx(a?.hPx || DEFAULT_ARROW_HEIGHT_PX, zRef));
    // Arrow board connector lines rendered as PDF vectors below (Step 10).
    // Tripod icon + arrow artwork remain on canvas.
  }
  for (let i = 0; i < placedArrows.length; i++) {
    const a = placedArrows[i];
    const p = project(a?.pos);
    if (!inBounds(p)) continue;
    const sc = toCanvas(p);
    const zRef = a?.zRef ?? ELEMENT_BASE_ZOOM;
    const w = cssToCanvas(cssSignPx(a?.wPx || DEFAULT_ARROW_WIDTH_PX, zRef));
    const h = cssToCanvas(cssSignPx(a?.hPx || DEFAULT_ARROW_HEIGHT_PX, zRef));
    const rotDeg = a?.rotDeg ?? 0;
    const img = arrowImages[i];
    // Arrow board images are added as high-res PDF overlays below; only draw placeholder here.
    if (!img) {
      ctx.save();
      ctx.translate(sc.x, sc.y);
      ctx.rotate((rotDeg * Math.PI) / 180);
      ctx.translate(-w / 2, -h / 2);
      ctx.strokeStyle = "#2563EB";
      ctx.lineWidth = Math.max(1, 1.5 * exportCanvasScale);
      ctx.strokeRect(0, 0, w, h);
      ctx.restore();
    }
  }

  // Insert objects (text, rect, table, picture) – skip line (drawn separately)
  const loadInsertImage = (url) => {
    if (!url || typeof url !== "string") return Promise.resolve(null);
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = url;
    });
  };
  const pictureInserts = (insertObjects || []).filter((o) => (o.kind === "picture" || o.kind === "rect") && o.src);
  const pictureImages = await Promise.all(pictureInserts.map((o) => loadInsertImage(o.src)));
  const pictureByIndex = new Map(pictureInserts.map((o, i) => [o.id, pictureImages[i]]));

  // Pre-load logos for title_box inserts
  const titleBoxLogoInserts = (insertObjects || []).filter((o) => o.kind === "title_box" && o.data?.logoDataUrl);
  const titleBoxLogoImgs = await Promise.all(titleBoxLogoInserts.map((o) => loadInsertImage(o.data.logoDataUrl)));
  const titleBoxLogoById = new Map(titleBoxLogoInserts.map((o, i) => [o.id, titleBoxLogoImgs[i]]));

  // Pre-rasterise scale-bar.svg so the PDF embeds the exact same image as the editor
  const scaleBarPng = await new Promise((resolve) => {
    if (!(scales?.length)) return resolve(null);
    const img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement("canvas");
        // Rasterize at 2× native resolution so the scale bar stays crisp in the PDF.
        const srcW = Math.max(1, img.naturalWidth  || 600);
        const srcH = Math.max(1, img.naturalHeight || 200);
        c.width  = srcW * 2;
        c.height = srcH * 2;
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
        resolve(c.toDataURL("image/png"));
      } catch { resolve(null); }
    };
    img.onerror = () => resolve(null);
    img.src = "/scale-bar.svg";
  });

  // Newline-aware word-wrap helper.
  // • Splits text on \n (normalises \r\n / \r first).
  // • Each paragraph is word-wrapped at maxW.
  // • firstLineIndent: extra x-offset for the very first rendered line only
  //   (lets a bold label share the first line with the body text).
  const wrapCanvasTextNL = (targetCtx, text, maxW, lineH, x, y, maxY, firstLineIndent = 0) => {
    const paragraphs = normalizeCommentLineBreaks(text).split("\n");
    // Always draw with consistent baseline so height maths is predictable.
    targetCtx.textBaseline = "top";
    targetCtx.textAlign    = "left";
    let cy       = y;
    let firstOut = true; // true until we have drawn the very first output line
    for (const para of paragraphs) {
      const words = para.split(/[ \t]+/).filter(Boolean);
      if (words.length === 0) {
        // blank paragraph → blank line
        cy += lineH;
        firstOut = false;
        if (cy > maxY) return;
        continue;
      }
      let buf = "";
      for (const word of words) {
        const xOff  = firstOut ? firstLineIndent : 0;
        const probe = buf ? buf + " " + word : word;
        if (buf && targetCtx.measureText(probe).width > maxW - xOff) {
          // flush buf
          targetCtx.fillText(buf, x + xOff, cy);
          cy += lineH;
          firstOut = false;
          if (cy > maxY) return;
          buf = word;
        } else {
          buf = probe;
        }
      }
      if (buf) {
        const xOff = firstOut ? firstLineIndent : 0;
        targetCtx.fillText(buf, x + xOff, cy);
        cy += lineH;
        firstOut = false;
        if (cy > maxY) return;
      }
    }
  };

  // Raster legend/title/manifest text at 2× then scale down so PDF composites stay sharp (vs soft canvas fillText).
  const OVERLAY_PANEL_PIXEL_RATIO = 2;
  const drawScaledPanelBlit = (destCtx, destX, destY, destW, destH, paint) => {
    const pr = OVERLAY_PANEL_PIXEL_RATIO;
    const sw = Math.max(1, Math.ceil(destW * pr));
    const sh = Math.max(1, Math.ceil(destH * pr));
    const sub = document.createElement("canvas");
    sub.width = sw;
    sub.height = sh;
    const sx = sub.getContext("2d");
    if (!sx) return;
    sx.setTransform(pr, 0, 0, pr, 0, 0);
    sx.imageSmoothingEnabled = true;
    sx.imageSmoothingQuality = "high";
    paint(sx, destW, destH);
    destCtx.imageSmoothingEnabled = true;
    destCtx.imageSmoothingQuality = "high";
    destCtx.drawImage(sub, 0, 0, sw, sh, destX, destY, destW, destH);
  };

  for (const obj of insertObjects || []) {
    if (obj.kind === "line") continue;
    // title_box is handled exclusively by the jsPDF vector renderer below; skip here
    // to avoid a double-render (canvas raster + vector layer) that causes misalignment.
    if (obj.kind === "title_box") continue;
    const pos = obj.pos || obj.position;
    if (!pos) continue;
    const p = project(pos);
    if (!inBounds(p)) continue;
    const sc = toCanvas(p);
    const zRef = obj.zRef ?? ELEMENT_BASE_ZOOM;
    const w = cssToCanvas(cssPlanPx(obj.wPx || 100, zRef));
    const h = cssToCanvas(cssPlanPx(obj.hPx || 60, zRef));
    const rotDeg = obj.rotDeg ?? obj.rotationDeg ?? 0;
    const fontFamily = obj.fontFamily || "Arial, sans-serif";
    ctx.save();
    ctx.translate(sc.x, sc.y);
    ctx.rotate((rotDeg * Math.PI) / 180);
    ctx.translate(-w / 2, -h / 2);

    if (obj.kind === "title_box") {
      // Match TitleBoxContent exactly: padding/gap/fonts scale with map zoom only.
      const d = obj.data || {};
      const logoImg = titleBoxLogoById.get(obj.id);
      const tPad   = cssToCanvas(cssPlanPx(10, zRef));
      const gap    = cssToCanvas(cssPlanPx(6,  zRef));
      const gap12  = cssToCanvas(cssPlanPx(12, zRef));
      const logoW  = cssToCanvas(cssPlanPx(90, zRef));
      const logoH  = cssToCanvas(cssPlanPx(70, zRef));
      // Editor border is Math.max(1, 2*s) — use cssPlanPx(2) to match
      const borderW = Math.max(0.5, cssToCanvas(cssPlanPx(2, zRef)));

      drawScaledPanelBlit(ctx, 0, 0, w, h, (sx, pw, ph) => {
        sx.fillStyle = "#FFFFFF";
        sx.fillRect(0, 0, pw, ph);
        sx.strokeStyle = "#111111";
        sx.lineWidth = borderW;
        sx.strokeRect(0, 0, pw, ph);

        const textX = tPad + logoW + gap12;
        let ty = tPad;

        sx.fillStyle = "#111111";
        sx.textAlign = "left";
        sx.textBaseline = "top";

        const projFs     = cssToCanvas(cssPlanPx(14, zRef));
        const fieldFs    = cssToCanvas(cssPlanPx(12, zRef));
        const logoLabelFs = cssToCanvas(cssPlanPx(11, zRef));

        const drawLV = (label, value, x0, y0, fs) => {
          sx.font = `700 ${fs}px system-ui, sans-serif`;
          sx.fillStyle = "#111111";
          sx.fillText(label, x0, y0);
          const labelW = sx.measureText(label).width;
          sx.font = `${fs}px system-ui, sans-serif`;
          sx.fillText(value, x0 + labelW, y0);
          return x0 + labelW + sx.measureText(value).width;
        };

        sx.strokeStyle = "#dddddd";
        sx.lineWidth = Math.max(1, cssToCanvas(cssPlanPx(1, zRef)));
        sx.strokeRect(tPad, tPad, logoW, logoH);
        if (logoImg) {
          const logoScale = Number(d.logoScale) || 1;
          const ar = (logoImg.naturalWidth || 1) / (logoImg.naturalHeight || 1);
          // innerPad in canvas-pixel units (same space as tPad/logoW/logoH)
          const innerPad = cssToCanvas(cssPlanPx(2, zRef));
          const maxLW = Math.max(1, logoW - innerPad * 2);
          const maxLH = Math.max(1, logoH - innerPad * 2);
          // Fit to box first, then apply logoScale uniformly from center
          let lw2 = Math.min(maxLW, maxLH * ar) * logoScale;
          let lh2 = lw2 / ar;
          const lcx = tPad + logoW / 2;
          const lcy = tPad + logoH / 2;
          sx.save();
          sx.translate(lcx, lcy);
          sx.drawImage(logoImg, -lw2 / 2, -lh2 / 2, lw2, lh2);
          sx.restore();
        } else {
          sx.font = `${logoLabelFs}px system-ui, sans-serif`;
          sx.fillStyle = "#666666";
          sx.textAlign = "center";
          sx.textBaseline = "middle";
          sx.fillText("Logo", tPad + logoW / 2, tPad + logoH / 2);
          sx.textAlign = "left";
          sx.textBaseline = "top";
          sx.fillStyle = "#111111";
        }

        sx.font = `900 ${projFs}px system-ui, sans-serif`;
        sx.fillStyle = "#111111";
        sx.fillText("Project:", textX, ty);
        const projLabelW = sx.measureText("Project: ").width;
        sx.font = `800 ${projFs}px system-ui, sans-serif`;
        sx.fillText(d.project || "", textX + projLabelW, ty);
        ty += projFs + cssToCanvas(cssPlanPx(4, zRef));

        sx.fillStyle = "#111111";
        let fx = textX;
        fx = drawLV("Date:", ` ${d.date || ""}`, fx, ty, fieldFs);
        fx += sx.measureText("   ").width;
        drawLV("Author:", ` ${d.author || ""}`, fx, ty, fieldFs);
        ty += fieldFs * 1.3;

        drawLV("Job Location:", ` ${d.jobLocation || ""}`, textX, ty, fieldFs);
        ty += fieldFs * 1.3;

        const rowBottom = Math.max(tPad + logoH, ty);
        const divY = rowBottom + gap;
        const divH = Math.max(1, cssToCanvas(cssPlanPx(1, zRef)));
        sx.globalAlpha = 0.2;
        sx.fillStyle = "#111111";
        sx.fillRect(tPad, divY, pw - 2 * tPad, divH);
        sx.globalAlpha = 1;

        const cmtY = divY + divH + gap;
        sx.textAlign    = "left";
        sx.textBaseline = "top";
        sx.font = `700 ${fieldFs}px system-ui, sans-serif`;
        sx.fillStyle = "#111111";
        sx.fillText("Comments:", tPad, cmtY);
        const cmtLabelW = sx.measureText("Comments: ").width;
        sx.font = `${fieldFs}px system-ui, sans-serif`;
        sx.fillStyle = "#111111";
        sx.textBaseline = "top";
        sx.textAlign    = "left";
        {
          const cmtRaw = normalizeCommentLineBreaks(d.comments || "");
          const cmtMaxY = ph - tPad;
          const maxTextW = pw - 2 * tPad;
          const cmtLineH = fieldFs * 1.35;
          if (cmtRaw) {
            wrapCanvasTextNL(sx, cmtRaw, maxTextW, cmtLineH, tPad, cmtY, cmtMaxY, cmtLabelW);
          }
        }
      });

    } else if (obj.kind === "table") {
      // Editor uses contentScalePlan(wPx, zRef, 360) → font/pad/border scale = w/360
      const tblFontSize = Math.max(6, (obj.fontSize || 14) * w / 360);
      const tblPad     = Math.max(1, 6 * w / 360);
      const tblBorder  = Math.max(0.5, 2 * w / 360);
      const rows = obj.rows ?? (obj.rowHeights?.length ?? obj.cells?.length ?? 2);
      const cols = obj.cols ?? (obj.colWidths?.length ?? obj.cells?.[0]?.length ?? 2);
      const rowHeights = Array.from({ length: rows }, (_, i) => obj.rowHeights?.[i] ?? 60);
      const colWidths  = Array.from({ length: cols }, (_, j) => obj.colWidths?.[j]  ?? 120);
      const sumRow = rowHeights.reduce((a, b) => a + b, 0) || 1;
      const sumCol = colWidths.reduce((a, b) => a + b, 0) || 1;
      const cells = obj.cells ?? Array.from({ length: rows }, () => Array(cols).fill(""));
      ctx.strokeStyle = "#111111";
      ctx.lineWidth   = tblBorder;
      ctx.fillStyle   = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeRect(0, 0, w, h);
      const xPos = [0];
      for (let c = 0; c < cols; c++) xPos.push(xPos[xPos.length - 1] + (colWidths[c] ?? 120) / sumCol * w);
      const yPos = [0];
      for (let r = 0; r < rows; r++) yPos.push(yPos[yPos.length - 1] + (rowHeights[r] ?? 60) / sumRow * h);
      for (let i = 1; i < cols; i++) {
        ctx.beginPath(); ctx.moveTo(xPos[i], 0); ctx.lineTo(xPos[i], h); ctx.stroke();
      }
      for (let i = 1; i < rows; i++) {
        ctx.beginPath(); ctx.moveTo(0, yPos[i]); ctx.lineTo(w, yPos[i]); ctx.stroke();
      }
      ctx.font = `${tblFontSize}px ${fontFamily}`;
      ctx.fillStyle = "#111";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      const getCellText = (cels, r, c) => {
        if (Array.isArray(cels) && cels[r]) return cels[r][c] ?? "";
        if (cels && typeof cels === "object") return cels[`${r}-${c}`] ?? "";
        return "";
      };
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const cellText = String(getCellText(cells, r, c) || "").slice(0, 40);
          ctx.fillText(cellText, xPos[c] + tblPad, yPos[r] + tblPad);
        }
      }
    } else if (obj.kind === "picture") {
      // Picture: no border — editor renders images without a surrounding stroke
      const img = pictureByIndex.get(obj.id);
      if (img) ctx.drawImage(img, 0, 0, w, h);
    } else if (obj.kind === "rect") {
      // Rectangle Box: use stored fill/stroke colours, not hardcoded white/black
      // Editor uses contentScalePlan(wPx, zRef, 200) → stroke scale = w/200
      const rectBorder = Math.max(0.5, (obj.strokeWidth || 2) * w / 200);
      ctx.strokeStyle = obj.stroke || "#111111";
      ctx.lineWidth   = rectBorder;
      ctx.fillStyle   = obj.fill  || "rgba(0,0,0,0)";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeRect(0, 0, w, h);
      const rectText = obj.text || "";
      if (rectText) {
        const rectFontSize = Math.max(6, (obj.fontSize || 18) * w / 220);
        const rectPad = Math.max(2, 8 * w / 220);
        ctx.font = `${rectFontSize}px ${obj.fontFamily || "Arial"}`;
        ctx.fillStyle = obj.color || "#111111";
        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        wrapCanvasTextNL(ctx, rectText, w - rectPad * 2, rectFontSize + 3, rectPad, (h - rectFontSize) / 2, h - rectPad);
        ctx.textAlign = "left"; // reset
      }
    } else if (obj.kind === "textbox") {
      // Text Box: editor uses contentScalePlan(wPx, zRef, 260) → font/pad/border scale = w/260
      const tbFontSize = Math.max(6, (obj.fontSize || 18) * w / 260);
      const tbPad      = Math.max(2, 10 * w / 260);
      const tbBorder   = Math.max(0.5, (obj.borderWidth || 1) * w / 260);
      ctx.fillStyle   = obj.bg     || "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = obj.border || "#111827";
      ctx.lineWidth   = tbBorder;
      ctx.strokeRect(0, 0, w, h);
      const text = obj.text || "";
      if (text) {
        ctx.font = `${tbFontSize}px ${fontFamily}`;
        ctx.fillStyle = obj.color || "#111111";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        wrapCanvasTextNL(ctx, text, w - tbPad * 2, tbFontSize + 3, tbPad, tbPad, h - tbPad);
      }
    } else if (obj.kind === "text") {
      // Text label: transparent background, no border; editor uses contentScalePlan(wPx, zRef, 200)
      const textFontSize = Math.max(6, (obj.fontSize || 22) * w / 200);
      const textPad      = Math.max(1, 2 * w / 200);
      const text = obj.text || "";
      if (text) {
        ctx.font = `${textFontSize}px ${fontFamily}`;
        ctx.fillStyle = obj.color || "#111111";
        ctx.textAlign = "left";
        ctx.textBaseline = "top";
        wrapCanvasTextNL(ctx, text, w - textPad * 2, textFontSize + 3, textPad, textPad, h - textPad);
      }
    }
    ctx.restore();
  }

  // Line insert objects — drawn directly on canvas since they are polylines, not UI panels
  for (const obj of (insertObjects || []).filter((o) => o.kind === "line")) {
    const path = obj?.path || [];
    const pts = path.map(project).filter(Boolean);
    if (pts.length < 2) continue;
    ctx.save();
    ctx.strokeStyle = obj.stroke || "#111111";
    ctx.lineWidth = (obj.strokeWidth ?? 2) * exportCanvasScale;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.stroke();
    ctx.restore();
  }

  // Legend / Manifest / Title / North / Scale (if enabled) — match editor CSS sizing (scalePxPlan + contentScalePlan)
  const LEGEND_CLABEL = { barrel: "Barrel", barrier: "Barrier", bollard: "Bollard", cone: "Cone", ped_tape: "Ped. Tape", type1: "Type 1", type2: "Type 2" };
  // Legend rendered as PDF vector (Step 10)
  // Manifest rendered as PDF vector (Step 10)
  // Title box rendered as PDF vector (Step 10)
  // North arrow rendered as PDF vector (Step 10)
  // Scale bar rendered as PDF vector (Step 10)

  // ── STEP 9: attribution bar (Google requirement) ─────────────────────────
  ctx.restore(); // end clip
  // ── STEP 10: PDF output (full stitched pixel dimensions embedded for print clarity) ──
  const MARGIN   = 2;    // mm — left/right margin
  const HDR_H    = 9;    // mm — branding header height
  const MAX_SIDE = 297;  // mm — A3 short-side cap (legibility comes from stitched tile resolution)
  const aspect   = imgW / imgH;
  let mapW_mm = MAX_SIDE;
  let mapH_mm = mapW_mm / aspect;
  if (HDR_H + mapH_mm + 1 > MAX_SIDE * 1.5) {
    mapH_mm = MAX_SIDE * 1.5 - HDR_H - 1;
    mapW_mm = mapH_mm * aspect;
  }
  const pageW = mapW_mm + MARGIN * 2;
  const pageH = HDR_H + mapH_mm + 1;

  const pdf = new jsPDF({ orientation: pageW >= pageH ? "l" : "p", unit: "mm", format: [pageW, pageH] });

  // White background
  pdf.setFillColor(255, 255, 255);
  pdf.rect(0, 0, pageW, pageH, "F");

  // Branding header
  pdf.setFont("helvetica", "bold");   pdf.setFontSize(11); pdf.setTextColor(30, 30, 30);
  pdf.text("TMPBUILDER.CA", pageW / 2, 3.8, { align: "center" });
  pdf.setFont("helvetica", "normal"); pdf.setFontSize(6.5); pdf.setTextColor(90, 90, 90);
  pdf.text("Traffic Management Plan", pageW / 2, 7, { align: "center" });
  pdf.setDrawColor(180, 180, 180); pdf.setLineWidth(0.3);
  pdf.line(2, HDR_H - 0.3, pageW - 2, HDR_H - 0.3);
  pdf.setTextColor(0, 0, 0); pdf.setDrawColor(0, 0, 0);

  // Map image (aerial + all overlays composited on canvas)
  const mapRect = { x: MARGIN, y: HDR_H, w: mapW_mm, h: mapH_mm };
  pdf.addImage(canvas.toDataURL("image/png"), "PNG", mapRect.x, mapRect.y, mapRect.w, mapRect.h, undefined, "NONE");

  // ── Work areas: PDF vector polygons ──
  {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    for (const wa of workAreas || []) {
      const pts = (wa?.path || [])
        .map((ll) => toPdf(project(toPlainLL(ll))))
        .filter(Boolean);
      if (pts.length < 3) continue;

      const moves = [];
      for (let i = 1; i < pts.length; i++) {
        moves.push([pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y]);
      }

      // Semi-transparent green fill
      try {
        pdf.saveGraphicsState();
        pdf.setGState(new pdf.GState({ opacity: 0.28, "stroke-opacity": 0 }));
        pdf.setFillColor(0, 200, 83);
        pdf.lines(moves, pts[0].x, pts[0].y, [1, 1], "F", true);
        pdf.restoreGraphicsState();
      } catch (_) {
        // GState unavailable — blended approximation on white
        pdf.setFillColor(184, 240, 207);
        pdf.lines(moves, pts[0].x, pts[0].y, [1, 1], "F", true);
      }

      // Solid stroke on top (full opacity)
      pdf.setDrawColor(0, 180, 70);
      pdf.setLineWidth(0.5);
      pdf.lines(moves, pts[0].x, pts[0].y, [1, 1], "S", true);
    }
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── Sign / arrow-board stand connector lines: dashed vector ──
  {
    const toPdf = (px) => {
      if (!px) return null;
      return {
        x: mapRect.x + (px.x / imgW) * mapRect.w,
        y: mapRect.y + (px.y / imgH) * mapRect.h,
      };
    };

    pdf.setDrawColor(102, 102, 102);
    pdf.setLineWidth(0.18);
    pdf.setLineDashPattern([1.5, 1.5], 0);

    for (const s of placedSigns || []) {
      for (const st of s?.stands || []) {
        const aMm = toPdf(project(toPlainLL(s.pos)));
        const bMm = toPdf(project(toPlainLL(st?.pos)));
        if (!aMm || !bMm) continue;
        pdf.line(aMm.x, aMm.y, bMm.x, bMm.y);
      }
    }

    for (const a of placedArrows || []) {
      const aCenter = toPdf(project(toPlainLL(a?.pos)));
      if (!aCenter) continue;
      const exportPts = a.points ?? (a.point ? [a.point] : []);
      for (const pt of exportPts) {
        const ptLL = (pt.dLat !== undefined)
          ? { lat: a.pos.lat + pt.dLat, lng: a.pos.lng + pt.dLng }
          : (pt.pos ?? null);
        if (!ptLL) continue;
        const bMm = toPdf(project(ptLL));
        if (!bMm) continue;
        pdf.line(aCenter.x, aCenter.y, bMm.x, bMm.y);
      }
    }

    pdf.setLineDashPattern([], 0);
    pdf.setDrawColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── Cone features: vector paths drawn over raster map for PDF sharpness ──
  {
    const toPdf = (px) => {
      if (!px) return null;
      return {
        x: mapRect.x + (px.x / imgW) * mapRect.w,
        y: mapRect.y + (px.y / imgH) * mapRect.h,
      };
    };
    const inMapRect = (mm) =>
      mm &&
      mm.x >= mapRect.x && mm.x <= mapRect.x + mapRect.w &&
      mm.y >= mapRect.y && mm.y <= mapRect.y + mapRect.h;

    for (const f of conesFeatures || []) {
      const path = f?.path || [];
      if (path.length < 2) continue;
      const verts = path.map(project).filter(Boolean);
      if (verts.length < 2) continue;

      if (f.typeId === "barrier") {
        pdf.setDrawColor(156, 163, 175);
        pdf.setLineWidth(0.35);
        pdf.setLineDashPattern([1.2, 0.8], 0);
        for (let i = 0; i < verts.length - 1; i++) {
          const a = toPdf(verts[i]), b = toPdf(verts[i + 1]);
          if (a && b) pdf.line(a.x, a.y, b.x, b.y);
        }
        pdf.setLineDashPattern([], 0);
      } else if (f.typeId === "ped_tape") {
        // White base + red dashes — matches editor's dual-layer PedTapePolyline
        pdf.setLineDashPattern([], 0);
        pdf.setDrawColor(255, 254, 254);
        pdf.setLineWidth(0.55);
        for (let i = 0; i < verts.length - 1; i++) {
          const a = toPdf(verts[i]), b = toPdf(verts[i + 1]);
          if (a && b) pdf.line(a.x, a.y, b.x, b.y);
        }
        pdf.setDrawColor(220, 38, 38);
        pdf.setLineWidth(0.4);
        pdf.setLineDashPattern([1.5, 1.5], 0);
        for (let i = 0; i < verts.length - 1; i++) {
          const a = toPdf(verts[i]), b = toPdf(verts[i + 1]);
          if (a && b) pdf.line(a.x, a.y, b.x, b.y);
        }
        pdf.setLineDashPattern([], 0);
      } else {
        // markerSize (screen px at zoom 18) → physical PDF mm.
        // Using Math.pow(2, zoom-18) without clamping cancels imgW shrinkage at lower
        // export zooms, so barrel/bollard/cone always render at a consistent real-world size.
        const cfg = CONE_VISUAL[f.typeId] || CONE_VISUAL.default;
        const zoomScale = Math.pow(2, zoom - 18);
        const markerSizeMm = Math.max(0.4, cfg.markerSize * zoomScale * (mapW_mm / imgW));

        const markers = sampleConesMarkersForPath(
          path.map((p) => toPlainLL(p)).filter(Boolean),
          f.typeId
        );

        for (const pos of markers) {
          const mm = toPdf(project(pos));
          if (!inMapRect(mm)) continue;

          if (f.typeId === "barrel") {
            // Orange circle — matches Dot fillColor="#F97316" in editor
            pdf.setFillColor(249, 115, 22);
            pdf.circle(mm.x, mm.y, markerSizeMm / 2, "F");
          } else if (f.typeId === "bollard") {
            // Yellow circle — matches Dot fillColor="#FCD34D" in editor
            pdf.setFillColor(252, 211, 77);
            pdf.circle(mm.x, mm.y, markerSizeMm / 2, "F");
          } else if (f.typeId === "type1" || f.typeId === "type2") {
            // Barricade drawn from the same SVG coords as BarricadeType1/2 (32×32 viewbox)
            const s = markerSizeMm / 32;
            const X = (vx) => mm.x + (vx - 16) * s;
            const Y = (vy) => mm.y + (vy - 16) * s;
            const sw = (w) => Math.max(0.05, w * s);

            if (f.typeId === "type1") {
              // Rect body: (7,12) w=18 h=10 rx=2
              pdf.setFillColor(255, 254, 255);
              pdf.setDrawColor(18, 17, 17);
              pdf.setLineWidth(sw(1.1));
              pdf.rect(X(7), Y(12), 18 * s, 10 * s, "FD");
              // Legs
              pdf.setDrawColor(18, 17, 17);
              pdf.setLineWidth(sw(1.8));
              pdf.line(X(11), Y(22), X(9),  Y(28));
              pdf.line(X(21), Y(22), X(23), Y(28));
              // Orange diagonal stripes
              pdf.setDrawColor(245, 158, 11);
              pdf.setLineWidth(sw(2.6));
              pdf.line(X(10), Y(14), X(14), Y(12));
              pdf.line(X(16), Y(16), X(22), Y(13));
              pdf.line(X(10), Y(20), X(22), Y(14));
            } else {
              // type2 — wider rect with top rail
              pdf.setFillColor(255, 254, 255);
              pdf.setDrawColor(18, 17, 17);
              pdf.setLineWidth(sw(1.2));
              pdf.rect(X(6), Y(12), 20 * s, 10 * s, "FD");
              // Top rail: (8,10) w=16 h=3
              pdf.setFillColor(229, 231, 235);
              pdf.setDrawColor(18, 17, 17);
              pdf.setLineWidth(sw(1.0));
              pdf.rect(X(8), Y(10), 16 * s, 3 * s, "FD");
              // Legs
              pdf.setDrawColor(18, 17, 17);
              pdf.setLineWidth(sw(1.8));
              pdf.line(X(11), Y(22), X(9),  Y(28));
              pdf.line(X(21), Y(22), X(23), Y(28));
              // Orange diagonal stripes
              pdf.setDrawColor(245, 158, 11);
              pdf.setLineWidth(sw(2.6));
              pdf.line(X(9),  Y(16), X(15), Y(13));
              pdf.line(X(13), Y(20), X(23), Y(14));
              pdf.line(X(8),  Y(18), X(12), Y(16));
            }
          } else {
            // Cone: amber triangle — proportions match TriangleCone SVG (16×16 in 24×24 viewbox)
            const th = markerSizeMm * (16 / 24);
            const tw = th;
            pdf.setFillColor(245, 158, 11);
            pdf.lines([[tw / 2, th], [-tw, 0]], mm.x, mm.y - th / 2, [1, 1], "F", true);
          }
        }
      }
    }
    // Reset PDF draw state
    pdf.setLineDashPattern([], 0);
    pdf.setDrawColor(0, 0, 0);
    pdf.setFillColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── Measurement features: vector primitives for crisp PDF output ──
  {
    const toPdf = (px) => {
      if (!px) return null;
      return {
        x: mapRect.x + (px.x / imgW) * mapRect.w,
        y: mapRect.y + (px.y / imgH) * mapRect.h,
      };
    };

    const lineW_mm   = 0.3;   // dimension line weight (≈1.5 px)
    const tickHalf_mm = 1.5; // perpendicular tick half-length each side

    const drawMeasSegmentPdf = (aLL, bLL, text, drawTickA = true, drawTickB = true) => {
      const aMm = toPdf(project(aLL));
      const bMm = toPdf(project(bLL));
      if (!aMm || !bMm) return;

      const dx = bMm.x - aMm.x, dy = bMm.y - aMm.y;
      const len = Math.hypot(dx, dy);
      if (len < 0.8) return;

      // Perpendicular unit vector
      const ux = dx / len, uy = dy / len;
      const px = -uy, py = ux;
      const H = tickHalf_mm;

      // Full-length dimension line (no trim — ticks are perpendicular, not inline)
      pdf.setDrawColor(0, 0, 0);
      pdf.setLineWidth(lineW_mm);
      pdf.setLineDashPattern([], 0);
      pdf.line(aMm.x, aMm.y, bMm.x, bMm.y);

      // Engineering tick at A
      if (drawTickA) pdf.line(aMm.x + px * H, aMm.y + py * H, aMm.x - px * H, aMm.y - py * H);
      // Engineering tick at B
      if (drawTickB) pdf.line(bMm.x + px * H, bMm.y + py * H, bMm.x - px * H, bMm.y - py * H);

      // Label: horizontal white box at midpoint
      if (!text) return;
      const midMm = { x: (aMm.x + bMm.x) / 2, y: (aMm.y + bMm.y) / 2 };
      const fontSize = 7;
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(fontSize);
      const sf = pdf.internal.scaleFactor;
      const textW = pdf.getStringUnitWidth(text) * fontSize / sf;
      const padX = 0.7, padY = 0.4;
      const boxW = textW + padX * 2;
      const boxH = fontSize / sf + padY * 2;
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(119, 119, 119);
      pdf.setLineWidth(0.12);
      pdf.rect(midMm.x - boxW / 2, midMm.y - boxH / 2, boxW, boxH, "FD");
      pdf.setTextColor(17, 17, 17);
      pdf.text(text, midMm.x, midMm.y, { align: "center", baseline: "middle" });
      pdf.setTextColor(0, 0, 0);
    };

    for (const m of measurements || []) {
      const path = m?.path || [];
      if (path.length < 2) continue;

      if (m.mode === "distance") {
        const aLL = toPlainLL(path[0]);
        const bLL = toPlainLL(path[path.length - 1]);
        if (!aLL || !bLL) continue;
        const d = distMetersLL(aLL, bLL);
        if (d < 0.1) continue;
        drawMeasSegmentPdf(aLL, bLL, m.labelOverride ?? formatMeters(d), true, true);
      } else if (m.mode === "combined") {
        const lastSeg = path.length - 2;
        for (let i = 0; i < path.length - 1; i++) {
          const aLL = toPlainLL(path[i]);
          const bLL = toPlainLL(path[i + 1]);
          if (!aLL || !bLL) continue;
          const d = distMetersLL(aLL, bLL);
          if (d < 0.1) continue;
          // Each segment draws its A-end tick; only the last segment draws the B-end tick.
          // This ensures one tick per shared connecting point — no duplicates.
          drawMeasSegmentPdf(aLL, bLL, (m.segOverrides?.[i]) ?? formatMeters(d), true, i === lastSeg);
        }
      }
    }

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setDrawColor(0, 0, 0);
    pdf.setFillColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── Roads: filled polygon + edge lines + center markings ──
  {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    const polyMoves = (pts) => {
      const moves = [];
      for (let i = 1; i < pts.length; i++)
        moves.push([pts[i].x - pts[i-1].x, pts[i].y - pts[i-1].y]);
      return moves;
    };

    for (const road of roads || []) {
      if (!road.edge || road.edge.length < 2) continue;
      const poly = road.poly ?? computeRoadPolygon(road.edge, road.widthMeters);
      const polyN = Math.floor(poly.length / 2);
      const edge1 = poly.slice(0, polyN);
      const edge2 = poly.slice(polyN).reverse();
      const center = edge1.map((v, i) => ({
        lat: (v.lat + edge2[i].lat) / 2,
        lng: (v.lng + edge2[i].lng) / 2,
      }));

      const pdfPoly = poly.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
      const pdfEdge1 = edge1.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
      const pdfEdge2 = edge2.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
      const pdfCenter = center.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
      if (pdfPoly.length < 3) continue;

      // Filled road body
      pdf.setFillColor(74, 74, 74);
      pdf.setDrawColor(74, 74, 74);
      pdf.setLineWidth(0.1);
      pdf.lines(polyMoves(pdfPoly), pdfPoly[0].x, pdfPoly[0].y, [1,1], "FD", true);

      // White edge lines
      pdf.setDrawColor(255, 255, 255);
      pdf.setLineWidth(0.4);
      if (pdfEdge1.length >= 2) pdf.lines(polyMoves(pdfEdge1), pdfEdge1[0].x, pdfEdge1[0].y, [1,1], "S", false);
      if (pdfEdge2.length >= 2) pdf.lines(polyMoves(pdfEdge2), pdfEdge2[0].x, pdfEdge2[0].y, [1,1], "S", false);

      // Center line / lane markings by type
      const drawLine = (pts, color, lw, dash) => {
        if (pts.length < 2) return;
        pdf.setDrawColor(...color);
        pdf.setLineWidth(lw);
        pdf.setLineDashPattern(dash, 0);
        pdf.lines(polyMoves(pts), pts[0].x, pts[0].y, [1,1], "S", false);
        pdf.setLineDashPattern([], 0);
      };

      if (road.type === "two_way_dashed") {
        drawLine(pdfCenter, [255,255,255], 0.35, [1.2, 1.2]);
      } else if (road.type === "two_way_solid_yellow") {
        drawLine(pdfCenter, [245, 197, 24], 0.5, []);
      } else if (road.type === "two_way_double_yellow") {
        drawLine(pdfCenter, [245, 197, 24], 0.4, []);
        // approximate offset — draw two lines side by side
        const offset = 0.3;
        const pdfInner = pdfCenter.map(pt => ({ x: pt.x + offset * 0.5, y: pt.y }));
        const pdfOuter = pdfCenter.map(pt => ({ x: pt.x - offset * 0.5, y: pt.y }));
        drawLine(pdfInner, [245, 197, 24], 0.4, []);
        drawLine(pdfOuter, [245, 197, 24], 0.4, []);
      } else if (road.type === "two_way_dashed_yellow") {
        drawLine(pdfCenter, [245, 197, 24], 0.45, [1.2, 1.2]);
      } else if (road.type === "multi_lane") {
        drawLine(pdfCenter, [245, 197, 24], 0.5, []);
        const q1 = edge1.map((v,i) => ({ lat: v.lat*0.75+edge2[i].lat*0.25, lng: v.lng*0.75+edge2[i].lng*0.25 }));
        const q3 = edge1.map((v,i) => ({ lat: v.lat*0.25+edge2[i].lat*0.75, lng: v.lng*0.25+edge2[i].lng*0.75 }));
        const pdfQ1 = q1.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
        const pdfQ3 = q3.map(ll => toPdf(project(toPlainLL(ll)))).filter(Boolean);
        drawLine(pdfQ1, [255,255,255], 0.3, [1,1]);
        drawLine(pdfQ3, [255,255,255], 0.3, [1,1]);
      }
    }

    pdf.setDrawColor(0,0,0); pdf.setFillColor(0,0,0); pdf.setLineWidth(0.5);
  }

  // ── Placed road markings (pavement arrows) ──
  {
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 40, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);

    for (const marking of placedRoadMarkings || []) {
      const centerPx = project(toPlainLL(marking.pos));
      if (!centerPx) continue;
      const cx = mapRect.x + (centerPx.x / imgW) * mapRect.w;
      const cy = mapRect.y + (centerPx.y / imgH) * mapRect.h;

      const wMm = planPxMm(marking.wPx ?? 44, marking.zRef);
      const hMm = planPxMm(marking.hPx ?? 100, marking.zRef);
      const rot = (marking.rotDeg ?? 0) * Math.PI / 180;
      const cos = Math.cos(rot), sin = Math.sin(rot);

      // Rotate helper: local (lx, ly) relative to center
      const R = (lx, ly) => ({ x: cx + lx*cos - ly*sin, y: cy + lx*sin + ly*cos });

      // Dark background rectangle
      pdf.saveGraphicsState();
      const hw = wMm/2, hh = hMm/2;
      const corners = [R(-hw,-hh), R(hw,-hh), R(hw,hh), R(-hw,hh)];
      pdf.setFillColor(32, 32, 32);
      pdf.setDrawColor(32, 32, 32);
      const mv = corners.slice(1).map((p,i) => [p.x-corners[i].x, p.y-corners[i].y]);
      pdf.lines(mv, corners[0].x, corners[0].y, [1,1], "F", true);
      pdf.restoreGraphicsState();

      // White arrow — scale from SVG viewBox to wMm×hMm
      const type = marking.type;
      pdf.setFillColor(255,255,255);
      pdf.setDrawColor(255,255,255);

      if (type === "marking_straight") {
        // viewBox 0 0 48 110: stem x1=24,y1=106 x2=24,y2=34; head polygon 24,4 6,38 42,38
        const vbW=48, vbH=110;
        const sx = wMm/vbW, sy = hMm/vbH;
        const toR = (vx,vy) => R((vx-vbW/2)*sx, (vy-vbH/2)*sy);
        // Stem as thick line
        const stemTop = toR(24,34), stemBot = toR(24,106);
        const stemW = Math.max(0.2, 12*sx);
        const stemLen = Math.hypot(stemBot.x-stemTop.x, stemBot.y-stemTop.y);
        if (stemLen > 0.1) {
          const ux=(stemBot.x-stemTop.x)/stemLen, uy=(stemBot.y-stemTop.y)/stemLen;
          const px2=-uy*stemW/2, py2=ux*stemW/2;
          const sv=[toR(24-6,34),toR(24+6,34),toR(24+6,106),toR(24-6,106)];
          pdf.lines([[sv[1].x-sv[0].x,sv[1].y-sv[0].y],[sv[2].x-sv[1].x,sv[2].y-sv[1].y],[sv[3].x-sv[2].x,sv[3].y-sv[2].y]],sv[0].x,sv[0].y,[1,1],"F",true);
        }
        // Arrowhead triangle
        const p1=toR(24,4), p2=toR(6,38), p3=toR(42,38);
        pdf.lines([[p2.x-p1.x,p2.y-p1.y],[p3.x-p2.x,p3.y-p2.y]],p1.x,p1.y,[1,1],"F",true);
      } else if (type === "marking_left") {
        // viewBox 0 0 60 110: path M30,106 L30,62 Q30,28 8,28; head polygon 0,28 20,11 20,45
        const vbW=60, vbH=110;
        const toR = (vx,vy) => R((vx-vbW/2)*wMm/vbW, (vy-vbH/2)*hMm/vbH);
        // Draw stem as rectangle strip
        const stemPts=[toR(24,106),toR(36,106),toR(36,62),toR(24,62)];
        pdf.lines([[stemPts[1].x-stemPts[0].x,stemPts[1].y-stemPts[0].y],[stemPts[2].x-stemPts[1].x,stemPts[2].y-stemPts[1].y],[stemPts[3].x-stemPts[2].x,stemPts[3].y-stemPts[2].y]],stemPts[0].x,stemPts[0].y,[1,1],"F",true);
        // Curved horizontal arm as rectangle (approximation)
        const armPts=[toR(8,22),toR(36,22),toR(36,34),toR(8,34)];
        pdf.lines([[armPts[1].x-armPts[0].x,armPts[1].y-armPts[0].y],[armPts[2].x-armPts[1].x,armPts[2].y-armPts[1].y],[armPts[3].x-armPts[2].x,armPts[3].y-armPts[2].y]],armPts[0].x,armPts[0].y,[1,1],"F",true);
        // Arrowhead
        const p1=toR(0,28), p2=toR(20,11), p3=toR(20,45);
        pdf.lines([[p2.x-p1.x,p2.y-p1.y],[p3.x-p2.x,p3.y-p2.y]],p1.x,p1.y,[1,1],"F",true);
      } else if (type === "marking_right") {
        // viewBox 0 0 60 110: path M30,106 L30,62 Q30,28 52,28; head polygon 60,28 40,11 40,45
        const vbW=60, vbH=110;
        const toR = (vx,vy) => R((vx-vbW/2)*wMm/vbW, (vy-vbH/2)*hMm/vbH);
        const stemPts=[toR(24,106),toR(36,106),toR(36,62),toR(24,62)];
        pdf.lines([[stemPts[1].x-stemPts[0].x,stemPts[1].y-stemPts[0].y],[stemPts[2].x-stemPts[1].x,stemPts[2].y-stemPts[1].y],[stemPts[3].x-stemPts[2].x,stemPts[3].y-stemPts[2].y]],stemPts[0].x,stemPts[0].y,[1,1],"F",true);
        const armPts=[toR(24,22),toR(52,22),toR(52,34),toR(24,34)];
        pdf.lines([[armPts[1].x-armPts[0].x,armPts[1].y-armPts[0].y],[armPts[2].x-armPts[1].x,armPts[2].y-armPts[1].y],[armPts[3].x-armPts[2].x,armPts[3].y-armPts[2].y]],armPts[0].x,armPts[0].y,[1,1],"F",true);
        const p1=toR(60,28), p2=toR(40,11), p3=toR(40,45);
        pdf.lines([[p2.x-p1.x,p2.y-p1.y],[p3.x-p2.x,p3.y-p2.y]],p1.x,p1.y,[1,1],"F",true);
      }
    }

    pdf.setDrawColor(0,0,0); pdf.setFillColor(0,0,0); pdf.setLineWidth(0.5);
  }

  // ── Signs + Arrow boards: high-res PDF overlays (above roads/work areas, below legend/UI) ──
  {
    const SIGN_RES = 512;
    const addHighResImage = (img, pos, wPx, hPx, zRef, rotDeg) => {
      if (!img || !pos) return;
      const resH = Math.max(1, Math.round(SIGN_RES * hPx / wPx));
      const diag = Math.ceil(Math.sqrt(SIGN_RES * SIGN_RES + resH * resH));
      const oc = document.createElement("canvas");
      oc.width = diag; oc.height = diag;
      const oc2 = oc.getContext("2d");
      oc2.clearRect(0, 0, diag, diag);
      oc2.save();
      oc2.translate(diag / 2, diag / 2);
      oc2.rotate((rotDeg * Math.PI) / 180);
      oc2.drawImage(img, -SIGN_RES / 2, -resH / 2, SIGN_RES, resH);
      oc2.restore();
      const signW_mm = (cssSignPx(wPx, zRef) / imgW) * mapW_mm;
      const signH_mm = (cssSignPx(hPx, zRef) / imgH) * mapH_mm;
      const cx = mapRect.x + (pos.x / imgW) * mapRect.w;
      const cy = mapRect.y + (pos.y / imgH) * mapRect.h;
      const pdfBboxW = (diag / SIGN_RES) * signW_mm;
      const pdfBboxH = (diag / resH) * signH_mm;
      const pdfBbox = Math.max(pdfBboxW, pdfBboxH);
      pdf.addImage(oc.toDataURL("image/png"), "PNG", cx - pdfBbox / 2, cy - pdfBbox / 2, pdfBbox, pdfBbox, undefined, "NONE");
    };
    for (let i = 0; i < (placedSigns || []).length; i++) {
      const s = placedSigns[i];
      addHighResImage(
        signImages[i], project(s?.pos),
        s?.wPx || 64, s?.hPx || 64,
        s?.zRef ?? ELEMENT_BASE_ZOOM,
        s?.rotDeg ?? s?.rotationDeg ?? 0
      );
    }
    for (let i = 0; i < (placedArrows || []).length; i++) {
      const a = placedArrows[i];
      addHighResImage(
        arrowImages[i], project(a?.pos),
        a?.wPx || DEFAULT_ARROW_WIDTH_PX, a?.hPx || DEFAULT_ARROW_HEIGHT_PX,
        a?.zRef ?? ELEMENT_BASE_ZOOM,
        a?.rotDeg ?? 0
      );
    }
  }

  // ── Sign images for legend: reuse editor's pre-loaded data URLs (avoids CORS taint) ──
  // _editorSignDataUrls is loaded in a useEffect via crossOrigin canvas, so it's always ready.
  // Fall back to fresh load for any code missing from the editor cache.
  const _legendSignDataUrls = { ..._editorSignDataUrls };
  if (exportIncludeLegend && (legendBoxes || []).length > 0) {
    const missing = [];
    for (const sg of placedSigns || []) {
      const code = sg.typeId ?? sg.code ?? sg.id;
      if (legendExclusionsForExport.has(code) || _legendSignDataUrls[code]) continue;
      const src = sg.src || getSignById(code)?.src || null;
      if (src) missing.push({ code, src });
    }
    if (missing.length > 0) {
      await Promise.allSettled(
        missing.map(({ code, src }) =>
          new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
              try {
                const sz = Math.max(img.naturalWidth || 64, img.naturalHeight || 64, 32);
                const cv = document.createElement("canvas");
                cv.width = sz; cv.height = sz;
                cv.getContext("2d").drawImage(img, 0, 0, sz, sz);
                _legendSignDataUrls[code] = cv.toDataURL("image/png");
              } catch { }
              resolve();
            };
            img.onerror = resolve;
            img.crossOrigin = "anonymous";
            img.src = src;
          })
        )
      );
    }
  }

  // ── Legend box: pixel image (canvas render matching editor layout) ──
  if (exportIncludeLegend) {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 60, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);

    const _legItems = collectLegendItems(
      placedSigns,
      conesFeatures,
      workAreas,
      legendExclusionsForExport
    );
    const { naturalW0: _legendNaturalW0 } = measureLegendNaturalBase(_legItems);

    for (const lb of legendBoxes || []) {
      const center = toPdf(project(toPlainLL(lb.pos)));
      if (!center) continue;
      const zRef    = lb.zRef ?? ELEMENT_BASE_ZOOM;
      const _wPxPdf = lb.wPx ?? _legendNaturalW0;

      const _lc  = await buildLegendCanvas(_legItems, _wPxPdf, _legendNaturalW0, _legendSignDataUrls);
      const boxW = planPxMm(_wPxPdf, zRef);
      const boxH = boxW * (_lc.height / _lc.width);   // preserve canvas aspect ratio exactly
      const left = center.x - boxW / 2;
      const top  = center.y - boxH / 2;

      pdf.addImage(_lc.toDataURL("image/png"), "PNG", left, top, boxW, boxH, undefined, "NONE");
    }
  }

  // ── Manifest box: embed same canvas image used by the editor (pixel-perfect match) ──
  if (exportIncludeNotes) {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 60, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);

    const _mfNaturalW = measureManifestNaturalWidth(manifestRows);

    for (const mb of manifestBoxes || []) {
      const center = toPdf(project(toPlainLL(mb.pos)));
      if (!center) continue;
      const zRef   = mb.zRef ?? ELEMENT_BASE_ZOOM;
      const wPx    = mb.wPx ?? _mfNaturalW;
      const canvasH = manifestCanvasPixelHeight(manifestRows, wPx, _mfNaturalW);

      // Render the exact same canvas the editor displays
      const cv = buildManifestCanvas(manifestRows, wPx, _mfNaturalW);
      const dataUrl = cv.toDataURL("image/png");

      // Convert CSS plan-px dimensions to PDF mm (same scale as legend/title box)
      const boxW_mm = planPxMm(wPx,     zRef);
      const boxH_mm = planPxMm(canvasH, zRef);
      const left    = center.x - boxW_mm / 2;
      const top     = center.y - boxH_mm / 2;

      pdf.addImage(dataUrl, "PNG", left, top, boxW_mm, boxH_mm, undefined, "NONE");
    }

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    pdf.setDrawColor(0, 0, 0);
    pdf.setFillColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── Title box: PDF vector (insertObjects kind="title_box") ──
  // Matches TitleBoxContent: flex-column, padding=10*s, gap=6*s, logo 90×70*s, comments lineHeight 1.35.
  // boxH expands to fit all comment lines so nothing is ever cut off.
  if (exportIncludeTitle) {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 60, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);
    const mmToPt = (mm) => mm * 72 / 25.4;

    for (const obj of (insertObjects || []).filter((o) => o.kind === "title_box")) {
      const center = toPdf(project(toPlainLL(obj.pos)));
      if (!center) continue;
      const zRef    = obj.zRef ?? ELEMENT_BASE_ZOOM;
      const boxW    = planPxMm(obj.wPx ?? 360, zRef);
      const rawUnit = boxW / (obj.wPx ?? 360);
      const unit    = Math.max(rawUnit, 0.14);
      const cMm     = (px) => px * unit;
      const d       = obj.data || {};

      const pad       = Math.max(1.5, cMm(10));
      const gap6      = Math.max(0.5, cMm(6));
      const logoAreaW = Math.max(12, cMm(90));
      const logoAreaH = Math.max(9,  cMm(70));
      const projFs    = Math.max(2.12, cMm(14));
      const fieldFs   = Math.max(1.94, cMm(12));
      const cmtFs     = Math.max(1.94, cMm(12));
      const cmtLH     = cmtFs * 1.35;

      // Available width for the right text column
      const textX    = pad + logoAreaW + Math.max(1.5, cMm(12));
      const textColW = boxW - textX - pad;

      // Helper: measure text width in mm at a given font size using jsPDF SUW
      const tw = (text, fs, bold = false) => {
        pdf.setFont("helvetica", bold ? "bold" : "normal");
        pdf.setFontSize(mmToPt(fs));
        return pdf.getStringUnitWidth(text) * fs;
      };
      // Helper: truncate text to maxW mm with ellipsis
      const trunc = (text, maxW, fs, bold = false) => {
        if (!text) return "";
        if (tw(text, fs, bold) <= maxW) return text;
        let out = text;
        while (out.length > 0 && tw(out + "…", fs, bold) > maxW) out = out.slice(0, -1);
        return out + (out.length < text.length ? "…" : "");
      };

      // ── Project row ──
      const projLabel  = "Project: ";
      const projLabelW = tw(projLabel, projFs, true);
      const projValue  = trunc(String(d.project || ""), textColW - projLabelW, projFs, false);
      const projRowH   = projFs;

      // ── Date + Author row: fit on one line; if Author overflows, drop to second line ──
      const dateLabel  = "Date: ";
      const dateLabelW = tw(dateLabel, fieldFs, true);
      const dateVal    = String(d.date || "");
      const dateValW   = tw(dateVal, fieldFs, false);
      const authLabel  = "  Author: ";
      const authLabelW = tw(authLabel, fieldFs, true);
      const authorVal  = String(d.author || "");
      const authorValW = tw(authorVal, fieldFs, false);
      const daRowH     = fieldFs * 1.3;

      // Does everything fit on one line?
      const daFits = dateLabelW + dateValW + authLabelW + authorValW <= textColW;
      const authorTruncated = daFits
        ? authorVal
        : trunc(authorVal, textColW - tw("Author: ", fieldFs, true), fieldFs, false);

      // ── Job Location row ──
      const jobLabel  = "Job Location: ";
      const jobLabelW = tw(jobLabel, fieldFs, true);
      const jobValue  = trunc(String(d.jobLocation || ""), textColW - jobLabelW, fieldFs, false);

      // ── Comment lines — word-wrap with jsPDF splitTextToSize ──
      const cmtLabel  = "Comments: ";
      const cmtLabelW = tw(cmtLabel, cmtFs, true);
      const cmtMaxW   = boxW - 2 * pad;
      const cmtRaw    = normalizeCommentLineBreaks(d.comments || "");
      // Split by user newlines first, then word-wrap each segment
      const cmtWrapped = cmtRaw.split("\n").flatMap((seg, i) => {
        const maxW = i === 0 ? cmtMaxW - cmtLabelW : cmtMaxW;
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(mmToPt(cmtFs));
        return seg === "" ? [""] : pdf.splitTextToSize(seg, maxW);
      });
      const cmtLineCount = Math.max(1, cmtWrapped.length);

      // ── Compute topRowH and boxH ──
      const textColH = projRowH + Math.max(0.5, cMm(4))
        + daRowH + (daFits ? 0 : fieldFs * 1.3)   // extra line if author wrapped
        + fieldFs * 1.3;                            // job location
      const topRowH = Math.max(logoAreaH, textColH);
      const neededH = 2 * pad + topRowH + 2 * gap6 + cmtFs + Math.max(0, cmtLineCount - 1) * cmtLH;
      const boxH    = neededH;

      const left = center.x - boxW / 2;
      const top  = center.y - boxH / 2;

      // ── Box ──
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(17, 17, 17);
      pdf.setLineWidth(Math.max(0.1, cMm(2)));
      pdf.rect(left, top, boxW, boxH, "FD");

      // ── Logo area ──
      const logoLeft = left + pad;
      const logoTop  = top + pad;
      pdf.setFillColor(255, 255, 255);
      pdf.setDrawColor(221, 221, 221);
      pdf.setLineWidth(Math.max(0.05, cMm(1)));
      pdf.rect(logoLeft, logoTop, logoAreaW, logoAreaH, "FD");
      const logoImg = titleBoxLogoById.get(obj.id);
      if (logoImg && d.logoDataUrl) {
        try {
          const logoScale = Number(d.logoScale) || 1;
          const ar = (logoImg.naturalWidth || 1) / (logoImg.naturalHeight || 1);
          let lw = Math.min(logoAreaW, logoAreaH * ar) * logoScale;
          let lh = lw / ar;
          const logoFmt = d.logoDataUrl.match(/^data:image\/(\w+)/)?.[1]?.toUpperCase() || "PNG";
          pdf.addImage(d.logoDataUrl, logoFmt,
            logoLeft + (logoAreaW - lw) / 2, logoTop + (logoAreaH - lh) / 2, lw, lh,
            undefined, "NONE");
        } catch (_) { /* logo decode failed */ }
      } else {
        pdf.setFont("helvetica", "normal");
        pdf.setFontSize(mmToPt(Math.max(1.8, cMm(11))));
        pdf.setTextColor(102, 102, 102);
        pdf.text("Logo", logoLeft + logoAreaW / 2, logoTop + logoAreaH / 2, { align: "center", baseline: "middle" });
      }

      // ── Right text column ──
      const tx = left + textX;
      let ty   = top + pad;
      pdf.setTextColor(17, 17, 17);

      // Project
      pdf.setFontSize(mmToPt(projFs));
      pdf.setFont("helvetica", "bold");   pdf.text(projLabel,  tx,               ty + projFs, { baseline: "bottom" });
      pdf.setFont("helvetica", "normal"); pdf.text(projValue,  tx + projLabelW,  ty + projFs, { baseline: "bottom" });
      ty += projFs + Math.max(0.5, cMm(4));

      // Date + Author
      pdf.setFontSize(mmToPt(fieldFs));
      pdf.setFont("helvetica", "bold");   pdf.text(dateLabel,     tx,                                             ty + fieldFs, { baseline: "bottom" });
      pdf.setFont("helvetica", "normal"); pdf.text(dateVal,       tx + dateLabelW,                                ty + fieldFs, { baseline: "bottom" });
      if (daFits) {
        // Author on same line
        const authX = tx + dateLabelW + dateValW;
        pdf.setFont("helvetica", "bold");   pdf.text(authLabel,      authX,             ty + fieldFs, { baseline: "bottom" });
        pdf.setFont("helvetica", "normal"); pdf.text(authorTruncated, authX + authLabelW, ty + fieldFs, { baseline: "bottom" });
        ty += daRowH;
      } else {
        // Author on next line
        ty += daRowH;
        pdf.setFont("helvetica", "bold");   pdf.text("Author: ",      tx,                          ty + fieldFs, { baseline: "bottom" });
        pdf.setFont("helvetica", "normal"); pdf.text(authorTruncated, tx + tw("Author: ", fieldFs, true), ty + fieldFs, { baseline: "bottom" });
        ty += fieldFs * 1.3;
      }

      // Job Location
      pdf.setFont("helvetica", "bold");   pdf.text(jobLabel,  tx,              ty + fieldFs, { baseline: "bottom" });
      pdf.setFont("helvetica", "normal"); pdf.text(jobValue,  tx + jobLabelW,  ty + fieldFs, { baseline: "bottom" });
      ty += fieldFs * 1.3;

      // ── Divider ──
      const rowBottom = Math.max(top + pad + logoAreaH, ty);
      const divY      = rowBottom + gap6;
      pdf.setDrawColor(204, 204, 204);
      pdf.setLineWidth(Math.max(0.05, cMm(1)));
      pdf.line(left + pad, divY, left + boxW - pad, divY);

      // ── Comments with word-wrap ──
      const cmtY = divY + gap6;
      pdf.setFontSize(mmToPt(cmtFs));
      pdf.setFont("helvetica", "bold");
      pdf.setTextColor(17, 17, 17);
      pdf.text(cmtLabel, left + pad, cmtY + cmtFs, { baseline: "bottom" });
      pdf.setFont("helvetica", "normal");
      let ly = cmtY;
      let firstLine = true;
      for (const line of cmtWrapped) {
        pdf.text(line, firstLine ? left + pad + cmtLabelW : left + pad, ly + cmtFs, { baseline: "bottom" });
        ly += cmtLH;
        firstLine = false;
      }
    }

    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(10);
    pdf.setTextColor(0, 0, 0);
    pdf.setDrawColor(0, 0, 0);
    pdf.setFillColor(0, 0, 0);
    pdf.setLineWidth(0.5);
  }

  // ── North arrow: PDF vector ──
  if (exportIncludeNorthArrow) {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    // plan-element CSS px → PDF mm: same scale used by canvas version
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 70, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);

    for (const na of northArrows || []) {
      const center = toPdf(project(toPlainLL(na.pos)));
      if (!center) continue;
      const s = planPxMm(na.wPx || 70, na.zRef);
      const rotRad = ((na.rotDeg ?? 0) * Math.PI) / 180;
      const cos = Math.cos(rotRad), sin = Math.sin(rotRad);
      const rot = (dx, dy) => ({ x: center.x + dx * cos - dy * sin, y: center.y + dx * sin + dy * cos });
      // NorthArrowSVG path "M50 10 L75 60 L50 48 L25 60 Z" in viewBox "23 8 54 54"
      // fraction offsets from centre: tip(0,-0.463) br(+0.463,+0.463) waist(0,+0.241) bl(-0.463,+0.463)
      const tip   = rot(0,           -s * 0.463);
      const br    = rot(+s * 0.463,  +s * 0.463);
      const waist = rot(0,           +s * 0.241);
      const bl    = rot(-s * 0.463,  +s * 0.463);
      pdf.setFillColor(0, 0, 0);
      pdf.lines(
        [[br.x - tip.x, br.y - tip.y], [waist.x - br.x, waist.y - br.y], [bl.x - waist.x, bl.y - waist.y]],
        tip.x, tip.y, [1, 1], "F", true
      );
      // "N" label centred below the arrow base
      const labelPt = rot(0, s * 0.68);
      pdf.setFont("helvetica", "bold");
      pdf.setFontSize(Math.max(5, Math.round(s * 0.85)));
      pdf.setTextColor(0, 0, 0);
      pdf.text("N", labelPt.x, labelPt.y, { align: "center", baseline: "middle" });
      pdf.setFont("helvetica", "normal"); pdf.setFontSize(10);
    }
    pdf.setFillColor(0, 0, 0);
  }

  // ── Scale bar: embed the same scale-bar.svg image as the editor shows ──
  if (exportIncludeScaleBar && scaleBarPng) {
    const toPdf = (px) => {
      if (!px) return null;
      return { x: mapRect.x + (px.x / imgW) * mapRect.w, y: mapRect.y + (px.y / imgH) * mapRect.h };
    };
    const planPxMm = (wPx, zRef) =>
      cssPlanPxRounded(wPx || 120, zRef ?? ELEMENT_BASE_ZOOM) * (mapW_mm / exportCssW);

    for (const sc of scales || []) {
      const center = toPdf(project(toPlainLL(sc.pos)));
      if (!center) continue;
      const w = Math.max(8, planPxMm(sc.wPx || 120, sc.zRef));
      const h = Math.max(4, planPxMm(sc.hPx || 60,  sc.zRef));
      pdf.addImage(scaleBarPng, "PNG", center.x - w / 2, center.y - h / 2, w, h, undefined, "NONE");
    }
  }

  // ── Attribution bar: PDF vector (Google Maps requirement) ──
  {
    const ATTRIB_TEXT = "Map data © Google";
    const attribH = 4.5;
    const attribY = mapRect.y + mapRect.h - attribH;
    pdf.setFillColor(255, 255, 255);
    pdf.rect(mapRect.x, attribY, mapRect.w, attribH, "F");
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(5);
    pdf.setTextColor(68, 68, 68);
    pdf.text(ATTRIB_TEXT, mapRect.x + mapRect.w - 2, attribY + attribH * 0.55, { align: "right" });
    pdf.setTextColor(0, 0, 0);
  }

  // Border around map
  pdf.setDrawColor(0, 0, 0); pdf.setLineWidth(1.5);
  pdf.rect(mapRect.x, mapRect.y, mapRect.w, mapRect.h);

  // Open in new tab; fall back to download if popup blocked
  const blob = pdf.output("blob");
  const url  = URL.createObjectURL(blob);
  const win  = window.open(url, "_blank", "noopener,noreferrer");
  if (!win || win.closed) pdf.save("TMP-export.pdf");
  setTimeout(() => URL.revokeObjectURL(url), 60000);

  cancelExportToPdf();
  } catch (err) {
    console.error("PDF export failed:", err);
    alert("Export failed: " + (err instanceof Error ? err.message : String(err)));
  } finally {
    setExportCaptureInProgress(false);
  }
}


  function openConesTool() {
  if (measIsDrawing) cancelMeasDrawing();
  setSelectedMeasId(null); // clear any measurement selection when switching to another tool

  setActiveTool("cones");
  setConesPanelOpen(true);
  setMeasPanelOpen(false);
  setSignsPanelOpen(false);
  setArrowPanelOpen(false);
  setRoadsPanelOpen(false);
}
function openMeasTool() {
  if (conesIsDrawing) cancelConesDrawing();
  setSelectedConeId(null);
  setActiveTool("measurements");
  setMeasPanelOpen(true);
  setConesPanelOpen(false);
  setSignsPanelOpen(false);
  setArrowPanelOpen(false);
  setRoadsPanelOpen(false);
}

  function openWorkAreaTool() {
    if (conesIsDrawing) cancelConesDrawing();
if (measIsDrawing) cancelMeasDrawing();

  // turn off other modes/panels
  setActiveTool("work_area");
  setConesPanelOpen(false);
  setMeasPanelOpen(false);
  setSignsPanelOpen(false);
  setArrowPanelOpen(false);
  setRoadsPanelOpen(false);

  // reset work area draft when starting fresh
  setIsDrawingWorkArea(false);
  setWorkDraft([]);
  setWorkHover(null);

  // clear any selection/edit states so it feels "professional"
  setEditingInsertId?.(null);
  setEditingCell?.(null);
  setSelectedInsertId?.(null);
  setSelectedEntity?.(null);
  setUiDrag(null);
}


  function openSignsTool() {
    setActiveTool("signs");
    setSignsPanelOpen(true);
    setConesPanelOpen(false);
    setMeasPanelOpen(false);
    setArrowPanelOpen(false);
    setRoadsPanelOpen(false);
    if (conesIsDrawing) cancelConesDrawing();
    if (measIsDrawing) cancelMeasDrawing();
    setSelectedConeId(null);
  }

  function openArrowTool() {
    setActiveTool("arrows");
    setArrowPanelOpen(true);
    setSignsPanelOpen(false);
    setConesPanelOpen(false);
    setMeasPanelOpen(false);
    setRoadsPanelOpen(false);
    if (conesIsDrawing) cancelConesDrawing();
    if (measIsDrawing) cancelMeasDrawing();
    setSelectedConeId(null);
  }

  function openRoadsTool() {
    if (conesIsDrawing) cancelConesDrawing();
    if (measIsDrawing) cancelMeasDrawing();
    setRoadIsDrawing(false);
    roadVerticesRef.current = [];
    setRoadVerticesState([]);
    setRoadHoverPoint(null);
    setActiveTool("roads");
    setRoadsPanelOpen(true);
    setConesPanelOpen(false);
    setMeasPanelOpen(false);
    setSignsPanelOpen(false);
    setArrowPanelOpen(false);
    setSelectedConeId(null);
    setSelectedRoadId(null);
  }

  function closeRoadsPanel() {
    setRoadsPanelOpen(false);
  }

  function closeConesPanel() {
    setConesPanelOpen(false);
  }
  function closeMeasPanel() {
    setMeasPanelOpen(false);
  }
  function closeSignsPanel() {
    setSignsPanelOpen(false);
  }
  function closeArrowPanel() {
    setArrowPanelOpen(false);
  }

  /* ================= Tab click behavior ================= */
  const clickTab = (tab) => {
    if (tab === "File") {
      setOpenFileMenu((v) => !v);
      return;
    }

    setOpenFileMenu(false);

    // Clicking the already-active tab toggles it off (collapses the ribbon)
    if (tab === activeTab) {
      setActiveTab(null);
      deactivateAllTools();
      return;
    }

    setActiveTab(tab);

    if (tab !== "Plan Elements") {
      deactivateAllTools();
    }
  };

  // Ribbon is visible only when a non-File tab is actively selected
  const showRibbon = activeTab !== null && activeTab !== "File";

  /* ================= Cones sampling (px) ================= */
  function recomputeConesPreviewSamples(latlngPath) {
    if (!latlngPath || latlngPath.length < 2) {
      setConesPreviewSamples([]);
      return;
    }

    const spacingM = getConeSpacingMeters(selectedConeType);
    const samplesLatLng = resamplePolylineMetersLL(latlngPath, spacingM);
    setConesPreviewSamples(samplesLatLng);
  }

  function sampleConesMarkersForPath(path, typeId) {
    if (!path || path.length < 2) return [];
    const spacingM = getConeSpacingMeters(typeId);
    return resamplePolylineMetersLL(path, spacingM);
  }

  /* ================= Cones drawing actions ================= */
  function startConesDrawingAt(point) {
    setConesIsDrawing(true);
    conesVerticesRef.current = [point];
    setConesVerticesState([point]);
    setConesHoverPoint(point);
    setConesPreviewSamples([]);
  }

  function addConesVertex(point) {
    const next = [...conesVerticesRef.current, point];
    conesVerticesRef.current = next;
    setConesVerticesState(next);
    setConesHoverPoint(point);
  }

  function finalizeConesDrawing(finalPoint = null) {
    let path = [...conesVerticesRef.current];
    if (finalPoint) path = [...path, finalPoint];

    if (path.length >= 2) {
      pushHistory();
      const newId = String(Date.now() + Math.random());
      setConesFeatures((prev) => [
        ...prev,
        {
          id: newId,
          typeId: selectedConeType,
          path,
        },
      ]);
    }

    cancelConesDrawing();
  }

  /* ================= Measurements drawing actions ================= */
  function startMeasDrawingAt(point) {
    setMeasIsDrawing(true);
    measVerticesRef.current = [point];
    setMeasVerticesState([point]);
    setMeasHoverPoint(point);
  }

  function addMeasVertex(point) {
    const next = [...measVerticesRef.current, point];
    measVerticesRef.current = next;
    setMeasVerticesState(next);
    setMeasHoverPoint(point);
  }

  function normalizeCombinedPath(points) {
    if (!points || points.length === 0) return [];
    const cleaned = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const prev = cleaned[cleaned.length - 1];
      const cur = points[i];
      if (!nearlySameLatLng(prev, cur, MIN_SEGMENT_METERS)) cleaned.push(cur);
    }
    while (
      cleaned.length >= 2 &&
      nearlySameLatLng(
        cleaned[cleaned.length - 2],
        cleaned[cleaned.length - 1],
        MIN_SEGMENT_METERS
      )
    ) {
      cleaned.pop();
    }
    return cleaned;
  }

  function finalizeMeasDrawing(finalPoint = null) {
    let path = [...measVerticesRef.current];
    if (finalPoint) path = [...path, finalPoint];

    if (measMode === "distance" && path.length >= 2) {
      const finalPath = [path[0], path[path.length - 1]];
      if (!nearlySameLatLng(finalPath[0], finalPath[1], MIN_SEGMENT_METERS)) {
        pushHistory();
        setMeasurements((prev) => [
          ...prev,
          {
            id: String(Date.now() + Math.random()),
            mode: "distance",
            path: finalPath,
            zRef: mapRef.current?.getZoom?.() ?? mapView.zoom,
          },
        ]);
      }
    }
    if (measMode === "combined" && path.length >= 2) {
      const cleaned = normalizeCombinedPath(path);
      if (cleaned.length >= 2) {
        pushHistory();
        setMeasurements((prev) => [
          ...prev,
          {
            id: String(Date.now() + Math.random()),
            mode: "combined",
            path: cleaned,
             zRef: mapRef.current?.getZoom?.() ?? mapView.zoom,
          },
        ]);
      }
    }

    cancelMeasDrawing();
  }

  /* ================= Signs placement ================= */
  function placeSignAt(latlng) {
    const item = getSignById(selectedSignCode) || getSignCatalog()[0];
    if (!item) return;

    const wPx = item.defaultWidth ?? DEFAULT_SIGN_WIDTH_PX;
    const hPx = item.defaultHeight ?? DEFAULT_SIGN_HEIGHT_PX;
    const id = String(Date.now() + Math.random());
    pushHistory();
    setPlacedSigns((prev) => [
      ...prev,
      {
        id,
        code: item.code,
        src: item.src,
        pos: latlng,
        wPx,
        hPx,
        defWPx: wPx,
        defHPx: hPx,
        rotDeg: 0,
        zRef: zoomNow,
        stands: [],
      },
    ]);

    setSelectedEntity({ kind: "sign", id });
  }

  /* ================= Arrow placement ================= */
  function placeArrowAt(latlng) {
    const item = getArrowById(selectedArrowId) || ARROW_ITEMS[0];
    if (!item) return;
    const id = String(Date.now() + Math.random());
    pushHistory();
    setPlacedArrows((prev) => [
      ...prev,
      {
        id,
        arrowId: item.id,
        src: item.src,
        pos: latlng,
        wPx: DEFAULT_ARROW_WIDTH_PX,
        hPx: DEFAULT_ARROW_HEIGHT_PX,
        rotDeg: 0,
        zRef: zoomNow,
        points: [],  // draggable anchor points [{ id, dLat, dLng }] — multiple allowed
      },
    ]);
    setSelectedEntity({ kind: "arrow", id });
  }

  function getSelectedSign() {
    if (!selectedEntity) return null;
    if (selectedEntity.kind === "sign") {
      return placedSigns.find((s) => s.id === selectedEntity.id) || null;
    }
    if (selectedEntity.kind === "stand") {
      return placedSigns.find((s) => s.id === selectedEntity.signId) || null;
    }
    return null;
  }
const selectedSign = getSelectedSign();

  /* ================= Title box data helpers ================= */
  function updateTitleBoxData(id, patch) {
    setTitleBoxDataById((prev) => ({
      ...prev,
      [id]: { ...(prev[id] || {}), ...patch },
    }));
  }

  function uploadTitleLogo(id, file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      updateTitleBoxData(id, { logoDataUrl: reader.result });
    };
    reader.readAsDataURL(file);
  }

  /* ================= Mouse move ================= */
function onMapMouseMove(e) {
  const ll = e?.latLng;
  if (!ll) return;

  const cur = { lat: ll.lat(), lng: ll.lng() };

  // createArrowPoint hoverPos is updated by the window-level pointermove handler (same as createStand)

    // ✅ Picture preview follows cursor while inserting
  if (activeTool === "insert:picture" && pendingPictureTool) {
    setPictureGhostPos(cur);
  }
  // WORK AREA hover preview (DO NOT redeclare ll)
if (activeTool === "work_area" && isDrawingWorkArea) {
  setWorkHover(cur); // cur is already {lat, lng}
}

// ROADS click-to-place: update hover preview
if (activeTool === "roads" && roadIsDrawing) {
  setRoadHoverPoint(cur);
}



  pendingMoveRef.current = cur;

  // ✅ Insert line preview updates MUST happen immediately
  if (activeTool === "insert:line" && lineDraft) {
    setLineDraft((d) => (d ? { ...d, end: cur } : d));
    // don't return — because you still want UI drags / cones preview etc
  }

  if (rafRef.current) return;
  rafRef.current = requestAnimationFrame(() => {
    rafRef.current = null;
    const cur2 = pendingMoveRef.current;
    if (!cur2) return;

    // UI drags that need latLngToPx
    if (uiDrag && projectionReady) {
      // title move/resize handled by window mousemove (below)
      if (uiDrag.type === "resizeLegend") return;
      if (uiDrag.type === "resizeManifest") return;
      if (uiDrag.type === "resizeWorkArea") return;
      // Sign resize is handled exclusively by the window-level pointermove/mousemove
      // handler (which uses clientToDivPx coords consistently). Letting this map handler
      // also process resizeSign would cause coordinate-system mixing (latLngToPx vs
      // clientToDivPx) and produce incorrect opposite-corner pinning.
      if (uiDrag.type === "resizeSign") return;
      // Sign move uses the same window listener (clientToDivPx). Handling it here too
      // duplicates updates in a different projection space and causes lag / jumping.
      if (uiDrag.type === "moveSign") return;
      // These are handled by the window-level useEffect (clientToDivPx, consistent coords)
      if (uiDrag.type === "moveLegend") return;
      if (uiDrag.type === "moveManifest") return;
      if (uiDrag.type === "moveNorthArrow") return;
      if (uiDrag.type === "moveInsert") return;

      const curPx = latLngToPx(cur2);
      if (!curPx) return;

      // moveLegend / moveManifest / moveNorthArrow / moveInsert are now handled
      // by the dedicated window-level useEffect (clientToDivPx coords).


     
            // ================= TABLE: move / resize outer / rotate =================
      

      
      
      if (uiDrag.type === "moveSign") {
        const { signId, offsetPx } = uiDrag;
        const newCenterPx = { x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y };
        const nextPos = pxToLatLng(newCenterPx);
        if (!nextPos) return;
        setPlacedSigns((prev) =>
          prev.map((s) => (s.id === signId ? { ...s, pos: nextPos } : s))
        );
        return;
      }

      // All rotation types are now handled by the unified rotation useEffect (document pointermove).

      // resizeScale + moveScale are now handled by the dedicated window-level useEffect

      if (uiDrag.type === "createStand") {
        setUiDrag((d) => (d ? { ...d, hoverPos: cur2 } : d));
        return;
      }
      if (uiDrag.type === "moveStand") return;
    }

    // CONES preview
    if (isConesToolActive && conesIsDrawing) {
      const last = conesHoverPoint;
      const proj = getProjection();
      if (proj && last) {
        const a = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(last.lat, last.lng));
        const b = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(cur2.lat, cur2.lng));
        if (distPx({ x: a.x, y: a.y }, { x: b.x, y: b.y }) < MIN_MOVE_PX) return;
      }

      setConesHoverPoint(cur2);
      const previewPath = [...conesVerticesRef.current, cur2];
      if (projectionReady) recomputeConesPreviewSamples(previewPath);
    }

    // MEASUREMENTS preview
    if (isMeasToolActive && measIsDrawing) {
      setMeasHoverPoint(cur2);
    }
  });
}

  
  /* ================= Click handling ================= */
  // =========================
const sameLL = (a, b, eps = 1e-10) => {
  if (!a || !b) return false;
  return Math.abs(a.lat - b.lat) < eps && Math.abs(a.lng - b.lng) < eps;
};

const dedupeLastIfSame = (arr, p) => {
  if (!arr?.length) return arr;
  const last = arr[arr.length - 1];
  return sameLL(last, p) ? arr.slice(0, -1) : arr;
};


  function onMapClick(e) {
    if (measEdit) return;
    if (exportMode) return; // Export mode uses mousedown for print area; ignore clicks

    // Ignore the first map click immediately after a stand rotation drag
    if (rotateStandGuardRef.current) {
      rotateStandGuardRef.current = false;
      return;
    }

    // Ignore map click that fires immediately after clicking on a cone polyline
    // (mousedown on the polyline fires first, setting the guard; this prevents the
    //  map click from deselecting the cone or starting an unwanted new drawing)
    if (coneSelectionGuardRef.current) {
      coneSelectionGuardRef.current = false;
      return;
    }

    // The "add point" button sets this ref synchronously on pointerdown.
    // The map's click event fires in the same synchronous batch — we must
    // ignore it so the mode stays active for the NEXT map click (the real placement).
    if (addArrowPointGuardRef.current) {
      addArrowPointGuardRef.current = false;
      return;
    }

    // Ignore map click that fires after clicking a placed tool element (legend/manifest/title/northArrow/scale)
    if (toolElementSelectionGuardRef.current) {
      toolElementSelectionGuardRef.current = false;
      return;
    }

    // createArrowPoint is committed on pointerup (onUp), not on map click.
    // If somehow a map click fires while in this mode, ignore it.
    if (uiDrag?.type === "createArrowPoint") return;

    if (uiDrag?.type === "createStand" && selectedSign && uiDrag.signId === selectedSign.id) {
      const ll = e?.latLng;
      const p = uiDrag.hoverPos || (ll ? { lat: ll.lat(), lng: ll.lng() } : null);
      if (p) {
        const standId = String(Date.now() + Math.random());
        const newStand = {
          id: standId,
          type: uiDrag.standType,
          pos: p,
          rotDeg: 0,
          rotationDeg: 0,
        };
        pushHistory();
        setPlacedSigns((prev) =>
          prev.map((s) =>
            s.id === uiDrag.signId ? { ...s, stands: [...(s.stands || []), newStand] } : s
          )
        );
        setUiDrag(null);
      }
      return;
    }

    // If this click started on a sign/stand/handle/rotate control, select the sign
    const domTarget = e?.domEvent?.target;
    const signInteractive = domTarget && typeof domTarget.closest === "function"
      ? domTarget.closest("[data-sign-interactive='1']")
      : null;
    if (signInteractive) {
      const signEl = domTarget.closest("[data-sign-id]");
      const signId = signEl?.getAttribute?.("data-sign-id");
      if (signId) {
        onSelectSign(signId);
      }
      return;
    }

    // ✅ Ignore the click that comes from a dblclick (trackpad-safe)
if (activeTool === "work_area" && dblClickGuardRef.current) return;
if (activeTool === "insert:line" && dblClickGuardRef.current) return;



    const ll = e?.latLng;
    if (!ll) return;
    const p = { lat: ll.lat(), lng: ll.lng() };
if (activeTool === "roads") {
  const detail = e?.domEvent?.detail;
  if (detail === 2) return; // ignore double-click

  // If click came from a marking overlay (guard set in onPointerDown) — skip everything
  if (markingOverlayClickGuardRef.current) {
    markingOverlayClickGuardRef.current = false;
    return;
  }

  // If click came from a road polygon (guard set in polygon onClick) — skip road-draw start
  if (roadPolygonClickGuardRef.current) {
    roadPolygonClickGuardRef.current = false;
    return;
  }

  // Pavement marking placement — takes priority over road drawing
  if (selectedRoadMarkingType) {
    const mt = ROAD_MARKING_TYPES.find(m => m.id === selectedRoadMarkingType);
    if (mt) {
      pushHistory();
      const newId = crypto.randomUUID();
      setPlacedRoadMarkings(prev => [...prev, {
        id: newId,
        type: selectedRoadMarkingType,
        pos: p,
        wPx: mt.defaultW,
        hPx: mt.defaultH,
        rotDeg: 0,
        zRef: zoomNow,
      }]);
      setSelectedRoadMarkingId(null); // don't auto-select — user is still placing
    }
    return;
  }

  // Clicking empty map deselects any selected marking, then stops so road
  // drawing doesn't also fire on the same click
  if (selectedRoadMarkingId) {
    setSelectedRoadMarkingId(null);
    return;
  }

  // Road vertex placement / drawing
  if (roadVerticesRef.current.length === 0) {
    setSelectedRoadId(null);
    roadVerticesRef.current = [p];
    setRoadVerticesState([p]);
    setRoadIsDrawing(true);
    setRoadHoverPoint(p);
  } else {
    const next = [...roadVerticesRef.current, p];
    roadVerticesRef.current = next;
    setRoadVerticesState(next);
  }
  return;
}

// ✅ WORK AREA: single click adds vertices immediately
if (activeTool === "work_area") {
  // ✅ ignore the 2nd click of a double-click (prevents extra point)
  const detail = e?.domEvent?.detail;
  if (detail === 2) return;

  if (!isDrawingWorkArea) {
    setSelectedWorkAreaId(null); // deselect so new drawing shows and state stays consistent
    setIsDrawingWorkArea(true);
    setWorkDraft([p]);
    setWorkHover(p);
  } else {
    setWorkDraft((prev) => [...prev, p]);
    setWorkHover(p);
  }
  return;
}


    if (uiDrag) return;


    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);

    clickTimerRef.current = setTimeout(() => {
     
const latLng = e.latLng?.toJSON?.() ?? null;




// TABLE placement
if (activeTool === "insert:table") {
  const id = String(Date.now() + Math.random());
  pushHistory();

  setInsertObjects((prev) => [
    ...prev,
    {
      id,
      kind: "table",
      pos: p,
      wPx: 360,
      hPx: 220,
      zRef: ELEMENT_BASE_ZOOM,
      rotDeg: 0,
      fontSize: 14,
      fontFamily: "Arial",
      rows: 3,
      cols: 3,
      // store per-cell text
      cells: Array.from({ length: 3 }, () =>
        Array.from({ length: 3 }, () => "")
      ),
      // store custom row/col sizes for drag-resize
      rowHeights: [70, 70, 70],
      colWidths: [120, 120, 120],
    },
  ]);

  setSelectedInsertId(id);
  setActiveTool(null);
  return;
}


      // LEGEND placement
      if (activeTool === "legend") {
        const id = String(Date.now() + Math.random());
        const nw = legendNaturalDims.naturalW0;
        pushHistory();
        setLegendBoxes((prev) => [
          ...prev,
          { id, pos: p, wPx: nw, zRef: ELEMENT_BASE_ZOOM, rotDeg: 0 },
        ]);
        setSelectedEntity({ kind: "legend", id });
        setActiveTool(null);
        return;
      }

      // MANIFEST placement
      if (activeTool === "manifest") {
        const id = String(Date.now() + Math.random());
        pushHistory();
        setManifestBoxes((prev) => [
          ...prev,
          { id, pos: p, wPx: manifestNaturalW0, zRef: ELEMENT_BASE_ZOOM },
        ]);
        setSelectedEntity({ kind: "manifest", id });
        setActiveTool(null);
        return;
      }

     // TITLE placement (map anchored)
if (activeTool === "title") {
  const id = crypto.randomUUID();

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const todayISO = `${yyyy}-${mm}-${dd}`;

  const defaultData = {
    project: "",
    jobLocation: "",
    date: todayISO,
    author: "",
    comments: "",
  };

  // clear other selections/ribbons first
  clearSelectionEverywhere();
  pushHistory();

  setInsertObjects((prev) => [
    ...prev,
    {
      id,
      kind: "title_box",
      pos: p, // lat/lng anchor
      wPx: 720,
      hPx: 150,
      rotDeg: 0,
      zRef: ELEMENT_BASE_ZOOM,
      data: defaultData,
    },
  ]);

  setSelectedInsertId(id); // selecting opens ribbon (we'll add ribbon below)
  setActiveTool(null);     // tool off after placement (one tool at a time)
  return;
}



      // NORTH ARROW placement
if (activeTool === "northArrow") {
  const id = String(Date.now() + Math.random());
  pushHistory();
  setNorthArrows((prev) => [
    ...prev,
    { id, pos: p, wPx: 110, hPx: 110, zRef: zoomNow, rotDeg: 0 },
  ]);
  setSelectedEntity({ kind: "northArrow", id });
  setActiveTool(null);
  return;
}
// SCALE placement (SAFE)
if (activeTool === "scale") {
  if (!e?.latLng) return; // ✅ prevents crash

  const p = { lat: e.latLng.lat(), lng: e.latLng.lng() };
  const id = crypto.randomUUID();
  pushHistory();

  setScales((prev) => [
    ...prev,
    { id, pos: p, wPx: 320, hPx: 180, zRef: zoomNow, rotDeg: 0 },
  ]);

  setSelectedEntity({ kind: "scale", id });
  setActiveTool(null);
  return;
}


// ================= INSERT placement =================
if (activeTool?.startsWith("insert:")) {
  const insertType = activeTool.replace("insert:", "");

  // ✅ PICTURE: place on click using pendingPictureTool
  if (insertType === "picture") {
    if (!pendingPictureTool?.dataUrl) return;

    const id = crypto.randomUUID();
    const obj = {
      id,
      kind: "picture",
      pos: p,
      wPx: pendingPictureTool.wPx || 260,
      hPx: pendingPictureTool.hPx || 180,
      rotDeg: 0,
      zRef: ELEMENT_BASE_ZOOM,
      dataUrl: pendingPictureTool.dataUrl,
    };

    pushHistory();
    setInsertObjects((prev) => [...prev, obj]);
    setSelectedInsertId(id);
    setPendingPictureTool(null);
    setPictureGhostPos(null);
    setActiveTool(null);
    return;
  }

  // ✅ LINE: continuous polyline — each click adds a vertex; double-click finalizes
  if (insertType === "line") {
    if (!lineDraft) {
      setLineDraft({ points: [p], end: p });
      return;
    }
    // append new vertex
    setLineDraft((d) => (d ? { points: [...d.points, p], end: p } : d));
    return;
  }

  // ✅ TEXTBOX / TEXT / RECT: place immediately
const obj = makeInsertObject(insertType, p);
if (!obj) return;

pushHistory();
setInsertObjects((prev) => [...prev, obj]);
setSelectedInsertId(obj.id);

// ✅ One-shot placement ONLY for these tools:
if (insertType === "textbox" || insertType === "rect" || insertType === "text") {
  setActiveTool(null); // turns off crosshair after 1 placement
}

return;
}


      // SIGNS: place immediately on single click
      if (isSignsToolActive) {
  clearSelectionEverywhere();
  placeSignAt(p);
  return;
}

      // ARROWS place repeatedly
      if (isArrowToolActive) {
        placeArrowAt(p);
        return;
      }

      // CONES
      if (isConesToolActive) {
        setSelectedConeId(null); // clicking empty map space deselects any selected cone
        if (!conesIsDrawing) startConesDrawingAt(p);
        else addConesVertex(p);
        return;
      }

            // MEASUREMENTS
      if (isMeasToolActive) {
        // Clicking empty map space always clears measurement selection
        setSelectedMeasId(null);
        if (measMode === "distance") {
          if (!measIsDrawing) startMeasDrawingAt(p);
          else finalizeMeasDrawing(p);
        } else if (measMode === "combined") {
          if (!measIsDrawing) startMeasDrawingAt(p);
          else addMeasVertex(p);
        }
      } else {
  clearSelectionEverywhere();
}

    }, CLICK_DELAY_MS);
  }

function clearSelectionEverywhere() {
  setEditingInsertId?.(null);
  setEditingCell?.(null);
  setSelectedInsertId?.(null);
  setSelectedEntity?.(null);
  setUiDrag?.(null);
  // if you have selectedWorkAreaId, table selection, etc:
  setSelectedWorkAreaId?.(null);
  setSelectedMeasId?.(null);
  setSelectedConeId?.(null);
}

function cancelActiveDrafts() {
  // Work area draft
  setIsDrawingWorkArea(false);
  setWorkDraft([]);
  setWorkHover(null);

  // Measurements drafts (rename these to your real state names)
  setMeasIsDrawing?.(false);
  setMeasHoverPoint?.(null);
  measVerticesRef.current = [];
setMeasVerticesState([]);
  // Cones preview/drawing (rename to your real names)
  setConesIsDrawing?.(false);
 

  // Insert line draft
  setLineDraft?.(null);
}

function finishActiveDraftAtPoint(p) {


  // ✅ Measurements: double click finishes (combined etc)
  if (activeTool === "measurements" && measIsDrawing) {
    finalizeMeasurement?.(p); // <-- call your existing finish function
    return true;
  }

  // ✅ Cones: double click finishes current cones stroke/path
  if (activeTool === "cones" && conesIsDrawing) {
    finalizeCones?.(p); // <-- call your existing finish function
    return true;
  }

  return false;
}
function onMapMouseDown(e) {
  if (measEdit) return;

  const ll = e?.latLng;
  if (!ll) return;

  const p = { lat: ll.lat(), lng: ll.lng() };

  if (activeTool === "work_area") return;

}

function onMapDblClick(e) {
  if (exportMode) return; // Export mode: ignore dblclick
  if (measEdit) {
  commitEditMeasureLabel();
  return;
}

  // stop Google Maps zoom + stop event bubbling
  if (e?.domEvent) {
    e.domEvent.preventDefault();
    e.domEvent.stopPropagation();
  }

  // cancel any pending "single click" timer if you have one
  if (clickTimerRef?.current) {
    clearTimeout(clickTimerRef.current);
    clickTimerRef.current = null;
  }

  // block the synthetic click that follows dblclick
  dblClickGuardRef.current = true;

setTimeout(() => {
  dblClickGuardRef.current = false;
}, 250);

  const ll = e?.latLng;
  const p = ll ? { lat: ll.lat(), lng: ll.lng() } : null;

// ROADS: double-click finalizes the edge (use ref — avoids stale closure from rapid clicks)
if (activeTool === "roads" && roadVerticesRef.current.length > 0) {
  let verts = [...roadVerticesRef.current];
  // remove the duplicate last vertex that single-click added just before dblclick
  if (verts.length >= 2) {
    const last = verts[verts.length - 1];
    const prev = verts[verts.length - 2];
    const d2 = (last.lat - prev.lat)**2 + (last.lng - prev.lng)**2;
    // 1e-8 ≈ 1m² threshold — removes the inadvertent vertex added by the
    // first click of the finalizing double-click
    if (d2 < 1e-8) verts = verts.slice(0, -1);
  }
  roadVerticesRef.current = [];
  setRoadVerticesState([]);
  setRoadIsDrawing(false);
  setRoadHoverPoint(null);
  // require at least 2 vertices with meaningful separation (~1m) to prevent degenerate placeholders
  const minD2 = (1 / 111320) ** 2;
  const hasSpan = verts.length >= 2 && verts.some((v, i) => i > 0 &&
    (v.lat - verts[0].lat)**2 + (v.lng - verts[0].lng)**2 > minD2);
  if (hasSpan) {
    const roadType = ROAD_TYPES.find(r => r.id === selectedRoadType) ?? ROAD_TYPES[0];
    pushHistory();
    const newId = crypto.randomUUID();
    const initPoly = computeRoadPolygon(verts, roadType.defaultWidth);
    setRoads((prev) => [...prev, {
      id: newId,
      type: selectedRoadType,
      edge: verts,
      widthMeters: roadType.defaultWidth,
      poly: initPoly,
      showArrows: false,
    }]);
    setSelectedRoadId(newId);
  }
  return;
}

// ✅ WORK AREA: double-click finishes polygon cleanly
if (activeTool === "work_area" && isDrawingWorkArea) {
  if (!workDraft.length) return;
  // Use workDraft as-is: first click of double-click already added the final point.
  // Never add p here (would create duplicate vertex).
  let finalPath = [...workDraft];
  // Remove duplicate final vertex if last two are nearly identical (2nd click of dblclick sometimes adds one)
  if (finalPath.length >= 2) {
    const last = finalPath[finalPath.length - 1];
    const prev = finalPath[finalPath.length - 2];
    const distSq = (last.lat - prev.lat) ** 2 + (last.lng - prev.lng) ** 2;
    if (distSq < 1e-18) finalPath = finalPath.slice(0, -1); // only remove exact duplicates from same event
  }

  if (finalPath.length >= 3) {
    pushHistory();
    setWorkAreas((prev) => [
      ...prev,
      { id: crypto.randomUUID(), path: finalPath, color: workAreaColor },
    ]);
  }

  setIsDrawingWorkArea(false);
  setWorkDraft([]);
  setWorkHover(null);
  return;
}

  // ✅ MEASUREMENTS: dblclick finishes combined measurement
  if (isMeasToolActive && measIsDrawing && measMode === "combined") {
    if (p) finalizeMeasDrawing(p);
    else finalizeMeasDrawing(null);
    return;
  }


  // ✅ CONES: dblclick = finalize cones
  if (activeTool === "cones" && conesIsDrawing) {
    finalizeConesDrawing(p);
    return;
  }

  // ✅ LINE: dblclick = finalize polyline
  // ✅ LINE: dblclick = finalize polyline
if (activeTool === "insert:line" && lineDraft?.points?.length) {
  const last = lineDraft.points[lineDraft.points.length - 1];

  const same =
    p &&
    last &&
    Math.abs(last.lat - p.lat) < 1e-10 &&
    Math.abs(last.lng - p.lng) < 1e-10;

  const finalPath =
    !p || same
      ? lineDraft.points
      : [...lineDraft.points, p];

  if (finalPath.length >= 2) {
    const id = crypto.randomUUID();

    setInsertObjects((prev) => [
      ...prev,
      {
        id,
        kind: "line",
        path: finalPath,
        stroke: "#111111",
        strokeWidth: 3,
      },
    ]);

    setSelectedInsertId(id);
  }

  setLineDraft(null);
  return;
}

  // otherwise just deselect/end editing
  if (activeTool === "work_area") setActiveTool(null);
  clearSelectionEverywhere();
  cancelActiveDrafts();
}

function onMapRightClick(e) {
  // If editing a measurement label, right-click should finish edit (not start/cancel tools)
if (measEdit) {
  commitEditMeasureLabel(); // or cancelEditMeasureLabel() if you prefer cancel
  return;
}

  if (e?.domEvent) {
    e.domEvent.preventDefault();
    e.domEvent.stopPropagation();
  }
  clearSelectionEverywhere();

  // WORK AREA: right-click cancels draft (keeps tool active), or deselects
  if (activeTool === "work_area") {
    if (isDrawingWorkArea) {
      setIsDrawingWorkArea(false);
      setWorkDraft([]);
      setWorkHover(null);
    } else {
      clearSelectionEverywhere();
    }
    return;
  }

  // stop any drag operations
  if (uiDrag) {
    setUiDrag(null);
    return;
  }

  // stop cones drawing
  if (isConesToolActive && conesIsDrawing) {
    cancelConesDrawing();
    return;
  }

  // stop measurements
  if (isMeasToolActive && measIsDrawing) {
    // ✅ Right click should CANCEL (both modes)
    cancelMeasDrawing();
    return;
  }


  // Signs and Arrow are click-to-place — right-click is a no-op (keep tool active)
  if (isSignsToolActive || isArrowToolActive) {
    return;
  }

  // stop roads draft — keep tool active so user can keep drawing
  if (activeTool === "roads") {
    setRoadIsDrawing(false);
    roadVerticesRef.current = [];
    setRoadVerticesState([]);
    setRoadHoverPoint(null);
    setSelectedRoadId(null);
    return;
  }

  // stop any other insert tool (but not cones/meas when not yet drawing — those keep tool active)
  if (activeTool && activeTool !== "cones" && activeTool !== "measurements") {
    setPictureGhostPos(null);
    setLineDraft(null);
    setActiveTool(null);
    setConesPanelOpen(false);
    setMeasPanelOpen(false);
    setSignsPanelOpen(false);
    setArrowPanelOpen(false);
    return;
  }

  
}
// ── Right-click anywhere always deselects work area ─────────────────────────
// Use BOTH contextmenu (fires for two-finger tap, right mouse button, etc.)
// AND pointerup button===2 as belt-and-suspenders for touchpad edge cases.
useEffect(() => {
  const deselect = () => setSelectedWorkAreaId(null);
  window.addEventListener("contextmenu", deselect, true); // capture phase
  const onPointerUp = (e) => { if (e.button === 2) deselect(); };
  window.addEventListener("pointerup", onPointerUp);
  return () => {
    window.removeEventListener("contextmenu", deselect, true);
    window.removeEventListener("pointerup", onPointerUp);
  };
}, []); // eslint-disable-line react-hooks/exhaustive-deps

// ── Mutual exclusion: only one thing selected at a time ─────────────────────
useEffect(() => {
  if (selectedWorkAreaId != null) {
    setSelectedInsertId(null); setSelectedEntity(null);
    setSelectedConeId(null); setSelectedMeasId(null); setSelectedRoadId(null);
  }
}, [selectedWorkAreaId]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
  if (selectedInsertId != null) {
    setSelectedWorkAreaId(null); setSelectedEntity(null);
    setSelectedConeId(null); setSelectedMeasId(null); setSelectedRoadId(null);
  }
}, [selectedInsertId]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
  if (selectedEntity != null) {
    setSelectedWorkAreaId(null); setSelectedInsertId(null);
    setSelectedConeId(null); setSelectedMeasId(null); setSelectedRoadId(null);
  }
}, [selectedEntity]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
  if (selectedConeId != null) {
    setSelectedWorkAreaId(null); setSelectedInsertId(null);
    setSelectedEntity(null); setSelectedMeasId(null); setSelectedRoadId(null);
  }
}, [selectedConeId]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
  if (selectedMeasId != null) {
    setSelectedWorkAreaId(null); setSelectedInsertId(null);
    setSelectedEntity(null); setSelectedConeId(null); setSelectedRoadId(null);
  }
}, [selectedMeasId]); // eslint-disable-line react-hooks/exhaustive-deps

useEffect(() => {
  if (selectedRoadId != null) {
    setSelectedWorkAreaId(null); setSelectedInsertId(null);
    setSelectedEntity(null); setSelectedConeId(null); setSelectedMeasId(null);
  }
}, [selectedRoadId]); // eslint-disable-line react-hooks/exhaustive-deps
// ────────────────────────────────────────────────────────────────────────────

useEffect(() => {
  if (!mapRef.current) return;

  if (mapLayer === "hybrid_clean") {
    mapRef.current.setMapTypeId("satellite");
    mapRef.current.setOptions({ styles: CLEAN_HYBRID_STYLE });
  } else {
    mapRef.current.setMapTypeId(mapLayer);
    mapRef.current.setOptions({ styles: null });
  }
}, [mapLayer]);


  useEffect(() => {
    function onKeyDown(e) {
      if (e.key === "Escape") {
        if (activeTool === "insert:line" && lineDraft) {
          setLineDraft(null);
        }
        // Work area: Esc cancels draft → then deselects → then turns off tool
        if (activeTool === "work_area") {
          if (isDrawingWorkArea) {
            setIsDrawingWorkArea(false);
            setWorkDraft([]);
            setWorkHover(null);
          } else if (selectedWorkAreaId) {
            setSelectedWorkAreaId(null);
          } else {
            setActiveTool(null);
          }
        }
        // Roads: Esc cancels current draft, keeps tool active
        if (activeTool === "roads" && roadIsDrawing) {
          setRoadIsDrawing(false);
          roadVerticesRef.current = [];
          setRoadVerticesState([]);
          setRoadHoverPoint(null);
          setSelectedRoadId(null);
        }
        // Arrows and Signs: Esc is a no-op — click-to-place tools stay active
        // (user uses the tool button toggle to deactivate them)

        if (uiDrag) setUiDrag(null);
        if (conesIsDrawing) cancelConesDrawing();
        if (measIsDrawing) cancelMeasDrawing();
        setSelectedMeasId(null);
        setSelectedConeId(null);
      }

      if (e.key === "Enter") {
        // Roads: Enter finalizes road (same as dblclick but no duplicate vertex to strip)
        if (activeTool === "roads" && roadIsDrawing && roadVerticesRef.current.length >= 2) {
          const verts = [...roadVerticesRef.current];
          roadVerticesRef.current = [];
          setRoadVerticesState([]);
          setRoadIsDrawing(false);
          setRoadHoverPoint(null);
          const minD2 = (1 / 111320) ** 2;
          const hasSpan = verts.some((v, i) => i > 0 &&
            (v.lat - verts[0].lat) ** 2 + (v.lng - verts[0].lng) ** 2 > minD2);
          if (hasSpan) {
            const roadType = ROAD_TYPES.find(r => r.id === selectedRoadType) ?? ROAD_TYPES[0];
            pushHistory();
            const newId = crypto.randomUUID();
            setRoads((prev) => [...prev, {
              id: newId, type: selectedRoadType, edge: verts,
              widthMeters: roadType.defaultWidth,
              poly: computeRoadPolygon(verts, roadType.defaultWidth),
              showArrows: false,
            }]);
            setSelectedRoadId(newId);
          }
        }

        // Work area: Enter finalizes polygon
        if (activeTool === "work_area" && isDrawingWorkArea && workDraft.length >= 3) {
          pushHistory();
          setWorkAreas((prev) => [...prev, { id: crypto.randomUUID(), path: [...workDraft], color: workAreaColor }]);
          setIsDrawingWorkArea(false);
          setWorkDraft([]);
          setWorkHover(null);
        }

        // Cones: Enter finalizes cones path
        if (activeTool === "cones" && conesIsDrawing) {
          finalizeConesDrawing(null);
        }

        // Measurements combined: Enter finalizes
        if (isMeasToolActive && measIsDrawing && measMode === "combined") {
          finalizeMeasDrawing(null);
        }

        // insert:line: Enter finalizes polyline
        if (activeTool === "insert:line" && lineDraft?.points?.length >= 2) {
          const finalPath = lineDraft.points;
          const id = crypto.randomUUID();
          setInsertObjects((prev) => [
            ...prev,
            { id, kind: "line", path: finalPath, stroke: "#111111", strokeWidth: 3 },
          ]);
          setSelectedInsertId(id);
          setLineDraft(null);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [uiDrag, conesIsDrawing, measIsDrawing, isSignsToolActive, isArrowToolActive, activeTool, lineDraft, selectedWorkAreaId, isDrawingWorkArea, roadIsDrawing, workDraft, measMode, isMeasToolActive, selectedRoadType, pushHistory]);

// ================= Keyboard shortcuts: Undo / Redo / Delete =================
useEffect(() => {
  const onKeyDown = (e) => {
    // ignore typing in inputs/textareas/contenteditable
    const el = e.target;
    const tag = el?.tagName?.toLowerCase();
    const isTyping =
      tag === "input" ||
      tag === "textarea" ||
      el?.isContentEditable;

    if (isTyping) return;

    const key = e.key?.toLowerCase();

    // Undo: Ctrl+Z (or Cmd+Z)
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && key === "z") {
      e.preventDefault();
      doUndo();
      return;
    }

    // Redo: Ctrl+Y OR Ctrl+Shift+Z (or Cmd+Shift+Z)
    if (
      (e.ctrlKey || e.metaKey) &&
      (key === "y" || (e.shiftKey && key === "z"))
    ) {
      e.preventDefault();
      doRedo();
      return;
    }

    // Delete: Delete or Backspace
    if (key === "delete" || key === "backspace") {
      e.preventDefault();
      doDelete();
      return;
    }
  };

  window.addEventListener("keydown", onKeyDown);
  return () => window.removeEventListener("keydown", onKeyDown);
}, [doUndo, doRedo, doDelete]);

// Ctrl+V paste (always active)
useEffect(() => {
  const onKey = (e) => {
    const el = e.target;
    const tag = el?.tagName?.toLowerCase();
    if (tag === "input" || tag === "textarea" || el?.isContentEditable) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v") {
      e.preventDefault();
      handleContextPaste(clipboard);
    }
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}, [clipboard]); // re-bind when clipboard changes so closure has fresh data

// Track cursor position globally so paste lands at cursor
useEffect(() => {
  const onMove = (e) => { lastMousePosRef.current = { x: e.clientX, y: e.clientY }; };
  window.addEventListener("pointermove", onMove, { passive: true });
  return () => window.removeEventListener("pointermove", onMove);
}, []);

// Selection menu: dismiss on outside click or Escape
useEffect(() => {
  if (!selectionMenu) return;
  const onDown = (e) => {
    const menuEl = document.getElementById("sel-menu-popup");
    if (menuEl && menuEl.contains(e.target)) return;
    setSelectionMenu(null);
  };
  const onKey = (e) => { if (e.key === "Escape") setSelectionMenu(null); };
  window.addEventListener("pointerdown", onDown);
  window.addEventListener("keydown", onKey);
  return () => {
    window.removeEventListener("pointerdown", onDown);
    window.removeEventListener("keydown", onKey);
  };
}, [selectionMenu]);



  useEffect(() => {
  function onMove(ev) {
    const info = tableResizeRef.current;
    if (!info) return;

    const dx = ev.clientX - info.startX;
    const dy = ev.clientY - info.startY;

    setInsertObjects((prev) =>
      prev.map((o) => {
        if (o.id !== info.id || o.kind !== "table") return o;

        const next = structuredClone(o);

        if (info.type === "col") {
          const i = info.index; // boundary between col i and i+1
          const minW = 40;

          const left0 = info.col0[i];
          const right0 = info.col0[i + 1];
          const total = left0 + right0;

          const left = clamp(left0 + dx, minW, total - minW);
          const right = total - left;

          next.colWidths[i] = left;
          next.colWidths[i + 1] = right;
        }

        if (info.type === "row") {
          const i = info.index; // boundary between row i and i+1
          const minH = 32;

          const top0 = info.row0[i];
          const bottom0 = info.row0[i + 1];
          const total = top0 + bottom0;

          const top = clamp(top0 + dy, minH, total - minH);
          const bottom = total - top;

          next.rowHeights[i] = top;
          next.rowHeights[i + 1] = bottom;
        }

        return next;
      })
    );
  }

  function onUp() {
    tableResizeRef.current = null;
  }

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  return () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };
}, [setInsertObjects]);

// ✅ IMPORTANT: end move/drag operations on mouseup/pointerup (professional selection behavior)
useEffect(() => {
  function onUp(ev) {
    if (tableResizeRef.current) return;

    if (uiDrag) {
      // Commit stand placement on release (drag from tripod/windmaster button)
      if (uiDrag.type === "createStand") {
        const fromHover = uiDrag.hoverPos ?? null;
        let p = fromHover;

        if (!p && projectionReady) {
          const clientX = ev?.clientX ?? ev?.touches?.[0]?.clientX;
          const clientY = ev?.clientY ?? ev?.touches?.[0]?.clientY;
          if (clientX != null && clientY != null) {
            const divPx = clientToDivPx(clientX, clientY);
            if (divPx) {
              const ll = pxToLatLng(divPx);
              if (ll) p = ll;
            }
          }
        }

        if (p) {
          const standId = String(Date.now() + Math.random());
          const newStand = { id: standId, type: uiDrag.standType, pos: p, rotDeg: 0 };
          pushHistory();
          setPlacedSigns((prev) =>
            prev.map((s) =>
              s.id === uiDrag.signId ? { ...s, stands: [...(s.stands || []), newStand] } : s
            )
          );
          setSelectedEntity({ kind: "stand", signId: uiDrag.signId, standId });
        }

        setUiDrag(null);
        lockMapInteractions(false);
        return;
      }

      // Commit arrow point on mouse-release (drag-to-place, same pattern as createStand)
      if (uiDrag.type === "createArrowPoint") {
        const p = uiDrag.hoverPos ?? null;
        if (p) {
          const ptId = String(Date.now() + Math.random());
          pushHistory();
          setPlacedArrows((prev) =>
            prev.map((a) =>
              a.id !== uiDrag.arrowId ? a : {
                ...a,
                points: [...(a.points ?? []), { id: ptId, dLat: p.lat - a.pos.lat, dLng: p.lng - a.pos.lng, rotDeg: 0 }],
              }
            )
          );
        }
        // Block the map click that fires immediately after pointer-up.
        // Without this, onMapClick sees activeTool==="arrows" and places a duplicate arrow.
        addArrowPointGuardRef.current = true;
        setUiDrag(null);
        lockMapInteractions(false);
        return;
      }

      // rotateSign is ended by the dedicated rotateSign listener (see below)
      // to avoid competing "up" handlers causing vibration or dropped moves.
      if (uiDrag.type === "rotateSign") return;

      if (uiDrag.type === "resizeWorkArea") {
        if (workAreaResizeRafRef.current) {
          cancelAnimationFrame(workAreaResizeRafRef.current);
          workAreaResizeRafRef.current = null;
        }
        const pending = workAreaResizePendingRef.current;
        workAreaResizePendingRef.current = null;
        if (pending) {
          setWorkAreas((prev) =>
            prev.map((a) =>
              a.id !== pending.workAreaId ? a : { ...a, path: pending.path }
            )
          );
        }
      }
      // resizeSign intentionally does NOT commit `pos`.
      // The center-fixed resize model keeps the sign anchored at the original
      // `pos` while wPx/hPx change, preventing any post-resize jump when re-selecting.

      if (
        uiDrag.type === "moveSign" ||
        uiDrag.type === "resizeSign" ||
        uiDrag.type === "moveStand" ||
        uiDrag.type === "rotateSign" ||
        uiDrag.type === "rotateNorthArrow" ||
        uiDrag.type === "rotateStand" ||
        uiDrag.type === "resizeWorkArea" ||
        uiDrag.type === "moveArrow" ||
        uiDrag.type === "resizeArrow" ||
        uiDrag.type === "rotateArrow" ||
        uiDrag.type === "moveArrowPoint" ||
        uiDrag.type === "rotateArrowPoint" ||
        uiDrag.type === "moveRoadMarking" ||
        uiDrag.type === "resizeRoadMarking" ||
        uiDrag.type === "rotateRoadMarking" ||
        uiDrag.type === "moveRoadVertex" ||
        uiDrag.type === "resizeRoadWidth"
      ) {
        pushHistory();
      }
      if (
        uiDrag.type === "resizeSign" ||
        uiDrag.type === "moveSign" ||
        uiDrag.type === "moveStand" ||
        uiDrag.type === "rotateSign" ||
        uiDrag.type === "rotateStand" ||
        uiDrag.type === "resizeWorkArea" ||
        uiDrag.type === "resizeExportArea" ||
        uiDrag.type === "moveExportArea" ||
        uiDrag.type === "moveArrow" ||
        uiDrag.type === "resizeArrow" ||
        uiDrag.type === "rotateArrow" ||
        uiDrag.type === "moveArrowPoint" ||
        uiDrag.type === "rotateArrowPoint" ||
        uiDrag.type === "moveRoadVertex" ||
        uiDrag.type === "resizeRoadWidth" ||
        uiDrag.type === "moveRoadMarking" ||
        uiDrag.type === "resizeRoadMarking" ||
        uiDrag.type === "rotateRoadMarking" ||
        uiDrag.type === "moveLegend" ||
        uiDrag.type === "resizeLegend" ||
        uiDrag.type === "moveManifest" ||
        uiDrag.type === "resizeManifest" ||
        uiDrag.type === "moveNorthArrow" ||
        uiDrag.type === "moveInsert" ||
        uiDrag.type === "resizeInsert"
      ) {
        lockMapInteractions(false);
      }
      if (uiDrag.type === "resizeExportArea") {
        const ref = exportResizeRef.current;
        const finalRect = ref?.lastRect ?? exportLiveRect ?? null;
        if (finalRect) {
          const nextBounds = rectPxToBounds(finalRect);
          if (nextBounds) {
            exportBoundsForPdfRef.current = nextBounds;
            setPrintAreaBounds(nextBounds);
          }
        }
        exportResizeRef.current = null;
        setExportLiveRect(null);
      }
      if (uiDrag.type === "moveExportArea") {
        setExportLiveRect(null);
      }
      setUiDrag(null);
    }
  }

  function onUpTouch(ev) {
    const t = ev.changedTouches?.[0];
    onUp(t ? { clientX: t.clientX, clientY: t.clientY } : ev);
  }
  window.addEventListener("mouseup", onUp, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("touchend", onUpTouch, true);
  return () => {
    window.removeEventListener("mouseup", onUp, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("touchend", onUpTouch, true);
  };
}, [uiDrag, projectionReady]);

  /* ================= Sign / stand move + sign resize + work area resize + export area move/resize: window pointer/mousemove ================= */
  useEffect(() => {
    const t = uiDrag?.type;
    if (
      t !== "moveSign" &&
      t !== "resizeSign" &&
      t !== "moveStand" &&
      t !== "createStand" &&
      t !== "moveArrow" &&
      t !== "resizeArrow" &&
      t !== "moveArrowPoint" &&
      t !== "createArrowPoint" &&
      t !== "resizeWorkArea" &&
      t !== "resizeExportArea" &&
      t !== "moveExportArea" &&
      t !== "moveRoadVertex" &&
      t !== "resizeRoadWidth" &&
      t !== "moveRoadMarking" &&
      t !== "resizeRoadMarking"
    ) {
      return;
    }
    if (!projectionReady && t !== "resizeWorkArea" && t !== "resizeExportArea" && t !== "moveExportArea") return;
    if ((t === "resizeWorkArea" || t === "resizeExportArea" || t === "moveExportArea") && !projectionReady) return;

    function onMove(ev) {
      const signFamilyPointer =
        uiDrag.type === "moveSign" ||
        uiDrag.type === "resizeSign" ||
        uiDrag.type === "moveStand" ||
        uiDrag.type === "createStand" ||
        uiDrag.type === "moveArrow" ||
        uiDrag.type === "resizeArrow" ||
        uiDrag.type === "moveArrowPoint" ||
        uiDrag.type === "createArrowPoint";
      // Some environments support PointerEvent but don't reliably emit mousemove
      // for mouse interactions. De-dupe mousemove vs pointermove for heavy overlays —
      // but never for sign drags: skipping events there makes move/resize feel sluggish.
      if (!signFamilyPointer) {
        if (ev?.type === "pointermove") lastPointerMoveTsRef.current = Date.now();
        if (ev?.type === "mousemove") {
          const dt = Date.now() - (lastPointerMoveTsRef.current || 0);
          if (dt >= 0 && dt < 50) return;
        }
      } else if (ev?.type === "pointermove") {
        lastPointerMoveTsRef.current = Date.now();
      }
      let clientX = ev.clientX ?? ev.touches?.[0]?.clientX;
      let clientY = ev.clientY ?? ev.touches?.[0]?.clientY;
      if (
        ev?.type === "pointermove" &&
        (uiDrag.type === "moveSign" || uiDrag.type === "resizeSign") &&
        typeof ev.getCoalescedEvents === "function"
      ) {
        const coalesced = ev.getCoalescedEvents();
        if (coalesced?.length) {
          const last = coalesced[coalesced.length - 1];
          if (last.clientX != null && last.clientY != null) {
            clientX = last.clientX;
            clientY = last.clientY;
          }
        }
      }
      if (clientX == null || clientY == null) return;
      const p0 = clientToDivPx(clientX, clientY);
      if (!p0) return;
      const signFamilyDrag =
        uiDrag.type === "moveSign" ||
        uiDrag.type === "resizeSign" ||
        uiDrag.type === "moveStand" ||
        uiDrag.type === "createStand" ||
        uiDrag.type === "createArrowPoint";
      const curPx = signFamilyDrag
        ? p0
        : { x: Math.round(p0.x), y: Math.round(p0.y) };
      // curPx is in map div pixels; all resize deltas use map-div coords only

      if (uiDrag.type === "createStand") {
        const off = uiDrag.offsetPx || { x: 0, y: 0 };
        const ll = pxToLatLng({ x: curPx.x - off.x, y: curPx.y - off.y });
        if (!ll) return;
        setUiDrag((d) => (d ? { ...d, hoverPos: ll } : d));
        return;
      }

      if (uiDrag.type === "createArrowPoint") {
        const off = uiDrag.offsetPx || { x: 0, y: 0 };
        const ll = pxToLatLng({ x: curPx.x - off.x, y: curPx.y - off.y });
        if (!ll) return;
        setUiDrag((d) => (d ? { ...d, hoverPos: ll } : d));
        return;
      }

      // rotateSign handled by dedicated rotate listener (below)

      if (uiDrag.type === "resizeWorkArea") {
        const { workAreaId, handleType, handleIndex, startPath, startPointerPx, startHandlePx } = uiDrag;
        if (!startPointerPx || !startHandlePx) return;
        // Delta-based: handle follows cursor. newHandlePx = original handle + (cursor delta)
        const dx = curPx.x - startPointerPx.x;
        const dy = curPx.y - startPointerPx.y;
        const newHandlePx = { x: startHandlePx.x + dx, y: startHandlePx.y + dy };
        const newLl = pxToLatLng(newHandlePx);
        if (!newLl) return;

        let nextPath;
        if (handleType === "corner" && startPath.length === 4) {
          nextPath = recomputeRectangleFromCornerDrag(startPath, handleIndex, newLl);
          if (!nextPath) return;
        } else if (handleType === "corner") {
          nextPath = startPath.slice();
          nextPath[handleIndex] = newLl;
        } else {
          const edgeIndex = handleIndex;
          const insertIdx = (edgeIndex + 1) % startPath.length;
          nextPath = startPath.slice();
          nextPath.splice(insertIdx, 0, newLl);
        }

        workAreaResizePendingRef.current = { workAreaId, path: nextPath };
        if (workAreaResizeRafRef.current) return;
        workAreaResizeRafRef.current = requestAnimationFrame(() => {
          workAreaResizeRafRef.current = null;
          const pending = workAreaResizePendingRef.current;
          workAreaResizePendingRef.current = null;
          if (pending) {
            setWorkAreas((prev) =>
              prev.map((a) =>
                a.id !== pending.workAreaId ? a : { ...a, path: pending.path }
              )
            );
          }
        });
        return;
      }

      if (uiDrag.type === "resizeExportArea") {
        const refData = exportResizeRef.current;
        if (!refData) return;
      
        const { handle, startPointerPx, originalRect } = refData;
        const { left: left0, top: top0, right: right0, bottom: bottom0 } = originalRect;
      
        const dx = curPx.x - startPointerPx.x;
        const dy = curPx.y - startPointerPx.y;
      
        const minW = 200;
        const minH = 150;
      
        let left = left0;
        let right = right0;
        let top = top0;
        let bottom = bottom0;
      
        switch (handle) {
          case "w": {
            left = Math.min(right0 - minW, left0 + dx);
            break;
          }
          case "e": {
            right = Math.max(left0 + minW, right0 + dx);
            break;
          }
          case "n": {
            top = Math.min(bottom0 - minH, top0 + dy);
            break;
          }
          case "s": {
            bottom = Math.max(top0 + minH, bottom0 + dy);
            break;
          }
          case "nw": {
            left = Math.min(right0 - minW, left0 + dx);
            top = Math.min(bottom0 - minH, top0 + dy);
            break;
          }
          case "ne": {
            right = Math.max(left0 + minW, right0 + dx);
            top = Math.min(bottom0 - minH, top0 + dy);
            break;
          }
          case "sw": {
            left = Math.min(right0 - minW, left0 + dx);
            bottom = Math.max(top0 + minH, bottom0 + dy);
            break;
          }
          case "se": {
            right = Math.max(left0 + minW, right0 + dx);
            bottom = Math.max(top0 + minH, bottom0 + dy);
            break;
          }
          default:
            return;
        }
      
        const nextRect = {
          x: Math.round(left),
          y: Math.round(top),
          w: Math.round(right - left),
          h: Math.round(bottom - top),
        };
      
        setExportLiveRect(nextRect);
        if (exportResizeRef.current) {
          exportResizeRef.current.lastRect = nextRect;
        }
        const b = rectPxToBounds(nextRect);
        if (b) {
          exportBoundsForPdfRef.current = b;
          setPrintAreaBounds(b);
        }
        return;
      }

      if (uiDrag.type === "moveExportArea") {
        const { startPos, startBounds, offsetPx } = uiDrag;
        const newCenterPx = { x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y };
        const nextCenter = pxToLatLng(newCenterPx);
        if (!nextCenter) return;

        const deltaLat = nextCenter.lat - startPos.lat;
        const deltaLng = nextCenter.lng - startPos.lng;

        const newNw = { lat: startBounds.nw.lat + deltaLat, lng: startBounds.nw.lng + deltaLng };
        const newSe = { lat: startBounds.se.lat + deltaLat, lng: startBounds.se.lng + deltaLng };
        const nextBounds = { nw: newNw, se: newSe };
        exportBoundsForPdfRef.current = nextBounds;
        setPrintAreaBounds(nextBounds);
        const nextRect = boundsToRectPx(nextBounds);
        if (nextRect) setExportLiveRect(nextRect);
        return;
      }

      if (uiDrag.type === "moveSign") {
        const { signId, offsetPx } = uiDrag;
        const newCenterPx = { x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y };
        const nextPos = pxToLatLng(newCenterPx);
        if (!nextPos) return;
        setPlacedSigns((prev) =>
          prev.map((s) => (s.id === signId ? { ...s, pos: nextPos } : s))
        );
      } else if (uiDrag.type === "moveStand") {
        const { signId, standId, offsetPx } = uiDrag;
        const nextPos = pxToLatLng({ x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y });
        if (!nextPos) return;
        setPlacedSigns((prev) =>
          prev.map((sig) =>
            sig.id !== signId
              ? sig
              : {
                  ...sig,
                  stands: (sig.stands || []).map((st) =>
                    st.id === standId ? { ...st, pos: nextPos } : st
                  ),
                }
          )
        );
      } else if (uiDrag.type === "resizeSign") {
        const { signId, corner, startSize, startPointerPx } = uiDrag;
        const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
        const dx = curPx.x - startPointerPx.x;
        const dy = curPx.y - startPointerPx.y;
        const rotDeg = startSize?.rotDeg ?? 0;
        const { dlx, dly } = signPointerDeltaToLocalDxDy(dx, dy, rotDeg);
        // Center-fixed resize:
        // We resize around the sign's center (pos anchor stays unchanged), so the
        // dragged corner moves by half of the width/height delta. To make the
        // corner track the cursor naturally, apply a factor of 2 to the local deltas.
        const w0f = scalePx(startSize.wPx, zRef);
        const h0f = scalePx(startSize.hPx, zRef);
        let { wf, hf } = signApplyCornerDeltaUniform(corner, w0f, h0f, dlx, dly);
        // Clamp by the dominant dimension so the other stays in proportion.
        // Use the same 30%–300% cap as the slider, relative to the sign's default size.
        const defW = startSize.defWPx ?? startSize.wPx;
        const defH = startSize.defHPx ?? startSize.hPx;
        const sf = wf / w0f;
        const sfClamped = clamp(sf, scalePx(defW * 0.30, zRef) / w0f, scalePx(defW * 3.00, zRef) / w0f);
        wf = w0f * sfClamped;
        hf = h0f * sfClamped;

        const w = clamp(Math.round(unscalePx(wf, zRef)), Math.round(defW * 0.30), Math.round(defW * 3.00));
        const h = clamp(Math.round(unscalePx(hf, zRef)), Math.round(defH * 0.30), Math.round(defH * 3.00));

        // Only update dimensions. s.pos stays fixed during drag — the CSS translate()
        // on the sign div handles the visual corner-pinning. This prevents OverlayViewF
        // from destroying and re-creating the overlay on every mousemove frame, which
        // was causing the sign to visually detach from the blue selection boundary.
        setPlacedSigns((prev) =>
          prev.map((s) => {
            if (s.id !== signId) return s;
            return { ...s, wPx: w, hPx: h };
          })
        );
      } else if (uiDrag.type === "moveArrow") {
        const { arrowId, offsetPx } = uiDrag;
        const newCenterPx = { x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y };
        const nextPos = pxToLatLng(newCenterPx);
        if (!nextPos) return;
        setPlacedArrows((prev) =>
          prev.map((a) => {
            if (a.id !== arrowId) return a;
            // Arrow moved by this delta — compensate each tripod point's offset so its
            // world position (a.pos + pt.dLat/dLng) stays fixed while the arrow moves.
            const moveLat = nextPos.lat - a.pos.lat;
            const moveLng = nextPos.lng - a.pos.lng;
            return {
              ...a,
              pos: nextPos,
              points: (a.points ?? []).map((pt) => ({
                ...pt,
                dLat: pt.dLat - moveLat,
                dLng: pt.dLng - moveLng,
              })),
            };
          })
        );
      } else if (uiDrag.type === "moveArrowPoint") {
        const { arrowId, pointId, offsetPx } = uiDrag;
        const nextPtPos = pxToLatLng({ x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y });
        if (!nextPtPos) return;
        setPlacedArrows((prev) =>
          prev.map((a) => {
            if (a.id !== arrowId) return a;
            return {
              ...a,
              points: (a.points ?? []).map((pt) =>
                pt.id !== pointId ? pt
                  : { ...pt, dLat: nextPtPos.lat - a.pos.lat, dLng: nextPtPos.lng - a.pos.lng }
              ),
            };
          })
        );
      } else if (uiDrag.type === "resizeArrow") {
        const { arrowId, corner, startSize, startPointerPx } = uiDrag;
        const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
        const dx = curPx.x - startPointerPx.x;
        const dy = curPx.y - startPointerPx.y;
        const rotDeg = startSize?.rotDeg ?? 0;
        const { dlx, dly } = signPointerDeltaToLocalDxDy(dx, dy, rotDeg);
        const w0f = scalePx(startSize.wPx, zRef);
        const h0f = scalePx(startSize.hPx, zRef);
        let { wf, hf } = signApplyCornerDeltaToVisualWH(corner, w0f, h0f, dlx * 2, dly * 2);
        const vmin = scalePx(28, zRef);
        const vmax = scalePx(400, zRef);
        wf = clamp(wf, vmin, vmax);
        hf = clamp(hf, vmin, vmax);
        const w = clamp(Math.round(unscalePx(wf, zRef)), 28, 400);
        const h = clamp(Math.round(unscalePx(hf, zRef)), 28, 400);
        setPlacedArrows((prev) =>
          prev.map((a) => (a.id !== arrowId ? a : { ...a, wPx: w, hPx: h }))
        );
      } else if (uiDrag.type === "moveRoadVertex") {
        const { roadId, vi } = uiDrag;
        const nextPos = pxToLatLng(curPx);
        if (!nextPos) return;
        setRoads((prev) => prev.map((r) => {
          if (r.id !== roadId) return r;
          // Update poly (authoritative). Also keep edge in sync (first half of poly).
          const poly = r.poly ? [...r.poly] : computeRoadPolygon(r.edge, r.widthMeters);
          poly[vi] = nextPos;
          const n = Math.floor(poly.length / 2);
          const edge = poly.slice(0, n);
          return { ...r, poly, edge };
        }));
      } else if (uiDrag.type === "resizeRoadWidth") {
        const { roadId, startWidth } = uiDrag;
        if (!uiDrag._startPx) uiDrag._startPx = curPx;
        const road = roads.find(r => r.id === roadId);
        if (!road || !road.edge || road.edge.length < 2) return;
        // compute how far the cursor has moved in the perpendicular direction
        const midIdx = Math.floor(road.edge.length / 2);
        const a = road.edge[Math.max(0, midIdx - 1)];
        const b = road.edge[Math.min(road.edge.length - 1, midIdx + 1)];
        const cos = Math.cos(a.lat * Math.PI / 180);
        const ddx = (b.lng - a.lng) * cos * 111320;
        const ddy = (b.lat - a.lat) * 111320;
        const segLen = Math.sqrt(ddx*ddx + ddy*ddy) || 1;
        // perpendicular screen direction
        const perpX = -ddy / segLen;
        const perpY = ddx / segLen;
        const startPx = uiDrag._startPx;
        const screenDx = curPx.x - startPx.x;
        const screenDy = curPx.y - startPx.y;
        // project movement onto perpendicular direction → delta in pixels
        // screenDy is negated because screen +y = down but geographic +y = north
        const dot = screenDx * perpX - screenDy * perpY;
        // convert px to meters (approximate using current zoom)
        const map = mapRef.current;
        const zoom = map ? map.getZoom() : 18;
        const metersPerPx = (156543.03392 * Math.cos(a.lat * Math.PI / 180)) / Math.pow(2, zoom);
        const deltaMeters = dot * metersPerPx;
        const newWidth = Math.max(1.5, Math.min(40, startWidth + deltaMeters));
        const roundedWidth = Math.round(newWidth * 10) / 10;
        setRoads((prev) => prev.map((r) => {
          if (r.id !== roadId) return r;
          const newPoly = computeRoadPolygon(r.edge, roundedWidth);
          return { ...r, widthMeters: roundedWidth, poly: newPoly };
        }));
      } else if (uiDrag.type === "moveRoadMarking") {
        const { markingId, offsetPx } = uiDrag;
        const newCenterPx = { x: curPx.x - offsetPx.x, y: curPx.y - offsetPx.y };
        const nextPos = pxToLatLng(newCenterPx);
        if (!nextPos) return;
        setPlacedRoadMarkings((prev) =>
          prev.map((m) => (m.id === markingId ? { ...m, pos: nextPos } : m))
        );
      } else if (uiDrag.type === "resizeRoadMarking") {
        const { markingId, corner, startSize, startPointerPx } = uiDrag;
        const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
        const dx = curPx.x - startPointerPx.x;
        const dy = curPx.y - startPointerPx.y;
        const rotDeg = startSize?.rotDeg ?? 0;
        const { dlx, dly } = signPointerDeltaToLocalDxDy(dx, dy, rotDeg);
        const w0f = scalePx(startSize.wPx, zRef);
        const h0f = scalePx(startSize.hPx, zRef);
        let { wf, hf } = signApplyCornerDeltaToVisualWH(corner, w0f, h0f, dlx * 2, dly * 2);
        const vmin = scalePx(20, zRef);
        const vmax = scalePx(300, zRef);
        wf = clamp(wf, vmin, vmax);
        hf = clamp(hf, vmin, vmax);
        const w = clamp(Math.round(unscalePx(wf, zRef)), 20, 300);
        const h = clamp(Math.round(unscalePx(hf, zRef)), 20, 300);
        setPlacedRoadMarkings((prev) =>
          prev.map((m) => (m.id !== markingId ? m : { ...m, wPx: w, hPx: h }))
        );
      }
    }

    // Attach both; onMove de-dupes.
    window.addEventListener("pointermove", onMove, { passive: false, capture: true });
    window.addEventListener("mousemove", onMove, { capture: true });
    return () => {
      window.removeEventListener("pointermove", onMove, { capture: true });
      window.removeEventListener("mousemove", onMove, { capture: true });
      if (workAreaResizeRafRef.current) {
        cancelAnimationFrame(workAreaResizeRafRef.current);
        workAreaResizeRafRef.current = null;
      }
      workAreaResizePendingRef.current = null;
    };
  }, [uiDrag, projectionReady]);

  /* ================= Unified rotation: one useEffect for every rotatable element ================= */
  useEffect(() => {
    if (!uiDrag) return;
    const ROTATE_TYPES = [
      "rotateSign", "rotateNorthArrow", "rotateStand",
      "rotateArrow", "rotateArrowPoint",
      "rotateRoadMarking", "rotateInsert",
    ];
    if (!ROTATE_TYPES.includes(uiDrag.type)) return;

    const drag = uiDrag;
    const { centerPx } = drag;
    if (!centerPx) return;

    // Ensure live state is initialised (onPointerDown seeds it with the correct starting angle).
    if (!rotationLiveRef.current) {
      rotationLiveRef.current = { lastAngleDeg: 0, accumulatedDeg: 0 };
    }

    function handleMove(ev) {
      // Honour per-pointer capture on signs
      if (drag.pointerId != null && ev?.pointerId != null && ev.pointerId !== drag.pointerId) return;

      // Use latest coalesced event for smoothest tracking
      const srcEv = ev?.type === "pointermove" && typeof ev.getCoalescedEvents === "function"
        ? (ev.getCoalescedEvents().slice(-1)[0] || ev) : ev;
      const clientX = srcEv.clientX ?? srcEv.touches?.[0]?.clientX;
      const clientY = srcEv.clientY ?? srcEv.touches?.[0]?.clientY;
      if (clientX == null || clientY == null) return;

      const curPx = clientToDivPx(clientX, clientY);
      if (!curPx) return;

      const angleNow = (Math.atan2(curPx.y - centerPx.y, curPx.x - centerPx.x) * 180) / Math.PI;
      const live = rotationLiveRef.current;
      if (!live) return;

      // Normalize to shortest arc so rotation never jumps at ±180°
      let delta = angleNow - live.lastAngleDeg;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      live.lastAngleDeg = angleNow;
      live.accumulatedDeg += delta;

      const nextDeg = (drag.startAngleDeg ?? 0) + live.accumulatedDeg;

      if (drag.type === "rotateSign") {
        setPlacedSigns((prev) => prev.map((s) => s.id === drag.signId ? { ...s, rotDeg: nextDeg } : s));
      } else if (drag.type === "rotateNorthArrow") {
        setNorthArrows((prev) => prev.map((na) => na.id === drag.arrowId ? { ...na, rotDeg: nextDeg } : na));
      } else if (drag.type === "rotateStand") {
        setPlacedSigns((prev) => prev.map((s) => {
          if (s.id !== drag.signId) return s;
          return { ...s, stands: (s.stands || []).map((st) =>
            st.id === drag.standId ? { ...st, rotDeg: nextDeg, rotationDeg: nextDeg } : st
          )};
        }));
      } else if (drag.type === "rotateArrow") {
        setPlacedArrows((prev) => prev.map((a) => a.id === drag.arrowId ? { ...a, rotDeg: nextDeg } : a));
      } else if (drag.type === "rotateArrowPoint") {
        setPlacedArrows((prev) => prev.map((a) => a.id !== drag.arrowId ? a : {
          ...a,
          points: (a.points ?? []).map((pt) => pt.id !== drag.pointId ? pt : { ...pt, rotDeg: nextDeg }),
        }));
      } else if (drag.type === "rotateRoadMarking") {
        setPlacedRoadMarkings((prev) => prev.map((m) => m.id === drag.markingId ? { ...m, rotDeg: nextDeg } : m));
      } else if (drag.type === "rotateInsert") {
        setInsertObjects((prev) => prev.map((o) => o.id === drag.insertId ? { ...o, rotDeg: nextDeg } : o));
      }

      if (ev.cancelable) ev.preventDefault();
    }

    function handleUp(ev) {
      if (drag.pointerId != null && ev?.type === "pointerup" && ev.pointerId != null && ev.pointerId !== drag.pointerId) return;
      rotationLiveRef.current = null;
      lockMapInteractions(false);
      pushHistory();
      setUiDrag(null);
    }

    document.addEventListener("pointermove", handleMove, { passive: false, capture: true });
    document.addEventListener("pointerup", handleUp, true);
    document.addEventListener("pointercancel", handleUp, true);
    return () => {
      document.removeEventListener("pointermove", handleMove, true);
      document.removeEventListener("pointerup", handleUp, true);
      document.removeEventListener("pointercancel", handleUp, true);
    };
  }, [uiDrag, clientToDivPx, lockMapInteractions, pushHistory]);

  /* ================= Legend resize: identical math to resizeInsert ================= */
  useEffect(() => {
    if (!uiDrag || uiDrag.type !== "resizeLegend") return;

    function onMove(ev) {
      const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPointerPx) return;

      const { legendId, corner, startSize, startPointerPx, centerPx, legendNaturalW0, legendNaturalH0 } = uiDrag;
      const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
      const kPlan = planElementZoomScale(zRef);

      // Same rotation-aware local-space delta as resizeInsert (legend never rotates so deg=0)
      const p0 = rotatePt(startPointerPx, centerPx, 0);
      const p1 = rotatePt(curPointerPx,   centerPx, 0);
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;

      // Work in screen pixels; proportional legend keeps natural aspect ratio
      const startVisualW = scalePxPlan(startSize.wPx, zRef);
      const startVisualH = scalePxPlan(startSize.hPx, zRef);
      const aspect =
        legendNaturalW0 > 0 && legendNaturalH0 > 0
          ? legendNaturalH0 / legendNaturalW0
          : startVisualH / Math.max(startVisualW, 1e-6);
      let vw = startVisualW;
      let vh = startVisualH;

      if      (corner === "se") { vw += dx; vh += dy; }
      else if (corner === "sw") { vw -= dx; vh += dy; }
      else if (corner === "ne") { vw += dx; vh -= dy; }
      else if (corner === "nw") { vw -= dx; vh -= dy; }
      else if (corner === "e")  { vw += dx; }
      else if (corner === "w")  { vw -= dx; }
      else if (corner === "s")  { vh += dy; }
      else if (corner === "n")  { vh -= dy; }

      // Diagonal projection → proportional scale factor (fixes Math.max shrink-block bug)
      const diagLen = Math.sqrt(startVisualW ** 2 + startVisualH ** 2);
      const dirX = (corner.includes("e") ? startVisualW : -startVisualW) / diagLen;
      const dirY = (corner.includes("s") ? startVisualH : -startVisualH) / diagLen;
      const proj = dx * dirX + dy * dirY;
      const sf = Math.max(0.05, (diagLen + proj) / diagLen);
      const minPlanW = 60;
      const minVisualW = scalePxPlan(minPlanW, zRef);
      let visualW = Math.max(minVisualW, Math.min(2400, startVisualW * sf));
      let visualH = visualW * aspect;

      const w = visualW / kPlan;

      // Corner-anchored centre shift: half the actual visual size change
      const shiftDx = (visualW - startVisualW) / 2;
      const shiftDy = (visualH - startVisualH) / 2;
      const signX = corner.includes("e") ? +1 : -1;
      const signY = corner.includes("s") ? +1 : -1;
      const shiftLocal = { x: signX * shiftDx, y: signY * shiftDy };

      const shiftWorld = rotatePt(shiftLocal, { x: 0, y: 0 }, 0);
      const nextCenterPx = { x: centerPx.x + shiftWorld.x, y: centerPx.y + shiftWorld.y };
      const nextPos = pxToLatLng(nextCenterPx);

      setLegendBoxes((prev) =>
        prev.map((lb) => {
          if (lb.id !== legendId) return lb;
          return { ...lb, wPx: w, ...(nextPos ? { pos: nextPos } : {}) };
        })
      );
    }

    function onUp() { setUiDrag(null); lockMapInteractions(false); }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

  /* ================= Title move/resize: smooth window mousemove ================= */
  useEffect(() => {
    if (!uiDrag) return;
    if (uiDrag.type !== "moveTitle" && uiDrag.type !== "resizeTitle") return;

    function onMove(ev) {
      const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPointerPx) return;

      const dx = curPointerPx.x - uiDrag.startPointerPx.x;
      const dy = curPointerPx.y - uiDrag.startPointerPx.y;

      if (uiDrag.type === "moveTitle") {
        const { titleId, startBox } = uiDrag;
        setTitleBoxes((prev) =>
          prev.map((tb) =>
            tb.id === titleId
              ? { ...tb, x: startBox.x + dx, y: startBox.y + dy }
              : tb
          )
        );
        return;
      }

      if (uiDrag.type === "resizeTitle") {
        const { titleId, corner, startBox } = uiDrag;

        // Title box uses pixel coords (x, y = top-left corner), so edge-anchored
        // resize is simply: adjust the edge being dragged, keep opposite edge fixed.
        let x = startBox.x;
        let y = startBox.y;
        let w = startBox.w;
        let h = startBox.h;

        // Corners
        if      (corner === "se") { w = startBox.w + dx; h = startBox.h + dy; }
        else if (corner === "sw") { x = startBox.x + dx; w = startBox.w - dx; h = startBox.h + dy; }
        else if (corner === "ne") { y = startBox.y + dy; w = startBox.w + dx; h = startBox.h - dy; }
        else if (corner === "nw") { x = startBox.x + dx; y = startBox.y + dy; w = startBox.w - dx; h = startBox.h - dy; }
        // Edges
        else if (corner === "n") { y = startBox.y + dy; h = startBox.h - dy; }
        else if (corner === "s") { h = startBox.h + dy; }
        else if (corner === "e") { w = startBox.w + dx; }
        else if (corner === "w") { x = startBox.x + dx; w = startBox.w - dx; }

        // Minimum size only — no maximum cap
        const minW = 200;
        const minH = 60;
        if (w < minW) { if (corner === "nw" || corner === "sw" || corner === "w") x = startBox.x + startBox.w - minW; w = minW; }
        if (h < minH) { if (corner === "nw" || corner === "ne" || corner === "n") y = startBox.y + startBox.h - minH; h = minH; }

        let logoW = startBox.logoW ?? Math.floor(startBox.w * 0.2);
        logoW = clamp(logoW, 60, Math.floor(w * 0.4));

        setTitleBoxes((prev) =>
          prev.map((tb) =>
            tb.id === titleId ? { ...tb, x, y, w, h, logoW } : tb
          )
        );
      }
    }

    function onUp() { setUiDrag(null); }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

/* ================= TABLE: resize / rotate (outer box) ================= */
useEffect(() => {
  if (!uiDrag) return;
  if (uiDrag.type !== "resizeTable" && uiDrag.type !== "rotateTable") return;

  function onMove(ev) {
    const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
    if (!curPointerPx) return;

    // ---------- ROTATE TABLE ----------
    if (uiDrag.type === "rotateTable") {
      const { id, centerPx, startAngleDeg, startPointerAngleDeg } = uiDrag;

      const angleNow =
        (Math.atan2(curPointerPx.y - centerPx.y, curPointerPx.x - centerPx.x) * 180) /
        Math.PI;

      let nextDeg = startAngleDeg + (angleNow - startPointerAngleDeg);

      setInsertObjects((prev) =>
        prev.map((o) => (o.id === id && o.kind === "table" ? { ...o, rotDeg: nextDeg } : o))
      );
      return;
    }

    // ---------- RESIZE TABLE ----------
    if (uiDrag.type === "resizeTable") {
      const { id, corner, startSize, startPointerPx, startCols, startRows, startPos } = uiDrag;
      const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;

      const dx = curPointerPx.x - startPointerPx.x;
      const dy = curPointerPx.y - startPointerPx.y;

      // Work in screen pixels (box displays at scalePx), then convert to base
      const startVisualW = scalePx(startSize.wPx, zRef);
      const startVisualH = scalePx(startSize.hPx, zRef);

      let visualW = startVisualW;
      let visualH = startVisualH;

      if      (corner === "se") { visualW = startVisualW + dx; visualH = startVisualH + dy; }
      else if (corner === "sw") { visualW = startVisualW - dx; visualH = startVisualH + dy; }
      else if (corner === "ne") { visualW = startVisualW + dx; visualH = startVisualH - dy; }
      else if (corner === "nw") { visualW = startVisualW - dx; visualH = startVisualH - dy; }
      else if (corner === "e")  { visualW = startVisualW + dx; }
      else if (corner === "w")  { visualW = startVisualW - dx; }
      else if (corner === "s")  { visualH = startVisualH + dy; }
      else if (corner === "n")  { visualH = startVisualH - dy; }

      // Minimum size only — no maximum cap
      visualW = Math.max(scalePx(80, zRef), visualW);
      visualH = Math.max(scalePx(60, zRef), visualH);

      const w = unscalePx(visualW, zRef);
      const h = unscalePx(visualH, zRef);

      // scale columns/rows so the grid fits new w/h
      const sumCols = (startCols || []).reduce((a, b) => a + b, 0) || 1;
      const sumRows = (startRows || []).reduce((a, b) => a + b, 0) || 1;
      const nextCols = (startCols || []).map((cw) => Math.max(20, cw * (w / sumCols)));
      const nextRows = (startRows || []).map((rh) => Math.max(16, rh * (h / sumRows)));

      // Edge-anchored: shift center so opposite edge stays fixed
      let csx = 0, csy = 0;
      if      (corner === "se") { csx =  dx / 2; csy =  dy / 2; }
      else if (corner === "sw") { csx = -dx / 2; csy =  dy / 2; }
      else if (corner === "ne") { csx =  dx / 2; csy = -dy / 2; }
      else if (corner === "nw") { csx = -dx / 2; csy = -dy / 2; }
      else if (corner === "e")  { csx =  dx / 2; }
      else if (corner === "w")  { csx = -dx / 2; }
      else if (corner === "s")  { csy =  dy / 2; }
      else if (corner === "n")  { csy = -dy / 2; }

      const startPosPx = startPos ? latLngToPx(startPos) : null;
      const nextPos = startPosPx
        ? pxToLatLng({ x: startPosPx.x + csx, y: startPosPx.y + csy })
        : null;

      setInsertObjects((prev) =>
        prev.map((o) => {
          if (o.id !== id || o.kind !== "table") return o;
          return {
            ...o,
            wPx: w,
            hPx: h,
            colWidths: nextCols,
            rowHeights: nextRows,
            ...(nextPos ? { pos: nextPos } : {}),
          };
        })
      );
    }
  }

  function onUp() {
    setUiDrag(null);
    lockMapInteractions(false);
  }

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  window.addEventListener("pointerup", onUp);
  return () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("pointerup", onUp);
  };
}, [uiDrag, setInsertObjects, zoomNow]);

  /* ================= Manifest resize: proportional like Legend ================= */
  useEffect(() => {
    if (!uiDrag || uiDrag.type !== "resizeManifest") return;

    function onMove(ev) {
      const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPointerPx) return;

      const { manifestId, corner, startSize, startPointerPx, centerPx, manifestNaturalW0: natW, manifestNaturalH0: natH } = uiDrag;
      const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
      const kPlan = planElementZoomScale(zRef);

      const p0 = rotatePt(startPointerPx, centerPx, 0);
      const p1 = rotatePt(curPointerPx,   centerPx, 0);
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;

      const startVisualW = scalePxPlan(startSize.wPx, zRef);
      const startVisualH = scalePxPlan(startSize.hPx ?? natH, zRef);
      const aspect = natW > 0 && natH > 0 ? natH / natW : startVisualH / Math.max(startVisualW, 1e-6);

      let vw = startVisualW;
      let vh = startVisualH;
      if      (corner === "se") { vw += dx; vh += dy; }
      else if (corner === "sw") { vw -= dx; vh += dy; }
      else if (corner === "ne") { vw += dx; vh -= dy; }
      else if (corner === "nw") { vw -= dx; vh -= dy; }
      else if (corner === "e")  { vw += dx; }
      else if (corner === "w")  { vw -= dx; }
      else if (corner === "s")  { vh += dy; }
      else if (corner === "n")  { vh -= dy; }

      // Diagonal projection → proportional scale factor (fixes Math.max shrink-block bug)
      const diagLen = Math.sqrt(startVisualW ** 2 + startVisualH ** 2);
      const dirX = (corner.includes("e") ? startVisualW : -startVisualW) / diagLen;
      const dirY = (corner.includes("s") ? startVisualH : -startVisualH) / diagLen;
      const proj = dx * dirX + dy * dirY;
      const sf = Math.max(0.05, (diagLen + proj) / diagLen);
      const minVisualW = scalePxPlan(60, zRef);
      let visualW = Math.max(minVisualW, Math.min(2400, startVisualW * sf));
      let visualH = visualW * aspect;

      const w = visualW / kPlan;

      // Corner-anchored centre shift: half the actual visual size change
      const shiftDx = (visualW - startVisualW) / 2;
      const shiftDy = (visualH - startVisualH) / 2;
      const signX = corner.includes("e") ? +1 : -1;
      const signY = corner.includes("s") ? +1 : -1;
      const shiftLocal = { x: signX * shiftDx, y: signY * shiftDy };

      const shiftWorld = rotatePt(shiftLocal, { x: 0, y: 0 }, 0);
      const nextCenterPx = { x: centerPx.x + shiftWorld.x, y: centerPx.y + shiftWorld.y };
      const nextPos = pxToLatLng(nextCenterPx);

      setManifestBoxes((prev) =>
        prev.map((mb) => {
          if (mb.id !== manifestId) return mb;
          return { ...mb, wPx: w, ...(nextPos ? { pos: nextPos } : {}) };
        })
      );
    }

    function onUp() { setUiDrag(null); lockMapInteractions(false); }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

  /* ================= Measurement vertex drag: move one point, keep others fixed ================= */
  useEffect(() => {
    if (!uiDrag || uiDrag.type !== "moveMeasPoint") return;

    function onMove(ev) {
      const curPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPx) return;
      const newPos = pxToLatLng(curPx);
      if (!newPos) return;
      const { measId, ptIndex } = uiDrag;
      setMeasurements((prev) =>
        prev.map((m) => {
          if (m.id !== measId) return m;
          const newPath = [...m.path];
          newPath[ptIndex] = newPos; // only this vertex moves
          return { ...m, path: newPath };
        })
      );
    }

    function onUp() {
      pushHistory();
      lockMapInteractions(false);
      setUiDrag(null);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

  /* ================= Scale resize + move: smooth window mousemove ================= */
  useEffect(() => {
    if (!uiDrag || (uiDrag.type !== "resizeScale" && uiDrag.type !== "moveScale")) return;

    function onMove(ev) {
      const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPointerPx) return;

      if (uiDrag.type === "resizeScale") {
        const { id, corner, startSize, startPointerPx, startPos } = uiDrag;
        const { wPx: startW, hPx: startH, startVisualW, startVisualH } = startSize;

        // Frozen kPlan from drag-start
        const kPlan = startVisualW / startW;

        const dx = curPointerPx.x - startPointerPx.x;
        const dy = curPointerPx.y - startPointerPx.y;

        // Direction from anchor corner to dragged corner (normalized, in visual px)
        const diagLen = Math.sqrt(startVisualW ** 2 + startVisualH ** 2);
        const dirX = (corner.includes("e") ? startVisualW : -startVisualW) / diagLen;
        const dirY = (corner.includes("s") ? startVisualH : -startVisualH) / diagLen;

        // Project pointer delta onto diagonal → scale factor
        const proj = dx * dirX + dy * dirY;
        const sf = Math.max(0.05, (diagLen + proj) / diagLen);

        // Clamp to sensible visual limits
        const newVisualW = Math.max(60, Math.min(1200, startVisualW * sf));
        const newVisualH = Math.max(20, Math.min(600, startVisualH * sf));

        const newW = newVisualW / kPlan;
        const newH = newVisualH / kPlan;

        // Center shifts by half actual visual size change with correct sign per corner
        const signX = corner.includes("e") ? +1 : -1;
        const signY = corner.includes("s") ? +1 : -1;
        const csx = signX * (newVisualW - startVisualW) / 2;
        const csy = signY * (newVisualH - startVisualH) / 2;

        const startPosPx = startPos ? latLngToPx(startPos) : null;
        const nextPos = startPosPx
          ? pxToLatLng({ x: startPosPx.x + csx, y: startPosPx.y + csy })
          : null;
        setScales((prev) => prev.map((s) => {
          if (s.id !== id) return s;
          return { ...s, wPx: newW, hPx: newH, ...(nextPos ? { pos: nextPos } : {}) };
        }));
        return;
      }

      if (uiDrag.type === "moveScale") {
        const { scaleId, startGrabPx, startPos } = uiDrag;
        // dx/dy = how far pointer has moved since grab — element center follows same delta
        const dx = curPointerPx.x - startGrabPx.x;
        const dy = curPointerPx.y - startGrabPx.y;
        const startPosPx = latLngToPx(startPos);
        if (!startPosPx) return;
        const nextPos = pxToLatLng({ x: startPosPx.x + dx, y: startPosPx.y + dy });
        if (!nextPos) return;
        setScales((prev) => prev.map((s) => (s.id === scaleId ? { ...s, pos: nextPos } : s)));
      }
    }

    function onUp() { setUiDrag(null); lockMapInteractions(false); }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

  // ── Window-level move handler for legend / manifest / north arrow / insert ──
  // Uses clientToDivPx (screen pixels) for BOTH start and current — same coord
  // system as moveScale — so no projection-space mismatch and no corner-jump.
  useEffect(() => {
    if (!uiDrag) return;
    const TYPES = ["moveLegend", "moveManifest", "moveNorthArrow", "moveInsert"];
    if (!TYPES.includes(uiDrag.type)) return;

    function onMove(ev) {
      const curPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPx) return;
      const { startGrabPx, startPos } = uiDrag;
      const dx = curPx.x - startGrabPx.x;
      const dy = curPx.y - startGrabPx.y;
      const startPosPx = latLngToPx(startPos);
      if (!startPosPx) return;
      const nextPos = pxToLatLng({ x: startPosPx.x + dx, y: startPosPx.y + dy });
      if (!nextPos) return;

      if (uiDrag.type === "moveLegend") {
        setLegendBoxes((prev) => prev.map((lb) => lb.id === uiDrag.legendId ? { ...lb, pos: nextPos } : lb));
      } else if (uiDrag.type === "moveManifest") {
        setManifestBoxes((prev) => prev.map((mb) => mb.id === uiDrag.manifestId ? { ...mb, pos: nextPos } : mb));
      } else if (uiDrag.type === "moveNorthArrow") {
        setNorthArrows((prev) => prev.map((na) => na.id === uiDrag.arrowId ? { ...na, pos: nextPos } : na));
      } else if (uiDrag.type === "moveInsert") {
        setInsertObjects((prev) => prev.map((o) => {
          if (o.id !== uiDrag.insertId) return o;
          if ("pos" in o) return { ...o, pos: nextPos };
          if ("position" in o) return { ...o, position: nextPos };
          return { ...o, pos: nextPos };
        }));
      }
    }
    function onUp() { setUiDrag(null); lockMapInteractions(false); }
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

  useEffect(() => {
    if (!uiDrag || uiDrag.type !== "resizePageFrame") return;

    const MIN_W = 260;
    const MIN_H = 200;

    function onMove(ev) {
      const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
      if (!curPointerPx) return;

      const { corner, startSize, startPointerPx, centerPx } = uiDrag;
      const dx = curPointerPx.x - startPointerPx.x;
      const dy = curPointerPx.y - startPointerPx.y;

      let w = startSize.wPx;
      let h = startSize.hPx;

      // Page frame rect is in current zoom pixels; we convert to lat/lng bounds, so use dx/dy (not base)
      if (corner === "se") { w = startSize.wPx + dx; h = startSize.hPx + dy; }
      if (corner === "sw") { w = startSize.wPx - dx; h = startSize.hPx + dy; }
      if (corner === "ne") { w = startSize.wPx + dx; h = startSize.hPx - dy; }
      if (corner === "nw") { w = startSize.wPx - dx; h = startSize.hPx - dy; }
      if (corner === "e") w = startSize.wPx + dx;
      if (corner === "w") w = startSize.wPx - dx;
      if (corner === "s") h = startSize.hPx + dy;
      if (corner === "n") h = startSize.hPx - dy;

      // No maximum cap — user may resize the page frame as large as needed
      w = Math.max(MIN_W, w);
      h = Math.max(MIN_H, h);

      // Center shift so opposite corner stays fixed (same as picture/insert box)
      const shiftDx = (w - startSize.wPx) / 2;
      const shiftDy = (h - startSize.hPx) / 2;
      let shiftX = 0, shiftY = 0;
      if (corner === "se") { shiftX = shiftDx; shiftY = shiftDy; }
      if (corner === "sw") { shiftX = -shiftDx; shiftY = shiftDy; }
      if (corner === "ne") { shiftX = shiftDx; shiftY = -shiftDy; }
      if (corner === "nw") { shiftX = -shiftDx; shiftY = -shiftDy; }
      if (corner === "e") shiftX = shiftDx;
      if (corner === "w") shiftX = -shiftDx;
      if (corner === "s") shiftY = shiftDy;
      if (corner === "n") shiftY = -shiftDy;

      const nextCenterPx = { x: centerPx.x + shiftX, y: centerPx.y + shiftY };
      const rect = {
        x: Math.round(nextCenterPx.x - w / 2),
        y: Math.round(nextCenterPx.y - h / 2),
        w: Math.round(w),
        h: Math.round(h),
      };
      const b = rectPxToBounds(rect);
      if (b) setPageFrameBounds(b);
    }

    function onUp() {
      lockMapInteractions(false);
      setUiDrag(null);
    }

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("pointerup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("pointerup", onUp);
    };
  }, [uiDrag]);

/* ================= Insert resize (simple): smooth window mousemove ================= */
// NOTE: The advanced handler below (resizeInsert + rotateInsert) also handles resizeInsert
// and takes precedence for picture/title_box/rotated objects. This handler is a fallback
// for non-rotated textbox/text/rect and runs simultaneously — the advanced handler's
// setInsertObjects call will win for those kinds due to React batching. Remove this
// handler if the advanced one fully covers all cases.
useEffect(() => {
  if (!uiDrag || uiDrag.type !== "resizeInsert") return;
  // Advanced handler below covers all kinds; this is kept only as a safety fallback
}, [uiDrag]);

  /* ================= North Arrow resize: proportional, corner-anchored ================= */
useEffect(() => {
  if (!uiDrag || uiDrag.type !== "resizeNorthArrow") return;

  function onMove(ev) {
    const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
    if (!curPointerPx) return;

    const { arrowId, corner, startSize, startPointerPx, startPos } = uiDrag;
    const { wPx: startW, hPx: startH, startVisualW, startVisualH } = startSize;

    // Frozen kPlan from drag-start so zoom changes mid-drag don't distort
    const kPlan = startVisualW / startW;

    const dx = curPointerPx.x - startPointerPx.x;
    const dy = curPointerPx.y - startPointerPx.y;

    // Direction from anchor corner to dragged corner (normalized, in visual px)
    const diagLen = Math.sqrt(startVisualW ** 2 + startVisualH ** 2);
    const dirX = (corner.includes("e") ? startVisualW : -startVisualW) / diagLen;
    const dirY = (corner.includes("s") ? startVisualH : -startVisualH) / diagLen;

    // Project pointer delta onto diagonal direction → scale factor
    const proj = dx * dirX + dy * dirY;
    const sf = Math.max(0.05, (diagLen + proj) / diagLen);

    // Clamp to sensible visual limits (20px – 600px)
    const newVisualW = Math.max(20, Math.min(600, startVisualW * sf));
    const newVisualH = Math.max(20, Math.min(600, startVisualH * sf));

    // Convert back to base dimensions
    const newW = newVisualW / kPlan;
    const newH = newVisualH / kPlan;

    // Center shifts by half the actual visual size change, with correct sign per corner
    const signX = corner.includes("e") ? +1 : -1;
    const signY = corner.includes("s") ? +1 : -1;
    const csx = signX * (newVisualW - startVisualW) / 2;
    const csy = signY * (newVisualH - startVisualH) / 2;

    const startPosPx = startPos ? latLngToPx(startPos) : null;
    const nextPos = startPosPx
      ? pxToLatLng({ x: startPosPx.x + csx, y: startPosPx.y + csy })
      : null;

    setNorthArrows((prev) =>
      prev.map((na) =>
        na.id !== arrowId ? na : { ...na, wPx: newW, hPx: newH, ...(nextPos ? { pos: nextPos } : {}) }
      )
    );
  }

  function onUp() { setUiDrag(null); lockMapInteractions(false); }

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  window.addEventListener("pointerup", onUp);
  return () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
    window.removeEventListener("pointerup", onUp);
  };
}, [uiDrag]);

/* ================= Insert resize/rotate: smooth window mousemove ================= */
useEffect(() => {
  if (!uiDrag) return;
  if (uiDrag.type !== "resizeInsert") return; // rotateInsert is handled by the unified rotation useEffect

  function onMove(ev) {
    const curPointerPx = clientToDivPx(ev.clientX, ev.clientY);
    if (!curPointerPx) return;

    // rotateInsert is handled by the unified rotation useEffect (document pointermove).

    // --- RESIZE (works correctly when rotated; uses scalePx/unscalePx for zoom) ---
    if (uiDrag.type === "resizeInsert") {
      const { insertId, corner, startSize, startPointerPx, centerPx, startRotDeg, insertKind } = uiDrag;
      const zRef = startSize?.zRef ?? ELEMENT_BASE_ZOOM;
      const kPlan = planElementZoomScale(zRef);

      // Convert screen pointer movement into the object's local (unrotated) space
      const p0 = rotatePt(startPointerPx, centerPx, -startRotDeg);
      const p1 = rotatePt(curPointerPx, centerPx, -startRotDeg);

      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;

      // Work in screen pixels (box displays at scalePxPlan for plan inserts), then convert to principal wPx/hPx
      const startVisualW = scalePxPlan(startSize.wPx, zRef);
      const startVisualH = scalePxPlan(startSize.hPx, zRef);

      let visualW = startVisualW;
      let visualH = startVisualH;

      if      (corner === "se") { visualW = startVisualW + dx; visualH = startVisualH + dy; }
      else if (corner === "sw") { visualW = startVisualW - dx; visualH = startVisualH + dy; }
      else if (corner === "ne") { visualW = startVisualW + dx; visualH = startVisualH - dy; }
      else if (corner === "nw") { visualW = startVisualW - dx; visualH = startVisualH - dy; }
      else if (corner === "e")  { visualW = startVisualW + dx; }
      else if (corner === "w")  { visualW = startVisualW - dx; }
      else if (corner === "s")  { visualH = startVisualH + dy; }
      else if (corner === "n")  { visualH = startVisualH - dy; }

      // Minimum size only — no maximum cap
      visualW = Math.max(scalePxPlan(40, zRef), visualW);
      visualH = Math.max(scalePxPlan(20, zRef), visualH);
      if (insertKind === "title_box") {
        visualW = Math.max(scalePxPlan(200, zRef), visualW);
        visualH = Math.max(scalePxPlan(60, zRef), visualH);
      }

      const w = visualW / kPlan;
      const h = visualH / kPlan;

      // Edge-anchored: center shifts by half the actual visual size change
      // in the object's local space, then rotated back to world space.
      const shiftDx = (visualW - startVisualW) / 2;
      const shiftDy = (visualH - startVisualH) / 2;
      let shiftLocal = { x: 0, y: 0 };
      if      (corner === "se") shiftLocal = { x:  shiftDx, y:  shiftDy };
      else if (corner === "sw") shiftLocal = { x: -shiftDx, y:  shiftDy };
      else if (corner === "ne") shiftLocal = { x:  shiftDx, y: -shiftDy };
      else if (corner === "nw") shiftLocal = { x: -shiftDx, y: -shiftDy };
      else if (corner === "e")  shiftLocal = { x:  shiftDx, y: 0 };
      else if (corner === "w")  shiftLocal = { x: -shiftDx, y: 0 };
      else if (corner === "s")  shiftLocal = { x: 0, y:  shiftDy };
      else if (corner === "n")  shiftLocal = { x: 0, y: -shiftDy };

      const shiftWorld = rotatePt(shiftLocal, { x: 0, y: 0 }, startRotDeg);
      const nextCenterPx = { x: centerPx.x + shiftWorld.x, y: centerPx.y + shiftWorld.y };
      const nextPos = pxToLatLng(nextCenterPx);

      setInsertObjects((prev) =>
        prev.map((o) => {
          if (o.id !== insertId) return o;
          if (
            o.kind !== "textbox" &&
            o.kind !== "text" &&
            o.kind !== "rect" &&
            o.kind !== "picture" &&
            o.kind !== "title_box"
          ) return o;

          // Always use nextPos so the opposite edge stays fixed (edge-anchored resize)
          const newPos = nextPos ?? o.pos;
          const z = o.zRef ?? ELEMENT_BASE_ZOOM;
          if (o.kind === "text") return { ...o, pos: newPos, wPx: w, hPx: Math.max(20 / Math.max(0.01, zoomScale(z)), h) };
          return { ...o, pos: newPos, wPx: w, hPx: h };
        })
      );
    }
  }

  function onUp() {
    setUiDrag(null);
  }

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", onUp);
  return () => {
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", onUp);
  };
}, [uiDrag, setInsertObjects, insertObjects, zoomNow]);


  /* ================= Pan/cursor ================= */
  const isAnyDrawing = conesIsDrawing || measIsDrawing;
  const isAnyEditing = !!uiDrag;


const mapCursor =
  isConesToolActive ||
  isMeasToolActive ||
  isSignsToolActive ||
  isTitleToolActive ||
  isNorthArrowToolActive ||
  isInsertToolActive ||
  isArrowToolActive ||
  activeTool === "roads" ||
  activeTool === "work_area" ||
  activeTool === "scale" ||
  activeTool === "legend" ||
  activeTool === "manifest"
    ? PENCIL_CURSOR
    : "grab";





  /* ================= Ribbon highlights ================= */
  const conesHighlighted = activeTab === "Plan Elements" && isConesToolActive;
  const measHighlighted = activeTab === "Plan Elements" && isMeasToolActive;
  const signsHighlighted = activeTab === "Plan Elements" && isSignsToolActive;

  /* ================= Preview paths ================= */
  const conesPreviewPath = useMemo(() => {
    if (!conesIsDrawing) return null;
    if (!conesHoverPoint) return conesVerticesState;
    return [...conesVerticesState, conesHoverPoint];
  }, [conesIsDrawing, conesVerticesState, conesHoverPoint]);

  const measPreviewPath = useMemo(() => {
    if (!measIsDrawing) return null;
    if (!measHoverPoint) return measVerticesState;
    return [...measVerticesState, measHoverPoint];
  }, [measIsDrawing, measVerticesState, measHoverPoint]);

  /* ================= Signs filtered ================= */
  const filteredSigns = useMemo(() => {
    const q = signSearch.trim().toLowerCase();
    if (!q) return SIGN_ITEMS;
    return SIGN_ITEMS.filter(
      (s) =>
        s.code.toLowerCase().includes(q) ||
        (s.name || "").toLowerCase().includes(q)
    );
    }, [signSearch]);

  function normalizeSignCode(raw) {
    if (!raw) return "";
    let code = String(raw).trim();
    code = code.replace(/\.(svg|png|jpe?g|webp)$/i, "");
    code = code.replace(/\s*\(\d+\)\s*$/, "");
    return code;
  }

  /* ================= Manifest rows ================= */
  const CONE_LABEL = {
    barrel: "Barrel",
    barrier: "Barrier",
    bollard: "Bollard",
    cone: "Cone",
    ped_tape: "Pedestrian Tape",
    type1: "Type 1 Barricade",
    type2: "Type 2 Barricade",
  };

  const manifestRows = useMemo(() => {
    const rows = [];

    const signCounts = {};
    for (const s of placedSigns) {
      const key = s.typeId ?? s.code ?? s.id;
      signCounts[key] = (signCounts[key] || 0) + 1;
    }

    const coneCounts = {};
    for (const f of conesFeatures) {
      if (f.typeId === "barrier" || f.typeId === "ped_tape") {
        coneCounts[f.typeId] = (coneCounts[f.typeId] || 0) + 1;
        continue;
      }
      const markers = projectionReady ? sampleConesMarkersForPath(f.path, f.typeId) : [];
      coneCounts[f.typeId] = (coneCounts[f.typeId] || 0) + markers.length;
    }

    Object.keys(coneCounts).forEach((k) => {
      rows.push({ label: CONE_LABEL[k] || k, count: coneCounts[k] });
    });
    Object.keys(signCounts).forEach((code) => {
      rows.push({ label: code, count: signCounts[code] });
    });

    return rows.filter((r) => r.count > 0);
  }, [placedSigns, conesFeatures, projectionReady]);

  // Memoize natural manifest width (DOM canvas text measurement) — mirrors legendNaturalDims.
  const manifestNaturalW0 = useMemo(
    () => measureManifestNaturalWidth(manifestRows),
    [manifestRows]
  );

  // Render manifest canvases — width user-resizable (scales content), height auto from content
  useEffect(() => {
    if (manifestBoxes.length === 0) {
      _setManifestCanvasUrls({});
      return;
    }
    const newUrls = {};
    Promise.allSettled(
      manifestBoxes.map(async (mb) => {
        const wPx = mb.wPx ?? manifestNaturalW0;
        const cv = buildManifestCanvas(manifestRows, wPx, manifestNaturalW0);
        newUrls[mb.id] = cv.toDataURL("image/png");
      })
    ).then(() => _setManifestCanvasUrls({ ...newUrls }));
  }, [manifestBoxes, manifestRows, manifestNaturalW0]);

  /* ================= helpers for selecting & drags ================= */
  const onSelectSign = (id) => {
    setSelectedEntity({ kind: "sign", id });
  };
  const onSelectStand = (signId, standId) => {
    // Enter stand editing mode: clear any active sign placement tool
    setActiveTool(null);
    setSignsPanelOpen(false);
    setSelectedEntity({ kind: "stand", signId, standId });
  };
  const onSelectLegend = (id) => setSelectedEntity({ kind: "legend", id });
  const onSelectManifest = (id) => setSelectedEntity({ kind: "manifest", id });
  const onSelectTitle = (id) => setSelectedEntity({ kind: "title", id });
  const onSelectNorthArrow = (id) => {
  setSelectedInsertId(null);   // closes Title/Insert ribbon
  setEditingInsertId(null);
  setEditingCell(null);
  setSelectedEntity({ kind: "northArrow", id });
};



const beginMoveNorthArrow = (arrowId, startLatLng, grabClientPt) => {
  if (!projectionReady) return;
  const centerPx = latLngToPx(startLatLng);
  if (!centerPx) return;
  const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
  if (!grabPx) return;
  lockMapInteractions(true);
  setUiDrag({
    type: "moveNorthArrow",
    arrowId,
    startGrabPx: grabPx,
    startPos: startLatLng,
  });
};
function makeInsertObject(kind, pos) {
  const id = crypto.randomUUID();

    
    if (kind === "comment") {
    return {
      id,
      kind,
      pos,
      wPx: 260,
      hPx: 160,
      rotDeg: 0,
      text: "Write a comment...",
    };
  }

  if (kind === "line") {
    // line handled separately via draft (below)
    return null;
  }

  if (kind === "textbox") {
  return {
    id,
    kind,
    pos,
    wPx: 240,
    hPx: 90,
    rotDeg: 0,
    zRef: ELEMENT_BASE_ZOOM,
    text: "Double click to edit",
    fontSize: 18,
    fontFamily: "Arial",
    bg: "#ffffff",
    color: "#111111",
    border: "#111827",
    borderWidth: 1,
  };
}

  if (kind === "text") {
  return {
    id,
    kind,
    pos,
    wPx: 220,
    hPx: 60,
    rotDeg: 0,
    zRef: ELEMENT_BASE_ZOOM,
    text: "Double click to edit",
    fontSize: 22,
    fontFamily: "Arial",
    color: "#111111",
  };
}

  if (kind === "table") {
    const rows = 3;
    const cols = 3;

    return {
      id,
      kind,
      pos,
      wPx: 360,
      hPx: 200,
      rotDeg: 0,

      rows,
      cols,

      // cell text stored as "r-c" => string
      cells: {},

      // column widths in px
      colWidths: Array(cols).fill(120),

      // row heights in px
      rowHeights: Array(rows).fill(48),
    };
  }

  if (kind === "rect") {
  return {
    id,
    kind,
    pos,
    wPx: 220,
    hPx: 140,
    rotDeg: 0,
    zRef: ELEMENT_BASE_ZOOM,
    fill: "rgba(37,99,235,0.25)",
    stroke: "rgba(37,99,235,0.9)",
    strokeWidth: 2,
    text: "",
    fontSize: 18,
    fontFamily: "Arial",
    color: "#111111",
  };
}


  return null;
}

const beginResizeNorthArrow = (arrowId, corner, clientPt, startSize) => {
  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;
  lockMapInteractions(true);
  setUiDrag({
    type: "resizeNorthArrow",
    arrowId,
    corner,
    startSize,
    startPointerPx,
    startPos: startSize?.pos ?? null,
  });
};
const beginResizeScale = (id, corner, clientPt, startSize) => {
  if (!projectionReady) return;
  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;
  lockMapInteractions(true);
  setUiDrag({
    type: "resizeScale",
    id,
    corner, // "nw","n","ne","e","se","s","sw","w"
    startSize, // { wPx, hPx, zRef, pos }
    startPointerPx,
    startPos: startSize?.pos ?? null,  // passed from call site (scale.pos)
  });
};

const beginMoveScale = (scaleId, startLatLng, grabClientPt) => {
  if (!projectionReady) return;
  const centerPx = latLngToPx(startLatLng);
  if (!centerPx) return;
  // Record where the user actually grabbed (not element center) so there's no snap-jump
  const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
  if (!grabPx) return;
  lockMapInteractions(true);
  setUiDrag({
    type: "moveScale",
    scaleId,
    startGrabPx: grabPx,   // pointer position at drag start
    startPos: startLatLng,  // element center as lat/lng
  });
};

// =================== CONTEXT MENU HELPERS ===================
const openSelectionMenu = (clientX, clientY, entityType, entityId, typeId = null) => {
  setSelectionMenu({ x: clientX, y: clientY, entityType, entityId, typeId });
};

const _getEntityData = (entityType, entityId) => {
  switch (entityType) {
    case "sign":        return placedSigns.find(s => s.id === entityId);
    case "cones":       return conesFeatures.find(f => f.id === entityId);
    case "workArea":    return workAreas.find(w => w.id === entityId);
    case "measurement": return measurements.find(m => m.id === entityId);
    case "insert":      return insertObjects.find(o => o.id === entityId);
    case "northArrow":  return northArrows.find(n => n.id === entityId);
    case "arrow":       return placedArrows.find(a => a.id === entityId);
    case "scale":       return scales.find(s => s.id === entityId);
    case "legend":      return legendBoxes.find(l => l.id === entityId);
    case "manifest":    return manifestBoxes.find(m => m.id === entityId);
    default:            return null;
  }
};

const handleCopy = () => {
  if (!selectionMenu) return;
  const data = _getEntityData(selectionMenu.entityType, selectionMenu.entityId);
  if (data) setClipboard({ kind: selectionMenu.entityType, data: structuredClone(data) });
  setSelectionMenu(null);
};

const handleCut = () => {
  if (!selectionMenu) return;
  const { entityType, entityId } = selectionMenu;
  const data = _getEntityData(entityType, entityId);
  if (data) setClipboard({ kind: entityType, data: structuredClone(data) });
  pushHistory();
  switch (entityType) {
    case "sign":        setPlacedSigns(prev => prev.filter(x => x.id !== entityId)); break;
    case "cones":       setConesFeatures(prev => prev.filter(x => x.id !== entityId)); break;
    case "workArea":    setWorkAreas(prev => prev.filter(x => x.id !== entityId)); break;
    case "measurement": setMeasurements(prev => prev.filter(x => x.id !== entityId)); setSelectedMeasId(null); break;
    case "insert":      setInsertObjects(prev => prev.filter(x => x.id !== entityId)); break;
    case "northArrow":  setNorthArrows(prev => prev.filter(x => x.id !== entityId)); break;
    case "arrow":       setPlacedArrows(prev => prev.filter(x => x.id !== entityId)); break;
    case "scale":       setScales(prev => prev.filter(x => x.id !== entityId)); break;
    case "legend":      setLegendBoxes(prev => prev.filter(x => x.id !== entityId)); break;
    case "manifest":    setManifestBoxes(prev => prev.filter(x => x.id !== entityId)); break;
    default: break;
  }
  setSelectionMenu(null);
};

const handleContextPaste = (cb) => {
  const { kind, data } = cb || {};
  if (!kind || !data) return;
  const newId = crypto.randomUUID();

  // Paste at current cursor position if possible, else fall back to small offset
  const cursorDivPx = clientToDivPx(lastMousePosRef.current.x, lastMousePosRef.current.y);
  const cursorLatLng = cursorDivPx ? pxToLatLng(cursorDivPx) : null;

  const d = 0.00005;
  // For point elements: place center at cursor
  const atCursor = (pos) => cursorLatLng ?? (pos ? { lat: pos.lat + d, lng: pos.lng + d } : pos);
  // For path elements: shift centroid to cursor
  const shiftPath = (path) => {
    if (!Array.isArray(path)) return path;
    if (cursorLatLng) {
      const cLat = path.reduce((s, p) => s + p.lat, 0) / path.length;
      const cLng = path.reduce((s, p) => s + p.lng, 0) / path.length;
      const dLat = cursorLatLng.lat - cLat;
      const dLng = cursorLatLng.lng - cLng;
      return path.map(p => ({ lat: p.lat + dLat, lng: p.lng + dLng }));
    }
    return path.map(p => ({ lat: p.lat + d, lng: p.lng + d }));
  };

  switch (kind) {
    case "sign":        setPlacedSigns(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos) }]); break;
    case "cones":       setConesFeatures(prev => [...prev, { ...data, id: newId, path: shiftPath(data.path) }]); break;
    case "workArea":    setWorkAreas(prev => [...prev, { ...data, id: newId, path: shiftPath(data.path) }]); break;
    case "measurement": setMeasurements(prev => [...prev, { ...data, id: newId, path: shiftPath(data.path) }]); break;
    case "insert":      setInsertObjects(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos || data.position) }]); break;
    case "northArrow":  setNorthArrows(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos) }]); break;
    case "scale":       setScales(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos) }]); break;
    case "legend":      setLegendBoxes(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos) }]); break;
    case "manifest":    setManifestBoxes(prev => [...prev, { ...data, id: newId, pos: atCursor(data.pos) }]); break;
    default: break;
  }
};

const handleLegendToggle = (typeId) => {
  if (!typeId) { setSelectionMenu(null); return; }
  setLegendExclusions(prev => {
    const next = new Set(prev);
    if (next.has(typeId)) next.delete(typeId); else next.add(typeId);
    return next;
  });
  setSelectionMenu(null);
};
// ============================================================

  const beginMoveSign = (signId, startLatLng, grabClientPt) => {
    if (!projectionReady) return;
  // Use the map anchor (OverlayViewF center) so move offset is consistent even when
  // the sign is rotated (DOM bounding boxes change under CSS transforms).
  const centerPx = latLngToPx(startLatLng);
  if (!centerPx) return;

  const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
  if (!grabPx) return;

  const offsetPx = { x: grabPx.x - centerPx.x, y: grabPx.y - centerPx.y };
  lockMapInteractions(true);
  setUiDrag({
    type: "moveSign",
    signId,
    startPos: startLatLng,
    centerPx,
    offsetPx,
  });
  };

  const beginMoveLegend = (legendId, startLatLng, grabClientPt) => {
    if (!projectionReady) return;
    const centerPx = latLngToPx(startLatLng);
    if (!centerPx) return;
    const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
    if (!grabPx) return;
    lockMapInteractions(true);
    setUiDrag({
      type: "moveLegend",
      legendId,
      startGrabPx: grabPx,
      startPos: startLatLng,
    });
  };

  const beginResizeLegend = (legendId, corner, clientPt, startSize) => {
    if (!projectionReady) return;
    const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
    if (!startPointerPx) return;
    const legend = legendBoxes.find((lb) => lb.id === legendId);
    if (!legend?.pos) return;
    // Store centerPx once at drag-start — matches beginResizeInsert pattern exactly
    const centerPx = latLngToPx(legend.pos);
    if (!centerPx) return;
    lockMapInteractions(true);
    setUiDrag({
      type: "resizeLegend",
      legendId,
      corner,
      legendNaturalW0: legendNaturalDims.naturalW0,
      legendNaturalH0: legendNaturalDims.naturalH0,
      startSize: { ...startSize, zRef: legend.zRef ?? ELEMENT_BASE_ZOOM },
      startPointerPx,
      centerPx,
    });
  };

  const beginMoveManifest = (manifestId, startLatLng, grabClientPt) => {
    if (!projectionReady) return;
    const centerPx = latLngToPx(startLatLng);
    if (!centerPx) return;
    const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
    if (!grabPx) return;
    lockMapInteractions(true);
    setUiDrag({
      type: "moveManifest",
      manifestId,
      startGrabPx: grabPx,
      startPos: startLatLng,
    });
  };

  const beginResizeManifest = (manifestId, corner, clientPt, startSize) => {
    if (!projectionReady) return;
    const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
    if (!startPointerPx) return;
    const manifest = manifestBoxes.find((mb) => mb.id === manifestId);
    if (!manifest?.pos) return;
    // Store centerPx once at drag-start — matches beginResizeInsert pattern exactly
    const centerPx = latLngToPx(manifest.pos);
    if (!centerPx) return;
    const manifestNaturalH0 = manifestCanvasPixelHeight(manifestRows, manifestNaturalW0, manifestNaturalW0);
    lockMapInteractions(true);
    setUiDrag({
      type: "resizeManifest",
      manifestId,
      corner,
      startSize: { ...startSize, zRef: manifest.zRef ?? ELEMENT_BASE_ZOOM },
      startPointerPx,
      centerPx,
      manifestNaturalW0,
      manifestNaturalH0,
    });
  };

  /* ================= Measurement vertex drag ================= */
  const beginMoveMeasPoint = (measId, ptIndex) => {
    if (!projectionReady) return;
    lockMapInteractions(true);
    setUiDrag({ type: "moveMeasPoint", measId, ptIndex });
  };

  /* ================= Cone selection ================= */
  /** Pick an existing cone for vertex editing — leave placement mode so map clicks are not new cone strokes (same idea as onSelectSign). */
  const selectConeForEdit = (coneId) => {
    if (!coneId) return;
    coneSelectionGuardRef.current = true;
    setActiveTool(null);
    setConesPanelOpen(false);
    setSelectedConeId(coneId);
  };

  const beginMoveTitle = (titleId, clientPt, startBox) => {
    const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
    if (!startPointerPx) return;
    setUiDrag({
      type: "moveTitle",
      titleId,
      startPointerPx,
      startBox,
    });
  };

  const beginResizeTitle = (titleId, corner, clientPt, startBox) => {
    const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
    if (!startPointerPx) return;
    setUiDrag({
      type: "resizeTitle",
      titleId,
      corner,
      startPointerPx,
      startBox,
    });
  };
  const onSelectScale = (id) => setSelectedEntity({ kind: "scale", id });


// ================= Insert object move (drag) =================
const beginMoveInsert = (insertId, startLatLng, grabClientPt) => {
  if (!projectionReady) return;
  if (!startLatLng) return;
  const centerPx = latLngToPx(startLatLng);
  if (!centerPx) return;
  const grabPx = grabClientPt ? clientToDivPx(grabClientPt.x, grabClientPt.y) : centerPx;
  if (!grabPx) return;
  lockMapInteractions(true);
  setUiDrag({
    type: "moveInsert",
    insertId,
    startGrabPx: grabPx,
    startPos: startLatLng,
  });
};
// ================= Insert object resize (smooth like Word) =================
const getInsertBoxPx = (insertId) => {
  const map = mapRef.current;
  if (!map) return null;

  const mapRect = map.getDiv().getBoundingClientRect();
  const el = document.querySelector(`[data-insert-id="${insertId}"]`);
  if (!el) return null;

  const r = el.getBoundingClientRect();
  const x = r.left - mapRect.left;
  const y = r.top - mapRect.top;
  const w = r.width;
  const h = r.height;

  return {
    x,
    y,
    w,
    h,
    center: { x: x + w / 2, y: y + h / 2 },
  };
};

const angleDeg = (p, c) =>
  (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;

const normDeltaDeg = (d) => {
  let x = d;
  while (x > 180) x -= 360;
  while (x < -180) x += 360;
  return x;
};

const rotatePt = (p, c, deg) => {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const dx = p.x - c.x;
  const dy = p.y - c.y;
  return {
    x: c.x + dx * cos - dy * sin,
    y: c.y + dx * sin + dy * cos,
  };
};

// ================= Insert object resize (handles rotated objects smoothly) =================
const beginResizeInsert = (insertId, corner, clientPt, startSize) => {
  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;

  const box = getInsertBoxPx(insertId);
  if (!box) return;

  const obj = insertObjects.find((o) => o.id === insertId);
  const rotDeg = obj?.rotDeg || 0;

  setUiDrag({
    type: "resizeInsert",
    insertId,
    insertKind: obj?.kind,
    corner,
    startSize: { ...startSize, zRef: obj?.zRef ?? ELEMENT_BASE_ZOOM },
    startPointerPx,
    centerPx: box.center,
    startRotDeg: rotDeg,
  });
};
const beginResizePageFrame = (corner, clientPt) => {
  const startRect = boundsToRectPx(pageFrameBounds);
  if (!startRect) return;

  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;

  const centerPx = {
    x: startRect.x + startRect.w / 2,
    y: startRect.y + startRect.h / 2,
  };

  lockMapInteractions(true);
  setUiDrag({
    type: "resizePageFrame",
    corner,
    startSize: { wPx: startRect.w, hPx: startRect.h },
    startPointerPx,
    centerPx,
  });
};

const beginResizeExportArea = (corner, clientPt, displayedRect = null) => {
  if (!printAreaBounds || !projectionReady) return;

  const startRect = displayedRect ?? boundsToRectPx(printAreaBounds);
  if (!startRect || startRect.w < 10 || startRect.h < 10) return;

  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;

  const originalRect = {
    left: startRect.x,
    top: startRect.y,
    right: startRect.x + startRect.w,
    bottom: startRect.y + startRect.h,
    width: startRect.w,
    height: startRect.h,
  };

  exportResizeRef.current = {
    handle: corner,
    startPointerPx: { ...startPointerPx },
    originalRect,
  };

  lockMapInteractions(true);

  flushSync(() => {
    setExportLiveRect({
      x: startRect.x,
      y: startRect.y,
      w: startRect.w,
      h: startRect.h,
    });

    setUiDrag({
      type: "resizeExportArea",
      corner,
      startPointerPx: { ...startPointerPx },
      startRect: {
        x: startRect.x,
        y: startRect.y,
        w: startRect.w,
        h: startRect.h,
      },
    });
  });
};

const beginMoveExportArea = (clientPt) => {
  if (!printAreaBounds || !projectionReady) return;
  const centerLat = (printAreaBounds.nw.lat + printAreaBounds.se.lat) / 2;
  const centerLng = (printAreaBounds.nw.lng + printAreaBounds.se.lng) / 2;
  const startPos = { lat: centerLat, lng: centerLng };
  const startPx = latLngToPx(startPos);
  if (!startPx) return;

  const grabPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!grabPx) return;
  const offsetPx = { x: grabPx.x - startPx.x, y: grabPx.y - startPx.y };

  lockMapInteractions(true);
  setUiDrag({
    type: "moveExportArea",
    startPos,
    startBounds: { ...printAreaBounds, nw: { ...printAreaBounds.nw }, se: { ...printAreaBounds.se } },
    offsetPx,
  });
};

// ================= Insert object rotate (smooth, 360°, unified handler) =================
const beginRotateInsert = (insertId, clientPt) => {
  const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
  if (!startPointerPx) return;

  const box = getInsertBoxPx(insertId);
  if (!box) return;

  const obj = insertObjects.find((o) => o.id === insertId);
  if (!obj) return;

  const pointerAngleDeg = angleDeg(startPointerPx, box.center);
  rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };

  setUiDrag({
    type: "rotateInsert",
    insertId,
    centerPx: box.center,
    startAngleDeg: obj.rotDeg || 0,
  });
};


// ================= Insert object resize (TextBox / Text / Rect / Picture / Comment) =================
  


  const ROTATE_HANDLE_GAP_PX = 22;
  const NORTH_ROTATE_GAP_PX = 22;
const EXPORT_MAX_PX = 620;  // keeps within Static Maps limits
const EXPORT_SCALE = 2;     // sharper output



const iconBtn = {
  background: "#f5f5f5",
  border: "1px solid #ddd",
  padding: "6px 10px",
  borderRadius: 6,
  cursor: "pointer",
};
const panelStyle = {
  position: "absolute",
  top: 12,
  left: 12,
  width: 200,
  background: "#fff",
  border: "1px solid #e5e5e5",
  borderRadius: 12,
  padding: 8,
  zIndex: 50,
  boxShadow: "0 8px 24px rgba(0,0,0,0.10)",
};
/* ================= Styles ================= */


const panelCloseBtn = {
  border: "1px solid #ddd",
  background: "#fff",
  borderRadius: 10,
  padding: "6px 10px",
  cursor: "pointer",
  fontSize: 12,
  fontWeight: 700,
};

const gridStyle = {
  display: "grid",
  gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
  gap: 4,
  marginTop: 4,
};

const tileStyle = {
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: 3,
  border: "1px solid #e5e5e5",
  borderRadius: 6,
  padding: "5px 2px",
  background: "#fff",
  cursor: "pointer",
  textAlign: "center",
};

const tileIconStyle = {
  width: 34,
  height: 34,
  borderRadius: 10,
  border: "1px solid #e5e5e5",
  display: "grid",
  placeItems: "center",
  background: "#fafafa",
};


  return (

    <div
      style={{ height: "100vh", display: "flex", flexDirection: "column" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* ================= SAVE AS MODAL ================= */}
{saveAsOpen && (
  <div
    className="no-print"
    style={{
      position: "fixed",
      inset: 0,
      background: "rgba(0,0,0,0.35)",
      zIndex: 300000,
      display: "grid",
      placeItems: "center",
      pointerEvents: "auto",
    }}
    onMouseDown={() => setSaveAsOpen(false)}
  >
    <div
      style={{
        width: 420,
        background: "#fff",
        borderRadius: 14,
        border: "1px solid #e5e5e5",
        boxShadow: "0 20px 60px rgba(0,0,0,0.25)",
        padding: 14,
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 14, fontWeight: 900, marginBottom: 8 }}>
        Save As
      </div>

      <input
        value={saveAsName}
        onChange={(e) => setSaveAsName(e.target.value)}
        placeholder="Enter file name (e.g. Douglas St TMP)"
        autoFocus
        style={{
          width: "100%",
          height: 36,
          padding: "0 10px",
          borderRadius: 10,
          border: "1px solid #ddd",
          outline: "none",
          fontSize: 14,
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") setSaveAsOpen(false);
          if (e.key === "Enter") {
            const name = (saveAsName || "").trim();
            if (!name) return;

            const snap = makeProjectSnapshot();
            const id = crypto.randomUUID();

            const list = loadProjectsList();
            list.unshift({ id, name, updatedAt: Date.now(), snapshot: snap });
            writeProjectsList(list);

            setSaveAsOpen(false);
            refreshProjectsList();

            // Sync to cloud (async, silent fail — localStorage copy is the fallback)
            fetch("/api/plans", {
              method: "POST",
              headers: getAuthHeaders(),
              body: JSON.stringify({ id, name, data: snap }),
            }).catch(() => {});
          }
        }}
      />

      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
        <button style={iconBtn} onClick={() => setSaveAsOpen(false)}>Cancel</button>
        <button
          style={iconBtn}
          onClick={() => {
            const name = (saveAsName || "").trim();
            if (!name) return;

            const snap = makeProjectSnapshot();
            const id = crypto.randomUUID();

            const list = loadProjectsList();
            list.unshift({ id, name, updatedAt: Date.now(), snapshot: snap });
            writeProjectsList(list);

            setSaveAsOpen(false);
            refreshProjectsList();

            // Sync to cloud (async, silent fail — localStorage copy is the fallback)
            fetch("/api/plans", {
              method: "POST",
              headers: getAuthHeaders(),
              body: JSON.stringify({ id, name, data: snap }),
            }).catch(() => {});
          }}
        >
          Save
        </button>
      </div>
    </div>
  </div>
)}

{/* ================= OPEN MODAL ================= */}
{openDialog && (
  <div
    className="no-print"
    style={{
      position: "fixed",
      inset: 0,
      background: "rgba(0,0,0,0.35)",
      zIndex: 300000,
      display: "grid",
      placeItems: "center",
      pointerEvents: "auto",
    }}
    onMouseDown={() => setOpenDialog(false)}
  >
    <div
      style={{
        width: 520,
        background: "#fff",
        borderRadius: 14,
        border: "1px solid #e5e5e5",
        boxShadow: "0 20px 60px rgba(0,0,0,0.25)",
        padding: 14,
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
        <div style={{ fontSize: 14, fontWeight: 900 }}>Open</div>
        <div style={{ flex: 1 }} />
        <input
          ref={importFileInputRef}
          type="file"
          accept=".json,application/json"
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target?.files?.[0];
            if (!file) return;
            const r = new FileReader();
            r.onload = () => {
              try {
                const snap = JSON.parse(r.result);
                if (snap && (snap.editorState || snap.mapView)) {
                  applyProjectSnapshot(snap);
                  setOpenDialog(false);
                } else {
                  alert("Invalid project file. Needs editorState or mapView.");
                }
              } catch (err) {
                alert("Failed to parse file: " + (err?.message || err));
              }
              e.target.value = "";
            };
            r.readAsText(file);
          }}
        />
        <button style={iconBtn} onClick={() => importFileInputRef.current?.click()}>Import from file</button>
        <button style={iconBtn} onClick={() => setOpenDialog(false)}>Close</button>
      </div>

      <div style={{ marginTop: 10, maxHeight: 320, overflow: "auto", border: "1px solid #eee", borderRadius: 12 }}>
        {plansLoading && savedProjects.length === 0 && (
          <div style={{ padding: 14, color: "#888", fontSize: 13, textAlign: "center" }}>
            Loading plans…
          </div>
        )}
        {(savedProjects.length ? savedProjects : loadProjectsList()).map((p) => (
          <div
            key={p.id}
            style={{
              padding: "10px 12px",
              borderBottom: "1px solid #f0f0f0",
              display: "flex",
              alignItems: "center",
              gap: 8,
              cursor: "pointer",
            }}
            onClick={async () => {
              if (p.isCloud && !p.snapshot) {
                // Plan is only in cloud — fetch full snapshot
                try {
                  setPlansLoading(true);
                  const r = await fetch(`/api/plans?id=${p.id}`, { headers: getAuthHeaders() });
                  if (!r.ok) throw new Error("not found");
                  const { plan } = await r.json();
                  applyProjectSnapshot(plan.data);
                } catch {
                  alert("Failed to load plan from cloud. Please try again.");
                  setPlansLoading(false);
                  return;
                }
                setPlansLoading(false);
              } else {
                applyProjectSnapshot(p.snapshot ?? p);
              }
              setOpenDialog(false);
            }}
          >
            <div style={{ fontWeight: 900 }}>{p.name}</div>
            {p.isCloud && (
              <span style={{ fontSize: 10, color: "#2AA6B8", background: "#e8f6f9", borderRadius: 4, padding: "1px 5px", fontWeight: 700, flexShrink: 0 }}>
                cloud
              </span>
            )}
            <div style={{ marginLeft: "auto", fontSize: 12, color: "#888", flexShrink: 0 }}>
              {p.updatedAt ? new Date(p.updatedAt).toLocaleString() : ""}
            </div>
            <button
              title="Delete plan"
              style={{
                background: "none", border: "none", cursor: "pointer",
                color: "#dc2626", fontSize: 16, padding: "1px 6px",
                borderRadius: 4, fontWeight: 700, lineHeight: 1, flexShrink: 0,
              }}
              onClick={async (e) => {
                e.stopPropagation();
                if (!window.confirm(`Delete "${p.name}"?`)) return;
                writeProjectsList(loadProjectsList().filter(x => x.id !== p.id));
                if (p.isCloud) {
                  fetch(`/api/plans?id=${p.id}`, { method: "DELETE", headers: getAuthHeaders() }).catch(() => {});
                }
                refreshProjectsList();
              }}
            >
              ×
            </button>
          </div>
        ))}

        {!plansLoading && savedProjects.length === 0 && !loadProjectsList().length && (
          <div style={{ padding: 14, color: "#666", fontSize: 13 }}>
            No saved TMP files yet.
          </div>
        )}
      </div>
    </div>
  </div>
)}

      {/* ================= SHARE PLACEHOLDER MODAL ================= */}
{shareModalOpen && (
  <div
    className="no-print"
    style={{
      position: "fixed",
      inset: 0,
      background: "rgba(0,0,0,0.35)",
      zIndex: 300000,
      display: "grid",
      placeItems: "center",
      pointerEvents: "auto",
    }}
    onMouseDown={() => setShareModalOpen(false)}
  >
    <div
      style={{
        width: 340,
        background: "#fff",
        borderRadius: 14,
        border: "1px solid #e5e5e5",
        boxShadow: "0 20px 60px rgba(0,0,0,0.25)",
        padding: 20,
      }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div style={{ fontSize: 15, fontWeight: 900, marginBottom: 10 }}>Share</div>
      <p style={{ fontSize: 14, color: "#333", lineHeight: 1.5, margin: "0 0 16px" }}>
        Share feature coming soon. Use Export to PDF to share this TMP for now.
      </p>
      <button style={iconBtn} onClick={() => setShareModalOpen(false)}>OK</button>
    </div>
  </div>
)}

      {/* ================= TOP MENU TABS ================= */}
      <header className="no-print" style={{ background: "#FFFFFF", borderBottom: "1px solid #E2E8F0", fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif", flexShrink: 0 }}>
        {/* ── NAV BAR ── */}
        <div style={{ display: "flex", alignItems: "center", height: 46, padding: "0 10px", gap: 0, position: "relative" }}>
          {/* Logo */}
          <img src="/logo.png" alt="TMP Builder" className="no-print" style={{ height: 26, width: "auto", objectFit: "contain", flexShrink: 0, marginRight: 8 }} />
          <div style={{ width: 1, height: 20, background: "#E2E8F0", marginRight: 8, flexShrink: 0 }} />

          {/* Quick access: Undo / Redo / Save */}
          <div style={{ display: "flex", alignItems: "center", gap: 1, marginRight: 6 }}>
            <NavQuickBtn title="Undo (Ctrl+Z)" onClick={doUndo}><Undo2 size={15} /></NavQuickBtn>
            <NavQuickBtn title="Redo (Ctrl+Y)" onClick={doRedo}><Redo2 size={15} /></NavQuickBtn>
            <NavQuickBtn title="Save As" onClick={() => { setSaveAsName(""); setSaveAsOpen(true); }}><SaveIcon size={15} /></NavQuickBtn>
          </div>
          <div style={{ width: 1, height: 20, background: "#E2E8F0", margin: "0 8px", flexShrink: 0 }} />

          {/* File + nav tabs */}
          <div style={{ display: "flex", alignItems: "center", gap: 2, position: "relative", zIndex: 200000, pointerEvents: "auto" }}>
            <div ref={fileMenuRef} style={{ position: "relative" }}>
              <TabButton label="File" active={openFileMenu} onClick={() => clickTab("File")} />
              {openFileMenu && (
                <Dropdown>
                  <DropItem icon={FilePlus} label="New TMP" onClick={() => { setOpenFileMenu(false); window.open("/dashboard?tab=new", "_blank", "noopener,noreferrer"); }} />
                  <DropItem icon={FolderOpen} label="Open" onClick={() => { setOpenFileMenu(false); window.open("/dashboard?tab=open", "_blank", "noopener,noreferrer"); }} />
                  <DropItem icon={SaveIcon} label="Save As" shortcut="Ctrl+S" onClick={() => { setOpenFileMenu(false); setSaveAsName(""); setSaveAsOpen(true); }} />
                  <Divider />
                  <DropItem icon={Printer} label="Print" shortcut="Ctrl+P" onClick={() => { setOpenFileMenu(false); window.print(); }} />
                  <DropItem icon={Download} label="Export to PDF" onClick={() => { setOpenFileMenu(false); beginExportToPdf(); }} />
                  <Divider />
                  <DropItem icon={Share2} label="Share" onClick={() => { setOpenFileMenu(false); setShareModalOpen(true); }} />
                </Dropdown>
              )}
            </div>
            <TabButton label="Edit" active={activeTab === "Edit"} onClick={() => clickTab("Edit")} />
            <TabButton label="View" active={activeTab === "View"} onClick={() => clickTab("View")} />
            <TabButton label="Plan Elements" active={activeTab === "Plan Elements"} onClick={() => clickTab("Plan Elements")} />
            <TabButton label="Tools" active={activeTab === "Tools"} onClick={() => clickTab("Tools")} />
            <TabButton label="Insert" active={activeTab === "Insert"} onClick={() => clickTab("Insert")} />
          </div>

          <div style={{ flex: 1 }} />

          {/* Zoom controls */}
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            <span style={{ fontSize: 12, color: "#94A3B8", fontWeight: 500, whiteSpace: "nowrap" }}>Zoom</span>
            <button title="Zoom Out" onClick={zoomOut}
              style={{ border: "none", background: "transparent", color: "#1E293B", cursor: "pointer", padding: "2px 4px", display: "grid", placeItems: "center", borderRadius: 4 }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#F1F5F9")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            ><Minus size={14} /></button>
            <input
              type="range"
              className="zoom-slider"
              min={10} max={22} step={0.1}
              value={mapView.zoom ?? 18}
              onChange={(e) => { const map = mapRef.current; if (map) map.setZoom(Number(e.target.value)); }}
              style={{ width: 110, "--zoom-pct": `${(((mapView.zoom ?? 18) - 10) / 12) * 100}%` }}
            />
            <button title="Zoom In" onClick={zoomIn}
              style={{ border: "none", background: "transparent", color: "#1E293B", cursor: "pointer", padding: "2px 4px", display: "grid", placeItems: "center", borderRadius: 4 }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#F1F5F9")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
            ><Plus size={14} /></button>
            <span style={{ fontSize: 12, color: "#2563EB", fontWeight: 700, minWidth: 32, textAlign: "right" }}>
              {Math.round((mapView.zoom ?? 18) * 10) / 10}×
            </span>
            <button title="Reset to Location" onClick={resetToLocation}
              style={{ border: "1px solid #E2E8F0", background: "#fff", color: "#1E293B", cursor: "pointer", padding: "3px 8px", borderRadius: 4, fontSize: 12, fontWeight: 500, fontFamily: "Inter, sans-serif", display: "flex", alignItems: "center", gap: 4, marginLeft: 2 }}
              onMouseEnter={(e) => (e.currentTarget.style.background = "#F1F5F9")}
              onMouseLeave={(e) => (e.currentTarget.style.background = "#fff")}
            ><LocateFixed size={13} /> Reset</button>
          </div>

          <div style={{ width: 1, height: 20, background: "#E2E8F0", margin: "0 8px", flexShrink: 0 }} />

          {/* Collapse ribbon toggle */}
          <button
            type="button"
            title={ribbonCollapsed ? "Show Toolbar" : "Hide Toolbar"}
            onClick={() => setRibbonCollapsed(v => !v)}
            style={{ border: "none", background: "transparent", cursor: "pointer", padding: 4, display: "grid", placeItems: "center", color: "#94A3B8", borderRadius: 4 }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "#F1F5F9")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
          >
            {ribbonCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
          </button>
        </div>

        {/* ── RIBBON ── */}
        {showRibbon && !ribbonCollapsed && (
          <div style={{ borderTop: "1px solid #E2E8F0", background: "#F8FAFC", padding: "4px 10px", display: "flex", gap: 0, alignItems: "flex-start", minHeight: 68, overflowX: "auto" }}>
            {activeTab === "Plan Elements" && (
              <RibbonGroup>
                <RibbonIconButton icon={Cone} label="Cones" active={isConesToolActive} onClick={isConesToolActive ? deactivateAllTools : openConesTool} />
                <RibbonIconButton icon={Signpost} label="Signs" active={isSignsToolActive} onClick={isSignsToolActive ? deactivateAllTools : openSignsTool} />
                <RibbonIconButton icon={Ruler} label="Measurements" active={isMeasToolActive} onClick={isMeasToolActive ? deactivateAllTools : openMeasTool} />
                <RibbonIconButton icon={PenLine} label="Work Area" active={activeTool === "work_area"} onClick={activeTool === "work_area" ? deactivateAllTools : openWorkAreaTool} />
                <RibbonIconButton icon={ArrowRight} label="Arrow" active={isArrowToolActive} onClick={isArrowToolActive ? deactivateAllTools : openArrowTool} />
                <RibbonIconButton icon={Route} label="Roads" active={activeTool === "roads"} onClick={activeTool === "roads" ? deactivateAllTools : openRoadsTool} />
              </RibbonGroup>
            )}
            {activeTab === "View" && (
              <>
                <RibbonGroup>
                  <RibbonIconButton icon={ZoomIn} label="Zoom In" onClick={zoomIn} />
                  <RibbonIconButton icon={ZoomOut} label="Zoom Out" onClick={zoomOut} />
                  <RibbonIconButton icon={LocateFixed} label="Reset" onClick={resetToLocation} />
                </RibbonGroup>
                <RibbonGroup>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, padding: "4px 6px" }}>
                    <div style={{ fontSize: 11, color: "#64748B", fontWeight: 500 }}>Map Layer</div>
                    <select value={mapLayer} onChange={(e) => setMapLayer(e.target.value)}
                      style={{ height: 26, padding: "0 8px", border: "1px solid #E2E8F0", borderRadius: 4, background: "#fff", fontSize: 12, color: "#1E293B", outline: "none" }}>
                      <option value="roadmap">Roadmap</option>
                      <option value="satellite">Satellite</option>
                      <option value="hybrid">Hybrid</option>
                      <option value="terrain">Terrain</option>
                    </select>
                  </div>
                </RibbonGroup>
              </>
            )}
            {activeTab === "Edit" && (
              <RibbonGroup>
                <RibbonIconButton icon={Undo2} label="Undo" tooltip="Undo (Ctrl+Z)" onClick={doUndo} />
                <RibbonIconButton icon={Redo2} label="Redo" tooltip="Redo (Ctrl+Y)" onClick={doRedo} />
                <RibbonIconButton icon={Eraser} label="Clear AI" tooltip="Remove all AI-generated signs, cones, work area and measurements" onClick={clearAiObjects} />
              </RibbonGroup>
            )}
            {activeTab === "Tools" && (
              <RibbonGroup>
                <RibbonIconButton icon={LayoutList} label="Legend Box" onClick={() => { setActiveTab("Tools"); setActiveTool("legend"); setConesPanelOpen(false); setMeasPanelOpen(false); setSignsPanelOpen(false); }} />
                <RibbonIconButton icon={ClipboardList} label="Manifest" onClick={() => { clearSelectionEverywhere(); setActiveTab("Tools"); setActiveTool("manifest"); setConesPanelOpen(false); setMeasPanelOpen(false); setSignsPanelOpen(false); }} />
                <RibbonIconButton icon={FileText} label="Title Box" onClick={() => { setActiveTab("Tools"); setActiveTool("title"); setConesPanelOpen(false); setMeasPanelOpen(false); setSignsPanelOpen(false); }} />
                <RibbonIconButton icon={Compass} label="North Arrow" onClick={() => { clearSelectionEverywhere(); setActiveTab("Tools"); setActiveTool("northArrow"); setConesPanelOpen(false); setMeasPanelOpen(false); setSignsPanelOpen(false); }} />
                <RibbonIconButton icon={SlidersHorizontal} label="Scale" onClick={() => { setActiveTab("Tools"); setActiveTool("scale"); setConesPanelOpen(false); setMeasPanelOpen(false); setSignsPanelOpen(false); }} />
              </RibbonGroup>
            )}
            {activeTab === "Insert" && (
              <RibbonGroup>
                <RibbonIconButton icon={TextCursorInput} label="Text Box" onClick={() => setActiveTool("insert:textbox")} />
                <RibbonIconButton icon={Minus} label="Line" onClick={() => setActiveTool("insert:line")} />
                <RibbonIconButton icon={Square} label="Rectangle" onClick={() => setActiveTool("insert:rect")} />
                <RibbonIconButton icon={Type} label="Text" onClick={() => setActiveTool("insert:text")} />
                <RibbonIconButton icon={Table2} label="Table" onClick={() => setActiveTool("insert:table")} />
                <RibbonIconButton icon={ImageIcon} label="Picture" onClick={() => pictureInputRef.current?.click()} />
              </RibbonGroup>
            )}
          </div>
        )}
      </header>

      {/* ===== TABLE controls — fixed right side ===== */}
      {(() => {
        const sel = insertObjects.find((o) => o.id === selectedInsertId);
        if (!sel || sel.kind !== "table") return null;
        const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        const btnStyle = {
          fontSize: 12, fontFamily: font, padding: "6px 0",
          border: "1px solid #d1d5db", borderRadius: 5,
          background: "#f9fafb", cursor: "pointer", width: "100%",
        };
        const patchTable = (fn) => setInsertObjects((prev) => prev.map((o) => {
          if (o.id !== sel.id || o.kind !== "table") return o;
          return fn(structuredClone(o));
        }));
        return (
          <div
            className="no-print"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: "fixed", top: 90, right: 12, zIndex: 99999,
              width: 240, background: "#fff",
              border: "1px solid rgba(0,0,0,0.1)", borderRadius: 10,
              boxShadow: "0 2px 8px rgba(0,0,0,0.14), 0 8px 24px rgba(0,0,0,0.08)",
              padding: "12px 14px 14px", display: "flex", flexDirection: "column",
              gap: 8, fontFamily: font,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
              <span style={{ fontWeight: 700, fontSize: 13 }}>Table</span>
              <button type="button" onClick={() => setSelectedInsertId(null)}
                style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 16, color: "#666", lineHeight: 1, padding: 2 }}>✕</button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <button type="button" style={btnStyle} onClick={() => patchTable((o) => { o.rows += 1; o.rowHeights.push(48); o.cells.push(Array.from({ length: o.cols }, () => "")); o.hPx += 48; return o; })}>+ Row</button>
              <button type="button" style={btnStyle} onClick={() => patchTable((o) => { o.cols += 1; o.colWidths.push(120); o.cells = o.cells.map((r) => [...r, ""]); o.wPx += 120; return o; })}>+ Column</button>
              <button type="button" style={btnStyle} onClick={() => patchTable((o) => { if (o.rows <= 1) return o; o.rows -= 1; o.rowHeights.pop(); o.cells.pop(); o.hPx = Math.max(140, o.hPx - 48); return o; })}>− Row</button>
              <button type="button" style={btnStyle} onClick={() => patchTable((o) => { if (o.cols <= 1) return o; o.cols -= 1; o.colWidths.pop(); o.cells = o.cells.map((r) => r.slice(0, -1)); o.wPx = Math.max(220, o.wPx - 120); return o; })}>− Column</button>
            </div>
          </div>
        );
      })()}

      {/* ===== FONT controls — fixed right side (stacks below table panel if both open) ===== */}
      {(() => {
        const sel = insertObjects.find((o) => o.id === selectedInsertId);
        if (!sel) return null;
        const supportsFont = sel.kind === "text" || sel.kind === "textbox" || sel.kind === "rect" || sel.kind === "table";
        if (!supportsFont) return null;
        const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
        const fontSize = sel.fontSize ?? (sel.kind === "table" ? 14 : 18);
        const fontFamily = sel.fontFamily ?? "Arial";
        const topOffset = sel.kind === "table" ? 270 : 90;
        const inputStyle = { fontSize: 12, fontFamily: font, padding: "4px 7px", border: "1px solid #d1d5db", borderRadius: 5, width: "100%", boxSizing: "border-box" };
        return (
          <div
            className="no-print"
            onMouseDown={(e) => e.stopPropagation()}
            style={{
              position: "fixed", top: topOffset, right: 12, zIndex: 99999,
              width: 240, background: "#fff",
              border: "1px solid rgba(0,0,0,0.1)", borderRadius: 10,
              boxShadow: "0 2px 8px rgba(0,0,0,0.14), 0 8px 24px rgba(0,0,0,0.08)",
              padding: "12px 14px 14px", display: "flex", flexDirection: "column",
              gap: 10, fontFamily: font,
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
              <span style={{ fontWeight: 700, fontSize: 13 }}>Text Style</span>
              <button type="button" onClick={() => setSelectedInsertId(null)}
                style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 16, color: "#666", lineHeight: 1, padding: 2 }}>✕</button>
            </div>
            <label style={{ fontSize: 12, fontFamily: font, display: "flex", flexDirection: "column", gap: 3 }}>
              Font
              <select value={fontFamily} onChange={(e) => setInsertObjects((prev) => prev.map((o) => o.id === sel.id ? { ...o, fontFamily: e.target.value } : o))} style={inputStyle}>
                {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </label>
            <label style={{ fontSize: 12, fontFamily: font, display: "flex", flexDirection: "column", gap: 3 }}>
              Size
              <input type="number" min="8" max="120" value={fontSize}
                onChange={(e) => setInsertObjects((prev) => prev.map((o) => o.id === sel.id ? { ...o, fontSize: Number(e.target.value || 0) } : o))}
                style={inputStyle} />
            </label>
          </div>
        );
      })()}

      {/* ===== Title Box properties panel — fixed right side ===== */}
{(() => {
  const sel = insertObjects.find((o) => o.id === selectedInsertId);
  if (!sel || sel.kind !== "title_box") return null;

  const d = sel.data || {};

  const patchTitle = (patch) => {
    setInsertObjects((prev) =>
      prev.map((o) => {
        if (o.id !== sel.id) return o;
        return { ...o, data: { ...(o.data || {}), ...patch } };
      })
    );
  };

  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const labelStyle = { fontSize: 12, fontFamily: font, color: "#111", display: "flex", flexDirection: "column", gap: 3 };
  const inputStyle = { fontSize: 12, fontFamily: font, padding: "4px 7px", border: "1px solid #d1d5db", borderRadius: 5, outline: "none", width: "100%", boxSizing: "border-box" };

  return (
    <div
      className="no-print"
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        position: "fixed",
        top: 90,
        right: 12,
        zIndex: 99999,
        width: 240,
        background: "#fff",
        border: "1px solid rgba(0,0,0,0.1)",
        borderRadius: 10,
        boxShadow: "0 2px 8px rgba(0,0,0,0.14), 0 8px 24px rgba(0,0,0,0.08)",
        padding: "12px 14px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        fontFamily: font,
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
        <span style={{ fontWeight: 700, fontSize: 13 }}>Title Box</span>
        <button
          type="button"
          onClick={() => setSelectedInsertId(null)}
          style={{ border: "none", background: "transparent", cursor: "pointer", fontSize: 16, color: "#666", lineHeight: 1, padding: 2 }}
        >✕</button>
      </div>

      <label style={labelStyle}>
        Project
        <input value={d.project || ""} onChange={(e) => patchTitle({ project: e.target.value })} style={inputStyle} />
      </label>

      <label style={labelStyle}>
        Job Location
        <input value={d.jobLocation || ""} onChange={(e) => patchTitle({ jobLocation: e.target.value })} style={inputStyle} />
      </label>

      <label style={labelStyle}>
        Date
        <input type="date" value={d.date || ""} onChange={(e) => patchTitle({ date: e.target.value })} style={inputStyle} />
      </label>

      <label style={labelStyle}>
        Author
        <input value={d.author || ""} onChange={(e) => patchTitle({ author: e.target.value })} style={inputStyle} />
      </label>

      <label style={labelStyle}>
        Comments
        <textarea
          value={d.comments || ""}
          onChange={(e) => patchTitle({ comments: normalizeCommentLineBreaks(e.target.value) })}
          rows={3}
          style={{ ...inputStyle, resize: "vertical", lineHeight: 1.4 }}
        />
      </label>

      {/* Logo */}
      <input
        key={sel.id}
        ref={titleLogoInputRef}
        type="file"
        accept="image/*"
        style={{ display: "none" }}
        onChange={(e) => uploadInsertTitleLogo(sel.id, e.target.files?.[0])}
      />
      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          onClick={() => titleLogoInputRef.current?.click()}
          style={{ flex: 1, fontSize: 12, padding: "5px 0", border: "1px solid #d1d5db", borderRadius: 5, background: "#f9fafb", cursor: "pointer", fontFamily: font }}
        >Choose Logo</button>
        <button
          type="button"
          onClick={() => patchTitle({ logoDataUrl: null })}
          style={{ flex: 1, fontSize: 12, padding: "5px 0", border: "1px solid #d1d5db", borderRadius: 5, background: "#f9fafb", cursor: "pointer", fontFamily: font }}
        >Clear Logo</button>
      </div>

      <label style={labelStyle}>
        Logo Size — {Math.round((d.logoScale ?? 1) * 100)}%
        <input
          type="range"
          min="0.4"
          max="2.5"
          step="0.05"
          value={d.logoScale ?? 1}
          onChange={(e) => patchTitle({ logoScale: Number(e.target.value) })}
          style={{ width: "100%" }}
        />
      </label>
    </div>
  );
})()}

      {/* ================= MAP ================= */}
      <main style={{ flex: 1, position: "relative" }}>
                {/* hidden file input for Insert → Picture */}
        <input
          ref={pictureInputRef}
          type="file"
          accept="image/*"
          style={{ display: "none" }}
          onChange={onPickPicture}
        />

        {gridOn && (
  <div
    className="no-print"
    style={{
      position: "absolute",
      inset: 0,
      pointerEvents: "none",
      zIndex: 40,
      backgroundImage:
        "linear-gradient(to right, rgba(0,0,0,0.12) 1px, transparent 1px), " +
        "linear-gradient(to bottom, rgba(0,0,0,0.12) 1px, transparent 1px)",
      backgroundSize: "40px 40px",
    }}
  />
)}

        {/* panels (cones / meas / signs) — keep your UI, unchanged */}
        {conesPanelOpen && activeTab === "Plan Elements" && (
          <div className="no-print" style={panelStyle}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ fontWeight: 800, fontSize: 14, flex: 1 }}>Cones</div>
              <button type="button" onClick={closeConesPanel} style={panelCloseBtn}>Close</button>
            </div>

            {/* Drawing hint */}
            <div style={{ background: "#f0f9ff", border: "1px solid #bae6fd", borderRadius: 6, padding: "8px 10px", marginBottom: 10, fontSize: 12, color: "#0369a1", lineHeight: 1.4 }}>
              {conesIsDrawing
                ? "✦ Drawing — click to add points. Double-click to finish."
                : "1. Pick a type below  2. Click map to start  3. Double-click to finish"}
            </div>
            <div style={{ height: 4 }} />
            <div style={gridStyle}>
              {CONE_ITEMS.map((it) => {
                const active = selectedConeType === it.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => {
                      openConesTool();
                      setSelectedConeType(it.id);
                    }}
                    style={{
                      ...tileStyle,
                      borderColor: active ? "#111" : "#e5e5e5",
                      background: active ? "#f5f5f5" : "#fff",
                    }}
                  >
                    <div style={tileIconStyle}>
                      <div style={{ width: 18, height: 18, display: "grid", placeItems: "center" }}>
                        {it.id === "cone" && <TriangleCone />}
                        {it.id === "barrel" && <Dot size={9} />}
                        {it.id === "bollard" && <Dot size={7} />}
                        {it.id === "barrier" && (
                          <div style={{ width: 18, height: 4, borderTop: "2px dashed #9CA3AF" }} />
                        )}
                        {it.id === "ped_tape" && (
                          <div style={{ width: 18, height: 4 }}>
                            <div style={{ borderTop: "3px dashed #DC2626", width: "100%" }} />
                          </div>
                        )}
                        {it.id === "type1" && <BarricadeType1 />}
                        {it.id === "type2" && <BarricadeType2 />}
                      </div>
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#111" }}>{it.label}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* ===== Work Area draw hint panel ===== */}
        {activeTool === "work_area" && activeTab === "Plan Elements" && (
          <div className="no-print" style={{ ...panelStyle, left: 12 }}>
            <div style={{ fontWeight: 800, fontSize: 14, marginBottom: 10 }}>Work Area</div>
            <div style={{ background: "#f0f9ff", border: "1px solid #bae6fd", borderRadius: 6, padding: "8px 10px", fontSize: 12, color: "#0369a1", lineHeight: 1.4 }}>
              Click map to add points. Double-click to finish.
            </div>
          </div>
        )}

        {/* ===== Selected Work Area properties panel ===== */}
        {selectedWorkAreaId && !isDrawingWorkArea && (() => {
          const selWa = workAreas.find((w) => w.id === selectedWorkAreaId);
          if (!selWa) return null;
          return (
            <div className="no-print" style={{ ...panelStyle, left: 12 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 12 }}>
                <div style={{ fontWeight: 800, fontSize: 14, flex: 1 }}>Work Area</div>
                <button type="button" onClick={() => setSelectedWorkAreaId(null)} style={panelCloseBtn}>Close</button>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 12 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: "#555" }}>Colour:</span>
                <input
                  type="color"
                  value={selWa.color || "#00c853"}
                  onChange={(e) => setWorkAreas((prev) => prev.map((w) => w.id === selectedWorkAreaId ? { ...w, color: e.target.value } : w))}
                  style={{ width: 44, height: 32, border: "1px solid #ccc", borderRadius: 4, cursor: "pointer", padding: 0 }}
                />
              </div>
              <button
                type="button"
                onClick={() => { pushHistory(); setWorkAreas((prev) => prev.filter((w) => w.id !== selectedWorkAreaId)); setSelectedWorkAreaId(null); }}
                style={{ width: "100%", padding: "7px 0", background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: 6, color: "#b91c1c", fontWeight: 700, fontSize: 12, cursor: "pointer" }}
              >
                Delete Work Area
              </button>
            </div>
          );
        })()}

        {/* ===== Cone selection properties panel ===== */}
        {selectedConeId && !conesIsDrawing && (() => {
          const selCone = conesFeatures.find((f) => f.id === selectedConeId);
          if (!selCone) return null;
          const currentLabel = CONE_ITEMS.find((it) => it.id === selCone.typeId)?.label ?? selCone.typeId;
          // Shift right when the cones-type panel is also visible so they don't overlap
          const panelLeft = conesPanelOpen ? 220 : 12;
          return (
            <div style={{ ...panelStyle, width: 220, left: panelLeft }}>
              {/* Header */}
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                <div style={{ fontWeight: 800, fontSize: 13, flex: 1 }}>Edit: {currentLabel}</div>
                <button
                  type="button"
                  onClick={() => setSelectedConeId(null)}
                  style={panelCloseBtn}
                >✕</button>
              </div>

              {/* Type switcher */}
              <div style={{ fontSize: 11, fontWeight: 700, color: "#666", marginBottom: 6 }}>Change Type</div>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 4, marginBottom: 10 }}>
                {CONE_ITEMS.map((it) => {
                  const active = selCone.typeId === it.id;
                  return (
                    <button
                      key={it.id}
                      type="button"
                      title={it.label}
                      onClick={() => {
                        setConesFeatures((prev) =>
                          prev.map((f) => f.id === selectedConeId ? { ...f, typeId: it.id } : f)
                        );
                      }}
                      style={{
                        display: "flex", flexDirection: "column", alignItems: "center",
                        gap: 3, padding: "6px 2px", border: `1.5px solid ${active ? "#111" : "#e5e5e5"}`,
                        borderRadius: 8, background: active ? "#f0f0f0" : "#fff",
                        cursor: "pointer", fontSize: 10, fontWeight: 700, color: "#111",
                      }}
                    >
                      <div style={{ width: 18, height: 18, display: "grid", placeItems: "center" }}>
                        {it.id === "cone"     && <TriangleCone />}
                        {it.id === "barrel"   && <Dot size={9} />}
                        {it.id === "bollard"  && <Dot size={7} />}
                        {it.id === "barrier"  && <div style={{ width: 18, height: 4, borderTop: "2px dashed #9CA3AF" }} />}
                        {it.id === "ped_tape" && <div style={{ width: 18, height: 4 }}><div style={{ borderTop: "3px dashed #DC2626", width: "100%" }} /></div>}
                        {it.id === "type1"    && <BarricadeType1 />}
                        {it.id === "type2"    && <BarricadeType2 />}
                      </div>
                      <span style={{ fontSize: 9, lineHeight: 1.2, textAlign: "center" }}>{it.label}</span>
                    </button>
                  );
                })}
              </div>

            </div>
          );
        })()}

        {measPanelOpen && activeTab === "Plan Elements" && (
          <div style={panelStyle}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <div style={{ fontWeight: 800, fontSize: 14, flex: 1 }}>Measurements</div>
              <button type="button" onClick={closeMeasPanel} style={panelCloseBtn}>Close</button>
            </div>

            <div style={{ height: 10 }} />
            <div style={gridStyle}>
              {MEAS_ITEMS.map((it) => {
                const active = measMode === it.id;
                return (
                  <button
                    key={it.id}
                    type="button"
                    onClick={() => {
                      openMeasTool();
                      setMeasMode(it.id);
                    }}
                    style={{
                      ...tileStyle,
                      borderColor: active ? "#111" : "#e5e5e5",
                      background: active ? "#f5f5f5" : "#fff",
                    }}
                  >
                    <div style={tileIconStyle}>
                      {it.id === "distance" ? (
  <div style={{ width: 18, height: 18, display: "grid", placeItems: "center" }}>
    <div style={{ width: 16, borderTop: "2px solid #111", position: "relative" }}>
      <div style={{ position: "absolute", left: -2, top: -5 }}>◀</div>
      <div style={{ position: "absolute", right: -2, top: -5 }}>▶</div>
    </div>
  </div>
) : (
  <div style={{ width: 18, height: 18, display: "grid", placeItems: "center" }}>
    <div style={{ width: 16, height: 10, borderLeft: "2px solid #111", borderBottom: "2px solid #111" }} />
  </div>
)}
                    </div>
                    <div style={{ fontSize: 12, fontWeight: 800, color: "#111" }}>{it.label}</div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {signsPanelOpen && activeTab === "Plan Elements" && (
          <div className="no-print" style={{
            position: "absolute",
            top: 12,
            bottom: 20,
            left: 12,
            width: 210,
            background: "#fff",
            border: "1px solid #e0e0e0",
            borderRadius: 12,
            boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
            zIndex: 50,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}>

            {/* ── Header ── */}
            <div style={{
              display: "flex",
              alignItems: "center",
              padding: "10px 12px 8px",
              borderBottom: "1px solid #f0f0f0",
              flexShrink: 0,
            }}>
              <span style={{ fontWeight: 700, fontSize: 13, color: "#111", flex: 1 }}>Signs</span>
              <button
                type="button"
                onClick={closeSignsPanel}
                style={{
                  background: "none",
                  border: "none",
                  cursor: "pointer",
                  fontSize: 16,
                  color: "#999",
                  lineHeight: 1,
                  padding: "0 2px",
                }}
              >✕</button>
            </div>

            {/* ── Search ── */}
            <div style={{ padding: "8px 10px", borderBottom: "1px solid #f0f0f0", flexShrink: 0 }}>
              <div style={{ display: "flex", alignItems: "center", background: "#f6f6f6", borderRadius: 8, padding: "0 8px", gap: 6 }}>
                <span style={{ color: "#aaa", fontSize: 13 }}>🔍</span>
                <input
                  value={signSearch}
                  onChange={(e) => setSignSearch(e.target.value)}
                  placeholder="Search signs…"
                  style={{
                    flex: 1,
                    border: "none",
                    background: "transparent",
                    padding: "7px 0",
                    fontSize: 12,
                    color: "#333",
                    outline: "none",
                  }}
                />
                {signSearch && (
                  <button
                    type="button"
                    onClick={() => setSignSearch("")}
                    style={{ background: "none", border: "none", cursor: "pointer", color: "#aaa", fontSize: 13, padding: 0 }}
                  >✕</button>
                )}
              </div>
            </div>

            {/* ── Sign grid ── */}
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "8px 8px 12px" }}>
              {filteredSigns.length === 0 ? (
                <div style={{ textAlign: "center", color: "#aaa", fontSize: 12, padding: "20px 0" }}>No signs found</div>
              ) : (
                <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
                  {filteredSigns.map((s) => {
                    const active = selectedSignCode === s.code;
                    return (
                      <button
                        key={normalizeSignCode(s.code)}
                        type="button"
                        title={normalizeSignCode(s.code)}
                        onClick={() => { openSignsTool(); setSelectedSignCode(s.code); }}
                        style={{
                          display: "flex",
                          flexDirection: "column",
                          alignItems: "center",
                          gap: 4,
                          padding: "6px 2px",
                          border: active ? "2px solid #f97316" : "1.5px solid #ebebeb",
                          borderRadius: 8,
                          background: active ? "#fff7ed" : "#fff",
                          cursor: "pointer",
                          transition: "border-color 0.15s",
                        }}
                      >
                        <img
                          src={s.src}
                          alt={normalizeSignCode(s.code)}
                          style={{ width: 36, height: 36, objectFit: "contain" }}
                        />
                        <span style={{ fontSize: 9, fontWeight: 600, color: active ? "#f97316" : "#555", lineHeight: 1.2, textAlign: "center" }}>
                          {normalizeSignCode(s.code)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

          </div>
        )}

        {/* ─────────────────── ARROW PANEL ─────────────────── */}
        {arrowPanelOpen && activeTab === "Plan Elements" && (
          <div className="no-print" style={{
            position: "absolute",
            top: 12,
            bottom: 20,
            left: 12,
            width: 200,
            background: "#fff",
            border: "1px solid #e0e0e0",
            borderRadius: 12,
            boxShadow: "0 4px 20px rgba(0,0,0,0.12)",
            zIndex: 50,
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
          }}>
            {/* Header */}
            <div style={{
              display: "flex", alignItems: "center",
              padding: "10px 12px 8px", borderBottom: "1px solid #f0f0f0", flexShrink: 0,
            }}>
              <span style={{ fontWeight: 700, fontSize: 13, color: "#111", flex: 1 }}>Arrow Boards</span>
              <button type="button" onClick={closeArrowPanel} style={{
                background: "none", border: "none", cursor: "pointer",
                fontSize: 16, color: "#999", lineHeight: 1, padding: "0 2px",
              }}>✕</button>
            </div>

            {/* Icon-only grid (no labels) */}
            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px 8px 12px" }}>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: 8 }}>
                {ARROW_ITEMS.map((item) => {
                  const active = selectedArrowId === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => { openArrowTool(); setSelectedArrowId(item.id); }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        padding: 8,
                        border: active ? "2px solid #f97316" : "1.5px solid #ebebeb",
                        borderRadius: 10,
                        background: active ? "#fff7ed" : "#fff",
                        cursor: "pointer",
                        transition: "border-color 0.15s",
                        aspectRatio: "1.2",
                      }}
                    >
                      <img
                        src={item.src}
                        alt={item.id}
                        style={{ width: "100%", height: "100%", objectFit: "contain" }}
                        draggable={false}
                      />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ===== Roads Panel ===== */}
        {roadsPanelOpen && activeTab === "Plan Elements" && (
          <div className="no-print" style={{
            position: "absolute", top: 12, bottom: 20, left: 12, width: 220,
            background: "#fff", border: "1px solid #e0e0e0", borderRadius: 12,
            boxShadow: "0 4px 20px rgba(0,0,0,0.12)", zIndex: 50,
            display: "flex", flexDirection: "column", overflow: "hidden",
          }}>
            <div style={{
              display: "flex", alignItems: "center",
              padding: "10px 12px 8px", borderBottom: "1px solid #f0f0f0", flexShrink: 0,
            }}>
              <span style={{ fontWeight: 700, fontSize: 13, color: "#111", flex: 1 }}>Roads</span>
              <button type="button" onClick={closeRoadsPanel} style={{
                background: "none", border: "none", cursor: "pointer",
                fontSize: 16, color: "#999", lineHeight: 1, padding: "0 2px",
              }}>✕</button>
            </div>

            <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: "10px 10px 12px" }}>
              {/* Road type selector */}
              <div style={{ fontSize: 11, fontWeight: 700, color: "#666", marginBottom: 8, textTransform: "uppercase", letterSpacing: 0.5 }}>Road Type</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 14 }}>
                {ROAD_TYPES.map((rt) => {
                  const active = selectedRoadType === rt.id;
                  return (
                    <button key={rt.id} type="button"
                      onClick={() => { setSelectedRoadType(rt.id); setSelectedRoadMarkingType(null); setSelectedRoadMarkingId(null); }}
                      style={{
                        display: "flex", alignItems: "center", gap: 10,
                        padding: "7px 10px",
                        border: active ? "2px solid #1e3a5f" : "1.5px solid #e5e5e5",
                        borderRadius: 8, background: active ? "#f0f4ff" : "#fff",
                        cursor: "pointer", textAlign: "left",
                      }}>
                      {/* Road marking preview */}
                      <div style={{ width: 36, height: 20, background: "#4a4a4a", borderRadius: 3, flexShrink: 0, position: "relative", overflow: "hidden" }}>
                        {/* edge lines */}
                        <div style={{ position: "absolute", top: 0, left: 0, right: 0, height: 2, background: "#fff" }} />
                        <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 2, background: "#fff" }} />
                        {/* center marking */}
                        {rt.id === "one_way" && (
                          <div style={{ position: "absolute", top: "50%", left: 2, right: 2, height: 2, marginTop: -1, background: "#fff", opacity: 0.6,
                            backgroundImage: "linear-gradient(90deg,#fff 60%,transparent 60%)", backgroundSize: "8px 2px" }} />
                        )}
                        {rt.id === "two_way_dashed" && (
                          <div style={{ position: "absolute", top: "50%", left: 2, right: 2, height: 2, marginTop: -1,
                            backgroundImage: "linear-gradient(90deg,#fff 60%,transparent 60%)", backgroundSize: "8px 2px" }} />
                        )}
                        {(rt.id === "two_way_solid_yellow" || rt.id === "two_way_dashed_yellow") && (
                          <div style={{ position: "absolute", top: "50%", left: 2, right: 2, height: 2, marginTop: -1, background: rt.id === "two_way_dashed_yellow" ? "none" : "#f5c518",
                            backgroundImage: rt.id === "two_way_dashed_yellow" ? "linear-gradient(90deg,#f5c518 60%,transparent 60%)" : "none", backgroundSize: "8px 2px" }} />
                        )}
                        {rt.id === "two_way_double_yellow" && (
                          <>
                            <div style={{ position: "absolute", top: "calc(50% - 2px)", left: 2, right: 2, height: 1.5, background: "#f5c518" }} />
                            <div style={{ position: "absolute", top: "calc(50% + 1px)", left: 2, right: 2, height: 1.5, background: "#f5c518" }} />
                          </>
                        )}
                        {rt.id === "multi_lane" && (
                          <>
                            <div style={{ position: "absolute", top: "33%", left: 2, right: 2, height: 1.5, background: "#fff", opacity: 0.5,
                              backgroundImage: "linear-gradient(90deg,#fff 60%,transparent 60%)", backgroundSize: "6px 1px" }} />
                            <div style={{ position: "absolute", top: "66%", left: 2, right: 2, height: 1.5, background: "#fff", opacity: 0.5,
                              backgroundImage: "linear-gradient(90deg,#fff 60%,transparent 60%)", backgroundSize: "6px 1px" }} />
                          </>
                        )}
                      </div>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, color: "#111" }}>{rt.label}</div>
                        <div style={{ fontSize: 10, color: "#888" }}>{rt.defaultWidth}m wide · {rt.lanes} lane{rt.lanes > 1 ? "s" : ""}</div>
                      </div>
                    </button>
                  );
                })}
              </div>


              {selectedRoadId && (() => {
                // Selected road properties editor
                const selRoad = roads.find(r => r.id === selectedRoadId);
                if (!selRoad) return null;
                const rt = ROAD_TYPES.find(x => x.id === selRoad.type) ?? ROAD_TYPES[0];
                return (
                  <div style={{ background: "#f0f4ff", border: "1px solid #c7d5f5", borderRadius: 8, padding: "10px 12px", marginBottom: 6 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: "#1e3a5f", marginBottom: 8 }}>Edit: {rt.label}</div>
                    <div style={{ fontSize: 11, color: "#666", marginBottom: 6 }}>Width (metres)</div>
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 10 }}>
                      <button type="button"
                        onClick={() => { pushHistory(); setRoads(prev => prev.map(r => { if (r.id !== selectedRoadId) return r; const w = Math.max(1.5, Math.round((r.widthMeters - 0.5) * 10) / 10); return { ...r, widthMeters: w, poly: computeRoadPolygon(r.edge, w) }; })); }}
                        style={{ width: 28, height: 28, border: "1px solid #ccc", borderRadius: 6, cursor: "pointer", fontSize: 16, background: "#fff" }}>−</button>
                      <input
                        type="number" min="1.5" max="40" step="0.1"
                        value={editingRoadWidth || String(selRoad.widthMeters)}
                        onFocus={() => setEditingRoadWidth(String(selRoad.widthMeters))}
                        onChange={(e) => setEditingRoadWidth(e.target.value)}
                        onBlur={() => {
                          const w = parseFloat(editingRoadWidth);
                          if (!isNaN(w) && w >= 1.5 && w <= 40) { const rw = Math.round(w * 10) / 10; pushHistory(); setRoads(prev => prev.map(r => r.id === selectedRoadId ? { ...r, widthMeters: rw, poly: computeRoadPolygon(r.edge, rw) } : r)); }
                          setEditingRoadWidth("");
                        }}
                        style={{ width: 60, padding: "4px 6px", border: "1px solid #ccc", borderRadius: 6, fontSize: 13, textAlign: "center" }}
                      />
                      <button type="button"
                        onClick={() => { pushHistory(); setRoads(prev => prev.map(r => { if (r.id !== selectedRoadId) return r; const w = Math.min(40, Math.round((r.widthMeters + 0.5) * 10) / 10); return { ...r, widthMeters: w, poly: computeRoadPolygon(r.edge, w) }; })); }}
                        style={{ width: 28, height: 28, border: "1px solid #ccc", borderRadius: 6, cursor: "pointer", fontSize: 16, background: "#fff" }}>+</button>
                      <span style={{ fontSize: 11, color: "#888" }}>m</span>
                    </div>
                    <div style={{ fontSize: 11, color: "#666", marginBottom: 4 }}>
                      Drag the orange ↔ handle on map to resize, or drag vertices to reshape
                    </div>
                    <button type="button"
                      onClick={() => { pushHistory(); setRoads(prev => prev.filter(r => r.id !== selectedRoadId)); setSelectedRoadId(null); }}
                      style={{ width: "100%", padding: "6px 0", background: "#fff5f5", color: "#dc2626", border: "1.5px solid #fca5a5", borderRadius: 8, cursor: "pointer", fontSize: 12, fontWeight: 700, marginTop: 4 }}>
                      Delete Road
                    </button>
                  </div>
                );
              })() || (
                <div style={{ background: "#f8f9fa", borderRadius: 8, padding: "10px 12px", fontSize: 11, color: "#666", lineHeight: 1.5 }}>
                  <div style={{ fontWeight: 700, color: "#444", marginBottom: 4 }}>How to draw:</div>
                  <div>1. Select road type above</div>
                  <div>2. Click on the map to place vertices</div>
                  <div>3. Double-click to finish</div>
                  <div style={{ marginTop: 6, color: "#888" }}>Click a placed road to select and edit it</div>
                </div>
              )}

              {/* List of placed roads */}
              {roads.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "#666", marginBottom: 6, textTransform: "uppercase", letterSpacing: 0.5 }}>Placed Roads</div>
                  {roads.map((r) => {
                    const rt = ROAD_TYPES.find(x => x.id === r.type) ?? ROAD_TYPES[0];
                    return (
                      <div key={r.id} style={{
                        display: "flex", alignItems: "center", gap: 8, padding: "6px 8px",
                        border: selectedRoadId === r.id ? "1.5px solid #1e3a5f" : "1px solid #eee",
                        borderRadius: 8, background: selectedRoadId === r.id ? "#f0f4ff" : "#fff",
                        marginBottom: 4, cursor: "pointer",
                      }} onClick={() => setSelectedRoadId(selectedRoadId === r.id ? null : r.id)}>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: 11, fontWeight: 700, color: "#111" }}>{rt.label}</div>
                          <div style={{ fontSize: 10, color: "#888" }}>{r.widthMeters}m</div>
                        </div>
                        <button type="button" title="Toggle arrows"
                          onClick={(ev) => { ev.stopPropagation(); pushHistory(); setRoads((prev) => prev.map(x => x.id === r.id ? { ...x, showArrows: !x.showArrows } : x)); }}
                          style={{ background: r.showArrows ? "#1e3a5f" : "#f0f0f0", color: r.showArrows ? "#fff" : "#666",
                            border: "none", borderRadius: 5, padding: "2px 6px", cursor: "pointer", fontSize: 10, fontWeight: 700 }}>
                          ↑
                        </button>
                        <button type="button" title="Delete road"
                          onClick={(ev) => { ev.stopPropagation(); pushHistory(); setRoads((prev) => prev.filter(x => x.id !== r.id)); if (selectedRoadId === r.id) setSelectedRoadId(null); }}
                          style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", fontSize: 14, padding: "0 2px" }}>
                          ×
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ===== AI Draft Banner ===== */}
        {aiSetup && !aiDismissed && <AiBanner
          aiSetup={aiSetup}
          aiGenerating={aiGenerating}
          aiGenError={aiGenError}
          aiAnswers={aiAnswers}
          setAiAnswers={setAiAnswers}
          onGenerate={handleGenerateAiDraft}
          onDismiss={() => { setAiDismissed(true); localStorage.removeItem("tmp_ai_setup"); }}
        />}

        {/* ===== Map wrapper (relative) so Title Boxes can be absolute above it ===== */}
 <div
  ref={exportOverlayRef}
  style={{
    position: "relative",
    flex: 1,
    minHeight: 0,
    height: "100%",
    overflow: "hidden",
  }}
>

         {isLoaded && (
  <div
    ref={mapHostRef}
    style={{ position: "relative", width: "100%", height: "100%", zIndex: 1, overflow: "hidden" }}
  >
    <GoogleMap 

              mapContainerStyle={{ width: "100%", height: "100%", cursor: mapCursor }}
              
               center={mapView.center}
               zoom={mapView.zoom}
               mapTypeId={mapLayer}
              key={mapKey}


              onLoad={(map) => {
                mapRef.current = map;
                setMapReady(true);
// ===== Fix: map blank until reload (route navigation sizing issue) =====
const kickResize = () => {
  try { window.google?.maps?.event?.trigger?.(map, "resize"); } catch {}
  const c = map.getCenter?.();
  if (c) map.panTo(c);
};

requestAnimationFrame(kickResize);
setTimeout(kickResize, 60);
setTimeout(kickResize, 180);
setTimeout(kickResize, 400);

// Also once after first idle
try {
  window.google?.maps?.event?.addListenerOnce?.(map, "idle", kickResize);
} catch {}

                // keep React state in sync with actual map camera (prevents snapping)
              map.addListener("idle", () => {
  const c = map.getCenter?.();
  const z = map.getZoom?.();
  if (!c || z == null) return;

  const nextCenter = c.toJSON();
  const prev = lastMapViewRef.current;

  // ✅ tiny tolerance to avoid re-render spam
  const sameCenter =
    prev.center &&
    Math.abs(prev.center.lat - nextCenter.lat) < 1e-10 &&
    Math.abs(prev.center.lng - nextCenter.lng) < 1e-10;

  const sameZoom = prev.zoom === z;

  if (sameCenter && sameZoom) return;

  lastMapViewRef.current = { center: nextCenter, zoom: z };
  setMapView({ center: nextCenter, zoom: z });
});

                // Sync zoom synchronously so CSS dimensions update BEFORE OverlayViewF draw()
                // positions the container — prevents translate(-50%,-50%) drift at high zoom.
                map.addListener("zoom_changed", () => {
                  const z = map.getZoom?.();
                  if (z == null) return;
                  flushSync(() => {
                    setMapView((prev) => (prev?.zoom === z ? prev : { ...prev, zoom: z }));
                  });
                });


                ensureProjectionOverlay(map);
                // ✅ Fix occasional blank map on first load (after route navigation)
setTimeout(() => {
  try {
    window.google?.maps?.event?.trigger?.(map, "resize");
  } catch {}
  const c = map.getCenter?.();
  if (c) map.panTo(c);
  map.setZoom(map.getZoom?.() ?? 18);
}, 50);

                // Create default page frame when entering editor
setTimeout(() => {
  setPageFrameBounds((prev) => {
    if (prev) return prev;
    return prev; // keep null; we'll init below
  });
  initPageFrameRect();
}, 0);
try {
  window.google?.maps?.event?.addListenerOnce?.(map, "idle", () => {
    try { window.google?.maps?.event?.trigger?.(map, "resize"); } catch {}
  });
} catch {}
setTimeout(() => {
  try { window.google?.maps?.event?.trigger?.(map, "resize"); } catch {}
  const c = map.getCenter?.();
  if (c) map.panTo(c);
}, 0);

setTimeout(() => {
  try { window.google?.maps?.event?.trigger?.(map, "resize"); } catch {}
  const c = map.getCenter?.();
  if (c) map.panTo(c);
}, 250);

              }}

              
              onMouseDown={onMapMouseDown}
              onClick={onMapClick}
              onMouseMove={onMapMouseMove}
              onDblClick={onMapDblClick}
              onRightClick={onMapRightClick}

              options={{
                disableDefaultUI: true,
                clickableIcons: false,
                tilt: 0,
                draggable: false,              // ✅ no mouse drag pan
                scrollwheel: false,            // ✅ no mouse wheel zoom
                keyboardShortcuts: false,      // ✅ no +/- zoom by keyboard
                gestureHandling: "none",       // ✅ no trackpad/gesture pan/zoom
                minZoom: 10,
                maxZoom: 22,
                isFractionalZoomEnabled: true,
                disableDoubleClickZoom: true,

                
                draggableCursor:
  (uiDrag?.type === "moveSign" || uiDrag?.type === "rotateSign" || uiDrag?.type === "resizeSign")
    ? "grabbing"
    : (uiDrag?.type === "resizeExportArea" || uiDrag?.type === "moveExportArea")
      ? "grabbing"
    : signHoveredId
      ? "pointer"
      : (activeTool || isConesToolActive || isMeasToolActive || isSignsToolActive)
        ? "crosshair"
        : mapCursor,

draggingCursor:
  (uiDrag?.type === "moveSign" || uiDrag?.type === "rotateSign" || uiDrag?.type === "resizeSign")
    ? "grabbing"
    : (uiDrag?.type === "resizeExportArea" || uiDrag?.type === "moveExportArea")
      ? "grabbing"
    : signHoveredId
      ? "pointer"
      : (activeTool === "roads")
        ? "crosshair"
        : (activeTool || isConesToolActive || isMeasToolActive || isSignsToolActive)
        ? "crosshair"
        : mapCursor,

              }}
            >
                
                
              {/* ========================= IMPORTED AERIAL (no visible page frame box) ========================= */}
              {pageFrameBounds && projectionReady && !exportMode && (() => {
                const r = boundsToRectPx(pageFrameBounds);
                if (!r || r.w < 10 || r.h < 10) return null;
                const centerLat = (pageFrameBounds.nw.lat + pageFrameBounds.se.lat) / 2;
                const centerLng = (pageFrameBounds.nw.lng + pageFrameBounds.se.lng) / 2;
                const centerPos = { lat: centerLat, lng: centerLng };

                return (
                  <>
                    {/* Aerial image goes in a lower pane so all cones/lines/signs remain visible above it */}
                    {importedAerial?.dataUrl && (
                      <OverlayViewF position={centerPos} mapPaneName="overlayLayer">
                        <div
                          style={{
                            transform: "translate(-50%, -50%)",
                            width: r.w,
                            height: r.h,
                            position: "relative",
                            boxSizing: "border-box",
                            pointerEvents: "none",
                            zIndex: 1,
                          }}
                        >
                          <img
                            src={importedAerial.dataUrl}
                            alt="Imported aerial"
                            style={{
                              position: "absolute",
                              inset: 0,
                              width: "100%",
                              height: "100%",
                              objectFit: "cover",
                              filter: "brightness(0.96)",
                              pointerEvents: "none",
                            }}
                          />
                        </div>
                      </OverlayViewF>
                    )}
                  </>
                );
              })()}
              {/* ========================= CONES: committed ========================= */}
              {conesFeatures.map((f) => {
                const isSelCone   = selectedConeId === f.id;
                const coneClickOk = (!activeTool || activeTool === "cones") && !conesIsDrawing;

                // Shared: invisible wide hit-area polyline for click-to-select & right-click
                const hitPolyline = (
                  <PolylineF
                    key={`${f.id}_hit`}
                    path={f.path}
                    options={{ strokeOpacity: 0, strokeWeight: 24, clickable: coneClickOk, zIndex: 36 }}
                    onMouseDown={(e) => {
                      if (!coneClickOk) return;
                      e.domEvent?.preventDefault?.();
                      e.domEvent?.stopPropagation?.();
                      selectConeForEdit(f.id);
                    }}
                    onRightClick={(e) => {
                      e.domEvent?.preventDefault?.();
                      e.domEvent?.stopPropagation?.();
                      selectConeForEdit(f.id);
                      openSelectionMenu(e.domEvent?.clientX ?? 0, e.domEvent?.clientY ?? 0, "cones", f.id, f.typeId);
                    }}
                  />
                );

                // Shared: purple glow behind the path when selected
                const selGlow = isSelCone && (
                  <PolylineF
                    key={`${f.id}_glow`}
                    path={f.path}
                    options={{ strokeColor: "#7C3AED", strokeOpacity: 0.30, strokeWeight: 10, clickable: false, zIndex: 29 }}
                  />
                );

                // Shared: draggable white/purple vertex handles
                // Uses pointer capture so drag is tracked synchronously — no useEffect timing gap.
                const vtxHandleStyle = {
                  transform: "translate(-50%, -50%)",
                  width: 12, height: 12,
                  background: "#fff",
                  border: "2px solid #7C3AED",
                  borderRadius: "50%",
                  cursor: "grab",
                  pointerEvents: "auto",
                  boxShadow: "0 1px 4px rgba(0,0,0,0.28)",
                  zIndex: 50,
                  userSelect: "none",
                  touchAction: "none",
                };
                const vertexHandles = (isSelCone && coneClickOk)
                  ? f.path.map((pt, i) => (
                      <OverlayViewF key={`${f.id}_vtx_${i}`} position={pt} mapPaneName="overlayMouseTarget">
                        <div
                          style={vtxHandleStyle}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            coneSelectionGuardRef.current = true;
                            lockMapInteractions(true);
                            const coneId = f.id;
                            const ptIdx = i;
                            function onMove(ev) {
                              const curPx = clientToDivPx(ev.clientX, ev.clientY);
                              if (!curPx) return;
                              const newPos = pxToLatLng(curPx);
                              if (!newPos) return;
                              setConesFeatures((prev) =>
                                prev.map((cone) => {
                                  if (cone.id !== coneId) return cone;
                                  const np = [...cone.path];
                                  np[ptIdx] = newPos;
                                  return { ...cone, path: np };
                                })
                              );
                            }
                            function onUp() {
                              window.removeEventListener("mousemove", onMove);
                              window.removeEventListener("mouseup", onUp);
                              window.removeEventListener("pointerup", onUp);
                              coneSelectionGuardRef.current = false;
                              lockMapInteractions(false);
                              pushHistory();
                            }
                            window.addEventListener("mousemove", onMove);
                            window.addEventListener("mouseup", onUp);
                            window.addEventListener("pointerup", onUp);
                          }}
                        />
                      </OverlayViewF>
                    ))
                  : null;

                // Midpoint handles: semi-transparent circles between vertices.
                // mousedown inserts a new vertex and immediately starts dragging it.
                const midHandleStyle = {
                  transform: "translate(-50%, -50%)",
                  width: 8, height: 8,
                  background: "#e9d5ff",
                  border: "1.5px solid #7C3AED",
                  borderRadius: "50%",
                  cursor: "pointer",
                  pointerEvents: "auto",
                  opacity: 0.75,
                  boxShadow: "0 1px 3px rgba(0,0,0,0.18)",
                  zIndex: 49,
                  userSelect: "none",
                };
                const midpointHandles = (isSelCone && coneClickOk && f.path.length >= 2)
                  ? f.path.slice(0, -1).map((pt, i) => {
                      const mid = midpointLatLng(pt, f.path[i + 1]);
                      return (
                        <OverlayViewF key={`${f.id}_mid_${i}`} position={mid} mapPaneName="overlayMouseTarget">
                          <div
                            style={midHandleStyle}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              coneSelectionGuardRef.current = true;
                              lockMapInteractions(true);
                              const coneId = f.id;
                              const newPtIdx = i + 1;
                              // Insert the new vertex immediately
                              setConesFeatures((prev) =>
                                prev.map((cone) => {
                                  if (cone.id !== coneId) return cone;
                                  const np = [...cone.path];
                                  np.splice(newPtIdx, 0, { lat: mid.lat, lng: mid.lng });
                                  return { ...cone, path: np };
                                })
                              );
                              function onMove(ev) {
                                const curPx = clientToDivPx(ev.clientX, ev.clientY);
                                if (!curPx) return;
                                const newPos = pxToLatLng(curPx);
                                if (!newPos) return;
                                setConesFeatures((prev) =>
                                  prev.map((cone) => {
                                    if (cone.id !== coneId) return cone;
                                    const np = [...cone.path];
                                    np[newPtIdx] = newPos;
                                    return { ...cone, path: np };
                                  })
                                );
                              }
                              function onUp() {
                                window.removeEventListener("mousemove", onMove);
                                window.removeEventListener("mouseup", onUp);
                                window.removeEventListener("pointerup", onUp);
                                coneSelectionGuardRef.current = false;
                                lockMapInteractions(false);
                                pushHistory();
                              }
                              window.addEventListener("mousemove", onMove);
                              window.addEventListener("mouseup", onUp);
                              window.addEventListener("pointerup", onUp);
                            }}
                          />
                        </OverlayViewF>
                      );
                    })
                  : null;

                if (f.typeId === "barrier") return (
                  <React.Fragment key={f.id}>
                    {hitPolyline}
                    {selGlow}
                    <BarrierPolyline path={f.path} />
                    {midpointHandles}
                    {vertexHandles}
                  </React.Fragment>
                );

                if (f.typeId === "ped_tape") return (
                  <React.Fragment key={f.id}>
                    {hitPolyline}
                    {selGlow}
                    <PedTapePolyline path={f.path} />
                    {midpointHandles}
                    {vertexHandles}
                  </React.Fragment>
                );

                const markers = projectionReady ? sampleConesMarkersForPath(f.path, f.typeId) : [];
                return (
                  <React.Fragment key={f.id}>
                    {hitPolyline}
                    {selGlow}
                    {markers.map((pos, idx) => (
                      <OverlayViewF key={`${f.id}_${idx}`} position={pos} mapPaneName="overlayMouseTarget">
                        {/* When selectable: the marker itself is the click target (OverlayViewF sits above
                            the map canvas in the DOM, so an invisible hit-polyline beneath it never fires).
                            When not selectable: keep pointer-events none so the marker is fully transparent. */}
                        <div
                          style={{
                            transform: "translate(-50%, -50%)",
                            pointerEvents: coneClickOk ? "auto" : "none",
                            filter: fx.shadow,
                            opacity: fx.ghost,
                            cursor: coneClickOk ? "pointer" : undefined,
                          }}
                          onMouseDown={(e) => {
                            if (!coneClickOk) return;
                            e.preventDefault();
                            e.stopPropagation();
                            selectConeForEdit(f.id);
                          }}
                        >
                          <MarkerVisual typeId={f.typeId} strokeScale={fx.strokeScale} scale={elementScale} />
                        </div>
                      </OverlayViewF>
                    ))}
                    {midpointHandles}
                    {vertexHandles}
                  </React.Fragment>
                );
              })}
              {/* =========================
    Roads (drawn) — rendered below all other elements
========================= */}
{roads.map((road) => {
  if (!road.edge || road.edge.length < 2) return null;
  // poly is authoritative when stored; fall back to edge+width for legacy roads
  const poly = road.poly ?? computeRoadPolygon(road.edge, road.widthMeters);
  const polyN = Math.floor(poly.length / 2);
  // Derive edges and center from poly
  const edge1 = poly.slice(0, polyN);
  const edge2 = poly.slice(polyN).reverse();
  const center = edge1.map((v, i) => ({
    lat: (v.lat + edge2[i].lat) / 2,
    lng: (v.lng + edge2[i].lng) / 2,
  }));
  const isSelected = selectedRoadId === road.id;

  // Center line options by road type
  let centerLines = null;
  const basePolyOpts = { geodesic: true, clickable: false, zIndex: 3 };

  if (road.type === "one_way") {
    // no center line, just edge lines
  } else if (road.type === "two_way_dashed") {
    centerLines = [(
      <PolylineF key="c" path={center} options={{
        ...basePolyOpts, strokeColor: "#fff", strokeWeight: 2, strokeOpacity: 0,
        icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: "#fff", strokeOpacity: 1, scale: 4 }, offset: "0", repeat: "24px" }],
      }} />
    )];
  } else if (road.type === "two_way_solid_yellow") {
    centerLines = [(
      <PolylineF key="c" path={center} options={{ ...basePolyOpts, strokeColor: "#f5c518", strokeWeight: 2.5, strokeOpacity: 1 }} />
    )];
  } else if (road.type === "two_way_double_yellow") {
    const innerOff = perpOffsetEdge(center, 0.3, 1);
    const outerOff = perpOffsetEdge(center, 0.3, -1);
    centerLines = [
      <PolylineF key="c1" path={innerOff} options={{ ...basePolyOpts, strokeColor: "#f5c518", strokeWeight: 2, strokeOpacity: 1 }} />,
      <PolylineF key="c2" path={outerOff} options={{ ...basePolyOpts, strokeColor: "#f5c518", strokeWeight: 2, strokeOpacity: 1 }} />,
    ];
  } else if (road.type === "two_way_dashed_yellow") {
    centerLines = [(
      <PolylineF key="c" path={center} options={{
        ...basePolyOpts, strokeColor: "#f5c518", strokeWeight: 2.5, strokeOpacity: 0,
        icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: "#f5c518", strokeOpacity: 1, scale: 3.5 }, offset: "0", repeat: "18px" }],
      }} />
    )];
  } else if (road.type === "multi_lane") {
    const q1 = edge1.map((v, i) => ({ lat: v.lat * 0.75 + edge2[i].lat * 0.25, lng: v.lng * 0.75 + edge2[i].lng * 0.25 }));
    const q3 = edge1.map((v, i) => ({ lat: v.lat * 0.25 + edge2[i].lat * 0.75, lng: v.lng * 0.25 + edge2[i].lng * 0.75 }));
    centerLines = [
      <PolylineF key="c" path={center} options={{ ...basePolyOpts, strokeColor: "#f5c518", strokeWeight: 2, strokeOpacity: 1 }} />,
      <PolylineF key="q1" path={q1} options={{ ...basePolyOpts, strokeColor: "#fff", strokeWeight: 1.5, strokeOpacity: 0,
        icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: "#fff", strokeOpacity: 1, scale: 3 }, offset: "0", repeat: "16px" }] }} />,
      <PolylineF key="q3" path={q3} options={{ ...basePolyOpts, strokeColor: "#fff", strokeWeight: 1.5, strokeOpacity: 0,
        icons: [{ icon: { path: "M 0,-1 0,1", strokeColor: "#fff", strokeOpacity: 1, scale: 3 }, offset: "0", repeat: "16px" }] }} />,
    ];
  }

  // Direction arrows along center (every ~30m along path)
  let arrowMarkers = null;
  if (road.showArrows) {
    const arrowPath = [];
    for (let i = 0; i < center.length - 1; i++) {
      const a = center[i], b = center[i+1];
      const dx = (b.lng - a.lng) * Math.cos(a.lat * Math.PI / 180) * 111320;
      const dy = (b.lat - a.lat) * 111320;
      const dist = Math.sqrt(dx*dx + dy*dy);
      if (dist > 15) {
        arrowPath.push({ lat: (a.lat+b.lat)/2, lng: (a.lng+b.lng)/2 });
      }
    }
    arrowMarkers = (
      <PolylineF path={center} options={{
        ...basePolyOpts, strokeOpacity: 0,
        icons: [{
          icon: { path: window.google?.maps?.SymbolPath?.FORWARD_OPEN_ARROW ?? "M 0,0 -1,-2.5 0,-1 1,-2.5 z",
            strokeColor: "#fff", strokeWeight: 2, scale: 3, fillOpacity: 0 },
          repeat: "50px", offset: "25px",
        }],
      }} />
    );
  }

  return (
    <React.Fragment key={road.id}>
      <PolygonF
        path={poly}
        options={{
          fillColor: "#4a4a4a",
          fillOpacity: isSelected ? 0.97 : 0.93,
          strokeOpacity: 0,
          zIndex: 1,
          clickable: activeTool === "roads" && !roadIsDrawing && !selectedRoadMarkingType,
        }}
        onClick={() => {
          if (activeTool === "roads" && !roadIsDrawing && !selectedRoadMarkingType) {
            roadPolygonClickGuardRef.current = true;
            setSelectedRoadId(isSelected ? null : road.id);
          }
        }}
        onRightClick={() => {
          setSelectedRoadId(null);
        }}
      />
      {/* edge lines (white) */}
      <PolylineF path={edge1} options={{ ...basePolyOpts, strokeColor: "#fff", strokeWeight: 1.5, strokeOpacity: 0.8, zIndex: 2 }} />
      <PolylineF path={edge2} options={{ ...basePolyOpts, strokeColor: "#fff", strokeWeight: 1.5, strokeOpacity: 0.8, zIndex: 2 }} />
      {/* center markings */}
      {centerLines}
      {arrowMarkers}
      {/* Vertex handles — all poly corners, only when selected */}
      {isSelected && activeTool === "roads" && !roadIsDrawing && poly.map((v, vi) => (
        <OverlayViewF key={`vh-${vi}`} position={v} mapPaneName="overlayMouseTarget">
          <div
            style={{
              width: 14, height: 14, background: "#fff", border: "2.5px solid #1e3a5f",
              borderRadius: "50%", transform: "translate(-50%,-50%)", cursor: "grab",
              boxShadow: "0 1px 4px rgba(0,0,0,0.35)",
            }}
            onPointerDown={(ev) => {
              if (ev.button !== 0) return;
              ev.stopPropagation();
              ev.preventDefault();
              lockMapInteractions(true);
              setUiDrag({ type: "moveRoadVertex", roadId: road.id, vi });
            }}
          />
        </OverlayViewF>
      ))}
      {/* Width handle at midpoint of offset edge */}
      {isSelected && activeTool === "roads" && !roadIsDrawing && (() => {
        const offEdge = perpOffsetEdge(road.edge, road.widthMeters, 1);
        const mid = offEdge[Math.floor(offEdge.length / 2)];
        if (!mid) return null;
        return (
          <OverlayViewF position={mid} mapPaneName="overlayMouseTarget">
            <div
              title="Drag to resize width"
              style={{
                width: 18, height: 18, background: "#f97316", border: "2.5px solid #fff",
                borderRadius: 4, transform: "translate(-50%,-50%)", cursor: "ew-resize",
                boxShadow: "0 1px 4px rgba(0,0,0,0.35)", display: "flex", alignItems: "center", justifyContent: "center",
                fontSize: 9, color: "#fff", fontWeight: 900, userSelect: "none",
              }}
              onPointerDown={(ev) => {
                if (ev.button !== 0) return;
                ev.stopPropagation();
                ev.preventDefault();
                lockMapInteractions(true);
                setUiDrag({ type: "resizeRoadWidth", roadId: road.id, startWidth: road.widthMeters });
              }}
            >↔</div>
          </OverlayViewF>
        );
      })()}
    </React.Fragment>
  );
})}

{/* Road click-to-place draft preview */}
{roadIsDrawing && roadVerticesState.length >= 1 && (() => {
  const pts = roadHoverPoint ? [...roadVerticesState, roadHoverPoint] : roadVerticesState;
  const roadType = ROAD_TYPES.find(r => r.id === selectedRoadType) ?? ROAD_TYPES[0];
  return (
    <>
      {pts.length >= 2 && (
        <PolygonF
          path={computeRoadPolygon(pts, roadType.defaultWidth)}
          options={{ fillColor: "#4a4a4a", fillOpacity: 0.6, strokeColor: "#f97316", strokeWeight: 2, strokeOpacity: 0.8, zIndex: 9998, clickable: false }}
        />
      )}
      <PolylineF
        path={pts}
        options={{ strokeColor: "#f97316", strokeWeight: 2.5, strokeOpacity: 0.9, geodesic: true, zIndex: 9999, clickable: false }}
      />
      {/* vertex dots */}
      {roadVerticesState.map((v, i) => (
        <OverlayViewF key={i} position={v} mapPaneName="overlayMouseTarget">
          <div style={{ width: 10, height: 10, background: "#f97316", border: "2px solid #fff", borderRadius: "50%", transform: "translate(-50%,-50%)", pointerEvents: "none" }} />
        </OverlayViewF>
      ))}
    </>
  );
})()}


              {/* =========================
    Work Areas (saved)
========================= */}
{workAreas.map((wa) => (
  <PolygonF
    key={wa.id}
    path={wa.path}
    options={{
  ...WORK_AREA_STYLE,

  strokeColor: wa.color || "#00c853",
  fillColor: wa.color || "#00c853",
  fillOpacity: 0.3,

  // ✅ Selection feedback without changing color
  strokeWeight: wa.id === selectedWorkAreaId ? 3 : 2,
  strokeOpacity: wa.id === selectedWorkAreaId ? 1 : 0.9,

  // ✅ drag only when selected; use our custom handles for resize (smoother, no duplicate UI)
  draggable: wa.id === selectedWorkAreaId,
  editable: false,



  // ✅ top when selected
  zIndex: wa.id === selectedWorkAreaId ? 9999 : 10,

  // ✅ when any tool is active (cones, measurements, signs, work area, inserts, etc.), don't select work area — clicks pass through to the tool
  clickable: !activeTool,
}}

    onLoad={(polygon) => {
  polygon.__waId = wa.id;

  // ✅ 1) vertex edit (corner drag)
  polygon.__syncPath = () => {
    const path = polygon.getPath().getArray().map((p) => p.toJSON());
    setWorkAreas((prev) =>
      prev.map((x) => (x.id === polygon.__waId ? { ...x, path } : x))
    );
  };

  polygon.getPath().addListener("set_at", polygon.__syncPath);
  polygon.getPath().addListener("insert_at", polygon.__syncPath);
  polygon.getPath().addListener("remove_at", polygon.__syncPath);

  // ✅ 2) whole-polygon drag (MOVE) — THIS is what stops "copy"
  polygon.__dragEndListener = polygon.addListener("dragend", () => {
    polygon.__syncPath(); // read the new moved path and update SAME id
  });
}}
onUnmount={(polygon) => {
  if (polygon?.__dragEndListener) polygon.__dragEndListener.remove();
  polygon.__syncPath = null;
}}

    
    
    onClick={(e) => {
  if (e.domEvent?.button === 2) return;
  e?.stop?.();
  setSelectedWorkAreaId(wa.id);
  setIsDrawingWorkArea(false);
  setWorkDraft([]);
  setWorkHover(null);
}}
    onRightClick={(e) => {
  e.domEvent?.preventDefault?.();
  e.domEvent?.stopPropagation?.();
  setSelectedWorkAreaId(wa.id);
  openSelectionMenu(e.domEvent?.clientX ?? 0, e.domEvent?.clientY ?? 0, "workArea", wa.id, "workArea");
}}
    onDragEnd={(e) => {
      // after dragging whole polygon, update state
      // polygon path is already updated internally, so we trigger a refresh:
      // (quick trick) re-save from current path on next tick:
      setTimeout(() => {
        // no polygon ref here, but edit listeners will have captured vertex moves.
        // dragging whole polygon doesn't trigger set_at, so we force-save by using event latLng offset isn't easy.
        // If you want perfect drag-save, tell me and I'll add polygon refs map.
      }, 0);
    }}
  />
))}
{/* =========================
    WORK AREA HANDLES (corner + midpoints) – custom pointer drag for smooth resize
========================= */}
{selectedWorkAreaId && window.google && (() => {
  const wa = workAreas.find(x => x.id === selectedWorkAreaId);
  if (!wa || !wa.path || wa.path.length < 2) return null;

  const midLL = (a, b) => ({
    lat: (a.lat + b.lat) / 2,
    lng: (a.lng + b.lng) / 2,
  });

  const isResizing = uiDrag?.type === "resizeWorkArea" && uiDrag?.workAreaId === wa.id;
  const handleStyle = {
    width: 14,
    height: 14,
    borderRadius: "50%",
    background: "#fff",
    border: `2px solid ${wa.color || "#00c853"}`,
    cursor: isResizing ? "grabbing" : "grab",
    pointerEvents: "auto",
    transform: "translate(-50%, -50%)",
    boxShadow: "0 1px 3px rgba(0,0,0,0.2)",
  };
  const hitAreaStyle = {
    position: "absolute",
    left: "50%",
    top: "50%",
    width: 28,
    height: 28,
    marginLeft: -14,
    marginTop: -14,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  };

  const onHandlePointerDown = (handleType, handleIndex, ev) => {
    if (ev.button === 2) return; // right-click: let the window pointerup listener deselect
    ev.preventDefault();
    ev.stopPropagation();
    ev.currentTarget.setPointerCapture?.(ev.pointerId);
    if (!projectionReady) return;
    const startPointerPx = clientToDivPx(ev.clientX, ev.clientY);
    if (!startPointerPx) return;
    // Store exact handle position at drag start (dragged point must follow cursor)
    const startHandleLatLng = handleType === "corner"
      ? { ...wa.path[handleIndex] }
      : midLL(wa.path[handleIndex], wa.path[(handleIndex + 1) % wa.path.length]);
    const startHandlePx = latLngToPx(startHandleLatLng);
    if (!startHandlePx) return;
    lockMapInteractions(true);
    setUiDrag({
      type: "resizeWorkArea",
      workAreaId: wa.id,
      handleType,
      handleIndex,
      startPath: wa.path.map((p) => ({ ...p })),
      startPointerPx,
      startHandlePx,
      startHandleLatLng,
    });
  };

  return (
    <div className="no-print" style={{ display: "contents" }}>
      {wa.path.map((pt, idx) => (
        <OverlayViewF key={`${wa.id}-corner-${idx}`} position={pt} mapPaneName="overlayMouseTarget" zIndex={10000}>
          <div style={hitAreaStyle}>
            <div
              role="button"
              tabIndex={0}
              style={handleStyle}
              onPointerDown={(e) => onHandlePointerDown("corner", idx, e)}
              onKeyDown={(e) => e.key === "Enter" && e.currentTarget.click?.()}
            />
          </div>
        </OverlayViewF>
      ))}
      {wa.path.map((pt, i) => {
        const a = wa.path[i];
        const b = wa.path[(i + 1) % wa.path.length];
        const mid = midLL(a, b);
        return (
          <OverlayViewF key={`${wa.id}-mid-${i}`} position={mid} mapPaneName="overlayMouseTarget" zIndex={10000}>
            <div style={hitAreaStyle}>
              <div
                role="button"
                tabIndex={0}
                style={{ ...handleStyle, width: 12, height: 12, borderWidth: 1.5 }}
                onPointerDown={(e) => onHandlePointerDown("midpoint", i, e)}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.click?.()}
              />
            </div>
          </OverlayViewF>
        );
      })}
    </div>
  );
})()}

{/* =========================
    Work Area (draft preview)
========================= */}
{activeTool === "work_area" &&
  isDrawingWorkArea &&
  !selectedWorkAreaId &&
  workDraft.length > 0 && (

  <>
    {/* Preview polyline (draft points + hover point) */}
    <PolylineF
      path={workHover ? [...workDraft, workHover] : workDraft}
      options={{
        clickable: false,         // ✅ MUST: don't steal clicks
        zIndex: 1,
        strokeColor: workAreaColor,
        strokeOpacity: 1,
        strokeWeight: 3,
        geodesic: false,
      }}
    />

    {/* Optional: show a faint fill once there are 3+ points */}
    {workDraft.length >= 3 && (
      <PolygonF
        path={workDraft}
        options={{
          clickable: false,       // ✅ MUST
          zIndex: 0,
          strokeColor: workAreaColor,
          strokeOpacity: 0.9,
          strokeWeight: 2,
          fillColor: workAreaColor,
          fillOpacity: 0.3,
        }}
      />
    )}
  </>
)}


              {/* CONES: preview */}
              {conesIsDrawing && conesPreviewPath && conesPreviewPath.length >= 2 && (
                <>
                  {selectedConeType === "barrier" && <BarrierPolyline path={conesPreviewPath} preview />}
                  {selectedConeType === "ped_tape" && <PedTapePolyline path={conesPreviewPath} preview />}

                  {selectedConeType !== "barrier" &&
                    selectedConeType !== "ped_tape" &&
                    conesPreviewSamples.map((pos, idx) => (
                      <OverlayViewF key={`cones_preview_${idx}`} position={pos} mapPaneName="overlayMouseTarget">
                        <div
                          style={{
                            transform: "translate(-50%, -50%)",
                            pointerEvents: "none",
                            filter: fx.shadow,
                            opacity: 0.75 * fx.ghost,
                          }}
                        >
                          <MarkerVisual typeId={selectedConeType} strokeScale={fx.strokeScale} scale={elementScale} />
                        </div>
                      </OverlayViewF>
                    ))}
                </>
              )}

              {/* ========================= MEASUREMENTS: committed ========================= */}
              {measurements.map((m) => {
                const path = m.path;
                const isSelected = selectedMeasId === m.id;

                // Invisible wide polyline for click-to-select and right-click menu
                // Not clickable while another tool is active — prevents cursor change on hover
                const measToolActive = !activeTool || activeTool === "measurements";
                const hitLineOptions = {
                  strokeOpacity: 0,
                  strokeWeight: 22,
                  clickable: measToolActive,
                  zIndex: 35,
                };
                // Purple glow shown behind the measurement when selected
                const selLineOptions = {
                  strokeColor: "#7C3AED",
                  strokeOpacity: 0.28,
                  strokeWeight: 10,
                  clickable: false,
                  zIndex: 29,
                };
                // Clicking the line only selects — individual vertex handles do the dragging
                const onHitMouseDown = (e) => {
                  if (measIsDrawing) return;
                  if (activeTool && activeTool !== "measurements") return;
                  e.domEvent?.preventDefault?.();
                  e.domEvent?.stopPropagation?.();
                  setSelectedMeasId(m.id);
                };
                const onHitRightClick = (e) => {
                  if (measIsDrawing) return;
                  if (activeTool && activeTool !== "measurements") return;
                  e.domEvent?.preventDefault?.();
                  e.domEvent?.stopPropagation?.();
                  setSelectedMeasId(m.id);
                  openSelectionMenu(e.domEvent?.clientX ?? 0, e.domEvent?.clientY ?? 0, "measurement", m.id, "measurement");
                };

                // Vertex handle style — small white circle with purple border (same purple as BoxSelectionOverlay)
                const vtxStyle = {
                  transform: "translate(-50%, -50%)",
                  width: 12,
                  height: 12,
                  background: "#fff",
                  border: "2px solid #7C3AED",
                  borderRadius: "50%",
                  cursor: "crosshair",
                  pointerEvents: "auto",
                  boxShadow: "0 1px 4px rgba(0,0,0,0.28)",
                  zIndex: 50,
                  userSelect: "none",
                };

                // Renders draggable vertex handles for every point in the path
                // Hidden while any other drawing tool is active so it can't intercept clicks
                const vertexHandles = (isSelected && (!activeTool || activeTool === "measurements"))
                  ? path.map((pt, i) => (
                      <OverlayViewF key={`${m.id}_vtx_${i}`} position={pt} mapPaneName="overlayMouseTarget">
                        <div
                          style={vtxStyle}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            beginMoveMeasPoint(m.id, i);
                          }}
                        />
                      </OverlayViewF>
                    ))
                  : null;


                if (m.mode === "distance" && path.length >= 2) {
                  const a = path[0];
                  const b = path[path.length - 1];
                  const d = distMetersLL(a, b);
                  if (d < MIN_SEGMENT_METERS) return null;
                  const pxLen = getPixelLen(a, b);
                  const useLeader = pxLen != null && pxLen < 80;
                  const midPt = midpointLatLng(a, b);
                  const { pos: labelPos, rotateDeg } = useLeader
                    ? { ...getSmallDistanceLabelPlacement(a, b, 38), rotateDeg: 0 }
                    : getMeasLabelPlacement(a, b, 6);
                  const displayText = m.labelOverride ?? formatMeters(d);
                  const leaderOpts = {
                    strokeColor: "#111", strokeOpacity: 0.6, strokeWeight: 0.8,
                    clickable: false, zIndex: 29,
                    icons: [{ icon: { path: "M 0,0 0,1", strokeColor: "#111", strokeOpacity: 0.6, scale: 3 }, offset: "100%" }],
                  };
                  return (
                    <React.Fragment key={m.id}>
                      <PolylineF path={[a, b]} options={hitLineOptions} onMouseDown={onHitMouseDown} onRightClick={onHitRightClick} />
                      {isSelected && <PolylineF path={[a, b]} options={selLineOptions} />}
                      <DimensionSegment a={a} b={b} opacity={1} zIndex={30} scale={measureScale} pixelLen={pxLen} />
                      {/* Leader line from midpoint to label when span is short */}
                      {useLeader && <PolylineF path={[midPt, labelPos]} options={leaderOpts} />}
                      <MeasureLabel
                        position={labelPos}
                        text={displayText}
                        fontScale={measureScale}
                        rotateDeg={rotateDeg}
                        isEditing={measEdit?.mid === m.id && measEdit?.segIndex == null}
                        editValue={measEditValue}
                        onEditChange={(v) => setMeasEditValue(v)}
                        onEditCommit={commitEditMeasureLabel}
                        onEditCancel={cancelEditMeasureLabel}
                        onDblClick={() => startEditMeasureLabel(m.id, null, displayText)}
                      />
                      {vertexHandles}
                    </React.Fragment>
                  );
                }

                if (m.mode === "combined" && path.length >= 2) {
                  const segs = [];
                  const leaderOpts = {
                    strokeColor: "#111", strokeOpacity: 0.6, strokeWeight: 0.8,
                    clickable: false, zIndex: 29,
                    icons: [{ icon: { path: "M 0,0 0,1", strokeColor: "#111", strokeOpacity: 0.6, scale: 3 }, offset: "100%" }],
                  };
                  const lastSeg = path.length - 2;
                  for (let i = 0; i < path.length - 1; i++) {
                    const a = path[i];
                    const b = path[i + 1];
                    const d = distMetersLL(a, b);
                    if (d < MIN_SEGMENT_METERS) continue;
                    const pxLen = getPixelLen(a, b);
                    const useLeader = pxLen != null && pxLen < 80;
                    const midPt = midpointLatLng(a, b);
                    const { pos: labelPos, rotateDeg } = useLeader
                      ? { ...getSmallDistanceLabelPlacement(a, b, 38), rotateDeg: 0 }
                      : getMeasLabelPlacement(a, b, 6);
                    const displayText = (m.segOverrides && m.segOverrides[i]) ?? formatMeters(d);
                    segs.push(
                      <React.Fragment key={`${m.id}_seg_${i}`}>
                        <DimensionSegment a={a} b={b} opacity={1} scale={measureScale} pixelLen={pxLen} showTickA={true} showTickB={i === lastSeg} />
                        {useLeader && <PolylineF path={[midPt, labelPos]} options={leaderOpts} />}
                        <MeasureLabel
                          position={labelPos}
                          text={displayText}
                          fontScale={measureScale}
                          rotateDeg={rotateDeg}
                          isEditing={measEdit?.mid === m.id && measEdit?.segIndex === i}
                          editValue={measEditValue}
                          onEditChange={(v) => setMeasEditValue(v)}
                          onEditCommit={commitEditMeasureLabel}
                          onEditCancel={cancelEditMeasureLabel}
                          onDblClick={() => startEditMeasureLabel(m.id, i, displayText)}
                        />
                      </React.Fragment>
                    );
                  }
                  return (
                    <React.Fragment key={m.id}>
                      {/* Invisible hit area — click selects */}
                      <PolylineF path={path} options={hitLineOptions} onMouseDown={onHitMouseDown} onRightClick={onHitRightClick} />
                      {/* Selection glow */}
                      {isSelected && <PolylineF path={path} options={selLineOptions} />}
                      {/* Segment visuals */}
                      {segs}
                      {/* Draggable vertex handles — one per path node */}
                      {vertexHandles}
                    </React.Fragment>
                  );
                }
                return null;
              })}

              {/* MEASUREMENTS: preview */}
              {measIsDrawing && measPreviewPath && measPreviewPath.length >= 2 && (
                <>
                  {measMode === "distance" &&
                    (() => {
                      const a = measPreviewPath[0];
                      const b = measPreviewPath[measPreviewPath.length - 1];
                      const d = distMetersLL(a, b);
                      if (d < MIN_SEGMENT_METERS) return null;
                      const pxLen = getPixelLen(a, b);
                      const useLeader = pxLen != null && pxLen < 80;
                      const midPt = midpointLatLng(a, b);
                      const { pos: labelPos, rotateDeg } = useLeader
                        ? { ...getSmallDistanceLabelPlacement(a, b, 38), rotateDeg: 0 }
                        : getMeasLabelPlacement(a, b, 6);
                      const leaderOpts = { strokeColor: "#111", strokeOpacity: 0.6, strokeWeight: 0.8, clickable: false, zIndex: 29 };
                      return (
                        <>
                          <DimensionSegment a={a} b={b} opacity={1} scale={measureScale} pixelLen={pxLen} />
                          {useLeader && <PolylineF path={[midPt, labelPos]} options={leaderOpts} />}
                          <MeasureLabel position={labelPos} text={formatMeters(d)} fontScale={measureScale} rotateDeg={rotateDeg} />
                        </>
                      );
                    })()}

                  {measMode === "combined" &&
                    (() => {
                      const pts = measPreviewPath;
                      const segs = [];
                      const leaderOpts = { strokeColor: "#111", strokeOpacity: 0.6, strokeWeight: 0.8, clickable: false, zIndex: 29 };
                      const lastSeg = pts.length - 2;
                      for (let i = 0; i < pts.length - 1; i++) {
                        const a = pts[i];
                        const b = pts[i + 1];
                        const d = distMetersLL(a, b);
                        if (d < MIN_SEGMENT_METERS) continue;
                        const pxLen = getPixelLen(a, b);
                        const useLeader = pxLen != null && pxLen < 80;
                        const midPt = midpointLatLng(a, b);
                        const { pos: labelPos, rotateDeg } = useLeader
                          ? { ...getSmallDistanceLabelPlacement(a, b, 38), rotateDeg: 0 }
                          : getMeasLabelPlacement(a, b, 6);
                        segs.push(
                          <React.Fragment key={`meas_preview_seg_${i}`}>
                            <DimensionSegment a={a} b={b} opacity={1} zIndex={30} scale={measureScale} pixelLen={pxLen} showTickA={true} showTickB={i === lastSeg} />
                            {useLeader && <PolylineF path={[midPt, labelPos]} options={leaderOpts} />}
                            <MeasureLabel position={labelPos} text={formatMeters(d)} fontScale={measureScale} rotateDeg={rotateDeg} />
                          </React.Fragment>
                        );
                      }
                      return <>{segs}</>;
                    })()}
                </>
              )}

              {/* ========================= LEGEND BOXES ========================= */}
              {legendBoxes.map((lb) => {
                const isSelected =
                  selectedEntity?.kind === "legend" && selectedEntity.id === lb.id;
                const zRef = lb.zRef ?? ELEMENT_BASE_ZOOM;
                const _nw0 = legendNaturalDims.naturalW0;
                const _wPxLeg = lb.wPx ?? _nw0;
                const kPlan = planElementZoomScale(zRef);
                const _legCssW = scalePxPlanRounded(_wPxLeg, zRef);
                const _canvasH = legendCanvasPixelHeight(legendPlanItems, _wPxLeg, _nw0);
                const _legCssH = Math.round(kPlan * _canvasH);
                const _dataUrl = _legendCanvasUrls[lb.id];
                return (
                  <OverlayViewF key={lb.id} position={lb.pos} mapPaneName="overlayMouseTarget">
                    <div
                      style={{
                        transform: "translate(-50%, -50%)",
                        width: _legCssW,
                        height: _legCssH,
                        position: "relative",
                        cursor: uiDrag?.type === "moveLegend" && uiDrag?.legendId === lb.id ? "grabbing" : "grab",
                        userSelect: "none",
                      }}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        toolElementSelectionGuardRef.current = true;
                        onSelectLegend(lb.id);
                        beginMoveLegend(lb.id, lb.pos, { x: e.clientX, y: e.clientY });
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectLegend(lb.id);
                        openSelectionMenu(e.clientX, e.clientY, "legend", lb.id, "legend");
                      }}
                    >
                      {_dataUrl
                        ? <img src={_dataUrl} alt="Legend" style={{ width: "100%", height: "100%", display: "block", pointerEvents: "none", userSelect: "none" }} />
                        : <div style={{ width: "100%", height: "100%", background: "#fff", border: "1px solid #111", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#999" }}>Legend</div>
                      }
                      {isSelected && (
                        <BoxSelectionOverlay
                          w={_legCssW}
                          h={_legCssH}
                          cornersOnly
                          onBeginResize={(corner, clientPt) =>
                            beginResizeLegend(lb.id, corner, clientPt, {
                              wPx: _wPxLeg,
                              hPx: _canvasH,
                              zRef: lb.zRef ?? ELEMENT_BASE_ZOOM,
                            })
                          }
                        />
                      )}
                    </div>
                  </OverlayViewF>
                );
              })}

              {/* ========================= MANIFEST BOXES ========================= */}
              {manifestBoxes.map((mb) => {
                const isSelected =
                  selectedEntity?.kind === "manifest" && selectedEntity.id === mb.id;
                const zRef = mb.zRef ?? ELEMENT_BASE_ZOOM;
                const _wPxMb   = mb.wPx ?? manifestNaturalW0;
                const kPlan    = planElementZoomScale(zRef);
                const _mbCanvasH = manifestCanvasPixelHeight(manifestRows, _wPxMb, manifestNaturalW0);
                const _mbCssW  = scalePxPlanRounded(_wPxMb, zRef);
                const _mbCssH  = Math.round(kPlan * _mbCanvasH);

                return (
                  <OverlayViewF key={mb.id} position={mb.pos} mapPaneName="overlayMouseTarget">
                    <div
                      style={{
                        transform: "translate(-50%, -50%)",
                        transformOrigin: "center center",
                        width: _mbCssW,
                        height: _mbCssH,
                        position: "relative",
                        cursor: uiDrag?.type === "moveManifest" && uiDrag?.manifestId === mb.id ? "grabbing" : "grab",
                        userSelect: "none",
                      }}
                      onMouseDown={(e) => {
                        if (e.button !== 0) return;
                        e.preventDefault();
                        e.stopPropagation();
                        toolElementSelectionGuardRef.current = true;
                        onSelectManifest(mb.id);
                        beginMoveManifest(mb.id, mb.pos, { x: e.clientX, y: e.clientY });
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onSelectManifest(mb.id);
                        openSelectionMenu(e.clientX, e.clientY, "manifest", mb.id, "manifest");
                      }}
                    >
                      {/* Canvas-rendered manifest image — height auto-fits content like legend */}
                      {_manifestCanvasUrls[mb.id]
                        ? <img src={_manifestCanvasUrls[mb.id]} alt="Manifest" style={{ width: "100%", height: "100%", display: "block", pointerEvents: "none", userSelect: "none" }} />
                        : <div style={{ width: "100%", height: "100%", background: "#fff", border: "1px solid #111", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11, color: "#999" }}>Manifest</div>
                      }

                      {isSelected && (
                        <BoxSelectionOverlay
                          w={_mbCssW}
                          h={_mbCssH}
                          cornersOnly
                          onBeginResize={(corner, clientPt) =>
                            beginResizeManifest(mb.id, corner, clientPt, {
                              wPx: _wPxMb,
                              hPx: _mbCanvasH,
                              zRef: zRef,
                            })
                          }
                          // hPx passed only as startSize reference; resize saves only wPx
                        />
                      )}
                    </div>
                  </OverlayViewF>
                );
              })}
{/* ================= INSERT OBJECTS (Phase 2 render) ================= */}
{insertObjects.map((obj) => {
  const isSelected = selectedInsertId === obj.id;
  const zRef = obj.zRef ?? ELEMENT_BASE_ZOOM;
  const baseW = obj.kind === "title_box" ? 360 : obj.kind === "table" ? 360 : obj.kind === "textbox" ? 260 : 200;
  // Title box: typography scales with map zoom only (like Legend/Manifest), not box width — avoids "blown up text" when widening.
  const s =
    obj.kind === "title_box"
      ? planElementZoomScale(zRef)
      : contentScalePlan(obj.wPx, zRef, baseW);
  const w = scalePxPlanRounded(obj.wPx, zRef);
  const h = scalePxPlanRounded(obj.hPx, zRef);
  const insertRotDeg = obj.rotDeg ?? obj.rotationDeg ?? 0;
  const insertUsesRotateHandle =
    obj.kind === "textbox" ||
    obj.kind === "rect" ||
    obj.kind === "text" ||
    obj.kind === "picture" ||
    obj.kind === "table" ||
    obj.kind === "comment";

  // ---------- LINE ----------
  if (obj.kind === "line") {
    return (
      <PolylineF
        key={obj.id}
        path={obj.path}
        options={{
          strokeColor: obj.stroke || "#111111",
          strokeOpacity: 1,
          strokeWeight: obj.strokeWidth || 3,
          clickable: true,
        }}
        onMouseDown={(e) => {
          e.domEvent?.preventDefault?.();
          e.domEvent?.stopPropagation?.();
          if (!exportMode) setSelectedInsertId(obj.id);
        }}
        onRightClick={(e) => {
          e.domEvent?.preventDefault?.();
          e.domEvent?.stopPropagation?.();
          if (!exportMode) {
            setSelectedInsertId(obj.id);
            openSelectionMenu(e.domEvent?.clientX ?? 0, e.domEvent?.clientY ?? 0, "insert", obj.id, "line");
          }
        }}
      />
    );
  }
  

  // Everything else uses Overlay (textbox / text / rect / picture / table / comment)
  return (
    <OverlayViewF
      key={obj.id}
      position={obj.pos || obj.position}
      mapPaneName="overlayMouseTarget"
    >
      <div
      data-insert-id={obj.id}
        style={{
          transform: "translate(-50%, -50%)",
          width: w,
          height: h,
          position: "relative",
          boxSizing: "border-box",
          cursor: "pointer",
          userSelect: "none",
          touchAction: "manipulation",
          overflow: "visible",
        }}
        
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          // Guard must be set so the Maps onClick that follows doesn't clear selection
          toolElementSelectionGuardRef.current = true;
          if (!exportMode) setSelectedInsertId(obj.id);
          // Don't start move drag while text editing is active on this object
          if (editingInsertId === obj.id) return;
          beginMoveInsert(obj.id, obj.pos || obj.position, { x: e.clientX, y: e.clientY });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toolElementSelectionGuardRef.current = true;
          if (!exportMode) {
            setSelectedInsertId(obj.id);
            openSelectionMenu(e.clientX, e.clientY, "insert", obj.id, obj.kind ?? "insert");
          }
        }}
      >
        <div
          style={{
            width: "100%",
            height: "100%",
            transform: `rotate(${insertRotDeg}deg)`,
            transformOrigin: "center center",
            position: "relative",
            outline: isSelected ? "2px solid #2563EB" : "none",
            outlineOffset: 2,
          }}
        >
      {obj.kind === "title_box" && <TitleBoxContent data={obj.data} scale={planElementZoomScale(zRef)} />}
        {/* ---------- TABLE ---------- */}
        {obj.kind === "table" && (() => {
          const rows = obj.rows ?? (obj.rowHeights?.length ?? 2);
          const cols = obj.cols ?? (obj.colWidths?.length ?? 2);

          const rowHeights = Array.from({ length: rows }, (_, i) => obj.rowHeights?.[i] ?? 60);
          const colWidths  = Array.from({ length: cols }, (_, i) => obj.colWidths?.[i] ?? 120);

          const isCellEditing =
            !!editingCell && editingCell.id === obj.id;

          return (
            <div
              style={{
                width: "100%",
                height: "100%",
                background: "#fff",
                border: isSelected ? "none" : `${Math.max(1, 2 * s)}px solid #111`,
                boxSizing: "border-box",
                position: "relative",
                overflow: "hidden",
                userSelect: "none",
              }}
            >
              {/* grid — use fr so rows/cols fill container and inner lines connect */}
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "grid",
                  gridTemplateRows: rowHeights.map((rh) => `${rh}fr`).join(" "),
                  gridTemplateColumns: colWidths.map((cw) => `${cw}fr`).join(" "),
                }}
              >
                {(obj.cells || []).flatMap((row, r) =>
                  row.map((cell, c) => {
                    const isEditing =
                      isCellEditing &&
                      editingCell.r === r &&
                      editingCell.c === c;

                    return (
                      <div
                        key={`${r}-${c}`}
                        style={{
                          borderRight: c === cols - 1 ? "none" : `${Math.max(1, 2 * s)}px solid #111`,
                          borderBottom: r === rows - 1 ? "none" : `${Math.max(1, 2 * s)}px solid #111`,
                          padding: 6 * s,
                          fontFamily: obj.fontFamily || "Arial",
                          fontSize: Math.max(8, (obj.fontSize || 14) * s),
                          overflow: "hidden",
                          outline: "none",
                          background: "transparent",
                          cursor: isEditing ? "text" : "inherit",
                        }}
                        // single click: allow drag unless editing
                        onMouseDown={(e) => {
                          if (isEditing) e.stopPropagation();
                        }}
                        // double click: edit
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          setEditingCell({ id: obj.id, r, c });
                          requestAnimationFrame(() => e.currentTarget.focus());
                        }}
                        contentEditable={isEditing}
                        suppressContentEditableWarning
                        onBlur={(e) => {
                          const text = e.currentTarget.textContent ?? "";
                          setEditingCell(null);

                          setInsertObjects((prev) =>
                            prev.map((o) => {
                              if (o.id !== obj.id || o.kind !== "table") return o;
                              const next = structuredClone(o);
                              next.cells[r][c] = text;
                              return next;
                            })
                          );
                        }}
                      >
                        {cell}
                      </div>
                    );
                  })
                )}
              </div>

              {/* column drag handles */}
              {Array.from({ length: cols - 1 }).map((_, i) => {
                const sumCols = colWidths.reduce((a, b) => a + b, 0) || 1;
                const xPct = (100 * sumBefore(colWidths, i + 1)) / sumCols;
                return (
                  <div
                    key={`col-handle-${i}`}
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      tableResizeRef.current = {
                        id: obj.id,
                        type: "col",
                        index: i,
                        startX: ev.clientX,
                        startY: ev.clientY,
                        col0: [...colWidths],
                        row0: [...rowHeights],
                      };
                    }}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: `calc(${xPct}% - 6px)`,
                      width: 12,
                      height: "100%",
                      cursor: "col-resize",
                      zIndex: 20,
                      background: "transparent",
                    }}
                    title="Drag to resize column"
                  />
                );
              })}

              {/* row drag handles */}
              {Array.from({ length: rows - 1 }).map((_, i) => {
                const sumRows = rowHeights.reduce((a, b) => a + b, 0) || 1;
                const yPct = (100 * sumBefore(rowHeights, i + 1)) / sumRows;
                return (
                  <div
                    key={`row-handle-${i}`}
                    onMouseDown={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      tableResizeRef.current = {
                        id: obj.id,
                        type: "row",
                        index: i,
                        startX: ev.clientX,
                        startY: ev.clientY,
                        col0: [...colWidths],
                        row0: [...rowHeights],
                      };
                    }}
                    style={{
                      position: "absolute",
                      left: 0,
                      top: `calc(${yPct}% - 6px)`,
                      height: 12,
                      width: "100%",
                      cursor: "row-resize",
                      zIndex: 20,
                      background: "transparent",
                    }}
                    title="Drag to resize row"
                  />
                );
              })}

              {/* outer selection controls (resize/rotate) */}
              {isSelected && (
                <>
                  <BoxSelectionOverlay
                    w={w}
                    h={h}
                    onBeginResize={(corner, clientPt) => {
                      const startPointerPx = clientToDivPx(clientPt.x, clientPt.y);
                      if (!startPointerPx) return;

                      setUiDrag({
                        type: "resizeTable",
                        id: obj.id,
                        corner,
                        startSize: {
                          wPx: obj.wPx,
                          hPx: obj.hPx,
                          zRef: obj.zRef ?? ELEMENT_BASE_ZOOM,
                        },
                        startPointerPx,
                        startCols: [...colWidths],
                        startRows: [...rowHeights],
                        startPos: obj.pos,  // for edge-anchored resize center shift
                      });
                    }}
                    onBeginRotate={
                      insertUsesRotateHandle
                        ? (clientPt) => beginRotateInsert(obj.id, clientPt)
                        : undefined
                    }
                  />
                </>
              )}
            </div>
          );
        })()}

        {/* ---------- PICTURE ---------- */}
        {obj.kind === "picture" && (
          <img
            src={obj.dataUrl}
            alt="Inserted"
            draggable={false}
            style={{
              width: "100%",
              height: "100%",
              objectFit: "fill",
              display: "block",
              pointerEvents: "none",
            }}
          />
        )}

        {/* ---------- RECT ---------- */}
        {obj.kind === "rect" && (
          <div
            style={{
              width: "100%",
              height: "100%",
              background: obj.fill,
              border: `${Math.max(1, (obj.strokeWidth || 2) * s)}px solid ${obj.stroke}`,
              boxSizing: "border-box",
              position: "relative",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (exportMode) return;
              pushHistory();
              editingOriginalTextRef.current = obj.text || "";
              setEditingInsertId(obj.id);
            }}
          >
            {editingInsertId === obj.id ? (
              <textarea
                ref={(el) => {
                  if (!el || el._caretSet) return;
                  el._caretSet = true;
                  el.focus();
                  const len = el.value.length;
                  el.setSelectionRange(len, len);
                }}
                value={obj.text || ""}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const val = e.target.value;
                  setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: val } : it));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: editingOriginalTextRef.current ?? it.text } : it));
                    setEditingInsertId(null);
                    return;
                  }
                }}
                onBlur={() => setEditingInsertId(null)}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  border: "none",
                  outline: "none",
                  resize: "none",
                  padding: 8 * s,
                  fontSize: Math.max(8, (obj.fontSize || 18) * s),
                  fontFamily: obj.fontFamily || "Arial",
                  lineHeight: 1.3,
                  background: "transparent",
                  color: obj.color || "#111111",
                  boxSizing: "border-box",
                  textAlign: "center",
                }}
              />
            ) : obj.text ? (
              <div
                style={{
                  padding: 8 * s,
                  fontSize: Math.max(8, (obj.fontSize || 18) * s),
                  fontFamily: obj.fontFamily || "Arial",
                  lineHeight: 1.3,
                  color: obj.color || "#111111",
                  textAlign: "center",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  pointerEvents: "none",
                }}
              >
                {obj.text}
              </div>
            ) : null}
          </div>
        )}

        {/* ---------- TEXTBOX ---------- */}
        {obj.kind === "textbox" && (
          <div
            style={{
              width: "100%",
              height: "100%",
              background: obj.bg || "#ffffff",
              border: `${Math.max(1, (obj.borderWidth || 1) * s)}px solid ${obj.border || "#111827"}`,
              boxSizing: "border-box",
              padding: 10 * s,
              overflow: "hidden",
              color: obj.color || "#111111",
              fontSize: Math.max(8, (obj.fontSize || 18) * s),
              fontFamily: obj.fontFamily || "Arial",
              lineHeight: 1.2,
              whiteSpace: "pre-wrap",
              position: "relative",
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (exportMode) return;
              pushHistory();
              editingOriginalTextRef.current = obj.text === INSERT_PLACEHOLDER ? "" : (obj.text || "");
              setEditingInsertId(obj.id);
            }}
          >
            {editingInsertId === obj.id ? (
              <textarea
                ref={(el) => {
                  if (!el || el._caretSet) return;
                  el._caretSet = true;
                  el.focus();
                  if (el.value === INSERT_PLACEHOLDER) {
                    el.select();
                  } else {
                    const len = el.value.length;
                    el.setSelectionRange(len, len);
                  }
                }}
                value={obj.text || ""}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const val = e.target.value;
                  setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: val } : it));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: editingOriginalTextRef.current ?? it.text } : it));
                    setEditingInsertId(null);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    setEditingInsertId(null);
                  }
                }}
                onBlur={() => {
                  setInsertObjects((prev) => prev.map((it) =>
                    it.id === obj.id && !it.text ? { ...it, text: INSERT_PLACEHOLDER } : it
                  ));
                  setEditingInsertId(null);
                }}
                style={{
                  position: "absolute",
                  inset: 0,
                  width: "100%",
                  height: "100%",
                  border: "none",
                  outline: "none",
                  resize: "none",
                  padding: 10 * s,
                  fontSize: Math.max(8, (obj.fontSize || 18) * s),
                  fontFamily: obj.fontFamily || "Arial",
                  lineHeight: 1.2,
                  background: "rgba(255,255,255,0.97)",
                  color: obj.color || "#111111",
                  boxSizing: "border-box",
                }}
              />
            ) : (
              obj.text
            )}
          </div>
        )}

        {/* ---------- TEXT ---------- */}
        {obj.kind === "text" && (
          <div
            style={{
              width: "100%",
              height: "100%",
              background: "transparent",
              color: obj.color || "#111111",
              fontSize: Math.max(8, (obj.fontSize || 22) * s),
              fontFamily: obj.fontFamily || "Arial",
              lineHeight: 1.2,
              whiteSpace: "pre-wrap",
              padding: Math.max(1, 2 * s),
              position: "relative",
            }}
            onDoubleClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (exportMode) return;
              pushHistory();
              editingOriginalTextRef.current = obj.text === INSERT_PLACEHOLDER ? "" : (obj.text || "");
              setEditingInsertId(obj.id);
            }}
          >
            {editingInsertId === obj.id ? (
              <input
                ref={(el) => {
                  if (!el || el._caretSet) return;
                  el._caretSet = true;
                  el.focus();
                  if (el.value === INSERT_PLACEHOLDER) {
                    el.select();
                  } else {
                    const len = el.value.length;
                    el.setSelectionRange(len, len);
                  }
                }}
                value={obj.text || ""}
                onMouseDown={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const val = e.target.value;
                  setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: val } : it));
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setInsertObjects((prev) => prev.map((it) => it.id === obj.id ? { ...it, text: editingOriginalTextRef.current ?? it.text } : it));
                    setEditingInsertId(null);
                    return;
                  }
                  if (e.key === "Enter") setEditingInsertId(null);
                }}
                onBlur={() => setEditingInsertId(null)}
                style={{
                  width: "100%",
                  height: "100%",
                  border: `${Math.max(1, s)}px dashed rgba(0,0,0,0.25)`,
                  outline: "none",
                  fontSize: Math.max(8, (obj.fontSize || 22) * s),
                  fontFamily: obj.fontFamily || "Arial",
                  background: "rgba(255,255,255,0.85)",
                  color: obj.color || "#111111",
                  boxSizing: "border-box",
                  padding: Math.max(1, 2 * s),
                }}
              />
            ) : (
              obj.text
            )}
          </div>
        )}

        {/* ---------- COMMENT ---------- */}
        {obj.kind === "comment" && (
          <div
            style={{
              width: "100%",
              height: "100%",
              background: "#FEF08A",
              border: `${Math.max(1, 2 * s)}px solid #111`,
              boxSizing: "border-box",
              padding: 10 * s,
              fontFamily: "Arial, sans-serif",
              position: "relative",
            }}
          >
            <div style={{ fontWeight: 900, marginBottom: 6 * s, fontSize: 14 * s }}>Comment</div>

            <div
              contentEditable
              suppressContentEditableWarning
              style={{
                outline: "none",
                width: "100%",
                height: "calc(100% - 26px)",
                whiteSpace: "pre-wrap",
                overflow: "auto",
                fontSize: Math.max(8, 14 * s),
              }}
              onInput={(e) => {
                const next = e.currentTarget.textContent || "";
                setInsertObjects((prev) =>
                  prev.map((it) => (it.id === obj.id ? { ...it, text: next } : it))
                );
              }}
            >
              {obj.text || ""}
            </div>
          </div>
        )}
       {/* Resize + rotate handles inside rotated frame so purple handles / chrome align with content */}
        {isSelected && obj.kind !== "line" && (
          <>
            {obj.kind !== "table" && (
              <BoxSelectionOverlay
                w={w}
                h={h}
                onBeginResize={(corner, clientPt) =>
                  beginResizeInsert(obj.id, corner, clientPt, {
                    wPx: obj.wPx,
                    hPx: obj.hPx,
                  })
                }
                onBeginRotate={
                  insertUsesRotateHandle
                    ? (clientPt) => beginRotateInsert(obj.id, clientPt)
                    : undefined
                }
              />
            )}
          </>
        )}
        </div>



      </div>
    </OverlayViewF>
  );
})}

              {/* ================= PICTURE GHOST PREVIEW ================= */}
              {activeTool === "insert:picture" && pendingPictureTool && pictureGhostPos && (
                <OverlayViewF position={pictureGhostPos} mapPaneName="overlayMouseTarget">
                  <div
                    style={{
                      transform: "translate(-50%, -50%)",
                      width: pendingPictureTool.wPx * elementScale,
height: pendingPictureTool.hPx * elementScale,
                      opacity: 0.65,
                      pointerEvents: "none",
                      filter: "none",
                    }}
                  >
                    <img
                      src={pendingPictureTool.dataUrl}
                      alt="preview"
                      draggable={false}
                      style={{ width: "100%", height: "100%", objectFit: "contain", display: "block" }}
                    />
                  </div>
                </OverlayViewF>
              )}

{/* ================= LINE DRAFT PREVIEW ================= */}
{activeTool === "insert:line" && lineDraft?.points?.length && (
  <PolylineF
    path={[...lineDraft.points, lineDraft.end || lineDraft.points[lineDraft.points.length - 1]]}
    options={{
      strokeColor: "#111111",
      strokeOpacity: 0.8,
      strokeWeight: 3,
      clickable: false,
    }}
  />
)}



              {/* ========================= NORTH ARROWS ========================= */}
{northArrows.map((na) => {
  const isSelected =
    selectedEntity?.kind === "northArrow" && selectedEntity.id === na.id;

  return (
    <OverlayViewF
      key={na.id}
      position={na.pos}
      mapPaneName="overlayMouseTarget"
    >
      <div
        style={{
          transform: "translate(-50%, -50%)",
          width: scalePxPlanRounded(na.wPx, na.zRef),
          height: scalePxPlanRounded(na.hPx, na.zRef),
          background: "transparent",
          border: "none",
          boxSizing: "border-box",
          display: "grid",
          placeItems: "center",
          cursor: "pointer",
          userSelect: "none",
          position: "relative",
          overflow: "visible", // IMPORTANT: allow rotate handle
        }}
        onMouseDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          toolElementSelectionGuardRef.current = true;
          setSelectedEntity({ kind: "northArrow", id: na.id });
          beginMoveNorthArrow(na.id, na.pos, { x: e.clientX, y: e.clientY });
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toolElementSelectionGuardRef.current = true;
          setSelectedEntity({ kind: "northArrow", id: na.id });
          openSelectionMenu(e.clientX, e.clientY, "northArrow", na.id, "northArrow");
        }}
      >
        {/* ROTATED ARROW */}
        <div
          style={{
            width: "100%",
            height: "100%",
            display: "grid",
            placeItems: "center",
            transform: `rotate(${na.rotDeg}deg)`,
            transformOrigin: "center center",
            pointerEvents: "none",
          }}
        >
          <NorthArrowSVG />
        </div>

        {/* SELECTION */}
        {isSelected && (
          <>
            {/* Resize handles */}
            <BoxSelectionOverlay
              w={scalePxPlanRounded(na.wPx, na.zRef)}
              h={scalePxPlanRounded(na.hPx, na.zRef)}
              cornersOnly
              onBeginResize={(corner, clientPt) =>
                beginResizeNorthArrow(na.id, corner, clientPt, {
                  wPx: na.wPx,
                  hPx: na.hPx,
                  zRef: na.zRef ?? ELEMENT_BASE_ZOOM,
                  pos: na.pos,
                  startVisualW: scalePxPlanRounded(na.wPx, na.zRef),
                  startVisualH: scalePxPlanRounded(na.hPx, na.zRef),
                })
              }
            />

            {/* Rotate handle */}
            <div
              style={{
                position: "absolute",
                left: "50%",
                top: scalePxPlanRounded(na.hPx, na.zRef) + 22,
                transform: "translate(-50%, -50%)",
                width: 34,
                height: 34,
                borderRadius: 999,
                border: "1px solid rgba(17,24,39,0.25)",
                background: "rgba(255,255,255,0.92)",
                display: "grid",
                placeItems: "center",
                cursor: "grab",
                pointerEvents: "auto",
                boxShadow: "0 2px 10px rgba(0,0,0,0.10)",
              }}
              onMouseDown={(e) => {
                e.preventDefault();
                e.stopPropagation();

                const centerPx = latLngToPx(na.pos);
                if (!centerPx) return;

                const startPointerPx = clientToDivPx(
                  e.clientX,
                  e.clientY
                );
                if (!startPointerPx) return;

                const pointerAngleDeg =
                  (Math.atan2(
                    startPointerPx.y - centerPx.y,
                    startPointerPx.x - centerPx.x
                  ) *
                    180) /
                  Math.PI;

                lockMapInteractions(true);
                rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                setUiDrag({
                  type: "rotateNorthArrow",
                  arrowId: na.id,
                  centerPx,
                  startAngleDeg: na.rotDeg ?? 0,
                });
              }}
            >
              <RotateIcon active={false} />
            </div>
          </>
        )}
      </div>
    </OverlayViewF>
  );
})}

{/* ===================== SCALES (Plan Scale bar — scales with zoom like legend) ===================== */}
{scales.map((scale) => {
  const scaleZRef = scale.zRef ?? ELEMENT_BASE_ZOOM;
  const scaleW = scalePxPlanRounded(scale.wPx, scaleZRef);
  const scaleH = scalePxPlanRounded(scale.hPx, scaleZRef);
  return (
  <OverlayViewF
    key={scale.id}
    position={scale.pos}
    mapPaneName="overlayMouseTarget"
  >
  <div
  onMouseDown={(e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    toolElementSelectionGuardRef.current = true;

    setSelectedEntity({ kind: "scale", id: scale.id });

    // only start move if NOT clicking a handle
    if (e.target?.dataset?.handle === "1") return;

    beginMoveScale(scale.id, scale.pos, { x: e.clientX, y: e.clientY });
  }}
  onContextMenu={(e) => {
    e.preventDefault();
    e.stopPropagation();
    toolElementSelectionGuardRef.current = true;
    setSelectedEntity({ kind: "scale", id: scale.id });
    openSelectionMenu(e.clientX, e.clientY, "scale", scale.id, "scale");
  }}
  style={{
    transform: "translate(-50%, -50%)",
    transformOrigin: "center center",
    width: scaleW,
    height: scaleH,
    pointerEvents: "auto",
    background: "transparent",
    backgroundColor: "transparent",
    border: "none",
    position: "relative",
    cursor:
      uiDrag?.type === "moveScale" && uiDrag?.scaleId === scale.id
        ? "grabbing"
        : "grab",
    userSelect: "none",
  }}
>
  <div style={{ width: "100%", height: "100%", background: "transparent", backgroundColor: "transparent" }}>
    <ScaleBarSVG />
  </div>
  {selectedEntity?.kind === "scale" && selectedEntity?.id === scale.id && (
  <BoxSelectionOverlay
    w={scaleW}
    h={scaleH}
    cornersOnly
    onBeginResize={(corner, clientPt) =>
      beginResizeScale(scale.id, corner, clientPt, {
        wPx: scale.wPx,
        hPx: scale.hPx,
        zRef: scale.zRef ?? ELEMENT_BASE_ZOOM,
        pos: scale.pos,
        startVisualW: scaleW,
        startVisualH: scaleH,
      })
    }
    onBeginRotate={null}
    rotateGapPx={22}
  />
)}
</div>
  </OverlayViewF>
  );
})}


  

{/* ================= WORK AREAS (SAVED) ================= */}
{workAreas
  .filter((a) => a.id !== selectedWorkAreaId)
  .map((a) => (
    <PolygonF
      key={a.id}
      path={a.path}
      options={{
        clickable: false,
        zIndex: 0,
        strokeColor: a.color || "#00c853",
        strokeOpacity: 0.9,
        strokeWeight: 2,
        fillColor: a.color || "#00c853",
        fillOpacity: 0.3,
      }}
    />
  ))}


{/* ================= WORK AREA (LIVE PREVIEW) ================= */}
{activeTool === "work_area" &&
  isDrawingWorkArea &&
  !selectedWorkAreaId &&
  workDraft.length >= 3 && (
  <PolygonF
    paths={workDraft}
    options={{
      ...WORKAREA_POLY_OPTS,
      strokeColor: workAreaColor,
      fillColor: workAreaColor,
      fillOpacity: 0.3,
    }}
  />
)}



              {/* ========================= SIGNS + STANDS ========================= */}
              {placedSigns.map((s) => {
                const isSelected =
                  selectedEntity?.kind === "sign" && selectedEntity.id === s.id;
                const isMovingSign =
                  uiDrag?.type === "moveSign" && uiDrag.signId === s.id;

                // Visual size that follows map zoom (ground-anchored feel)
                const signZRef = s.zRef ?? ELEMENT_BASE_ZOOM;
                // Use the live Google Maps zoom so sign/support/selection stay locked
                // during animated zoom (avoids 1-frame React state lag).
                const liveZoom = mapRef.current?.getZoom?.() ?? zoomNow;
                const signW = Math.round((s.wPx ?? 64) * Math.pow(2, liveZoom - signZRef));
                const signH = Math.round((s.hPx ?? 64) * Math.pow(2, liveZoom - signZRef));

                // During resize: s.pos is NOT updated each frame (avoids OverlayViewF
                // destroy/recreate). Outer wrapper uses translate() in screen space so the
                // geometric center follows the fixed opposite corner; inner wrapper rotates
                // with transform-origin center (no pre-rotation translate mixing).
                const _isResizingThis = uiDrag?.type === "resizeSign" && uiDrag.signId === s.id;
                let _resizeTx = 0, _resizeTy = 0;
                if (_isResizingThis) {
                  const _c = uiDrag.corner ?? "se";
                  const _ssW = uiDrag.startSignW ?? signW;
                  const _ssH = uiDrag.startSignH ?? signH;
                  const _dW = signW - _ssW;
                  const _dH = signH - _ssH;
                  const pin = signResizeCenterOffsetPx(_c, _dW, _dH, s.rotDeg ?? 0);
                  _resizeTx = pin.x;
                  _resizeTy = pin.y;
                }

                return (
                  <React.Fragment key={s.id}>
                    {/* Connectors are now rendered by SignConnectorOverlay (custom
                        google.maps.OverlayView whose draw() runs on every Maps frame)
                        so they stay perfectly attached at all zoom levels. */}

                    {/* Supports (tripod / windmaster) – scale with map like construction sign */}
                    {projectionReady &&
                      (s.stands || []).map((st) => {
                        const isDragging =
                          uiDrag?.type === "moveStand" &&
                          uiDrag.signId === s.id &&
                          uiDrag.standId === st.id;
                        const isSelectedStand =
                          selectedEntity?.kind === "stand" &&
                          selectedEntity.signId === s.id &&
                          selectedEntity.standId === st.id;
                        // Keep stand visuals scaling in lockstep with the sign's rounded width,
                        // so connectors + icons stay naturally attached during zoom.
                        const baseW = s.wPx ?? 64;
                        const standMapScale = signW / baseW;
                        return (
                          <SignSupportItem
                            key={st.id}
                            stand={st}
                            signId={s.id}
                            isSelected={isSelectedStand}
                            isDragging={isDragging}
                            mapScale={standMapScale}
                            onSelect={() => {
                              onSelectStand(s.id, st.id);
                            }}
                            onBeginDrag={(ev) => {
                              ev.preventDefault();
                              ev.stopPropagation();
                              if (!projectionReady) return;
                              const startPosPx = latLngToPx(st.pos);
                              if (!startPosPx) return;
                              const startPointerPx = clientToDivPx(ev.clientX, ev.clientY);
                              if (!startPointerPx) return;
                              const offsetPx = {
                                x: startPointerPx.x - startPosPx.x,
                                y: startPointerPx.y - startPosPx.y,
                              };
                              lockMapInteractions(true);
                              onSelectStand(s.id, st.id);
                              setUiDrag({
                                type: "moveStand",
                                signId: s.id,
                                standId: st.id,
                                offsetPx,
                              });
                            }}
                          />
                        );
                      })}

                    {/* Stand rotation handle – scales with map like stand icon */}
                    {projectionReady &&
                      (s.stands || [])
                        .filter(
                          (st) =>
                            selectedEntity?.kind === "stand" &&
                            selectedEntity.signId === s.id &&
                            selectedEntity.standId === st.id
                        )
                        .map((st) => {
                          const baseW = s.wPx ?? 64;
                          const standMapScale = signW / baseW;
                          return (
                          <OverlayViewF
                            key={`${st.id}_rotate`}
                            position={st.pos}
                            mapPaneName="overlayMouseTarget"
                            zIndex={96200}
                          >
                            <div
                              style={{
                                position: "relative",
                                pointerEvents: "none",
                              }}
                            >
                              <div
                                style={{
                                  position: "absolute",
                                  left: "50%",
                                  bottom: -28 * standMapScale,
                                  transform: "translateX(-50%)",
                                  width: 18 * standMapScale,
                                  height: 18 * standMapScale,
                                  borderRadius: "999px",
                                  background: "#fff",
                                  border:
                                    uiDrag?.type === "rotateStand" &&
                                    uiDrag.signId === s.id &&
                                    uiDrag.standId === st.id
                                      ? "2px solid #2563EB"
                                      : "2px solid #111",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor:
                                    uiDrag?.type === "rotateStand" &&
                                    uiDrag.signId === s.id &&
                                    uiDrag.standId === st.id
                                      ? "grabbing"
                                      : "grab",
                                  pointerEvents: "auto",
                                }}
                                onPointerDown={(ev) => {
                                  if (ev.button !== 0) return;
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  ev.currentTarget.setPointerCapture?.(ev.pointerId);
                                  rotateStandGuardRef.current = true;
                                  if (!projectionReady) return;

                                  const centerPx = latLngToPx(st.pos);
                                  if (!centerPx) return;

                                  const startPointerPx = clientToDivPx(ev.clientX, ev.clientY);
                                  if (!startPointerPx) return;

                                  const pointerAngleDeg =
                                    (Math.atan2(
                                      startPointerPx.y - centerPx.y,
                                      startPointerPx.x - centerPx.x
                                    ) *
                                      180) /
                                    Math.PI;

                                  lockMapInteractions(true);
                                  rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                                  setUiDrag({
                                    type: "rotateStand",
                                    signId: s.id,
                                    standId: st.id,
                                    centerPx,
                                    startAngleDeg: st.rotDeg ?? st.rotationDeg ?? 0,
                                  });
                                }}
                              >
                                <RotateIcon
                                  active={
                                    uiDrag?.type === "rotateStand" &&
                                    uiDrag.signId === s.id &&
                                    uiDrag.standId === st.id
                                  }
                                  style={{ width: 14 * standMapScale, height: 14 * standMapScale }}
                                />
                              </div>
                              {/* Delete button for stand */}
                              <div
                                style={{
                                  position: "absolute",
                                  left: "50%",
                                  bottom: -52 * standMapScale,
                                  transform: "translateX(-50%)",
                                  width: 18 * standMapScale,
                                  height: 18 * standMapScale,
                                  borderRadius: "999px",
                                  background: "#ef4444",
                                  border: "2px solid #fff",
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "center",
                                  cursor: "pointer",
                                  pointerEvents: "auto",
                                  zIndex: 1,
                                }}
                                title="Delete stand"
                                onPointerDown={(ev) => {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                }}
                                onClick={(ev) => {
                                  ev.preventDefault();
                                  ev.stopPropagation();
                                  pushHistory();
                                  setPlacedSigns((prev) => prev.map((sig) => ({
                                    ...sig,
                                    stands: (sig.stands || []).filter((st2) => st2.id !== st.id),
                                  })));
                                  setSelectedEntity(null);
                                }}
                              >
                                <svg width={10 * standMapScale} height={10 * standMapScale} viewBox="0 0 10 10" fill="none">
                                  <line x1="1" y1="1" x2="9" y2="9" stroke="white" strokeWidth="2" strokeLinecap="round"/>
                                  <line x1="9" y1="1" x2="1" y2="9" stroke="white" strokeWidth="2" strokeLinecap="round"/>
                                </svg>
                              </div>
                            </div>
                          </OverlayViewF>
                          );
                        })}

                    {/* Sign - zIndex above page frame (90000) so sign receives pointer events */}
                    <OverlayViewF
                      position={s.pos}
                      mapPaneName="overlayMouseTarget"
                      zIndex={95000}
                    >
                      <div
                        style={{
                          transform: "translate(-50%, -50%)",
                          position: "relative",
                          display: "inline-block",
                          // Keep selection handles fully visible.
                          // (Handles sit on the exact corner points and extend slightly out.)
                          // Image cropping is handled by <img objectFit="cover">.
                          overflow: "visible",
                        }}
                      >
                        <div
                          data-sign-interactive="1"
                          data-sign-id={s.id}
                          style={{
                            transform: `rotate(${s.rotDeg ?? 0}deg)`,
                            transformOrigin: "center center",
                            width: signW,
                            height: signH,
                            pointerEvents: "auto",
                            cursor: isMovingSign ? "grabbing" : "pointer",
                            userSelect: "none",
                            filter: "none",
                            position: "relative",
                          }}
                          onMouseEnter={() => setSignHoveredId(s.id)}
                          onMouseLeave={() => setSignHoveredId(null)}
                          onClick={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            onSelectSign(s.id);
                          }}
                          onPointerDown={(ev) => {
                            if (ev.button !== 0) return;
                            ev.preventDefault();
                            ev.stopPropagation();
                            ev.currentTarget.setPointerCapture?.(ev.pointerId);
                            onSelectSign(s.id);
                            beginMoveSign(s.id, s.pos, { x: ev.clientX, y: ev.clientY });
                          }}
                          onContextMenu={(ev) => {
                            ev.preventDefault();
                            ev.stopPropagation();
                            onSelectSign(s.id);
                            openSelectionMenu(ev.clientX, ev.clientY, "sign", s.id, s.typeId ?? s.code ?? s.id);
                          }}
                        >
                          <div
                            data-sign-preview="1"
                            style={{ position: "absolute", inset: 0, transformOrigin: "center", pointerEvents: "none" }}
                          >
                            <img
                              src={s.src}
                              alt={normalizeSignCode(s.code)}
                              draggable={false}
                              style={{
                                position: "absolute",
                                inset: 0,
                                width: "100%",
                                height: "100%",
                                // Use cover so the visible sign pixels stay locked to the
                                // blue selection box edges for square/rectangular/diamond
                                // assets that may contain intrinsic transparent padding.
                                objectFit: "cover",
                                objectPosition: "center",
                                display: "block",
                                pointerEvents: "none",
                                zIndex: 0,
                              }}
                            />
                          </div>
                        {/* Selection overlay anchored to the exact same DOM box as the sign image */}
                        {isSelected && projectionReady && (() => {
                          const catalogEntry = getSignById(s.code);
                          // When catalog entry missing (e.g. legacy plan), allow full behavior for backward compat
                          const showSupportActions =
                            !catalogEntry ||
                            catalogEntry.supportsTripod ||
                            catalogEntry.supportsWindmaster;
                          const showRotateHandle =
                            catalogEntry == null ||
                            catalogEntry.supportsRotation !== false;
                          const defW = s.defWPx ?? s.wPx ?? DEFAULT_SIGN_WIDTH_PX;
                          const defH = s.defHPx ?? s.hPx ?? DEFAULT_SIGN_HEIGHT_PX;
                          const sizePct = Math.round((s.wPx / defW) * 100);
                          return (
                            <SignSelectionOverlay
                              embedded
                              sign={{ ...s, wPx: signW, hPx: signH }}
                              rotateGapPx={ROTATE_HANDLE_GAP_PX}
                              isMoving={isMovingSign}
                              isRotating={
                                uiDrag?.type === "rotateSign" && uiDrag.signId === s.id
                              }
                              showRotateHandle={showRotateHandle}
                              onMouseEnter={() => setSignHoveredId(s.id)}
                              onMouseLeave={() => setSignHoveredId(null)}
                              sizePct={sizePct}
                              onSizeStep={(delta) => {
                                pushHistory();
                                setPlacedSigns((prev) => prev.map((s2) => {
                                  if (s2.id !== s.id) return s2;
                                  const dW = s2.defWPx ?? s2.wPx ?? DEFAULT_SIGN_WIDTH_PX;
                                  const dH = s2.defHPx ?? s2.hPx ?? DEFAULT_SIGN_HEIGHT_PX;
                                  const cur = s2.wPx / dW;
                                  const next = Math.max(0.3, Math.min(3.0, cur + delta * 0.1));
                                  return { ...s2, wPx: Math.round(dW * next), hPx: Math.round(dH * next) };
                                }));
                              }}
                              onSizeSet={(pct) => {
                                // Called once per drag (on pointerup). pushHistory is in
                                // onSliderPointerUp. Store defWPx/defHPx so sizePct never
                                // drifts back to 100% on subsequent renders.
                                setPlacedSigns((prev) => prev.map((s2) => {
                                  if (s2.id !== s.id) return s2;
                                  const dW = s2.defWPx ?? s2.wPx ?? DEFAULT_SIGN_WIDTH_PX;
                                  const dH = s2.defHPx ?? s2.hPx ?? DEFAULT_SIGN_HEIGHT_PX;
                                  const factor = Math.max(0.3, Math.min(3.0, pct / 100));
                                  return { ...s2, defWPx: dW, defHPx: dH, wPx: Math.round(dW * factor), hPx: Math.round(dH * factor) };
                                }));
                              }}
                              onSizeReset={() => {
                                pushHistory();
                                setPlacedSigns((prev) => prev.map((s2) =>
                                  s2.id !== s.id ? s2 : { ...s2, wPx: defW, hPx: defH }
                                ));
                              }}
                              onSliderPointerDown={() => lockMapInteractions(true)}
                              onSliderPointerUp={() => { pushHistory(); lockMapInteractions(false); }}
                              onBeginMove={(clientPt) => {
                                beginMoveSign(s.id, s.pos, clientPt);
                              }}
                              onBeginRotate={(clientPt) => {
                                // Compute centerPx in map-div CSS pixel space (same space
                                // as clientToDivPx) by reading the sign element's bounding
                                // rect from the DOM. Using latLngToPx() instead would give
                                // overlay-pane div pixel coords — a different coordinate
                                // system that drifts ±1–2 px per frame as Google Maps
                                // recalculates its overlay transform, causing vibration.
                                const signEl = document.querySelector(
                                  `[data-sign-id="${s.id}"]`
                                );
                                const signRect = signEl?.getBoundingClientRect();
                                let centerPx = null;
                                if (signRect) {
                                  const cc = clientToDivPx(
                                    signRect.left + signRect.width / 2,
                                    signRect.top + signRect.height / 2
                                  );
                                  if (cc) centerPx = { x: cc.x, y: cc.y };
                                }
                                // Fallback to projection if DOM element not yet painted
                                if (!centerPx) {
                                  const c0 = latLngToPx(s.pos);
                                  if (c0) centerPx = { x: c0.x, y: c0.y };
                                }
                                if (!centerPx) return;

                                const p0 = clientToDivPx(
                                  clientPt.x,
                                  clientPt.y
                                );
                                const startPointerPx = p0 || null;
                                if (!startPointerPx) return;

                                const pointerAngleDeg =
                                  (Math.atan2(
                                    startPointerPx.y - centerPx.y,
                                    startPointerPx.x - centerPx.x
                                  ) *
                                    180) /
                                  Math.PI;

                                lockMapInteractions(true);
                                rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                                setUiDrag({
                                  type: "rotateSign",
                                  signId: s.id,
                                  signPos: s.pos,
                                  centerPx,
                                  startAngleDeg: s.rotDeg ?? 0,
                                  pointerId: clientPt.pointerId,
                                });
                              }}
                              onBeginResize={(corner, clientPt) => {
                                const startPointerPx = clientToDivPx(
                                  clientPt.x,
                                  clientPt.y
                                );
                                if (!startPointerPx) return;
                                // startCenterPx must be in overlay-pane div-pixel space
                                // Store the visual size at drag-start so the CSS-transform
                                // approach can compute the correct translate() each frame.
                                // We do NOT update s.pos during the drag (avoids OverlayViewF
                                // destroy/recreate on every frame). The position is committed
                                // once on mouseup.
                                // Lock map interactions so a stray scroll or pan during
                                // the drag cannot fire draw() on the overlay, which would
                                // reposition the container using the frozen offset and break
                                // the visual corner-pin. Unlocked in the drag-end handler.
                                lockMapInteractions(true);
                                setUiDrag({
                                  type: "resizeSign",
                                  signId: s.id,
                                  corner,
                                  anchorLatLng: { lat: s.pos.lat, lng: s.pos.lng },
                                  startSize: {
                                    wPx: s.wPx,
                                    hPx: s.hPx,
                                    defWPx: s.defWPx ?? s.wPx,
                                    defHPx: s.defHPx ?? s.hPx,
                                    zRef: signZRef,
                                    rotDeg: s.rotDeg ?? 0,
                                  },
                                  startSignW: signW,
                                  startSignH: signH,
                                  startPointerPx,
                                });
                              }}
                              onBeginCreateStand={
                                showSupportActions
                                  ? (standType, clientPt) => {
                                      if (!projectionReady) return;
                                      lockMapInteractions(true);
                                      // Anchor = sign's edge in overlay-pane pixels.
                                      // offsetPx stores (grabPx_css - anchorPx_overlay); the mixed
                                      // units cancel correctly in the move handler:
                                      //   curPx - offsetPx = anchorPx + (curPx - grabPx)
                                      //                    = overlay_edge + css_delta  ← same scale
                                      const centerPx = latLngToPx(s.pos);
                                      if (!centerPx) return;
                                      const side = standType === "tripod" ? -1 : 1;
                                      const local = { x: (signW / 2) * side, y: 0 };
                                      const th = ((s.rotDeg ?? 0) * Math.PI) / 180;
                                      const dx = local.x * Math.cos(th) - local.y * Math.sin(th);
                                      const dy = local.x * Math.sin(th) + local.y * Math.cos(th);
                                      const anchorPx = { x: centerPx.x + dx, y: centerPx.y + dy };
                                      const anchorPos = pxToLatLng(anchorPx);
                                      if (!anchorPos) return;
                                      const grabPx = clientPt ? clientToDivPx(clientPt.x, clientPt.y) : null;
                                      const offsetPx = grabPx
                                        ? { x: grabPx.x - anchorPx.x, y: grabPx.y - anchorPx.y }
                                        : { x: 0, y: 0 };
                                      setUiDrag({
                                        type: "createStand",
                                        signId: s.id,
                                        standType,
                                        hoverPos: anchorPos,
                                        offsetPx,
                                      });
                                    }
                                  : undefined
                              }
                            />
                          );
                        })()}
                        {showSignCodes && (
                          <div
                            style={{
                              position: "absolute",
                              left: "50%",
                              top: "100%",
                              transform: "translate(-50%, 6px)",
                              background: "rgba(255,255,255,0.95)",
                              border: "1px solid #111",
                              borderRadius: 6,
                              padding: "2px 6px",
                              fontSize: 12,
                              fontWeight: 900,
                              color: "#111",
                              whiteSpace: "nowrap",
                              pointerEvents: "none",
                            }}
                          >
                            {normalizeSignCode(s.code)}
                          </div>
                        )}
                        </div>
                      </div>
                    </OverlayViewF>
                  </React.Fragment>
                );
              })}

              {/* Stand placement preview – scales with map like construction sign */}
              {uiDrag?.type === "createStand" && selectedSign && uiDrag.hoverPos && (() => {
                const previewMapScale = Math.max(0.35, Math.min(2, zoomScale(selectedSign.zRef ?? ELEMENT_BASE_ZOOM)));
                // Preview connector – same overlay-pane SVG approach as committed connectors
                const previewOverlayProj = getProjection();
                const previewConnector = (() => {
                  if (!previewOverlayProj || !projectionReady || !window.google?.maps) return null;
                  const previewSignZRef = selectedSign.zRef ?? ELEMENT_BASE_ZOOM;
                  const psCtr = previewOverlayProj.fromLatLngToDivPixel(
                    new window.google.maps.LatLng(selectedSign.pos.lat, selectedSign.pos.lng)
                  );
                  const hoverPx = previewOverlayProj.fromLatLngToDivPixel(
                    new window.google.maps.LatLng(uiDrag.hoverPos.lat, uiDrag.hoverPos.lng)
                  );
                  if (!psCtr || !hoverPx) return null;
                  const side = uiDrag.standType === "tripod" ? -1 : 1;
                  const th = ((selectedSign.rotDeg ?? 0) * Math.PI) / 180;
                  const liveZoom = mapRef.current?.getZoom?.() ?? zoomNow;
                  const halfW = (selectedSign.wPx ?? 64) * 0.5 * Math.pow(2, liveZoom - previewSignZRef);
                  return (
                    <OverlayViewF
                      position={selectedSign.pos}
                      mapPaneName="overlayLayer"
                      zIndex={89000}
                      getPixelPositionOffset={() => ({ x: 0, y: 0 })}
                    >
                      <svg
                        style={{ position: "absolute", left: 0, top: 0, width: "1px", height: "1px", overflow: "visible", pointerEvents: "none" }}
                      >
                        <line
                          x1={side * halfW * Math.cos(th)} y1={side * halfW * Math.sin(th)}
                          x2={hoverPx.x - psCtr.x} y2={hoverPx.y - psCtr.y}
                          stroke="#111" strokeWidth={2} strokeDasharray="0.01 8" strokeLinecap="round"
                        />
                      </svg>
                    </OverlayViewF>
                  );
                })();
                return (
                <>
                  {previewConnector}
                  <OverlayViewF position={uiDrag.hoverPos} mapPaneName="overlayMouseTarget" zIndex={97000}>
                    <div
                      style={{
                        transform: "translate(-50%, -50%)",
                        cursor: "crosshair",
                        pointerEvents: "none",
                      }}
                    >
                      {uiDrag.standType === "tripod" ? (
                        <svg viewBox="0 0 64 64" width={28 * previewMapScale} height={28 * previewMapScale}>
                          <rect x="10" y="10" width="44" height="10" rx="1.5" fill="#000" />
                          <rect x="30" y="20" width="4" height="30" fill="#000" />
                        </svg>
                      ) : (
                        <svg viewBox="0 0 96 64" width={40 * previewMapScale} height={28 * previewMapScale}>
                          <circle cx="22" cy="42" r="18" fill="#000" />
                          <circle cx="74" cy="42" r="18" fill="#000" />
                          <rect x="10" y="56" width="76" height="8" fill="#000" />
                        </svg>
                      )}
                    </div>
                  </OverlayViewF>
                </>
                );
              })()}

              {/* ─────────────────── PLACED ARROWS ─────────────────── */}
              {placedArrows.map((arrow) => {
                const isSelected = selectedEntity?.kind === "arrow" && selectedEntity.id === arrow.id;
                const isMovingArrow = uiDrag?.type === "moveArrow" && uiDrag.arrowId === arrow.id;
                const arrowZRef = arrow.zRef ?? ELEMENT_BASE_ZOOM;
                const liveZoom = mapRef.current?.getZoom?.() ?? zoomNow;
                const arrowW = Math.round((arrow.wPx ?? DEFAULT_ARROW_WIDTH_PX) * Math.pow(2, liveZoom - arrowZRef));
                const arrowH = Math.round((arrow.hPx ?? DEFAULT_ARROW_HEIGHT_PX) * Math.pow(2, liveZoom - arrowZRef));

                // Normalised points array — supports legacy single-point field
                const arrowPoints = arrow.points ?? (arrow.point ? [arrow.point] : []);
                const isCreatingPointHere = uiDrag?.type === "createArrowPoint" && uiDrag.arrowId === arrow.id;

                // Corner-pinning offset during resize (mirrors sign behavior)
                const _isResizingThis = uiDrag?.type === "resizeArrow" && uiDrag.arrowId === arrow.id;
                let _resizeTx = 0, _resizeTy = 0;
                if (_isResizingThis) {
                  const _c = uiDrag.corner ?? "se";
                  const _dW = arrowW - (uiDrag.startSignW ?? arrowW);
                  const _dH = arrowH - (uiDrag.startSignH ?? arrowH);
                  const pin = signResizeCenterOffsetPx(_c, _dW, _dH, arrow.rotDeg ?? 0);
                  _resizeTx = pin.x;
                  _resizeTy = pin.y;
                }

                return (
                  <React.Fragment key={arrow.id}>
                    {/* Arrow image overlay */}
                    <OverlayViewF
                      position={arrow.pos}
                      mapPaneName="overlayMouseTarget"
                      zIndex={94000}
                    >
                      <div style={{
                        transform: `translate(calc(-50% + ${_resizeTx}px), calc(-50% + ${_resizeTy}px))`,
                        position: "relative",
                        display: "inline-block",
                        overflow: "visible",
                      }}>
                        <div
                          data-arrow-interactive="1"
                          data-arrow-id={arrow.id}
                          style={{
                            transform: `rotate(${arrow.rotDeg ?? 0}deg)`,
                            transformOrigin: "center center",
                            width: arrowW,
                            height: arrowH,
                            pointerEvents: "auto",
                            cursor: isMovingArrow ? "grabbing" : "pointer",
                            userSelect: "none",
                            position: "relative",
                          }}
                          onMouseEnter={() => setArrowHoveredId(arrow.id)}
                          onMouseLeave={() => setArrowHoveredId(null)}
                          onClick={(ev) => { ev.preventDefault(); ev.stopPropagation(); setSelectedEntity({ kind: "arrow", id: arrow.id }); }}
                          onContextMenu={(ev) => {
                            ev.preventDefault(); ev.stopPropagation();
                            setSelectedEntity({ kind: "arrow", id: arrow.id });
                            openSelectionMenu(ev.clientX, ev.clientY, "arrow", arrow.id, arrow.arrowId ?? "arrow");
                          }}
                          onPointerDown={(ev) => {
                            if (ev.button !== 0) return;
                            ev.preventDefault(); ev.stopPropagation();
                            ev.currentTarget.setPointerCapture?.(ev.pointerId);
                            setSelectedEntity({ kind: "arrow", id: arrow.id });
                            if (!projectionReady) return;
                            const centerPx = latLngToPx(arrow.pos);
                            if (!centerPx) return;
                            const grabPx = clientToDivPx(ev.clientX, ev.clientY);
                            if (!grabPx) return;
                            lockMapInteractions(true);
                            setUiDrag({
                              type: "moveArrow",
                              arrowId: arrow.id,
                              offsetPx: { x: grabPx.x - centerPx.x, y: grabPx.y - centerPx.y },
                            });
                          }}
                        >
                          <img
                            src={arrow.src}
                            alt={arrow.arrowId}
                            draggable={false}
                            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "contain", display: "block", pointerEvents: "none" }}
                          />

                          {/* Selection overlay (border + handles + rotate) */}
                          {isSelected && projectionReady && (() => {
                            const HANDLE = 12, OFF = -6;
                            const handles = [
                              { key: "nw", x: 0,      y: 0,      cursor: "nwse-resize" },
                              { key: "ne", x: arrowW,  y: 0,      cursor: "nesw-resize" },
                              { key: "sw", x: 0,      y: arrowH,  cursor: "nesw-resize" },
                              { key: "se", x: arrowW,  y: arrowH,  cursor: "nwse-resize" },
                            ];
                            const isRotatingThis = uiDrag?.type === "rotateArrow" && uiDrag.arrowId === arrow.id;
                            return (
                              <div
                                data-arrow-interactive="1"
                                style={{
                                  position: "absolute", left: 0, top: 0,
                                  width: arrowW, height: arrowH,
                                  overflow: "visible", pointerEvents: "none",
                                }}
                              >
                                {/* Blue border */}
                                <div style={{
                                  position: "absolute", left: 0, top: 0,
                                  width: arrowW, height: arrowH,
                                  border: "2px solid #7C3AED", borderRadius: 2,
                                  boxSizing: "border-box", background: "transparent",
                                  pointerEvents: "none",
                                }} />

                                {/* 4 corner resize handles */}
                                {handles.map((hnd) => (
                                  <div
                                    key={hnd.key}
                                    data-handle="1"
                                    data-arrow-interactive="1"
                                    style={{
                                      position: "absolute", left: hnd.x + OFF, top: hnd.y + OFF,
                                      width: HANDLE, height: HANDLE,
                                      background: "#fff", border: "1px solid #111",
                                      borderRadius: 2, cursor: hnd.cursor,
                                      pointerEvents: "auto", zIndex: 100,
                                    }}
                                    onPointerDown={(e) => {
                                      e.preventDefault(); e.stopPropagation();
                                      e.currentTarget.setPointerCapture?.(e.pointerId);
                                      if (!projectionReady) return;
                                      const startPointerPx = clientToDivPx(e.clientX, e.clientY);
                                      if (!startPointerPx) return;
                                      lockMapInteractions(true);
                                      setUiDrag({
                                        type: "resizeArrow",
                                        arrowId: arrow.id,
                                        corner: hnd.key,
                                        startSize: { wPx: arrow.wPx, hPx: arrow.hPx, zRef: arrowZRef, rotDeg: arrow.rotDeg ?? 0 },
                                        startPointerPx,
                                        startSignW: arrowW,
                                        startSignH: arrowH,
                                      });
                                    }}
                                  />
                                ))}

                                {/* Rotate handle */}
                                <div
                                  data-handle="1"
                                  data-arrow-interactive="1"
                                  style={{
                                    position: "absolute", left: "50%", top: arrowH + ROTATE_HANDLE_GAP_PX,
                                    transform: "translate(-50%, -50%)",
                                    width: 36, height: 36, borderRadius: 999,
                                    border: isRotatingThis ? "1.5px solid #2563EB" : "1px solid rgba(17,24,39,0.25)",
                                    background: isRotatingThis ? "rgba(37,99,235,0.12)" : "rgba(255,255,255,0.92)",
                                    display: "grid", placeItems: "center",
                                    cursor: isRotatingThis ? "grabbing" : "grab",
                                    pointerEvents: "auto",
                                    boxShadow: "0 2px 10px rgba(0,0,0,0.10)",
                                    zIndex: 100, touchAction: "none", userSelect: "none",
                                  }}
                                  onPointerDown={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    e.currentTarget.setPointerCapture?.(e.pointerId);
                                    if (!projectionReady) return;
                                    const centerPx = latLngToPx(arrow.pos);
                                    if (!centerPx) return;
                                    const startPointerPx = clientToDivPx(e.clientX, e.clientY);
                                    const pointerAngleDeg = startPointerPx
                                      ? (Math.atan2(startPointerPx.y - centerPx.y, startPointerPx.x - centerPx.x) * 180) / Math.PI
                                      : 0;
                                    lockMapInteractions(true);
                                    rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                                    setUiDrag({
                                      type: "rotateArrow",
                                      arrowId: arrow.id,
                                      centerPx,
                                      startAngleDeg: arrow.rotDeg ?? 0,
                                    });
                                  }}
                                >
                                  <RotateIcon active={isRotatingThis} />
                                </div>

                                {/* Point button moved to its own OverlayViewF below — outside the rotated container */}
                              </div>
                            );
                          })()}
                        </div>
                      </div>
                    </OverlayViewF>

                    {/* ── Tripod-style "add point" button — right side of arrow (mirrors sign stand) ── */}
                    {isSelected && projectionReady && (() => {
                      const GAP = 12;
                      const BTN = 32;
                      return (
                        <OverlayViewF
                          position={arrow.pos}
                          mapPaneName="overlayMouseTarget"
                          zIndex={94600}
                        >
                          <div style={{
                            transform: `translate(${Math.round(arrowW / 2) + GAP}px, -50%)`,
                            pointerEvents: "auto",
                          }}>
                            <div
                              data-handle="1"
                              data-arrow-interactive="1"
                              title="Drag to place a tripod point"
                              style={{
                                width: BTN, height: BTN, borderRadius: 8,
                                border: "1.5px solid #7C3AED",
                                background: "rgba(124,58,237,0.08)",
                                display: "grid", placeItems: "center",
                                cursor: "pointer", pointerEvents: "auto",
                                boxShadow: "0 2px 8px rgba(0,0,0,0.08)",
                                userSelect: "none", touchAction: "none",
                              }}
                              onMouseDown={(ev) => { ev.stopPropagation(); ev.preventDefault(); }}
                              onPointerDown={(e) => {
                                e.preventDefault(); e.stopPropagation();
                                e.currentTarget.setPointerCapture?.(e.pointerId);
                                if (!projectionReady) return;
                                lockMapInteractions(true);
                                // anchor starts at the right edge of the arrow
                                const centerPx = latLngToPx(arrow.pos);
                                if (!centerPx) return;
                                const anchorPx = { x: centerPx.x + arrowW / 2, y: centerPx.y };
                                const anchorPos = pxToLatLng(anchorPx) ?? arrow.pos;
                                const grabPx = clientToDivPx(e.clientX, e.clientY);
                                const offsetPx = grabPx
                                  ? { x: grabPx.x - anchorPx.x, y: grabPx.y - anchorPx.y }
                                  : { x: 0, y: 0 };
                                setUiDrag({ type: "createArrowPoint", arrowId: arrow.id, hoverPos: anchorPos, offsetPx });
                              }}
                            >
                              {/* Tripod outline icon — matches TripodAddIcon */}
                              <svg viewBox="0 0 64 64" width={20} height={20} style={{ pointerEvents: "none" }}>
                                <rect x="10" y="10" width="44" height="10" rx="1.5" fill="none" stroke="#7C3AED" strokeWidth="3"/>
                                <rect x="30" y="20" width="4" height="30" fill="none" stroke="#7C3AED" strokeWidth="3"/>
                              </svg>
                            </div>
                          </div>
                        </OverlayViewF>
                      );
                    })()}

                    {/* ── Live drag preview: dotted connector + ghost tripod (mirrors sign stand preview) ── */}
                    {isCreatingPointHere && uiDrag.hoverPos && projectionReady && (() => {
                      const proj = getProjection();
                      const previewScale = Math.max(0.35, Math.min(2, Math.pow(2, (mapRef.current?.getZoom?.() ?? zoomNow) - (arrow.zRef ?? ELEMENT_BASE_ZOOM))));
                      // Connector line: from arrow right-edge to cursor (mirrors sign stand preview exactly)
                      const connectorEl = (() => {
                        if (!proj || !window.google?.maps) return null;
                        const arCtr = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(arrow.pos.lat, arrow.pos.lng));
                        const hPx   = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(uiDrag.hoverPos.lat, uiDrag.hoverPos.lng));
                        if (!arCtr || !hPx) return null;
                        // x1/y1: right edge of arrow in arrow-centered SVG space (no rotation on arrows)
                        const x1 = arrowW / 2;
                        const y1 = 0;
                        return (
                          <OverlayViewF position={arrow.pos} mapPaneName="overlayLayer" zIndex={89000} getPixelPositionOffset={() => ({ x: 0, y: 0 })}>
                            <svg style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, overflow: "visible", pointerEvents: "none" }}>
                              <line
                                x1={x1} y1={y1}
                                x2={hPx.x - arCtr.x} y2={hPx.y - arCtr.y}
                                stroke="#111" strokeWidth={2} strokeDasharray="0.01 8" strokeLinecap="round"
                              />
                            </svg>
                          </OverlayViewF>
                        );
                      })();
                      return (
                        <>
                          {connectorEl}
                          {/* Ghost tripod at cursor */}
                          <OverlayViewF position={uiDrag.hoverPos} mapPaneName="overlayMouseTarget" zIndex={97000}>
                            <div style={{ transform: "translate(-50%, -50%)", cursor: "crosshair", pointerEvents: "none" }}>
                              <svg viewBox="0 0 64 64" width={28 * previewScale} height={28 * previewScale}>
                                <rect x="10" y="10" width="44" height="10" rx="1.5" fill="#000"/>
                                <rect x="30" y="20" width="4"  height="30" fill="#000"/>
                              </svg>
                            </div>
                          </OverlayViewF>
                        </>
                      );
                    })()}

                    {/* ── Placed tripod points: tripod icon + dotted connector + drag + rotate + delete ── */}
                    {arrowPoints.map((pt) => {
                      const ptPos = pt.dLat !== undefined
                        ? { lat: arrow.pos.lat + pt.dLat, lng: arrow.pos.lng + pt.dLng }
                        : (pt.pos ?? null);
                      if (!ptPos || !projectionReady) return null;
                      const isDraggingThis = uiDrag?.type === "moveArrowPoint" && uiDrag.arrowId === arrow.id && uiDrag.pointId === pt.id;
                      const isRotatingThisPt = uiDrag?.type === "rotateArrowPoint" && uiDrag.arrowId === arrow.id && uiDrag.pointId === pt.id;
                      const ptScale = Math.max(0.35, Math.min(2, Math.pow(2, (mapRef.current?.getZoom?.() ?? zoomNow) - (arrow.zRef ?? ELEMENT_BASE_ZOOM))));
                      const arrowCenterPx = latLngToPx(arrow.pos);
                      const ptPx = latLngToPx(ptPos);
                      return (
                        <React.Fragment key={pt.id}>
                          {/* Dotted connector: arrow right-edge → tripod */}
                          {arrowCenterPx && ptPx && (() => {
                            const proj = getProjection();
                            if (!proj || !window.google?.maps) return null;
                            const arCtr = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(arrow.pos.lat, arrow.pos.lng));
                            const stPx2 = proj.fromLatLngToDivPixel(new window.google.maps.LatLng(ptPos.lat, ptPos.lng));
                            if (!arCtr || !stPx2) return null;
                            return (
                              <OverlayViewF position={arrow.pos} mapPaneName="overlayLayer" zIndex={93000} getPixelPositionOffset={() => ({ x: 0, y: 0 })}>
                                <svg style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, overflow: "visible", pointerEvents: "none" }}>
                                  <line
                                    x1={arrowW / 2} y1={0}
                                    x2={stPx2.x - arCtr.x} y2={stPx2.y - arCtr.y}
                                    stroke="#111" strokeWidth={2} strokeDasharray="0.01 8" strokeLinecap="round"
                                  />
                                </svg>
                              </OverlayViewF>
                            );
                          })()}
                          {/* Tripod marker — drag to move, rotates, hidden while dragging (shows ghost instead) */}
                          <OverlayViewF position={ptPos} mapPaneName="overlayMouseTarget" zIndex={96000}>
                            <div
                              data-arrow-interactive="1"
                              style={{
                                transform: "translate(-50%, -50%)",
                                userSelect: "none",
                                visibility: isDraggingThis ? "hidden" : "visible",
                                position: "relative",
                              }}
                            >
                              {/* Rotatable tripod (drag = move, rotation applied via CSS) */}
                              <div
                                style={{
                                  transform: `rotate(${pt.rotDeg ?? 0}deg)`,
                                  cursor: isDraggingThis ? "grabbing" : "grab",
                                  pointerEvents: "auto",
                                  display: "inline-block",
                                }}
                                onPointerDown={(e) => {
                                  e.preventDefault(); e.stopPropagation();
                                  e.currentTarget.setPointerCapture?.(e.pointerId);
                                  if (!projectionReady) return;
                                  const curPtPx = latLngToPx(ptPos);
                                  if (!curPtPx) return;
                                  const grabPx = clientToDivPx(e.clientX, e.clientY);
                                  if (!grabPx) return;
                                  lockMapInteractions(true);
                                  setUiDrag({
                                    type: "moveArrowPoint",
                                    arrowId: arrow.id,
                                    pointId: pt.id,
                                    offsetPx: { x: grabPx.x - curPtPx.x, y: grabPx.y - curPtPx.y },
                                  });
                                }}
                              >
                                <svg viewBox="0 0 64 64" width={28 * ptScale} height={28 * ptScale}>
                                  <rect x="10" y="10" width="44" height="10" rx="1.5" fill="#000"/>
                                  <rect x="30" y="20" width="4"  height="30" fill="#000"/>
                                  {isSelected && (
                                    <rect x="9" y="9" width="46" height="48" rx="3" fill="transparent" stroke="#2563EB" strokeWidth="2" opacity="0.9"/>
                                  )}
                                </svg>
                              </div>
                              {/* Delete × — only when arrow selected */}
                              {isSelected && (
                                <div
                                  style={{
                                    position: "absolute", top: -6, right: -6,
                                    width: 14, height: 14, borderRadius: "50%",
                                    background: "#EF4444", color: "#fff",
                                    fontSize: 10, fontWeight: "bold",
                                    display: "flex", alignItems: "center", justifyContent: "center",
                                    cursor: "pointer", pointerEvents: "auto",
                                    lineHeight: 1,
                                  }}
                                  onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                  onClick={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    pushHistory();
                                    setPlacedArrows((prev) =>
                                      prev.map((a) => a.id !== arrow.id ? a : {
                                        ...a, points: (a.points ?? []).filter((p) => p.id !== pt.id),
                                      })
                                    );
                                  }}
                                >
                                  ×
                                </div>
                              )}
                            </div>
                          </OverlayViewF>

                          {/* Rotate handle — same pattern as sign stand rotation (separate OverlayViewF) */}
                          {isSelected && projectionReady && (
                            <OverlayViewF
                              position={ptPos}
                              mapPaneName="overlayMouseTarget"
                              zIndex={96200}
                            >
                              <div style={{ position: "relative", pointerEvents: "none" }}>
                                <div
                                  style={{
                                    position: "absolute",
                                    left: "50%",
                                    bottom: -28 * ptScale,
                                    transform: "translateX(-50%)",
                                    width: 18 * ptScale,
                                    height: 18 * ptScale,
                                    borderRadius: "999px",
                                    background: "#fff",
                                    border: isRotatingThisPt ? "2px solid #2563EB" : "2px solid #111",
                                    display: "flex",
                                    alignItems: "center",
                                    justifyContent: "center",
                                    cursor: isRotatingThisPt ? "grabbing" : "grab",
                                    pointerEvents: "auto",
                                  }}
                                  onPointerDown={(ev) => {
                                    ev.preventDefault();
                                    ev.stopPropagation();
                                    ev.currentTarget.setPointerCapture?.(ev.pointerId);
                                    rotateStandGuardRef.current = true;
                                    if (!projectionReady) return;
                                    const centerPx = latLngToPx(ptPos);
                                    if (!centerPx) return;
                                    const startPointerPx = clientToDivPx(ev.clientX, ev.clientY);
                                    if (!startPointerPx) return;
                                    const pointerAngleDeg = (Math.atan2(startPointerPx.y - centerPx.y, startPointerPx.x - centerPx.x) * 180) / Math.PI;
                                    lockMapInteractions(true);
                                    rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                                    setUiDrag({
                                      type: "rotateArrowPoint",
                                      arrowId: arrow.id,
                                      pointId: pt.id,
                                      centerPx,
                                      startAngleDeg: pt.rotDeg ?? 0,
                                    });
                                  }}
                                >
                                  <RotateIcon
                                    active={isRotatingThisPt}
                                    style={{ width: 14 * ptScale, height: 14 * ptScale }}
                                  />
                                </div>
                              </div>
                            </OverlayViewF>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </React.Fragment>
                );
              })}

              {/* ========================= ROAD MARKINGS ========================= */}
              {placedRoadMarkings.map((marking) => {
                const isSelected = selectedRoadMarkingId === marking.id;
                const mt = ROAD_MARKING_TYPES.find(m => m.id === marking.type);
                if (!mt) return null;
                const markZRef = marking.zRef ?? ELEMENT_BASE_ZOOM;
                const liveZoom = mapRef.current?.getZoom?.() ?? zoomNow;
                const markW = Math.round((marking.wPx ?? mt.defaultW) * Math.pow(2, liveZoom - markZRef));
                const markH = Math.round((marking.hPx ?? mt.defaultH) * Math.pow(2, liveZoom - markZRef));
                const isMoving = uiDrag?.type === "moveRoadMarking" && uiDrag.markingId === marking.id;
                const isResizing = uiDrag?.type === "resizeRoadMarking" && uiDrag.markingId === marking.id;
                let resizeTx = 0, resizeTy = 0;
                if (isResizing) {
                  const _c = uiDrag.corner ?? "se";
                  const _dW = markW - (uiDrag.startMarkW ?? markW);
                  const _dH = markH - (uiDrag.startMarkH ?? markH);
                  const pin = signResizeCenterOffsetPx(_c, _dW, _dH, marking.rotDeg ?? 0);
                  resizeTx = pin.x; resizeTy = pin.y;
                }
                const HANDLE = 12, OFF = -6;
                const corners = [
                  { key: "nw", x: 0,     y: 0,     cursor: "nwse-resize" },
                  { key: "ne", x: markW, y: 0,     cursor: "nesw-resize" },
                  { key: "sw", x: 0,     y: markH, cursor: "nesw-resize" },
                  { key: "se", x: markW, y: markH, cursor: "nwse-resize" },
                ];
                const isRotatingThis = uiDrag?.type === "rotateRoadMarking" && uiDrag.markingId === marking.id;
                return (
                  <React.Fragment key={marking.id}>
                    <OverlayViewF
                      position={marking.pos}
                      mapPaneName="overlayMouseTarget"
                      zIndex={93000}
                    >
                      <div style={{
                        transform: `translate(calc(-50% + ${resizeTx}px), calc(-50% + ${resizeTy}px))`,
                        position: "relative",
                        display: "inline-block",
                        overflow: "visible",
                      }}>
                        <div
                          style={{
                            transform: `rotate(${marking.rotDeg ?? 0}deg)`,
                            transformOrigin: "center center",
                            width: markW,
                            height: markH,
                            pointerEvents: "auto",
                            cursor: isMoving ? "grabbing" : "pointer",
                            userSelect: "none",
                            position: "relative",
                          }}
                          onClick={(ev) => {
                            ev.preventDefault(); ev.stopPropagation();
                            setSelectedRoadMarkingId(marking.id);
                            setSelectedRoadMarkingType(null);
                          }}
                          onPointerDown={(ev) => {
                            ev.preventDefault(); ev.stopPropagation();
                            markingOverlayClickGuardRef.current = true;
                            ev.currentTarget.setPointerCapture?.(ev.pointerId);
                            setSelectedRoadMarkingId(marking.id);
                            setSelectedRoadMarkingType(null);
                            if (!projectionReady) return;
                            const centerPx = latLngToPx(marking.pos);
                            if (!centerPx) return;
                            const grabPx = clientToDivPx(ev.clientX, ev.clientY);
                            if (!grabPx) return;
                            lockMapInteractions(true);
                            setUiDrag({
                              type: "moveRoadMarking",
                              markingId: marking.id,
                              offsetPx: { x: grabPx.x - centerPx.x, y: grabPx.y - centerPx.y },
                            });
                          }}
                        >
                          {/* SVG marking — dark asphalt bg + white marking */}
                          <svg
                            viewBox={mt.viewBox}
                            width={markW}
                            height={markH}
                            style={{ display: "block", pointerEvents: "none" }}
                          >
                            {mt.renderSvg()}
                          </svg>

                          {/* Selection handles */}
                          {isSelected && projectionReady && (
                            <div style={{
                              position: "absolute", left: 0, top: 0,
                              width: markW, height: markH,
                              overflow: "visible", pointerEvents: "none",
                            }}>
                              {/* Border */}
                              <div style={{
                                position: "absolute", left: 0, top: 0,
                                width: markW, height: markH,
                                border: "2px solid #7C3AED", borderRadius: 2,
                                boxSizing: "border-box", pointerEvents: "none",
                              }} />

                              {/* Corner resize handles */}
                              {corners.map((hnd) => (
                                <div
                                  key={hnd.key}
                                  style={{
                                    position: "absolute",
                                    left: hnd.x + OFF, top: hnd.y + OFF,
                                    width: HANDLE, height: HANDLE,
                                    background: "#fff", border: "1.5px solid #7C3AED",
                                    borderRadius: 2, cursor: hnd.cursor,
                                    pointerEvents: "auto", zIndex: 100,
                                  }}
                                  onPointerDown={(e) => {
                                    e.preventDefault(); e.stopPropagation();
                                    e.currentTarget.setPointerCapture?.(e.pointerId);
                                    if (!projectionReady) return;
                                    const startPointerPx = clientToDivPx(e.clientX, e.clientY);
                                    if (!startPointerPx) return;
                                    lockMapInteractions(true);
                                    setUiDrag({
                                      type: "resizeRoadMarking",
                                      markingId: marking.id,
                                      corner: hnd.key,
                                      startSize: { wPx: marking.wPx, hPx: marking.hPx, zRef: markZRef, rotDeg: marking.rotDeg ?? 0 },
                                      startPointerPx,
                                      startMarkW: markW,
                                      startMarkH: markH,
                                    });
                                  }}
                                />
                              ))}

                              {/* Rotate handle */}
                              <div
                                style={{
                                  position: "absolute", left: "50%", top: markH + 8,
                                  transform: "translate(-50%, 0)",
                                  width: 28, height: 28, borderRadius: 999,
                                  border: isRotatingThis ? "1.5px solid #2563EB" : "1px solid rgba(17,24,39,0.25)",
                                  background: isRotatingThis ? "rgba(37,99,235,0.12)" : "rgba(255,255,255,0.92)",
                                  display: "grid", placeItems: "center",
                                  cursor: isRotatingThis ? "grabbing" : "grab",
                                  pointerEvents: "auto",
                                  boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
                                  zIndex: 100, touchAction: "none", userSelect: "none",
                                }}
                                onPointerDown={(e) => {
                                  e.preventDefault(); e.stopPropagation();
                                  e.currentTarget.setPointerCapture?.(e.pointerId);
                                  if (!projectionReady) return;
                                  const centerPx = latLngToPx(marking.pos);
                                  if (!centerPx) return;
                                  const startPointerPx = clientToDivPx(e.clientX, e.clientY);
                                  const pointerAngleDeg = startPointerPx
                                    ? (Math.atan2(startPointerPx.y - centerPx.y, startPointerPx.x - centerPx.x) * 180) / Math.PI
                                    : 0;
                                  lockMapInteractions(true);
                                  rotationLiveRef.current = { lastAngleDeg: pointerAngleDeg, accumulatedDeg: 0 };
                                  setUiDrag({
                                    type: "rotateRoadMarking",
                                    markingId: marking.id,
                                    centerPx,
                                    startAngleDeg: marking.rotDeg ?? 0,
                                  });
                                }}
                              >
                                <RotateIcon active={isRotatingThis} />
                              </div>

                              {/* Delete button */}
                              <div
                                style={{
                                  position: "absolute", top: -8, right: -8,
                                  width: 18, height: 18, borderRadius: "50%",
                                  background: "#EF4444", color: "#fff",
                                  fontSize: 11, fontWeight: "bold",
                                  display: "flex", alignItems: "center", justifyContent: "center",
                                  cursor: "pointer", pointerEvents: "auto", zIndex: 101,
                                }}
                                onPointerDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
                                onClick={(e) => {
                                  e.preventDefault(); e.stopPropagation();
                                  pushHistory();
                                  setPlacedRoadMarkings((prev) => prev.filter((m) => m.id !== marking.id));
                                  setSelectedRoadMarkingId(null);
                                }}
                              >×</div>
                            </div>
                          )}
                        </div>
                      </div>
                    </OverlayViewF>
                  </React.Fragment>
                );
              })}

              {/* ─────────────── AI MEASUREMENT ANNOTATIONS ─────────────── */}
              {aiMeasurements.map((m, i) => (
                <OverlayViewF key={`aim_${i}`} position={m.pos} mapPaneName="overlayMouseTarget">
                  <div style={{
                    transform: "translate(-50%, -50%)",
                    pointerEvents: "none",
                    background: m.zone ? "rgba(251,191,36,0.92)" : "rgba(255,255,255,0.93)",
                    color: m.zone ? "#78350f" : "#1e293b",
                    border: m.zone ? "1px solid #f59e0b" : "1px solid #cbd5e1",
                    borderRadius: 5,
                    fontSize: 10,
                    fontWeight: 700,
                    padding: "2px 6px",
                    whiteSpace: "nowrap",
                    boxShadow: "0 1px 4px rgba(0,0,0,0.18)",
                    letterSpacing: "0.01em",
                  }}>
                    {m.label}
                  </div>
                </OverlayViewF>
              ))}

            </GoogleMap>

              {/* Export area overlay: dim outside + blue resizable/movable box */}
              {exportMode && printAreaBounds && projectionReady && (() => {
                const isExportDragging = uiDrag?.type === "resizeExportArea" || uiDrag?.type === "moveExportArea";
                const r = isExportDragging
                  ? (exportResizeRef.current?.lastRect ?? exportLiveRect ?? boundsToRectPx(printAreaBounds))
                  : boundsToRectPx(printAreaBounds);
                if (!r || r.w < 10 || r.h < 10) return null;
                const HANDLE = 12;
                const OFF = -6;
                const handles = [
                  { key: "nw", x: OFF, y: OFF, cursor: "nwse-resize", kind: "corner" },
                  { key: "ne", x: r.w - OFF - HANDLE, y: OFF, cursor: "nesw-resize", kind: "corner" },
                  { key: "sw", x: OFF, y: r.h - OFF - HANDLE, cursor: "nesw-resize", kind: "corner" },
                  { key: "se", x: r.w - OFF - HANDLE, y: r.h - OFF - HANDLE, cursor: "nwse-resize", kind: "corner" },
                  { key: "n", x: r.w / 2 - 10, y: OFF, cursor: "ns-resize", kind: "edge" },
                  { key: "s", x: r.w / 2 - 10, y: r.h - OFF - HANDLE, cursor: "ns-resize", kind: "edge" },
                  { key: "w", x: OFF, y: r.h / 2 - 10, cursor: "ew-resize", kind: "edge" },
                  { key: "e", x: r.w - OFF - HANDLE, y: r.h / 2 - 10, cursor: "ew-resize", kind: "edge" },
                ];
                return (
                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      top: 0,
                      right: 0,
                      bottom: 0,
                      zIndex: 95000,
                      pointerEvents: "none",
                    }}
                  >
                    {/* Dim overlay with cutout */}
                    <svg width="100%" height="100%" style={{ position: "absolute", inset: 0, pointerEvents: "none" }}>
                      <defs>
                        <mask id={`export-area-mask-${r.x}-${r.y}`}>
                          <rect x="0" y="0" width="100%" height="100%" fill="white" />
                          <rect x={r.x} y={r.y} width={r.w} height={r.h} fill="black" />
                        </mask>
                      </defs>
                      <rect x="0" y="0" width="100%" height="100%" fill="rgba(0,0,0,0.4)" mask={`url(#export-area-mask-${r.x}-${r.y})`} />
                    </svg>
                    {/* Blue export box — interior is pointer-transparent so map
                        interactions (click, pan, zoom) work through it.
                        Move is via the 8px border strip; resize via corner/edge handles. */}
                    <div
                      style={{
                        position: "absolute",
                        left: r.x,
                        top: r.y,
                        width: r.w,
                        height: r.h,
                        pointerEvents: "none",
                      }}
                    >
                      {/* Blue border (visual only) */}
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          border: "2px solid #2563EB",
                          borderRadius: 2,
                          boxSizing: "border-box",
                          background: "transparent",
                          zIndex: 2,
                          pointerEvents: "none",
                        }}
                      />
                      {/* Thin border strips for moving the box */}
                      {(["top","bottom","left","right"]).map((side) => {
                        const STRIP = 8;
                        const style = {
                          position: "absolute",
                          pointerEvents: "auto",
                          cursor: uiDrag?.type === "moveExportArea" ? "grabbing" : "move",
                          zIndex: 3,
                          ...(side === "top"    && { left: 0, top: 0,            width: "100%", height: STRIP }),
                          ...(side === "bottom" && { left: 0, bottom: 0,         width: "100%", height: STRIP }),
                          ...(side === "left"   && { left: 0, top: STRIP,        width: STRIP,  height: `calc(100% - ${STRIP*2}px)` }),
                          ...(side === "right"  && { right: 0, top: STRIP,       width: STRIP,  height: `calc(100% - ${STRIP*2}px)` }),
                        };
                        return (
                          <div
                            key={side}
                            style={style}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              beginMoveExportArea({ x: e.clientX, y: e.clientY });
                            }}
                          />
                        );
                      })}
                      {/* Resize handles */}
                      {handles.map((hnd) => (
                        <div
                          key={hnd.key}
                          style={{
                            position: "absolute",
                            left: hnd.x,
                            top: hnd.y,
                            width: hnd.kind === "edge" ? (hnd.key === "w" || hnd.key === "e" ? 10 : 20) : HANDLE,
                            height: hnd.kind === "edge" ? (hnd.key === "w" || hnd.key === "e" ? 20 : 10) : HANDLE,
                            background: "#fff",
                            border: "1px solid #111",
                            borderRadius: 2,
                            cursor: hnd.cursor,
                            pointerEvents: "auto",
                            zIndex: 4,
                          }}
                          data-export-handle
                          onPointerDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            beginResizeExportArea(hnd.key, { x: e.clientX, y: e.clientY }, r);
                          }}
                        />
                      ))}
                    </div>
                  </div>
                );
              })()}

           {mapReady && <MapScrollbars mapRef={mapRef} />}

              {/* ── Export PDF (high-resolution tiled map + crisp overlays) ── */}
              {exportMode && printAreaBounds && (
                <div
                  className="no-print"
                  style={{
                    position: "fixed",
                    top: "50%", left: "50%",
                    transform: "translate(-50%, -50%)",
                    zIndex: 100000,
                    display: "flex", flexDirection: "column", gap: 8,
                    background: "#fff", borderRadius: 10,
                    boxShadow: "0 8px 40px rgba(0,0,0,0.22)",
                    border: "1px solid #e5e7eb", padding: 14,
                    fontFamily: "system-ui, sans-serif", minWidth: 210,
                  }}
                >
                    <>
                      <div style={{ fontSize: 11, fontWeight: 600, color: "#6b7280", marginBottom: 6 }}>
                        Resize the blue box, then export:
                      </div>

                      <button
                        type="button"
                        disabled={exportCaptureInProgress}
                        onClick={() => {
                          const isD = uiDrag?.type === "resizeExportArea" || uiDrag?.type === "moveExportArea";
                          const rect = isD
                            ? (exportResizeRef.current?.lastRect ?? exportLiveRect ?? boundsToRectPx(printAreaBounds))
                            : boundsToRectPx(printAreaBounds);
                          if (!rect || rect.w < 10 || rect.h < 10) {
                            alert("Export area is too small.");
                            return;
                          }
                          void exportSelectionToPdf(null, rect);
                        }}
                        style={{
                          padding: "10px 14px",
                          fontSize: 13,
                          fontWeight: 700,
                          textAlign: "left",
                          background: exportCaptureInProgress ? "#9ca3af" : "#15803d",
                          color: "#fff",
                          border: "none",
                          borderRadius: 7,
                          cursor: exportCaptureInProgress ? "not-allowed" : "pointer",
                          lineHeight: 1.3,
                        }}
                      >
                        {exportCaptureInProgress ? (
                          <>⏳ Building PDF…</>
                        ) : (
                          <>
                            Export PDF
                            <div style={{ fontSize: 10, fontWeight: 400, opacity: 0.9, marginTop: 3 }}>
                              Sharp map and labels at your zoom — uses many Static Map tiles (may take a moment).
                            </div>
                          </>
                        )}
                      </button>

                      <div style={{ display: "flex", gap: 6, marginTop: 4 }}>
                        <button
                          onClick={resetExportAreaToViewport}
                          style={{
                            flex: 1, padding: "6px 8px", fontSize: 11,
                            background: "#f3f4f6", color: "#374151",
                            border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer",
                          }}
                        >Reset</button>
                        <button
                          onClick={cancelExportToPdf}
                          style={{
                            flex: 1, padding: "6px 8px", fontSize: 11,
                            background: "#fff", color: "#6b7280",
                            border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer",
                          }}
                        >Cancel</button>
                      </div>
                    </>
                </div>
              )}

          
        
            </div>
          )}
        </div>
      {selectionMenu && (
        <FloatingSelectionMenu
          menu={selectionMenu}
          onCut={handleCut}
          onCopy={handleCopy}
          onToggleLegend={handleLegendToggle}
          legendExclusions={legendExclusions}
        />
      )}
      <AiAssistant />
      </main>
      {/* ── STATUS BAR ── */}
      <div className="no-print" style={{ height: 24, borderTop: "1px solid #E2E8F0", background: "#F8FAFC", display: "flex", alignItems: "center", padding: "0 12px", gap: 14, flexShrink: 0, overflow: "hidden", fontFamily: "Inter, sans-serif" }}>
        <span style={{ fontSize: 11, color: "#64748B" }}>
          {activeTool ? `Tool: ${activeTool.replace("insert:", "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase())}` : "No tool selected"}
        </span>
        <span style={{ fontSize: 11, color: "#CBD5E1" }}>|</span>
        <span style={{ fontSize: 11, color: "#64748B" }}>Zoom: {Math.round((mapView.zoom ?? 18) * 10) / 10}</span>
        {mapView.center && (
          <>
            <span style={{ fontSize: 11, color: "#CBD5E1" }}>|</span>
            <span style={{ fontSize: 11, color: "#64748B" }}>{mapView.center.lat?.toFixed(5)}, {mapView.center.lng?.toFixed(5)}</span>
          </>
        )}
      </div>
    </div>
  );


/** =========================
 * Page frame boundary box (same handle mechanism as picture/insert box)
 * ========================= */
function PageFrameBox({ w, h, onBeginResize }) {
  const HANDLE = 12;
  const OFF = -6;
  const handles = [
    { key: "nw", x: OFF, y: OFF, cursor: "nwse-resize", kind: "corner" },
    { key: "ne", x: w - OFF - HANDLE, y: OFF, cursor: "nesw-resize", kind: "corner" },
    { key: "sw", x: OFF, y: h - OFF - HANDLE, cursor: "nesw-resize", kind: "corner" },
    { key: "se", x: w - OFF - HANDLE, y: h - OFF - HANDLE, cursor: "nwse-resize", kind: "corner" },
    { key: "n", x: w / 2 - 10, y: OFF, cursor: "ns-resize", kind: "edge" },
    { key: "s", x: w / 2 - 10, y: h - OFF - HANDLE, cursor: "ns-resize", kind: "edge" },
    { key: "w", x: OFF, y: h / 2 - 10, cursor: "ew-resize", kind: "edge" },
    { key: "e", x: w - OFF - HANDLE, y: h / 2 - 10, cursor: "ew-resize", kind: "edge" },
  ];
  return (
    <div className="no-print" style={{ position: "absolute", left: 0, top: 0, width: w, height: h, pointerEvents: "none", zIndex: 90000 }}>
      <div
        style={{
          position: "absolute", left: 0, top: 0, width: w, height: h,
          border: "2px solid #2563EB", borderRadius: 2, boxSizing: "border-box",
          background: "transparent", pointerEvents: "none",
        }}
      />
      {handles.map((hnd) => (
        <div
          key={hnd.key}
          data-handle="1"
          style={{
            position: "absolute", left: hnd.x, top: hnd.y,
            width: hnd.kind === "edge" ? (hnd.key === "w" || hnd.key === "e" ? 10 : 20) : HANDLE,
            height: hnd.kind === "edge" ? (hnd.key === "w" || hnd.key === "e" ? 20 : 10) : HANDLE,
            background: "#fff", border: "1px solid #111", borderRadius: 2,
            cursor: hnd.cursor, pointerEvents: "auto",
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onBeginResize(hnd.key, { x: e.clientX, y: e.clientY });
          }}
        />
      ))}
    </div>
  );
}

/** =========================
 * Generic Box selection overlay (Legend/Manifest/Title)
 * ========================= */
function BoxSelectionOverlay({ w, h, onBeginResize, onBeginRotate, rotateGapPx = 22, cornersOnly = false }) {
  const HANDLE = 12;
  const OFF = -6;
  const borderColor = "#7C3AED";
  const handleFill = "#fff";
  const handleBorder = "#111";

    const handles = [
    // corners (squares)
    { key: "nw", x: OFF, y: OFF, cursor: "nwse-resize", kind: "corner" },
    { key: "ne", x: w - OFF - HANDLE, y: OFF, cursor: "nesw-resize", kind: "corner" },
    { key: "sw", x: OFF, y: h - OFF - HANDLE, cursor: "nesw-resize", kind: "corner" },
    { key: "se", x: w - OFF - HANDLE, y: h - OFF - HANDLE, cursor: "nwse-resize", kind: "corner" },

    // sides (little bars like Canva)
    { key: "n", x: w / 2 - 10, y: OFF, cursor: "ns-resize", kind: "edge" },
    { key: "s", x: w / 2 - 10, y: h - OFF - HANDLE, cursor: "ns-resize", kind: "edge" },
    { key: "w", x: OFF, y: h / 2 - 10, cursor: "ew-resize", kind: "edge" },
    { key: "e", x: w - OFF - HANDLE, y: h / 2 - 10, cursor: "ew-resize", kind: "edge" },
  ].filter((hnd) => !cornersOnly || hnd.kind === "corner");

  return (
    <div className="no-print" style={{ position: "absolute", left: 0, top: 0, width: w, height: h, pointerEvents: "none", zIndex: 50 }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          top: 0,
          width: w,
          height: h,
          border: `2px solid ${borderColor}`,
          borderRadius: 2,
          boxSizing: "border-box",
          background: "transparent",
          pointerEvents: "none",
          boxShadow: "0 0 0 1px rgba(255,255,255,0.9)",
        }}
      />

      {handles.map((hnd) => (
        <div
          key={hnd.key}
          data-handle="1"
                    style={{
            position: "absolute",
            left: hnd.x,
            top: hnd.y,

            // Canva-style: corners are squares, sides are bars
           width:
  hnd.kind === "edge"
    ? (hnd.key === "w" || hnd.key === "e" ? 10 : 20) // W/E vertical bar
    : HANDLE,
height:
  hnd.kind === "edge"
    ? (hnd.key === "w" || hnd.key === "e" ? 20 : 10) // W/E vertical bar
    : HANDLE,

            background: handleFill,
            border: `1px solid ${handleBorder}`,
            borderRadius: 2,
            cursor: hnd.cursor,
            pointerEvents: "auto",
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onBeginResize(hnd.key, { x: e.clientX, y: e.clientY });
          }}
        />
      ))}

      {/* Rotate handle (only if provided) */}
      {onBeginRotate && (
        <div
          data-handle="1"
          style={{
            position: "absolute",
            left: "50%",
            top: h + rotateGapPx,
            transform: "translate(-50%, -50%)",
            width: 34,
            height: 34,
            borderRadius: 999,
            border: "1px solid rgba(17,24,39,0.25)",
            background: "rgba(255,255,255,0.92)",
            display: "grid",
            placeItems: "center",
            cursor: "grab",
            pointerEvents: "auto",
            boxShadow: "0 2px 10px rgba(0,0,0,0.10)",
          }}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onBeginRotate({ x: e.clientX, y: e.clientY });
          }}
        >
          <RotateIcon active={false} />
        </div>
      )}
    </div>
  );
}


/** =========================
 * Sign selection overlay
 * ========================= */
function SignSelectionOverlay({
  sign,
  rotateGapPx,
  onBeginRotate,
  onBeginResize,
  onBeginCreateStand,
  onBeginMove,
  isMoving,
  isRotating,
  showRotateHandle = true,
  onMouseEnter,
  onMouseLeave,
  embedded = false,
  sizePct,
  onSizeStep,
  onSizeSet,
  onSizeReset,
  onSliderPointerDown,
  onSliderPointerUp,
}) {
  const borderColor = "#7C3AED";
  const sliderTrackRef  = React.useRef(null);
  const sliderFillRef   = React.useRef(null);
  const sliderThumbRef  = React.useRef(null);
  const sliderPctRef    = React.useRef(null);
  const sizePanelRef    = React.useRef(null);
  // Keep latest callbacks + sizePct in a ref so the effect runs only once.
  const sliderCbRef = React.useRef({});
  sliderCbRef.current = { onSliderPointerDown, onSliderPointerUp, onSizeSet, sizePct };

  React.useEffect(() => {
    const MIN = 30, MAX = 300, STEP = 1;
    let dragCancel = null;

    const setSliderVisual = (val) => {
      const fillPct = Math.max(0, Math.min(100, (val - MIN) / (MAX - MIN) * 100));
      if (sliderFillRef.current)  sliderFillRef.current.style.width = fillPct + "%";
      if (sliderThumbRef.current) sliderThumbRef.current.style.left  = fillPct + "%";
      if (sliderPctRef.current)   sliderPctRef.current.textContent   = val + "%";
    };

    const onDown = (e) => {
      const track = sliderTrackRef.current;
      if (!track || e.button !== 0 || !track.contains(e.target)) return;
      e.stopPropagation(); e.stopImmediatePropagation(); e.preventDefault();

      // Route all future pointer events to the track. Per spec, setPointerCapture
      // may be called on any element from within a pointerdown handler even if
      // that element is not the event's currentTarget.
      try { track.setPointerCapture(e.pointerId); } catch (_) {}

      // Freeze the track rect NOW — before any transform changes — as the stable
      // coordinate reference for the entire drag operation.
      const trackRect  = track.getBoundingClientRect();
      const pointerId  = e.pointerId;
      const startPct   = sliderCbRef.current.sizePct ?? 100;

      // Grab offset: if the pointer lands within 8 px of the thumb center, store
      // the offset so the thumb doesn't jump on the first move.
      const thumbCenterX = trackRect.left + ((startPct - MIN) / (MAX - MIN)) * trackRect.width;
      const grabOffset   = Math.abs(e.clientX - thumbCenterX) < 8 ? (e.clientX - thumbCenterX) : 0;

      // Scale only the preview wrapper (img only). The slider and handles live in
      // a sibling subtree that is never transformed, so their rects stay stable.
      const signDiv    = track.closest("[data-sign-id]");
      const previewDiv = signDiv?.querySelector("[data-sign-preview]");
      let pendingVal   = null;

      sliderCbRef.current.onSliderPointerDown?.();

      const getValFromX = (clientX) => {
        const adj = Math.max(0, Math.min(1, (clientX - grabOffset - trackRect.left) / trackRect.width));
        return Math.min(MAX, Math.max(MIN, Math.round(MIN + adj * (MAX - MIN))));
      };

      const applyLive = (val) => {
        pendingVal = val;
        setSliderVisual(val);
        if (previewDiv) previewDiv.style.transform = "scale(" + (val / startPct) + ")";
      };

      applyLive(getValFromX(e.clientX));

      let cleanupFns = null;

      const cancel = (commit) => {
        if (!cleanupFns) return;
        const { onDocMove, onDocUpOk, onDocCancel, onLostCapture } = cleanupFns;
        cleanupFns = null;
        dragCancel  = null;
        document.removeEventListener("pointermove",        onDocMove,     { capture: true });
        document.removeEventListener("pointerup",          onDocUpOk,     { capture: true });
        document.removeEventListener("pointercancel",      onDocCancel,   { capture: true });
        document.removeEventListener("lostpointercapture", onLostCapture, { capture: true });
        if (previewDiv) previewDiv.style.transform = "";
        if (commit && pendingVal !== null) sliderCbRef.current.onSizeSet?.(pendingVal);
        sliderCbRef.current.onSliderPointerUp?.();
      };

      const onDocMove     = (me) => { if (me.pointerId !== pointerId) return; me.stopPropagation(); me.stopImmediatePropagation(); applyLive(getValFromX(me.clientX)); };
      const onDocUpOk     = (ue) => { if (ue.pointerId === pointerId) cancel(true);  };
      const onDocCancel   = (ue) => { if (ue.pointerId === pointerId) cancel(false); };
      const onLostCapture = (ue) => { if (ue.pointerId === pointerId) cancel(false); };

      document.addEventListener("pointermove",        onDocMove,     { capture: true });
      document.addEventListener("pointerup",          onDocUpOk,     { capture: true });
      document.addEventListener("pointercancel",      onDocCancel,   { capture: true });
      document.addEventListener("lostpointercapture", onLostCapture, { capture: true });

      cleanupFns = { onDocMove, onDocUpOk, onDocCancel, onLostCapture };
      dragCancel  = () => cancel(false);
    };

    document.addEventListener("pointerdown", onDown, { capture: true });
    return () => {
      document.removeEventListener("pointerdown", onDown, { capture: true });
      if (dragCancel) dragCancel();
    };
  }, []);
  // 9px visual handle, centered on corner (OFF=-4.5)
  const HANDLE = 9;
  const OFF = -4;
  // Invisible hit area padding around each handle
  const HIT = 10;

  const w = sign.wPx;
  const h = sign.hPx;

  const handles = [
    { key: "nw", x: 0, y: 0, cursor: "nwse-resize" },
    { key: "ne", x: w, y: 0, cursor: "nesw-resize" },
    { key: "sw", x: 0, y: h, cursor: "nesw-resize" },
    { key: "se", x: w, y: h, cursor: "nwse-resize" },
  ];

  const szBtnStyle = {
    border: "none", background: "transparent", cursor: "pointer",
    fontSize: 15, fontWeight: 700, padding: "0 4px", color: "#1E293B",
    lineHeight: 1, display: "grid", placeItems: "center", width: 22, height: 22,
  };

  return (
    <div
      data-sign-interactive="1"
      {...(!embedded ? { "data-sign-id": sign.id } : {})}
      style={{
        position: embedded ? "absolute" : "relative",
        left: embedded ? 0 : undefined,
        top: embedded ? 0 : undefined,
        width: w,
        height: h,
        overflow: "visible",
        transform: embedded ? "none" : `rotate(${sign.rotDeg}deg)`,
        pointerEvents: "auto",
        userSelect: "none",
        cursor: isMoving ? "grabbing" : "grab",
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        if (e.target?.dataset?.handle === "1") return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture?.(e.pointerId);
        if (onBeginMove) onBeginMove({ x: e.clientX, y: e.clientY });
      }}
    >
      {/* Selection border */}
      <div
        style={{
          position: "absolute",
          left: 0, top: 0, width: w, height: h,
          border: `2px solid ${borderColor}`,
          borderRadius: 2,
          boxSizing: "border-box",
          background: "transparent",
          pointerEvents: "none",
        }}
      />

      {/* Corner resize handles — only 4 corners, aspect-ratio locked */}
      {handles.map((hnd) => (
        <div
          key={hnd.key}
          data-handle="1"
          data-sign-interactive="1"
          style={{
            position: "absolute",
            left: hnd.x + OFF - HIT,
            top: hnd.y + OFF - HIT,
            width: HANDLE + HIT * 2,
            height: HANDLE + HIT * 2,
            cursor: hnd.cursor,
            pointerEvents: "auto",
            zIndex: 100,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.setPointerCapture?.(e.pointerId);
            onBeginResize(hnd.key, { x: e.clientX, y: e.clientY });
          }}
        >
          <div
            data-handle="1"
            style={{
              width: HANDLE,
              height: HANDLE,
              background: "#fff",
              border: "1.5px solid #2563EB",
              borderRadius: 2,
              boxShadow: "0 1px 3px rgba(37,99,235,0.25)",
              pointerEvents: "none",
            }}
          />
        </div>
      ))}

      {/* Add-support actions */}
      {onBeginCreateStand && (
        <SignSupportActions
          signW={w}
          signH={h}
          onAddTripod={(pt) => onBeginCreateStand("tripod", pt)}
          onAddWindmaster={(pt) => onBeginCreateStand("windmaster", pt)}
        />
      )}

      {/* Rotate handle */}
      {showRotateHandle && (
        <div
          data-handle="1"
          data-sign-interactive="1"
          style={{
            position: "absolute",
            left: "50%",
            top: h + rotateGapPx,
            transform: "translate(-50%, -50%)",
            width: 36, height: 36,
            borderRadius: 999,
            border: isRotating ? "1.5px solid #2563EB" : "1px solid rgba(17,24,39,0.25)",
            background: isRotating ? "rgba(37,99,235,0.12)" : "rgba(255,255,255,0.92)",
            display: "grid", placeItems: "center",
            cursor: isRotating ? "grabbing" : "grab",
            pointerEvents: "auto",
            boxShadow: "0 2px 10px rgba(0,0,0,0.10)",
            zIndex: 100,
            touchAction: "none",
            userSelect: "none",
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            e.stopPropagation();
            e.currentTarget.setPointerCapture?.(e.pointerId);
            if (onBeginRotate) onBeginRotate({ x: e.clientX, y: e.clientY, pointerId: e.pointerId });
          }}
          onMouseDown={(e) => {
            if (typeof window !== "undefined" && "PointerEvent" in window) return;
            e.preventDefault();
            e.stopPropagation();
            if (onBeginRotate) onBeginRotate({ x: e.clientX, y: e.clientY });
          }}
        >
          <RotateIcon active={isRotating} />
        </div>
      )}

      {/* Size control panel */}
      {onSizeStep && (
        <div
          ref={sizePanelRef}
          className="no-print"
          data-sign-interactive="1"
          style={{
            position: "absolute",
            top: h + (rotateGapPx ?? 28) + 26,
            left: "50%",
            transform: "translateX(-50%)",
            display: "flex",
            alignItems: "center",
            gap: 2,
            background: "rgba(255,255,255,0.97)",
            border: "1px solid #E2E8F0",
            borderRadius: 8,
            padding: "3px 6px",
            boxShadow: "0 2px 8px rgba(0,0,0,0.12)",
            whiteSpace: "nowrap",
            pointerEvents: "auto",
            zIndex: 110,
            fontFamily: "Inter, -apple-system, sans-serif",
            userSelect: "none",
          }}
        >
          <button
            data-handle="1"
            title="Smaller"
            onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onSizeStep(-1); }}
            style={szBtnStyle}
          >−</button>
          {/* Custom div slider — avoids <input type="range"> shadow-DOM / Google Maps pointer-capture conflict.
              Fill/thumb positions are driven by DOM refs during drag (no React re-render mid-drag). */}
          <div
            ref={sliderTrackRef}
            data-handle="1"
            style={{ width: 72, height: 20, cursor: "pointer", position: "relative", display: "flex", alignItems: "center", flexShrink: 0, touchAction: "none" }}
          >
            <div style={{ width: "100%", height: 4, background: "#CBD5E1", borderRadius: 2, position: "relative" }}>
              <div
                ref={sliderFillRef}
                style={{
                  position: "absolute", left: 0, height: "100%", borderRadius: 2,
                  width: `${Math.max(0, Math.min(100, ((sizePct ?? 100) - 30) / 270 * 100))}%`,
                  background: "#2563EB",
                }}
              />
              <div
                ref={sliderThumbRef}
                style={{
                  position: "absolute", top: "50%", borderRadius: "50%",
                  left: `${Math.max(0, Math.min(100, ((sizePct ?? 100) - 30) / 270 * 100))}%`,
                  transform: "translate(-50%, -50%)",
                  width: 12, height: 12, background: "#2563EB",
                  boxShadow: "0 1px 3px rgba(0,0,0,0.25)",
                }}
              />
            </div>
          </div>
          <button
            data-handle="1"
            title="Larger"
            onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onSizeStep(1); }}
            style={szBtnStyle}
          >+</button>
          <span
            ref={sliderPctRef}
            style={{ fontSize: 11, fontWeight: 600, color: "#1E293B", minWidth: 34, textAlign: "center" }}
          >
            {sizePct ?? 100}%
          </span>
          <button
            data-handle="1"
            title="Reset size"
            onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); onSizeReset?.(); }}
            style={{ ...szBtnStyle, color: "#2563EB", fontSize: 13 }}
          >↺</button>
        </div>
      )}
    </div>
  );
}

/* ================= UI Components ================= */
function TabButton({ label, active, onClick }) {
  return (
    <button
      type="button"
      onPointerDown={(e) => { e.stopPropagation(); onClick?.(); }}
      onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = "#F1F5F9"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = active ? "#DBEAFE" : "transparent"; }}
      style={{
        border: "none",
        background: active ? "#DBEAFE" : "transparent",
        color: active ? "#2563EB" : "#1E293B",
        padding: "5px 10px",
        borderRadius: 5,
        cursor: "pointer",
        fontSize: 14,
        fontWeight: active ? 600 : 500,
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        pointerEvents: "auto",
        touchAction: "manipulation",
        lineHeight: "22px",
      }}
    >
      {label}
    </button>
  );
}

function NavQuickBtn({ children, onClick, title, disabled = false }) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      onMouseEnter={(e) => { if (!disabled) e.currentTarget.style.background = "#F1F5F9"; }}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      style={{
        border: "none",
        background: "transparent",
        color: disabled ? "#CBD5E1" : "#1E293B",
        width: 28,
        height: 28,
        borderRadius: 4,
        cursor: disabled ? "default" : "pointer",
        display: "grid",
        placeItems: "center",
        flexShrink: 0,
      }}
    >
      {children}
    </button>
  );
}

function RibbonGroup({ children }) {
  return (
    <div
      style={{
        display: "flex",
        gap: 2,
        alignItems: "flex-start",
        flexWrap: "wrap",
        padding: "2px 4px",
        borderRight: "1px solid #E2E8F0",
        marginRight: 4,
      }}
    >
      {children}
    </div>
  );
}

function RibbonIconButton({ icon: Icon, label, onClick, active = false, disabled = false, tooltip }) {
  return (
    <button
      type="button"
      title={tooltip || label}
      disabled={disabled}
      onPointerDown={(e) => { e.stopPropagation(); if (!disabled) onClick?.(); }}
      onMouseEnter={(e) => { if (!active && !disabled) e.currentTarget.style.background = "#F1F5F9"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = active ? "#DBEAFE" : "transparent"; }}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 3,
        border: "none",
        background: active ? "#DBEAFE" : "transparent",
        color: active ? "#2563EB" : disabled ? "#CBD5E1" : "#1E293B",
        borderRadius: 5,
        padding: "5px 8px",
        cursor: disabled ? "not-allowed" : "pointer",
        fontSize: 11,
        fontWeight: 500,
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        minWidth: 50,
        height: 54,
        pointerEvents: "auto",
        touchAction: "manipulation",
        userSelect: "none",
        flexShrink: 0,
      }}
    >
      {Icon && <Icon size={22} strokeWidth={1.75} />}
      <span style={{ lineHeight: 1.1, textAlign: "center" }}>{label}</span>
    </button>
  );
}

function RibbonTextButton({ label, onClick, active = false, variant = "solid" }) {
  return (
    <button
      type="button"
      onPointerDown={(e) => { e.stopPropagation(); onClick?.(); }}
      onMouseEnter={(e) => { if (!active) e.currentTarget.style.background = "#F1F5F9"; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = active ? "#DBEAFE" : "#fff"; }}
      style={{
        border: `1px solid ${active ? "#2563EB" : "#E2E8F0"}`,
        background: active ? "#DBEAFE" : "#fff",
        color: active ? "#2563EB" : "#1E293B",
        borderRadius: 5,
        padding: "5px 10px",
        cursor: "pointer",
        fontSize: 13,
        fontWeight: active ? 600 : 500,
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        pointerEvents: "auto",
        touchAction: "manipulation",
        userSelect: "none",
      }}
    >
      {label}
    </button>
  );
}

function Dropdown({ children }) {
  return (
    <div
      style={{
        position: "absolute",
        top: "100%",
        left: 0,
        marginTop: 4,
        background: "#fff",
        border: "1px solid #E2E8F0",
        borderRadius: 8,
        padding: "4px",
        minWidth: 200,
        boxShadow: "0 8px 24px rgba(0,0,0,0.10), 0 2px 6px rgba(0,0,0,0.06)",
        zIndex: 9999,
      }}
    >
      {children}
    </div>
  );
}

function DropItem({ icon: Icon, label, onClick, shortcut }) {
  return (
    <button
      type="button"
      onClick={onClick}
      onMouseEnter={(e) => (e.currentTarget.style.background = "#F1F5F9")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
      style={{
        width: "100%",
        textAlign: "left",
        border: "none",
        background: "transparent",
        padding: "7px 10px",
        borderRadius: 5,
        cursor: "pointer",
        fontSize: 13,
        fontFamily: "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        fontWeight: 500,
        color: "#1E293B",
        display: "flex",
        alignItems: "center",
        gap: 10,
      }}
    >
      {Icon && <Icon size={15} strokeWidth={1.75} style={{ color: "#64748B", flexShrink: 0 }} />}
      <span style={{ flex: 1 }}>{label}</span>
      {shortcut && <span style={{ fontSize: 11, color: "#94A3B8", fontFamily: "monospace" }}>{shortcut}</span>}
    </button>
  );
}

function Divider() {
  return <div style={{ height: 1, background: "#E2E8F0", margin: "4px 0" }} />;
}
}

// =================== CONTEXT MENU COMPONENT ===================
function FloatingSelectionMenu({ menu, onCut, onCopy, onToggleLegend, legendExclusions }) {
  const supportsLegend = menu.entityType !== "insert";
  const isIncluded = menu.typeId ? !legendExclusions.has(menu.typeId) : true;
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
  const base = {
    display: "flex", alignItems: "center", width: "100%",
    border: "none", background: "transparent", textAlign: "left",
    padding: "6px 12px", cursor: "pointer", fontSize: 13,
    color: "#111", fontFamily: font, lineHeight: 1.4, borderRadius: 4,
    boxSizing: "border-box",
  };
  const hl = (e) => (e.currentTarget.style.background = "#e8eaed");
  const ul = (e) => (e.currentTarget.style.background = "transparent");
  return (
    <div
      id="sel-menu-popup"
      style={{
        position: "fixed", left: menu.x, top: menu.y, zIndex: 999999,
        background: "#fff", borderRadius: 6,
        boxShadow: "0 1px 4px rgba(0,0,0,0.18), 0 4px 16px rgba(0,0,0,0.12)",
        border: "1px solid rgba(0,0,0,0.08)",
        padding: "4px", minWidth: 160,
        fontFamily: font,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button style={base} onClick={onCut} onMouseEnter={hl} onMouseLeave={ul}>Cut</button>
      <button style={base} onClick={onCopy} onMouseEnter={hl} onMouseLeave={ul}>Copy</button>
      {supportsLegend && (
        <>
          <div style={{ height: 1, background: "#e0e0e0", margin: "3px 0" }} />
          <button
            style={{ ...base, gap: 6 }}
            onClick={() => onToggleLegend(menu.typeId)}
            onMouseEnter={hl} onMouseLeave={ul}
          >
            <span style={{ width: 13, fontSize: 12, color: "#1a73e8", fontWeight: 700, flexShrink: 0 }}>
              {isIncluded ? "✓" : ""}
            </span>
            Include in Legend
          </button>
        </>
      )}
    </div>
  );
}
