import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GoogleMap, Marker, Polygon, useLoadScript } from "@react-google-maps/api";

import WorkGeometryControls, { WorkGeometryOverlay } from "./WorkGeometryControls";

export default function GoogleMapPicker({ geometryMode = false, onConfirm, confirmLabel = "Confirm Location", confirmColor = "#0f172a" }) {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  const libraries = useMemo(() => ["places", "geometry"], []);
  const { isLoaded, loadError } = useLoadScript({
    id: "gmap-script",
    googleMapsApiKey: apiKey,
    libraries,
  });

  const [polygon, setPolygon] = useState([]);
  const [road, setRoad] = useState([]);
  const [mode, setMode] = useState("polygon");
  const [map, setMap] = useState(null);
  const mapRef = useRef(null);

  // ── Pin mode state ──
  const [marker, setMarker] = useState(null);
  const [label, setLabel] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [placesLib, setPlacesLib] = useState(null);
  const sessionTokenRef = useRef(null);

  // ── Draw mode state ──
  const [drawMode, setDrawMode] = useState(false);        // pencil active
  const [drawnPoints, setDrawnPoints] = useState([]);     // current in-progress polygon vertices
  const [confirmedSegments, setConfirmedSegments] = useState([]); // [{points, lengthM}]
  const [geometryConfirmed, setGeometryConfirmed] = useState(false); // after "Confirm Geometry"
  const [polygonLengthM, setPolygonLengthM] = useState(0); // total length across all segments

  const defaultCenter = useMemo(() => ({ lat: 43.6532, lng: -79.3832 }), []);

  // Load the new Places library once Maps JS API is ready
  useEffect(() => {
    if (!isLoaded) return;
    window.google.maps.importLibrary("places").then((lib) => {
      setPlacesLib(lib);
    }).catch((err) => {
      console.error("Failed to load Places library:", err);
    });
  }, [isLoaded]);

  const fetchSuggestions = useCallback(async (input) => {
    if (!input || input.length < 2 || !placesLib) { setSuggestions([]); return; }
    try {
      if (!sessionTokenRef.current) {
        sessionTokenRef.current = new placesLib.AutocompleteSessionToken();
      }
      const { suggestions: s } = await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input,
        sessionToken: sessionTokenRef.current,
      });
      setSuggestions(s || []);
    } catch (err) {
      console.error("Autocomplete error:", err);
      setSuggestions([]);
    }
  }, [placesLib]);

  const selectSuggestion = useCallback(async (suggestion) => {
    try {
      const place = suggestion.placePrediction.toPlace();
      await place.fetchFields({ fields: ["displayName", "formattedAddress", "location"] });
      const loc = place.location;
      const lat = typeof loc.lat === "function" ? loc.lat() : loc.lat;
      const lng = typeof loc.lng === "function" ? loc.lng() : loc.lng;
      setMarker({ lat, lng });
      const addr = place.formattedAddress || place.displayName?.text || "";
      setLabel(addr);
      setInputValue(addr);
      setSuggestions([]);
      sessionTokenRef.current = null;
      const m = mapRef.current;
      if (m) { m.panTo({ lat, lng }); m.setZoom(16); }
    } catch (err) {
      console.error("Place details error:", err);
    }
  }, []);

  // ── Map click: add polygon point (draw mode) or drop pin (pin mode) ──
  const onMapClick = useCallback((e) => {
    const lat = e.latLng.lat();
    const lng = e.latLng.lng();
    if (geometryMode) {
      (mode === "polygon" ? setPolygon : setRoad)(points => [...points, { lat, lng }]);
      return;
    }
    if (drawMode && !geometryConfirmed) {
      setDrawnPoints(prev => [...prev, { lat, lng }]);
    } else if (!drawMode) {
      setMarker({ lat, lng });
      setLabel("Pinned location");
    }
  }, [geometryMode, mode, drawMode, geometryConfirmed]);

  // ── Activate pencil draw mode ──
  function startDrawing() {
    setDrawMode(true);
    setGeometryConfirmed(false);
    setDrawnPoints([]);
    setMarker(null);
    setLabel("");
  }

  // ── Switch back to pin mode ──
  function switchToPin() {
    setDrawMode(false);
    setGeometryConfirmed(false);
    setDrawnPoints([]);
    setMarker(null);
    setLabel("");
  }

  // ── Undo last drawn point ──
  function undoPoint() {
    setDrawnPoints(prev => prev.slice(0, -1));
  }

  // ── Confirm Geometry: compute centroid + work zone length from bounding box ──
  function confirmGeometry() {
    if (drawnPoints.length < 3) return;
    const lat = drawnPoints.reduce((s, p) => s + p.lat, 0) / drawnPoints.length;
    const lng = drawnPoints.reduce((s, p) => s + p.lng, 0) / drawnPoints.length;

    const lats = drawnPoints.map(p => p.lat);
    const lngs = drawnPoints.map(p => p.lng);
    const latSpanM = (Math.max(...lats) - Math.min(...lats)) * 111320;
    const lngSpanM = (Math.max(...lngs) - Math.min(...lngs)) * 111320 * Math.cos(lat * Math.PI / 180);
    const segLengthM = Math.max(1, Math.round(Math.max(latSpanM, lngSpanM)));

    const allSegs = [...confirmedSegments, { points: drawnPoints, lengthM: segLengthM }];
    setConfirmedSegments(allSegs);

    // Combined centroid and total length across all segments
    const allPts = allSegs.flatMap(s => s.points);
    const centLat = allPts.reduce((s, p) => s + p.lat, 0) / allPts.length;
    const centLng = allPts.reduce((s, p) => s + p.lng, 0) / allPts.length;
    const totalLength = allSegs.reduce((s, seg) => s + seg.lengthM, 0);

    setPolygonLengthM(totalLength);
    setMarker({ lat: centLat, lng: centLng });
    setLabel("Drawn work area");
    setGeometryConfirmed(true);
    setDrawMode(false);
    setDrawnPoints([]);
  }

  // ── Add another segment without discarding confirmed ones ──
  function addSegment() {
    setDrawMode(true);
    setGeometryConfirmed(false);
    setDrawnPoints([]);
  }

  // ── Redraw: clear all segments and restart drawing ──
  function redrawPolygon() {
    setGeometryConfirmed(false);
    setDrawMode(true);
    setDrawnPoints([]);
    setPolygonLengthM(0);
    setMarker(null);
    setLabel("");
    setConfirmedSegments([]);
  }

  if (!apiKey) {
    return (
      <div style={{ border: "1px solid #e5e7eb", borderRadius: 14, padding: 16 }}>
        <b>Google Maps API key missing</b>
        <p style={{ color: "#64748b", marginTop: 8 }}>
          Add <code>VITE_GOOGLE_MAPS_API_KEY</code> to <code>client/.env</code> and restart
          <code> npm run dev</code>.
        </p>
      </div>
    );
  }

  if (loadError) return <div style={{ padding: 16 }}>Map failed to load.</div>;
  if (!isLoaded) return <div style={{ padding: 16 }}>Loading map…</div>;

  const canConfirmGeometry = drawnPoints.length >= 3 && !geometryConfirmed;
  const canOpenDraft = geometryConfirmed && marker;
  const canConfirmPin = !drawMode && marker && !geometryConfirmed;

  return (
    <div style={{ maxWidth: 980 }}>

      {/* ── Search Bar ── */}
      <div style={{ position: "relative", marginBottom: 12 }}>
        <input
          value={inputValue}
          onChange={(e) => { setInputValue(e.target.value); fetchSuggestions(e.target.value); }}
          onBlur={() => setTimeout(() => setSuggestions([]), 150)}
          placeholder="Search address…"
          style={{
            width: "100%", padding: "12px 14px", borderRadius: 12,
            border: "1px solid #e5e7eb", outline: "none", boxSizing: "border-box",
          }}
        />
        {suggestions.length > 0 && (
          <ul style={{
            position: "absolute", top: "100%", left: 0, right: 0,
            background: "#fff", border: "1px solid #e5e7eb", borderRadius: 8,
            margin: 0, padding: 0, listStyle: "none", zIndex: 1000,
            boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
          }}>
            {suggestions.map((s, i) => (
              <li
                key={i}
                onMouseDown={() => selectSuggestion(s)}
                style={{
                  padding: "10px 14px", cursor: "pointer",
                  borderBottom: i < suggestions.length - 1 ? "1px solid #f1f5f9" : "none",
                  fontSize: 14, color: "#1e293b",
                }}
                onMouseEnter={e => e.currentTarget.style.background = "#f8fafc"}
                onMouseLeave={e => e.currentTarget.style.background = "#fff"}
              >
                {s.placePrediction?.text?.text || ""}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* ── Mode Toolbar (pin / draw — hidden in geometry mode) ── */}
      {!geometryMode && <div style={{
        display: "flex", alignItems: "center", gap: 8,
        marginBottom: 10, flexWrap: "wrap",
      }}>
        {/* Pin mode button */}
        <button
          onClick={switchToPin}
          title="Drop a single pin"
          style={{
            display: "flex", alignItems: "center", gap: 6,
            padding: "7px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600,
            border: `2px solid ${!drawMode && !geometryConfirmed ? "#2563eb" : "#e2e8f0"}`,
            background: !drawMode && !geometryConfirmed ? "#dbeafe" : "#f8fafc",
            color: !drawMode && !geometryConfirmed ? "#1d4ed8" : "#64748b",
            cursor: "pointer", fontFamily: "inherit",
          }}
        >
          📍 Pin
        </button>

        {/* Draw / Pencil button */}
        <button
          onClick={startDrawing}
          title="Draw work area polygon"
          style={{
            display: "flex", alignItems: "center", gap: 6,
            padding: "7px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600,
            border: `2px solid ${drawMode ? "#7c3aed" : geometryConfirmed ? "#16a34a" : "#e2e8f0"}`,
            background: drawMode ? "#f3f0ff" : geometryConfirmed ? "#dcfce7" : "#f8fafc",
            color: drawMode ? "#7c3aed" : geometryConfirmed ? "#15803d" : "#64748b",
            cursor: "pointer", fontFamily: "inherit",
          }}
        >
          ✏️ Draw Work Area
          {geometryConfirmed && " ✓"}
        </button>

        {/* Undo point (only in active draw mode) */}
        {drawMode && drawnPoints.length > 0 && !geometryConfirmed && (
          <button
            onClick={undoPoint}
            title="Undo last point"
            style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "7px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600,
              border: "1px solid #e2e8f0", background: "#fff",
              color: "#64748b", cursor: "pointer", fontFamily: "inherit",
            }}
          >
            ↩ Undo
          </button>
        )}

        {/* Redraw (after geometry confirmed) */}
        {geometryConfirmed && (
          <button
            onClick={redrawPolygon}
            style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "7px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600,
              border: "1px solid #e2e8f0", background: "#fff",
              color: "#64748b", cursor: "pointer", fontFamily: "inherit",
            }}
          >
            🔄 Redraw
          </button>
        )}

        {/* Add another work area segment (intersection / multi-polygon) */}
        {geometryConfirmed && (
          <button
            onClick={addSegment}
            title="Draw another polygon segment (e.g. work area spans an intersection)"
            style={{
              display: "flex", alignItems: "center", gap: 6,
              padding: "7px 12px", borderRadius: 8, fontSize: 13, fontWeight: 600,
              border: "2px solid #0ea5e9", background: "#f0f9ff",
              color: "#0369a1", cursor: "pointer", fontFamily: "inherit",
            }}
          >
            + Add Segment
          </button>
        )}

        {/* Point count badge */}
        {drawMode && drawnPoints.length > 0 && (
          <span style={{
            fontSize: 12, color: "#7c3aed", fontWeight: 600,
            background: "#f3f0ff", border: "1px solid #c4b5fd",
            borderRadius: 20, padding: "4px 10px",
          }}>
            {drawnPoints.length} point{drawnPoints.length !== 1 ? "s" : ""}
            {drawnPoints.length < 3 ? " (need 3+)" : " — ready to confirm"}
          </span>
        )}
      </div>}

      {/* ── Draw mode instruction banner ── */}
      {drawMode && !geometryConfirmed && (
        <div style={{
          background: "#faf5ff", border: "1px solid #c4b5fd", borderRadius: 10,
          padding: "10px 14px", marginBottom: 10,
          fontSize: 13, color: "#6d28d9", fontWeight: 500,
          display: "flex", alignItems: "center", gap: 8,
        }}>
          ✏️ <span>Click on the map to place points around your work area. Place at least 3 points, then click <b>Confirm Geometry</b>.</span>
        </div>
      )}

      {/* ── Map ── */}
      <div style={{
        height: 420, borderRadius: 14,
        border: `2px solid ${drawMode ? "#7c3aed" : geometryConfirmed ? "#16a34a" : "#e5e7eb"}`,
        overflow: "hidden", background: "#f8fafc",
        cursor: drawMode && !geometryConfirmed ? "crosshair" : "default",
        transition: "border-color 0.2s",
      }}>
        <GoogleMap
          mapContainerStyle={{ width: "100%", height: "100%" }}
          center={marker ? marker : defaultCenter}
          zoom={marker ? 16 : 10}
          onLoad={(m) => { mapRef.current = m; setMap(m); }}
          onClick={onMapClick}
          options={{
            streetViewControl: false,
            mapTypeControl: geometryMode,
            fullscreenControl: false,
            draggableCursor: drawMode && !geometryConfirmed ? "crosshair" : undefined,
          }}
        >
          {geometryMode ? (
            <>
              {marker && <Marker position={marker} />}
              <WorkGeometryOverlay polygon={polygon} road={road} />
              {[polygon[0], road[0]].filter(Boolean).map((p, i) => (
                <Marker key={i} position={p} clickable={false} />
              ))}
            </>
          ) : (
            <>
              {marker && !drawMode && <Marker position={marker} />}

              {/* Confirmed segments in green */}
              {confirmedSegments.map((seg, i) => (
                <Polygon
                  key={`seg_${i}`}
                  paths={seg.points}
                  options={{
                    fillColor: "#16a34a", fillOpacity: 0.18,
                    strokeColor: "#16a34a", strokeOpacity: 0.9, strokeWeight: 2,
                  }}
                />
              ))}

              {/* Current in-progress polygon */}
              {drawnPoints.length >= 2 && (
                <Polygon
                  paths={drawnPoints}
                  options={{
                    fillColor: "#7c3aed",
                    fillOpacity: 0.15,
                    strokeColor: "#7c3aed",
                    strokeOpacity: 0.9,
                    strokeWeight: 2,
                  }}
                />
              )}

              {drawMode && drawnPoints.map((pt, i) => (
                <Marker
                  key={i}
                  position={pt}
                  icon={{
                    path: window.google.maps.SymbolPath.CIRCLE,
                    scale: 6,
                    fillColor: "#7c3aed",
                    fillOpacity: 1,
                    strokeColor: "#fff",
                    strokeWeight: 2,
                  }}
                />
              ))}

              {geometryConfirmed && marker && (
                <Marker
                  position={marker}
                  icon={{
                    path: window.google.maps.SymbolPath.CIRCLE,
                    scale: 8,
                    fillColor: "#16a34a",
                    fillOpacity: 1,
                    strokeColor: "#fff",
                    strokeWeight: 2,
                  }}
                />
              )}
            </>
          )}
        </GoogleMap>
      </div>

      {geometryMode ? <WorkGeometryControls {...{ polygon, setPolygon, road, setRoad, mode, setMode, onConfirm, label }} /> :
      <div style={{
        display: "flex", justifyContent: "space-between",
        gap: 12, marginTop: 12, alignItems: "center", flexWrap: "wrap",
      }}>

        {/* Status text */}
        <div style={{ color: "#475569", fontSize: 14 }}>
          {geometryConfirmed && marker ? (
            <>
              <b style={{ color: "#15803d" }}>✓ Work area geometry confirmed</b><br />
              <span style={{ fontSize: 13 }}>
                {confirmedSegments.length > 1
                  ? `${confirmedSegments.length} segments · `
                  : `${confirmedSegments[0]?.points?.length ?? 0} vertices · `}
                <b>~{polygonLengthM} m</b> total
              </span>
            </>
          ) : drawMode ? (
            drawnPoints.length === 0
              ? "Click on the map to start drawing the work area boundary."
              : drawnPoints.length < 3
                ? `${drawnPoints.length} point${drawnPoints.length !== 1 ? "s" : ""} placed — need at least 3 to confirm.`
                : `${drawnPoints.length} points placed — click Confirm Geometry when done.`
          ) : marker ? (
            <>
              <b>Selected:</b> {label || "Location"}<br />
              <span style={{ fontSize: 13 }}>Lat: {marker.lat.toFixed(6)} | Lng: {marker.lng.toFixed(6)}</span>
            </>
          ) : (
            "Tip: search an address or click the map to drop a pin, or use ✏️ Draw to outline your work area."
          )}
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {canConfirmGeometry && (
            <button
              onClick={confirmGeometry}
              style={{
                padding: "10px 18px", borderRadius: 12,
                border: "none", background: "#7c3aed", color: "#fff",
                fontWeight: 700, cursor: "pointer", fontSize: 14,
                fontFamily: "inherit",
                boxShadow: "0 2px 8px rgba(124,58,237,0.3)",
              }}
            >
              ✓ Confirm Geometry
            </button>
          )}

          {canOpenDraft && (
            <button
              onClick={() => {
                const polygons = confirmedSegments.map(s => s.points);
                onConfirm({ ...marker, label, polygon: polygons[0] || [], polygons, lengthM: polygonLengthM });
              }}
              style={{
                padding: "10px 18px", borderRadius: 12,
                border: "none", background: "#16a34a", color: "#fff",
                fontWeight: 800, cursor: "pointer", fontSize: 14,
                fontFamily: "inherit", height: 44, minWidth: 160,
                boxShadow: "0 2px 8px rgba(22,163,74,0.3)",
              }}
            >
              Open Draft →
            </button>
          )}

          {canConfirmPin && (
            <button
              onClick={() => onConfirm({ ...marker, label })}
              style={{
                padding: "10px 14px", borderRadius: 12,
                border: "1px solid #e5e7eb",
                background: confirmColor, color: "#fff",
                fontWeight: 800, cursor: "pointer",
                height: 44, minWidth: 160, fontFamily: "inherit",
              }}
            >
              {confirmLabel}
            </button>
          )}

          {!canConfirmGeometry && !canOpenDraft && !canConfirmPin && (
            <button
              disabled
              style={{
                padding: "10px 14px", borderRadius: 12,
                border: "1px solid #e2e8f0", background: "#94a3b8",
                color: "#fff", fontWeight: 700, cursor: "not-allowed",
                height: 44, minWidth: 160, fontFamily: "inherit",
              }}
            >
              {drawMode ? "Confirm Geometry" : confirmLabel}
            </button>
          )}
        </div>
      </div>}
    </div>
  );
}
