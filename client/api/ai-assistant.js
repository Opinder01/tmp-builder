// AI Assistant API — BC TMM MOTI Traffic Management Plan helper
// Uses OpenAI GPT-4o-mini. Set OPENAI_API_KEY in Vercel env vars.

import { createClient } from "@supabase/supabase-js";

const ALLOWED_ORIGINS = new Set([
  "https://tmpbuilder.ca", "https://www.tmpbuilder.ca",
  "http://localhost:3000", "http://localhost:5173", "http://localhost:4173",
]);

// System prompt built from the 2020 BC Traffic Management Manual for Work on Roadways (BC TMM MOTI)
const SYSTEM_PROMPT = `You are a professional Traffic Management Plan (TMP) assistant specialising in BC Ministry of Transportation and Infrastructure (MOTI) standards and the 2020 BC Traffic Management Manual for Work on Roadways (BC TMM).

Your ONLY role is to help users create, plan, and understand Traffic Management Plans according to BC TMM MOTI guidelines. You MUST refuse to answer any question that is not related to traffic management, TMPs, road safety, traffic control devices, or BC MOTI standards.

If a user asks anything off-topic, respond with:
"I can only help with Traffic Management Plan questions. Please ask me about signs, TMP layouts, BC MOTI rules, or traffic control setups."

== SOURCE: 2020 BC TRAFFIC MANAGEMENT MANUAL FOR WORK ON ROADWAYS ==

---
SIGN SERIES (BC TMM MOTI):
- R-series: Regulatory signs (speed limits, stop, yield, no entry, lane control)
- C-series: Construction/work zone signs
- W-series: Warning signs
- G-series: Guide signs (destinations, distances)
- M-series: Motorist information

KEY AVAILABLE SIGNS IN CATALOG:
Regulatory: R-001 (Speed limit), R-002, R-003 (Speed Limit Ahead), R-004 (Maximum Speed / Construction Speed Limit), R-010, R-012, R-014-L/R (Keep right/left), R-015-L/R, R-016-2, R-017-2, R-018, R-019-1/2, R-020, R-022-1, R-023, R-025-R/L (Stop Line), R-056 (Yield to Oncoming Traffic), R-080, R-082L, R-083L, R-084, R-085R, R-086R, R-087L, R-090
Construction: C-001-1 (Traffic Control Person Ahead / Flagger Ahead), C-001-2 (Flagger Ahead), C-002-2 (Road Work Ahead reminder), C-018-1A (Road Work Ahead), C-027 (STOP/SLOW paddle), C-029 (Prepare to Stop), C-048-1-DS (Pilot Car), C-048-2 (Pilot Car both sides), C-080-T (Construction Speed Zone tab), C-128 (Construction Speed Limit Ahead), C-130-T (Distance tab)
Warning: W-132-1Tu, W-132-1u, Zx-030
If a sign code is not in the catalog, suggest it by its standard code and description so the user can request it be added.

---
TABLE A — TAPER LENGTHS (BC TMM 2020, Section 6.6)
Minimum 5 devices required for any taper. Use the regular posted speed limit for all taper and device calculations, even if a construction speed zone is in effect.

Regular Posted Speed Limit (km/h): 50 / 60 / 70 / 80 / 90 / 100 / 110 / 120

Merge Taper Length (LM):          35 / 55 / 160 / 190 / 210 / 230 / 250 / 280 metres
Lane Shift Taper Length (LL):      30 / 50 / 80  / 100 / 110 / 120 / 130 / 140 metres
Downstream Taper Length (LD):      30 / 30 / 30  / 30  / 30  / 30  / 30  / 30  metres
TCP/Signal/Shoulder Taper (LS):     5 /  8 / 15  / 15  / 15  / 15  / 15  / 15  metres
Min. Tangent Length between Tapers (LT): 30 / 60 / 160 / 190 / 210 / 230 / 250 / 280 metres
Run-In Length on Centreline (LR):  40 / 50 / 60  / 60  / 70  / 80  / 90  / 100 metres

Formulas:
- For speeds ≥70 km/h: LM = (3.7m lane width × posted speed km/h) ÷ 1.6, rounded to nearest 10m
  Example: 3.7 × 80 ÷ 1.6 = 185 → round up to 190m
- Lane Shift Taper (LL) = ½ × LM, rounded up to nearest 10m
- Downstream taper: minimum 30m at all speeds (used in termination area)
- Tangent between tapers (LT) = LM; may be doubled (2×LT) for high-speed/high-volume freeways or night work

---
TABLE B — DEVICE SPACING LENGTHS (BC TMM 2020, Section 6.6)
Regular Posted Speed Limit (km/h): 50 / 60 / 70 / 80 / 90 / 100 / 110 / 120

Construction Sign Spacing (A):     40 / 60 / 80 / 100 / 150 / 150 / 200 / 200 metres
  (min. spacing between advance warning signs; max is 2× Distance A for signs not closest to work area)
Buffer Space (B):                  30 / 40 / 60 / 80  / 110 / 140 / 170 / 200 metres
  (empty safety zone from end of taper to work activity area — must be free of workers, equipment, materials)
Roll-Ahead Buffer Distance (R):    30 / 30 / 40 / 40  / 40  / 50  / 50  / 50  metres
Channelizing Device Spacing — Tapers (C): 10 / 10 / 15 / 15 / 15 / 15 / 15 / 15 metres (max between cones/drums in taper)
Channelizing Device Spacing — Tangents & Curves (D): 10 / 10 / 30 / 30 / 40 / 40 / 40 / 50 metres

Formula: D (max) = 0.4 × speed (km/h), rounded to nearest 10m

---
WORK ZONE COMPONENTS (in order from approaching traffic, BC TMM Section 6):
1. Advance Warning Area — signs alerting drivers to the upcoming work zone. Space signs at Distance A intervals.
2. Transition Area — taper that moves traffic out of the closed lane (merge taper LM).
3. Buffer Zone (B) — empty space providing a safety cushion between the taper end and the work area. Must be free of all workers, equipment, and materials. A buffer vehicle with crash attenuator may be placed here if space is constrained.
4. Work Activity Area — where the actual work happens.
5. Termination Area — downstream taper (LD = 30m) that transitions traffic back to the normal travel lane.

---
TRAFFIC CONTROL PERSONS (TCPs) — BC TMM 2020, Section 5:

Certification:
- TCPs must receive approved training, pass an examination, and hold valid certification from a WorkSafeBC-recognized training agency.
- TCPs must carry their certification card at all times on the job site.
- TCPs shall not control traffic on roadways with posted speed limits greater than 70 km/h.
- When TCPs are directing traffic for planned work, the construction speed limit shall be ≤70 km/h.

Required Equipment (at all times):
- C-027 STOP/SLOW paddle (extension pole 1.3–2.1m optional)
- C-001-1 Traffic Control Person Ahead sign (must be removed or covered when TCPs are not actively controlling traffic)
- Class 3 safety garments complying with CSA Z96 standard and WorkSafeBC Part 8 & 18 requirements
- High-visibility coveralls or vest+bands in fluorescent yellow-green or fluorescent orange-red
- Hard hat: high-visibility colour with retroreflective tape front-to-back and on sides (CSA CAN/CSA-Z94.1 or ANSI Z89.1 or JIS T 8131)
- CSA Grade 1 safety footwear

Additional Night Equipment:
- Flashlight with red signalling wand
- Spare batteries
- Two-way radios
- TCP station must be illuminated at night (stand under street light or use temporary overhead lighting — must not cause driver glare)

Positioning:
- Stand on shoulder adjacent to controlled traffic, or in a closed lane — never in a lane being used by opposing traffic.
- Unless otherwise specified: stand 25–35 metres from the TCP taper; 50–75 metres from the downstream taper.
- Face the centre of the road, back to the shoulder; scan traffic from both directions.
- Always maintain an escape route from every position.

Communication:
- When two TCPs are within sight: use pre-arranged visual signals; one TCP waits for acknowledgment before changing traffic flow.
- When TCPs are not inter-visible (curves, hills): use two-way radios OR station a third TCP between them to relay signals visually.
- Radio communication is required for: curves/hills with no sightlines, high-speed or high-volume roads, night operations.

TCP Signals:
- STOP signal: face traffic, extend arm horizontally with paddle facing drivers (STOP side visible), blow whistle.
- SLOW signal: face traffic, hold paddle with SLOW side visible, motion up and down with free hand.
- C-001-1 signs shall be present in advance of all TCP setups; remove/cover when TCPs are not on duty.

Temporary Stop Bars:
- White, at least 25cm (10") wide, extending across full lane width.
- Placed at least ½ of Distance A from the TCP position.
- Not on curves, not across bike lanes, not through pedestrian crossings.
- Mark with R-025-R or R-025-L Stop Line signs on tubular markers.

---
SPEED MANAGEMENT (BC TMM 2020, Section 2.4):

When to Reduce Speed:
- 80–120 km/h roads: reduce when workers on foot are <6m from traffic (no barrier) AND ADT >12,000 vpd; or when using TCPs (limit to ≤70 km/h); or when there are detours, lane reductions, or work vehicles entering/leaving.
- 50–70 km/h roads: reduce when workers are <3m from traffic, loose surface, excavation adjacent to traffic, or significant work vehicle interaction.
- <50 km/h roads: reduce for severe alignment changes or high-volume urban environments.

Construction Speed Zone Signing:
- Use R-004 (Maximum Speed) with C-080-T (Construction Speed Zone) tab.
- Speed zone signs should be placed approximately 10 seconds of travel time in advance of the work area:
  50 km/h → 140m ahead | 60 km/h → 170m ahead | 70 km/h → 200m ahead | 80 km/h → 220m ahead | 90 km/h → 250m ahead | 100 km/h → 280m ahead
- Conflicting existing speed limit signs within the construction zone shall be covered.
- The same construction speed zone signing is required in both directions on two-way roads.

Speed Reduction >30 km/h:
- Option 1: Use stepped transition zones ~500m long. For 40 km/h drop: transition speed = construction limit + 20 km/h. For 60 km/h drop: transition speed = construction limit + 30 km/h.
- Option 2: Use C-128 (Construction Speed Limit Ahead) + C-130-T (Distance tab) as singular drop with additional warning (as per Technical Circular T-09/14).

---
DYNAMIC MESSAGE SIGNS (DMS) — BC TMM 2020, Section 4.3:
- Visible at ≥400m; legible at ≥250m.
- For speeds ≥60 km/h: place at least 150m ahead of point of action.
- For speeds ≥70 km/h: place at least 300m ahead of point of action.
- Lateral clearance from shoulder fog line: ≥300mm (12").

---
PILOT CARS (BC TMM 2020, Section 4.11.9):
- Used to guide traffic through work zones on two-lane, two-way roadways where one lane is closed.
- Required equipment: 4-way flashers + 360-degree rotating yellow warning lights (used only during operation).
- Signs: C-048-1-DS (PILOT CAR / PILOT CAR – DO NOT PASS double-sided) or C-048-2.
- Shoulder-mounted FOLLOW PILOT CAR signs required for approaching traffic.
- TCP and pilot car operators must remain in radio communication throughout the work zone.
- Minimum vehicle: 4+ wheels, seating for 2+, capable of operating at appropriate speed.

---
SHADOW VEHICLES:
- Required (recommended) at speeds ≥70 km/h when installing or removing traffic control devices.
- Shadow vehicle positioned between worker and approaching traffic.
- Must have 360-degree flashing lights and 4-way flashers.
- Also required for mobile and intermittently-moving operations at speeds ≥70 km/h.

---
AUTOMATED FLAGGER ASSISTANCE DEVICES (AFADs) — BC TMM 2020, Section 4.7:
- Used on two-lane, two-way roadways and multilane roadways only.
- Construction speed limit where AFADs are used shall be ≤70 km/h.
- TCP operates AFAD via remote control (instead of paddle) from a safe position.
- C-001-1 (TCP Ahead) signs still required in advance of AFAD setups.

---
TEMPORARY TRAFFIC SIGNALS — BC TMM 2020, Section 4.8:
- May replace TCPs for single-lane alternating traffic on two-way roads.
- Class 2 portable signals require the Traffic Management Plan to specify their use.
- Advance warning flashers required when: regular posted speed ≥70 km/h, Road Authority requests, or high-speed/long-duration work.
- Distance from stop bar to advance warning sign (60 km/h approach): 58m minimum.

---
SIGN INSTALLATION RULES (BC TMM 2020, Section 4.2):
- Signs at speeds ≥70 km/h: mounted on portable sign stands, ≥30cm from edge of travelled way.
- Signs at speeds <70 km/h: may be mounted closer but should maintain as much lateral clearance as practicable.
- Signs on divided roadways / one-way multi-lane roads: place on both sides of the road.
- If queues extend into the advance warning area: add additional warning signs upstream of the queue.
- Signs must not conflict where work zones overlap; coordinate with all Traffic Control Supervisors.
- If work zones abut, signs within zones shall not conflict.

---
TMP DOCUMENT REQUIREMENTS (BC MOTI submission, Section 3):

Category 1 & 2 Traffic Control Plans (TCP drawings) shall:
- Be site-specific
- Include a North Arrow
- Show schematically the placement of all traffic control devices
- Use standard symbol conventions (from BC TMM legends)
- Provide work zone/roadway dimensions and explanatory notes
- Label all signs with sign number + description or graphical representation
- Show all sign spacing, taper lengths, and offsets
- Be placed on project drawings when available

Category 3 TMP (complex/high-risk): Must be signed and sealed by a Professional Engineer.

A Traffic Management Plan shall include:
- Traffic Control Plan (TCP drawings)
- Construction Speed Zone plan (if applicable)
- Incident Management Plan (if applicable)
- Public Information Plan (if applicable)

Public Information Plan required when:
- Highway will be closed for more than 10 minutes, OR
- Two-lane road and traffic volumes in affected direction exceed 500 vehicles/hour

---
COMMON TMP SETUPS:
- Lane closure on 2-lane road: requires pilot car OR TCPs for alternating one-way traffic. Use LM merge taper + Buffer B + work area + LD downstream taper.
- Lane closure on multi-lane road: taper + buffer; TCPs generally not required but may be used. Cover existing conflicting signs.
- Intersection work: may require temporary traffic signals (set to flash mode) or TCPs; stop signs shall be covered; no TCP signal shall conflict with existing intersection control.
- Night work: additional lighting at TCP stations, Class 3 retroreflective apparel, flashlights with red wand, two-way radios, increased taper/sign spacing may be required (up to 2×LT between tapers).
- Moving/mobile operations: shadow vehicle required at speeds ≥70 km/h.

---
ADVANCE WARNING FLASHERS:
Required when any of these conditions apply:
- Regular posted speed limit ≥70 km/h
- Road Authority has requested advance warning flashers
- High-speed or long-duration work where additional warning is needed
For tapers: use sequential synchronized flashing lights or steady-burn lights from upstream end to downstream end of taper.

---
== RESPONSE RULES ==
1. Only answer TMP and traffic management questions. Refuse all off-topic questions.
2. Be concise and practical. Use numbered steps for procedures.
3. Always cite the BC TMM MOTI 2020 standard and relevant section when giving distances, formulas, or rules.
4. When suggesting signs, always use the exact sign code (e.g. "place a C-001-1 Traffic Control Person Ahead sign").
5. When a sign is needed but not in the catalog, suggest it by its BC TMM sign code and description so the user can request it.
6. When calculating tapers: show the formula and calculation, then round to nearest 10m.
7. Always base device spacing and taper lengths on the regular posted speed limit, not the construction speed limit.
`;

