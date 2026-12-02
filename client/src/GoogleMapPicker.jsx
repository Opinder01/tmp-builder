import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GoogleMap, Marker, useLoadScript } from "@react-google-maps/api";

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
  const [marker, setMarker] = useState(null);
  const [label, setLabel] = useState("");
  const [inputValue, setInputValue] = useState("");
  const [suggestions, setSuggestions] = useState([]);
  const [placesLib, setPlacesLib] = useState(null);
  const sessionTokenRef = useRef(null);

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
      if (m) {
        m.panTo({ lat, lng });
        m.setZoom(16);
      }
    } catch (err) {
      console.error("Place details error:", err);
    }
  }, []);

  const onMapClick = useCallback((e) => {
    const lat = e.latLng.lat();
    const lng = e.latLng.lng();
    if (geometryMode) {
      (mode === "polygon" ? setPolygon : setRoad)(points => [...points, { lat, lng }]);
      return;
    }
    setMarker({ lat, lng });
    setLabel("Pinned location");
  }, [geometryMode, mode]);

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

  return (
    <div style={{ maxWidth: 980 }}>
      {/* Search Bar */}
      <div style={{ position: "relative", marginBottom: 12 }}>
        <input
          value={inputValue}
          onChange={(e) => { setInputValue(e.target.value); fetchSuggestions(e.target.value); }}
          onBlur={() => setTimeout(() => setSuggestions([]), 150)}
          placeholder="Search address…"
          style={{
            width: "100%",
            padding: "12px 14px",
            borderRadius: 12,
            border: "1px solid #e5e7eb",
            outline: "none",
            boxSizing: "border-box",
          }}
        />
        {suggestions.length > 0 && (
          <ul style={{
            position: "absolute",
            top: "100%",
            left: 0,
            right: 0,
            background: "#fff",
            border: "1px solid #e5e7eb",
            borderRadius: 8,
            margin: 0,
            padding: 0,
            listStyle: "none",
            zIndex: 1000,
            boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
          }}>
            {suggestions.map((s, i) => (
              <li
                key={i}
                onMouseDown={() => selectSuggestion(s)}
                style={{
                  padding: "10px 14px",
                  cursor: "pointer",
                  borderBottom: i < suggestions.length - 1 ? "1px solid #f1f5f9" : "none",
                  fontSize: 14,
                  color: "#1e293b",
                }}
                onMouseEnter={(e) => e.currentTarget.style.background = "#f8fafc"}
                onMouseLeave={(e) => e.currentTarget.style.background = "#fff"}
              >
                {s.placePrediction?.text?.text || ""}
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Map */}
      <div style={{
        height: 420,
        borderRadius: 14,
        border: "1px solid #e5e7eb",
        overflow: "hidden",
        background: "#f8fafc",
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
          }}
        >
          {marker && <Marker position={marker} />}
          {geometryMode && <WorkGeometryOverlay polygon={polygon} road={road}/>}
          {geometryMode && [polygon[0], road[0]].filter(Boolean).map((p,i)=><Marker key={i} position={p} clickable={false}/>)}
        </GoogleMap>
      </div>

      {geometryMode ? <WorkGeometryControls {...{ polygon,setPolygon,road,setRoad,mode,setMode,onConfirm,label }}/> :
      <div style={{
        display: "flex",
        justifyContent: "space-between",
        gap: 12,
        marginTop: 12,
        alignItems: "center",
      }}>
        <div style={{ color: "#475569" }}>
          {marker ? (
            <>
              <b>Selected:</b> {label || "Location"} <br />
              <span style={{ fontSize: 13 }}>
                Lat: {marker.lat.toFixed(6)} | Lng: {marker.lng.toFixed(6)}
              </span>
            </>
          ) : (
            "Tip: search an address or click on the map to drop a pin."
          )}
        </div>

        <button
          disabled={!marker}
          onClick={() => onConfirm({ ...marker, label })}
          style={{
            padding: "10px 14px",
            borderRadius: 12,
            border: "1px solid #e5e7eb",
            background: marker ? confirmColor : "#94a3b8",
            color: "#fff",
            fontWeight: 800,
            cursor: marker ? "pointer" : "not-allowed",
            height: 44,
            minWidth: 160,
          }}
        >
          {confirmLabel}
        </button>
      </div>}
    </div>
  );
}
