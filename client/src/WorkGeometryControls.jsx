import { useEffect, useState } from "react";
import { Polygon, Polyline } from "@react-google-maps/api";
import { measureWorkGeometry } from "./workGeometry";

export default function WorkGeometryControls({ polygon, setPolygon, road, setRoad, mode, setMode, onConfirm, label }) {
  const [notice, setNotice] = useState("");
  const [speed, setSpeed] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState(null);
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    async function lookup() {
      try {
        const res = await fetch("/api/ai-assistant", {
          method:"POST", signal:controller.signal,
          headers:{"Content-Type":"application/json", Authorization:"Bearer "+(localStorage.getItem("sessionToken") || "")},
          body:JSON.stringify({action:"detect-road", ...query})
        });
        if (!res.ok) throw Error();
        const candidate = await res.json();
        if (!candidate.path?.length) throw Error();
        setRoad(candidate.path);
        setMode("road");
        setNotice("Suggested road: "+candidate.roadName+". Check the path and arrow, or redraw.");
      } catch {
        if (!controller.signal.aborted) setNotice("Road lookup unresolved. Trace the road manually in the direction of travel.");
      } finally {
        if (!controller.signal.aborted) setBusy(false);
      }
    }
    lookup();
    return () => controller.abort();
  }, [query, setRoad, setMode]);
  const geometry = measureWorkGeometry(polygon,road);
  const stopLookup = () => {setQuery(null); setBusy(false); setNotice("");};
  return <section style={{padding:16,display:"grid",gap:10}}>
    <strong>Work area and direction of travel</strong>
    <span>Click the map to outline the work area. Then trace the road in travel order, extending past both ends of the work area.</span>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>
      <button type="button" aria-pressed={mode==="polygon"} onClick={()=>{stopLookup();setMode("polygon");}}>Draw work area</button>
      <button type="button" aria-pressed={mode==="road"} onClick={()=>{stopLookup();setMode("road");}}>Trace road</button>
      <button type="button" disabled={polygon.length<3 || busy} onClick={()=>{
        const center = polygon.reduce((p,v)=>({lat:p.lat+v.lat/polygon.length,lng:p.lng+v.lng/polygon.length}),{lat:0,lng:0});
        setBusy(true); setNotice(""); setQuery(center);
      }}>Suggest road</button>
      <button type="button" disabled={road.length<2} onClick={()=>{stopLookup();setRoad([...road].reverse());}}>Reverse travel</button>
      <button type="button" onClick={()=>{stopLookup();(mode==="polygon"?setPolygon:setRoad)(p=>p.slice(0,-1));}}>Undo point</button>
      <button type="button" onClick={()=>{stopLookup();setRoad([]);setMode("road");}}>Redraw road</button>
    </div>
    <span role="status">{busy?"Looking up road…":notice}</span>
    <span>Editing {mode==="polygon"?"work area":"road path"} · {polygon.length} polygon points · {road.length} road points</span>
    <strong>{geometry ? "Work length "+geometry.lengthM.toFixed(1)+" m · Midpoint heading "+Math.round(geometry.bearing)%360+"°" : "Complete the polygon and extend the road trace past both ends to measure."}</strong>
    <label>Regular posted speed (km/h) <input type="number" min="1" max="130" value={speed} onChange={e=>setSpeed(e.target.value)}/></label>
    <p>Geometry draft requiring qualified professional review and applicable Road Authority acceptance.</p>
    <button type="button" disabled={!geometry || busy || !(Number(speed)>0 && Number(speed)<=130)} onClick={()=>onConfirm({...geometry.center,label,geometry:{...geometry,polygon,road},speedKmh:Number(speed)})}>Confirm geometry and open draft</button>
  </section>;
}

export function WorkGeometryOverlay({polygon,road}) {
  return <>
    <Polygon paths={polygon} options={{clickable:false,strokeColor:"#008345",fillColor:"#00c853",fillOpacity:0.24}}/>
    <Polyline path={road} options={{clickable:false,strokeColor:"#174ea6",strokeWeight:4,icons:[{icon:{path:window.google.maps.SymbolPath.FORWARD_CLOSED_ARROW},offset:"50%"}]}}/>
    {polygon.length<3 && <Polyline path={polygon} options={{clickable:false,strokeColor:"#008345",strokeWeight:5}}/>}
  </>;
}