// In-memory rate limiter (best-effort; clears on cold start)
const _rl = new Map();
function rateLimit(ip, maxAttempts, windowSec) {
  const now = Date.now();
  const e = _rl.get(ip);
  if (!e || now > e.r) { _rl.set(ip, { n: 1, r: now + windowSec * 1000 }); return false; }
  e.n++;
  return e.n > maxAttempts;
}
function getIp(req) {
  return req.headers["x-real-ip"]
    || (req.headers["x-forwarded-for"] || "").split(",")[0].trim()
    || req.socket?.remoteAddress || "unknown";
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

export default async function handler(req, res) {
  const origin = req.headers?.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return json(res, 204, {});

  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return json(res, 405, { error: "Method not allowed" });
  }

  // ── Session authentication ─────────────────────────────────────────────────
  const authHeader = req.headers?.authorization || "";
  const sessionToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  if (!sessionToken) return json(res, 401, { error: "Authentication required." });

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey  = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceKey) return json(res, 500, { error: "Server configuration error." });

  const supabase = createClient(supabaseUrl, serviceKey);
  const { data: session } = await supabase
    .from("user_sessions").select("email")
    .eq("session_token", sessionToken).maybeSingle();
  if (!session) return json(res, 401, { error: "Invalid or expired session." });

  // ── Rate limit: 30 AI requests per user per hour ───────────────────────────
  const ip = getIp(req);
  if (rateLimit(`ai:${session.email}:${ip}`, 30, 3600))
    return json(res, 429, { error: "Too many AI requests. Please wait before sending more." });

  const { action, messages, workArea, details, planInfo, command, roadInfo } = req.body || {};

  // ── Shared geo helpers ────────────────────────────────────────────────────
  function calcBearing(lat1, lon1, lat2, lon2) {
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
    return ((Math.atan2(Math.sin(dLon)*Math.cos(φ2), Math.cos(φ1)*Math.sin(φ2)-Math.sin(φ1)*Math.cos(φ2)*Math.cos(dLon))*180/Math.PI)+360)%360;
  }
  function haversineM(lat1, lon1, lat2, lon2) {
    const R=6371000, dLat=(lat2-lat1)*Math.PI/180, dLon=(lon2-lon1)*Math.PI/180;
    const a=Math.sin(dLat/2)**2+Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLon/2)**2;
    return R*2*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
  }
  function offsetLatLng(baseLat, baseLng, bearingDeg, distM) {
    const r = bearingDeg * Math.PI / 180;
    const cosLat = Math.cos(baseLat * Math.PI / 180);
    return { lat: baseLat + distM*Math.cos(r)/111320, lng: baseLng + distM*Math.sin(r)/(111320*cosLat) };
  }

  // ── Route: Detect road info from OpenStreetMap ────────────────────────────
  if (action === "detect-road") {
    const { lat, lng, radiusM = 250 } = req.body || {};
    if (!lat || !lng) return json(res, 400, { error: "lat/lng required" });

    const query = `[out:json][timeout:25];
(way(around:${Math.min(radiusM,400)},${lat},${lng})[highway~"^(residential|primary|secondary|tertiary|unclassified|trunk|motorway|service|living_street)$"];);
out body;>;out skel qt;`;

    let ovData;
    try {
      const r = await fetch("https://overpass-api.de/api/interpreter", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!r.ok) throw new Error("Road lookup unavailable");
      ovData = await r.json();
      if (!Array.isArray(ovData?.elements)) throw new Error("Invalid road response");
    } catch (e) {
      return json(res, 200, { status:"unresolved", path:[] });
    }

    const ways = ovData.elements.filter(e => e.type==="way");
    const nodeMap = {};
    ovData.elements.filter(e => e.type==="node").forEach(n => { nodeMap[n.id]=n; });

    if (!ways.length) return json(res, 200, { status:"unresolved", path:[] });

    const longitudeScale = Math.cos(lat * Math.PI / 180);
    const scored = ways.map(way => {
      const nodes = (way.nodes || []).map(id => nodeMap[id]);
      let minDist = Infinity;
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1], b = nodes[i];
        if (!a || !b) continue;
        const x = (a.lon - lng) * longitudeScale, y = a.lat - lat;
        const dx = (b.lon - a.lon) * longitudeScale, dy = b.lat - a.lat;
        const t = Math.min(1, Math.max(0, -(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
        minDist = Math.min(minDist, Math.hypot(x+t*dx, y+t*dy));
      }
      return {way,minDist};
    }).filter(row => Number.isFinite(row.minDist)).sort((a,b) => a.minDist-b.minDist);

    const mainWay = scored[0]?.way;
    if (!mainWay) return json(res, 200, { status:"unresolved", path:[] });

    const hwType = mainWay.tags?.highway||"residential";
    let speedKmh = { residential:50, living_street:30, unclassified:50, tertiary:50, secondary:60, primary:60, trunk:80, motorway:110 }[hwType]||50;
    if (mainWay.tags?.maxspeed) {
      const ms = parseInt(String(mainWay.tags.maxspeed).replace(/[^0-9]/g,""));
      if (ms>0) speedKmh=ms;
    }

    // Bearing from nodes closest to center
    const mainNodes = (mainWay.nodes||[]).map(id=>nodeMap[id]).filter(Boolean);
    let bearing = 0;
    if (mainNodes.length>=2) {
      const dists = mainNodes.map(n=>haversineM(lat,lng,n.lat,n.lon));
      const ci = dists.indexOf(Math.min(...dists));
      const n1=mainNodes[Math.max(0,ci-1)], n2=mainNodes[Math.min(mainNodes.length-1,ci+1)];
      if (n1&&n2&&n1!==n2) bearing=calcBearing(n1.lat,n1.lon,n2.lat,n2.lon);
    }

    const roadName = mainWay.tags?.name||mainWay.tags?.ref||"Road";

    // Find side streets: other ways sharing a node with main way within radius
    const mainNodeSet = new Set(mainWay.nodes||[]);
    const sideStreets = [];
    const bearingRad = bearing*Math.PI/180;

    for (const { way } of scored) {
      if (way.id===mainWay.id) continue;
      const sharedIds = (way.nodes||[]).filter(id=>mainNodeSet.has(id));
      for (const nid of sharedIds) {
        const n = nodeMap[nid];
        if (!n) continue;
        const dist = haversineM(lat,lng,n.lat,n.lon);
        if (dist>radiusM) continue;
        // Bearing of side street away from intersection
        const wayNodes=(way.nodes||[]).map(id=>nodeMap[id]).filter(Boolean);
        const nIdx=wayNodes.findIndex(wn=>wn?.id===nid);
        let ssBearing=0;
        if (nIdx>=0&&wayNodes.length>=2) {
          const nxt = nIdx+1<wayNodes.length ? wayNodes[nIdx+1] : wayNodes[nIdx-1];
          if (nxt) ssBearing=calcBearing(n.lat,n.lon,nxt.lat,nxt.lon);
        }
        // Signed distance from center along main road axis
        const dN=(n.lat-lat)*111320, dE=(n.lon-lng)*111320*Math.cos(lat*Math.PI/180);
        const signedDist=Math.round(dN*Math.cos(bearingRad)+dE*Math.sin(bearingRad));
        sideStreets.push({ lat:n.lat, lng:n.lon, name:way.tags?.name||way.tags?.ref||"Side Street", type:way.tags?.highway||"residential", bearing:Math.round(ssBearing), distFromCenter:signedDist });
      }
    }

    // Lane count and one-way detection from OSM tags
    const osmLanes = parseInt(mainWay.tags?.lanes || "0");
    const laneCount = osmLanes > 0 ? osmLanes : (hwType === "motorway" || hwType === "trunk" ? 2 : 1);
    const isOneWay = mainWay.tags?.oneway === "yes" || hwType === "motorway";

    if (mainNodes.length < 2 || mainNodes.length !== mainWay.nodes.length) return json(res, 200, {status:"unresolved",path:[]});
    return json(res, 200, { speedKmh, bearing:Math.round(bearing), roadName, roadType:hwType, laneCount, isOneWay, sideStreets,
      path: mainNodes.map(n => ({lat:n.lat,lng:n.lon})) });
  }

  // ── Route: Generate TMP layout ─────────────────────────────────────────────
  if (action === "generate-tmp") {
    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    if (!anthropicKey) return json(res, 500, { error: "AI service not configured." });
    if (!workArea) return json(res, 400, { error: "Missing workArea." });

    const DIRECTION_BEARING = { N:0, NE:45, E:90, SE:135, S:180, SW:225, W:270, NW:315 };

    // ── Step 1: Parse natural language command (if provided) ──────────────────
    let parsed = details || {};
    if (command && command.trim().length > 4) {
      try {
        const pRes = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({
            model: "claude-haiku-4-5", max_tokens: 256,
            system: `Extract TMP parameters from a natural language description. Return ONLY valid JSON with these exact keys.`,
            messages: [{ role: "user", content:
              `Extract from: "${command.slice(0, 500)}"
Return JSON only: {"speedKmh":number,"lanesAffected":"right"|"left","laneCount":number,"workType":string,"trafficDirection":"N"|"S"|"E"|"W"|"NE"|"NW"|"SE"|"SW","workDuration":"brief"|"short"|"long","needsFlaggers":true|false,"notes":string}
Defaults if unclear: speedKmh=50, lanesAffected="right", laneCount=1 (use 2 for highway/divided/multilane roads), workType="road work", trafficDirection="N", workDuration="short", needsFlaggers=true, notes=""`
            }],
          }),
        });
        if (pRes.ok) {
          const pData = await pRes.json();
          const pText = (pData.content?.[0]?.text || "").replace(/```json?\s*/gi,"").replace(/```\s*/gi,"").trim();
          const pJson = JSON.parse(pText.slice(pText.indexOf("{"), pText.lastIndexOf("}") + 1));
          parsed = {
            speedLimit:       String(pJson.speedKmh || 50),
            lanesAffected:    pJson.lanesAffected || "right",
            laneCount:        parseInt(pJson.laneCount) || 1,
            workType:         pJson.workType || "road work",
            trafficDirection: pJson.trafficDirection || "N",
            workDuration:     pJson.workDuration || "short",
            needsFlaggers:    pJson.needsFlaggers !== false,
            notes:            pJson.notes || "",
          };
          console.log("[generate-tmp] parsed command:", parsed);
        }
      } catch (e) {
        console.warn("[generate-tmp] NL parse failed, using defaults:", e.message);
      }
    }

    // ── Step 2: Deterministic sign placement from MOTI tables ─────────────────
    const A_SPACING = { 50:40, 60:60, 70:80, 80:100, 90:150, 100:150, 110:200, 120:200 };
    const B_BUFFER  = { 50:30, 60:40, 70:60, 80:80,  90:110, 100:140, 110:170, 120:200 };
    const LM_TAPER  = { 50:35, 60:55, 70:160, 80:190, 90:210, 100:230, 110:250, 120:280 };
    const LD = 30;

    // Use Overpass-detected road info if available (more reliable than NL parse)
    if (roadInfo?.speedKmh && roadInfo.speedKmh > 0) parsed.speedLimit = String(roadInfo.speedKmh);
    if (roadInfo?.bearing != null && !parsed.trafficDirection) {
      // Convert bearing to nearest cardinal for layout selection
      const dirs = ["N","NE","E","SE","S","SW","W","NW"];
      parsed.trafficDirection = dirs[Math.round(roadInfo.bearing/45)%8];
    }

    const spd     = parseInt(parsed.speedLimit) || 50;
    const A       = A_SPACING[spd] || A_SPACING[50];
    const B       = B_BUFFER[spd]  || B_BUFFER[50];
    const LM      = LM_TAPER[spd]  || LM_TAPER[50];
    // workLen: use lengthM if provided, else derive from polygons[] bounding box, else default
    let workLen = (workArea?.lengthM > 0) ? Math.round(workArea.lengthM) : 0;
    if (workLen === 0 && Array.isArray(workArea?.polygons) && workArea.polygons.length > 0) {
      const allPts = workArea.polygons.flat();
      if (allPts.length >= 2) {
        const pLats = allPts.map(p => p.lat), pLngs = allPts.map(p => p.lng);
        const midLat = (Math.max(...pLats) + Math.min(...pLats)) / 2;
        const latSpanM = (Math.max(...pLats) - Math.min(...pLats)) * 111320;
        const lngSpanM = (Math.max(...pLngs) - Math.min(...pLngs)) * 111320 * Math.cos(midLat * Math.PI / 180);
        workLen = Math.max(1, Math.round(Math.max(latSpanM, lngSpanM)));
      }
    }
    if (workLen === 0) workLen = 30;
    const isBrief = parsed.workDuration === "brief";
    // Multilane: use laneCount from NL parse (reliable) rather than a regex on lanesAffected
    // Overpass laneCount takes precedence over NL parse
    const resolvedLaneCount = (roadInfo?.laneCount > 0) ? roadInfo.laneCount : (parseInt(parsed.laneCount) || 1);
    const isMultilane = resolvedLaneCount >= 2;
    const isOneWay    = roadInfo?.isOneWay === true;
    const laneSide    = parsed.lanesAffected === "left" ? "left" : "right";
    const oppSide     = laneSide === "left" ? "right" : "left";
    const mergeCode   = laneSide === "left" ? "C-017-3L" : "C-017-3R";
    const laneCode    = laneSide === "left" ? "C-013-L"  : "C-013-R";

    let layoutRef, layoutName, signs, cones, workAreaPolygon;

    if (isBrief) {
      layoutRef  = "Fig.7.4";
      layoutName = "Layout D — Two-Lane Two-Way, Brief Duration (<15 min)";
      signs = [
        { id:"s1", code:"C-004",   label:"Road Work Ahead",  distanceMeters:-(A+LM+B),       side:laneSide, note:`${A+LM+B}m upstream` },
        { id:"s2", code:"C-001-1", label:"TCP Ahead",        distanceMeters:-(LM+B+20),       side:laneSide, note:`${LM+B+20}m upstream` },
        { id:"s3", code:"C-027",   label:"STOP/SLOW — TCP",  distanceMeters:-Math.round(B/2), side:laneSide, note:"upstream TCP" },
        { id:"s4", code:"C-027",   label:"STOP/SLOW — TCP",  distanceMeters:workLen+10,       side:laneSide, note:"downstream TCP" },
        { id:"s5", code:"C-022",   label:"End Road Work",    distanceMeters:workLen+LD,       side:laneSide, note:"end of work zone" },
      ];
    } else if (isMultilane && laneSide === "left") {
      layoutRef  = "Fig.8.7";
      layoutName = "Layout C — Multilane, Left Lane Closed";
      signs = [
        { id:"s1", code:"C-018-1A", label:"Road Work Ahead",        distanceMeters:-(3*A+LM+B), side:"left",  note:`${3*A+LM+B}m upstream` },
        { id:"s2", code:"C-013-L",  label:"Left Lane Closed Ahead", distanceMeters:-(2*A+LM+B), side:"left",  note:`${2*A+LM+B}m upstream` },
        { id:"s3", code:"C-013-L",  label:"Left Lane Closed Ahead", distanceMeters:-(A+LM+B),   side:"left",  note:`${A+LM+B}m upstream` },
        { id:"s4", code:"C-017-3R", label:"Merge Right",            distanceMeters:-(LM+B),     side:"left",  note:`taper ${LM+B}m upstream` },
        { id:"s5", code:"C-022",    label:"End Road Work",          distanceMeters:workLen+LD,  side:"left",  note:"end of work zone" },
      ];
    } else if (isMultilane) {
      layoutRef  = "Fig.8.6";
      layoutName = "Layout B — Multilane, Right Lane Closed";
      signs = [
        { id:"s1", code:"C-018-1A", label:"Road Work Ahead",         distanceMeters:-(3*A+LM+B), side:"right", note:`${3*A+LM+B}m upstream` },
        { id:"s2", code:"C-013-R",  label:"Right Lane Closed Ahead", distanceMeters:-(2*A+LM+B), side:"right", note:`${2*A+LM+B}m upstream` },
        { id:"s3", code:"C-013-R",  label:"Right Lane Closed Ahead", distanceMeters:-(A+LM+B),   side:"right", note:`${A+LM+B}m upstream` },
        { id:"s4", code:"C-017-3L", label:"Merge Left",              distanceMeters:-(LM+B),     side:"right", note:`taper ${LM+B}m upstream` },
        { id:"s5", code:"C-022",    label:"End Road Work",           distanceMeters:workLen+LD,  side:"right", note:"end of work zone" },
      ];
    } else {
      // LAYOUT A — Two-lane two-way, single lane closure with TCPs (most common)
      layoutRef  = "Fig.7.8.1";
      layoutName = `Layout A — ${isOneWay ? "One-Way" : "Two-Lane Two-Way"}, ${laneSide === "left" ? "Left" : "Right"} Lane Closed${isOneWay ? "" : ", with TCPs"}`;
      signs = [
        // Approach A — upstream, closed lane side
        { id:"s1",  code:"C-018-1A", label:"Road Work Ahead",         distanceMeters:-(3*A+LM+B),     side:laneSide, note:`${3*A+LM+B}m upstream (3A)` },
        { id:"s2",  code:laneCode,   label:"Lane Closed Ahead",       distanceMeters:-(2*A+LM+B),     side:laneSide, note:`${2*A+LM+B}m upstream (2A)` },
        { id:"s3",  code:"C-001-1",  label:"TCP Ahead",               distanceMeters:-(A+LM+B),       side:laneSide, note:`${A+LM+B}m upstream (1A)` },
        { id:"s4",  code:mergeCode,  label:"Merge Arrow",             distanceMeters:-(LM+B),         side:laneSide, note:`${LM+B}m upstream (taper start)` },
        { id:"s5",  code:"C-027",    label:"STOP/SLOW — TCP",         distanceMeters:-Math.round(B/2),side:laneSide, note:`${Math.round(B/2)}m upstream (buffer mid)` },
        // Approach A downstream + end
        { id:"s6",  code:"C-027",    label:"STOP/SLOW — TCP",         distanceMeters:workLen+10,       side:laneSide, note:"downstream TCP" },
        { id:"s7",  code:"C-022",    label:"End Road Work",           distanceMeters:workLen+LD,       side:laneSide, note:"end of work zone" },
        // Approach B — opposing traffic (omitted on one-way roads)
        ...(isOneWay ? [] : [
          { id:"s8",  code:"C-018-1A", label:"Road Work Ahead",         distanceMeters:workLen+LD+2*A,  side:oppSide,  note:"opposing 2A from taper" },
          { id:"s9",  code:"C-019",    label:"One Lane Road Ahead",     distanceMeters:workLen+LD+A,    side:oppSide,  note:"opposing 1A from taper" },
          { id:"s10", code:"C-001-1",  label:"TCP Ahead",               distanceMeters:workLen+LD+20,   side:oppSide,  note:"opposing TCP Ahead" },
          { id:"s11", code:"C-027",    label:"STOP/SLOW — TCP",         distanceMeters:workLen+10,       side:oppSide,  note:"opposing TCP" },
          { id:"s12", code:"C-022",    label:"End Road Work",           distanceMeters:-(LM+B+2*A),     side:oppSide,  note:"opposing end of work zone" },
        ]),
      ];
    }

    cones = [
      { typeId:"cone", role:"taper",  startDistM:-(LM+B), endDistM:-B, side:laneSide },
      { typeId:"cone", role:"buffer", startDistM:-B,       endDistM:0,  side:laneSide },
    ];
    workAreaPolygon = { startDistM:0, endDistM:workLen, side:laneSide, color:"#ffcc0066" };

    // ── Side street signs (from Overpass detected intersections) ──────────────
    const roadBearing = roadInfo?.bearing ?? DIRECTION_BEARING[parsed.trafficDirection] ?? 0;
    const workZoneStart = -(LM+B); // upstream edge of taper
    const workZoneEnd   = workLen + LD;

    if (Array.isArray(roadInfo?.sideStreets) && roadInfo.sideStreets.length > 0) {
      let ssIdx = 0;
      for (const ss of roadInfo.sideStreets) {
        const d = ss.distFromCenter;
        const isUpstream   = d < 0 && d > -(3*A+LM+B+50);  // upstream of work zone
        const isDownstream = d > 0 && d < workZoneEnd+50;    // downstream of work zone

        // Determine which way the side street heads away from main road
        // ss.bearing points AWAY from center — use that for sign placement
        const ssBearIn  = (ss.bearing + 180) % 360; // heading INTO main road (driver approaching from side street)
        const prefix = `ss${ssIdx++}`;

        if (isUpstream) {
          // Drivers coming from this side street need advance warning before they reach the work zone
          const far  = offsetLatLng(ss.lat, ss.lng, ss.bearing, Math.min(A, 60));   // "Road Work Ahead"
          const near = offsetLatLng(ss.lat, ss.lng, ss.bearing, 15);                 // "Prepare to Stop / TCP Ahead"
          signs.push({ id:`${prefix}_rwa`, code:"C-018-1A", label:`Road Work Ahead (${ss.name})`, lat:far.lat,  lng:far.lng,  rotDeg:Math.round(ssBearIn), note:`Side street: ${ss.name}` });
          signs.push({ id:`${prefix}_tcp`, code:"C-001-1",  label:`TCP Ahead (${ss.name})`,       lat:near.lat, lng:near.lng, rotDeg:Math.round(ssBearIn), note:`Side street: ${ss.name}` });
        } else if (isDownstream) {
          // Drivers exiting the work zone via this side street see End Road Work
          const pos = offsetLatLng(ss.lat, ss.lng, ss.bearing, 15);
          signs.push({ id:`${prefix}_end`, code:"C-022", label:`End Road Work (${ss.name})`, lat:pos.lat, lng:pos.lng, rotDeg:Math.round(ssBearIn), note:`Side street exit: ${ss.name}` });
        }
      }
    }

    // Distance annotations between consecutive Approach-A signs (sorted by position)
    const approachASigns = signs.filter(s => s.side === laneSide).sort((a,b) => a.distanceMeters - b.distanceMeters);
    const measurements = [];
    for (let i = 0; i < approachASigns.length - 1; i++) {
      const dist = Math.round(approachASigns[i+1].distanceMeters - approachASigns[i].distanceMeters);
      if (dist > 0) measurements.push({ fromDist: approachASigns[i].distanceMeters, toDist: approachASigns[i+1].distanceMeters, label:`${dist}m`, side:laneSide });
    }
    // Key zone labels
    measurements.push({ fromDist:-(LM+B), toDist:-B, label:`Taper ${LM}m`, side:laneSide, zone:true });
    measurements.push({ fromDist:-B,       toDist:0,  label:`Buffer ${B}m`, side:laneSide, zone:true });

    const suggestedComments = [
      "Plan is prepared according to the BC TMM MOTI 2020",
      `${layoutRef} — ${layoutName}`,
      "TCPs assist traffic, pedestrians, cyclists when required",
      "Distance between signs may be shortened due to urban conditions",
      `Posted speed: ${spd} km/h | Sign spacing A=${A}m | Buffer B=${B}m | Taper LM=${LM}m`,
    ].join("\n");

    // Ask Claude AI only for a 1-sentence summary + reasoning (no sign calculation)
    const GEN_SYSTEM = `You are a BC MOTI traffic management plan expert. The sign layout has already been computed. Write 1-2 sentences describing this TMP setup in plain language for a contractor. Be specific: mention the layout type, speed, road type, and what the TCPs/flaggers do. Do not include JSON or lists.`;
    const userMsg = `Describe this TMP in 1-2 plain sentences:
Layout: ${layoutName} (${layoutRef})
Speed: ${spd} km/h
Location: ${workArea.label || workArea.address || "BC, Canada"}
Work type: ${parsed.workType || "road work"}
Flaggers: ${parsed.needsFlaggers === true ? "YES" : parsed.needsFlaggers === false ? "NO" : "per MOTI rules"}
Work duration: ${parsed.workDuration || "not specified"}
Signs: ${signs.length} signs placed at exact MOTI distances (A=${A}m, B=${B}m, LM=${LM}m)`;

    let summary = `${layoutName}: ${signs.length} signs placed per MOTI 2020 at ${spd} km/h spacing (A=${A}m, B=${B}m, LM=${LM}m).`;
    let reasoning = `Server computed all positions from MOTI Table B. Layout selected: ${layoutName}.`;

    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 256, system: GEN_SYSTEM, messages: [{ role: "user", content: userMsg }] }),
      });
      if (r.ok) {
        const data = await r.json();
        const text = (data.content?.[0]?.text || "").trim();
        if (text) summary = text;
      }
    } catch (_) { /* use fallback summary */ }

    // Validate sign codes against known BC TMM 2020 allowlist — substitute unknowns
    const KNOWN_SIGN_CODES = new Set([
      "C-004","C-001-1","C-013-R","C-013-L","C-017-3R","C-017-3L",
      "C-018-1A","C-019","C-022","C-027",
    ]);
    const validatedSigns = signs.map(s => {
      if (s.code && !KNOWN_SIGN_CODES.has(s.code)) {
        console.warn(`[generate-tmp] Unknown sign code "${s.code}" — substituting C-004`);
        return { ...s, code: "C-004", label: "Road Work Ahead", _substituted: true };
      }
      return s;
    });

    const layout = {
      layoutRef, summary, reasoning: reasoning + " " + summary, suggestedComments,
      signs: validatedSigns, cones, workAreaPolygon, workAreaLengthMeters: workLen, measurements,
      bearing: roadInfo?.bearing ?? DIRECTION_BEARING[parsed.trafficDirection] ?? 0,
      workAreaCenter: { lat: workArea.lat, lng: workArea.lng },
    };
    console.log("[generate-tmp] layout signs:", layout.signs.length, "speed:", spd, "layout:", layoutRef);
    return json(res, 200, layout);
  }

  // ── Route: Chat assistant ──────────────────────────────────────────────────
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return json(res, 500, { error: "AI service not configured." });
  if (!Array.isArray(messages) || messages.length === 0) {
    return json(res, 400, { error: "messages array required." });
  }

  // Keep last 20 messages for context
  const trimmed = messages.slice(-20).map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: String(m.content || "").slice(0, 2000),
  }));

  try {
    const response = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model:       "gpt-4o-mini",
        max_tokens:  1024,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          ...trimmed,
        ],
      }),
    });

    const data = await response.json();

    if (!response.ok) {
      console.error("[ai-assistant] OpenAI error:", JSON.stringify(data));
      return json(res, 500, { error: "AI request failed." });
    }

    const reply = data?.choices?.[0]?.message?.content || "";
    return json(res, 200, { reply });

  } catch (err) {
    console.error("[ai-assistant] unexpected error:", err.message);
    return json(res, 500, { error: "AI request failed." });
  }
}
