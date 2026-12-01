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

  const { action, messages, workArea, details, planInfo } = req.body || {};

  // ── Route: Generate TMP layout ─────────────────────────────────────────────
  if (action === "generate-tmp") {
    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    if (!anthropicKey) return json(res, 500, { error: "AI service not configured." });
    if (!workArea || !details) return json(res, 400, { error: "Missing workArea or details." });

    const DIRECTION_BEARING = { N:0, NE:45, E:90, SE:135, S:180, SW:225, W:270, NW:315 };

    const GEN_SYSTEM = `You are a BC traffic management plan expert. Generate MOTI 2020-compliant TMP sign layouts exactly matching official BC TMM figures.

== AVAILABLE SIGN CODES (ONLY use codes from this list) ==
Advance Warning: C-018-1A (Road Work Ahead — long-duration), C-004 (Road Work Ahead — brief <15min), C-002-1, C-002-3
Advisory Speed: C-003 (Advisory Speed tab, used with another sign), C-003-A
Lane Closed Ahead: C-013-L (Left Lane Closed Ahead), C-013-R (Right Lane Closed Ahead)
One-Lane: C-019 (One Lane Road Ahead), C-019-T
Flagger: C-001-1 (Traffic Control Person Ahead / TCP Ahead — placed close to taper), C-001-2 (Flagger Ahead)
Flag Person Alternating: C-020-1LR (Flag Person Both Directions), C-020-2L (Flag Person — traffic from left), C-020-2R (Flag Person — traffic from right)
Merge Arrows: C-017-3L (merge left arrow), C-017-3R (merge right arrow)
Merge Signs: C-018-1A, C-018-2A, C-018-3A, C-018-4A
Lane Guidance: C-014, C-015, C-016, C-017-1, C-017-2A, C-017-2B
TCP Equipment: C-027 (STOP/SLOW paddle), C-029 (Prepare to Stop)
End Zone: C-022 (End Road Work), C-024, C-028
Arrow Boards: C-030-1A (single arrow right), C-030-2, C-030-3A, C-030-4A, C-030-5AL (sequential arrow left), C-030-5AR (sequential arrow right)
Regulatory: R-001 (Speed Limit), R-001-Ta, R-002, R-003 (Speed Limit Ahead), R-004 (Max Speed/Construction Speed Limit)
Other: C-005-A, C-005-B, C-005-C

== MOTI 2020 TABLE A & B — BY POSTED SPEED ==
Speed (km/h)       | 50   | 60   | 70   | 80   | 90   | 100
Sign spacing  (A)  | 40m  | 60m  | 80m  | 100m | 150m | 150m
Buffer space  (B)  | 30m  | 40m  | 60m  | 80m  | 110m | 140m
Merge taper   (LM) | 35m  | 55m  | 160m | 190m | 210m | 230m
Downstream    (LD) | 30m  | 30m  | 30m  | 30m  | 30m  | 30m
Run-in length (LR) | 40m  | 50m  | 60m  | 60m  | 70m  | 80m

Cone spacing in taper (C): 10m at 50-60 km/h; 15m at 70+ km/h

== FIVE WORK ZONE AREAS (in order, approaching traffic direction) ==
1. ADVANCE WARNING AREA — signs warn drivers; spaced A apart
2. TRANSITION AREA (TAPER) — LM merge taper; channelizing devices at spacing C
3. BUFFER ZONE — length B; completely empty (no workers, equipment, materials)
4. WORK ACTIVITY AREA — where work happens
5. TERMINATION AREA — 30m downstream taper (LD); end sign

distanceMeters reference: 0 = start of work activity area (end of buffer)
Negative = upstream of work area; Positive = downstream of work area

== SIGN PLACEMENT DISTANCES FROM distanceMeters=0 (work area start) ==
Advance sign 1 (C-018-1A): -(3*A + LM + B)  → furthest upstream (3A from taper)
Advance sign 2 (C-013-R/L): -(2*A + LM + B) → 2A from taper
Advance sign 3 (C-001-1):   -(A + LM + B)   → 1A from taper (TCP Ahead)
Merge arrow (C-017-3R/L):   -(LM + B)        → at taper start
TCP paddle (C-027):          -(B/2)           → upstream TCP position
[Buffer zone: from -(B) to 0]
[Work area: 0 to +workAreaLength]
TCP paddle (C-027):          +(workAreaLength + 10)  → downstream TCP
End Road Work (C-022):       +(workAreaLength + LD)  → downstream

== STANDARD LAYOUTS (match these exactly) ==

LAYOUT A — TWO-LANE TWO-WAY ROAD, SINGLE LANE CLOSURE WITH TCPs (Figure 7.8, 7.8.1, 7.8.2):
This is the most common BC TMP layout. TCPs are REQUIRED for any lane closure on a 2-lane road.
Signs for APPROACH A — traffic from the upstream (closed lane) side:
  s1. C-018-1A at -(3*A + LM + B), side=right   "Road Work Ahead" (3A from taper — furthest back)
  s2. C-013-R  at -(2*A + LM + B), side=right   "Right Lane Closed Ahead" (2A from taper)
  s3. C-001-1  at -(A + LM + B),   side=right   "Traffic Control Person Ahead" (1A from taper)
  s4. C-017-3R at -(LM + B),       side=right   Merge right arrow (at taper start)
  s5. C-027    at -(B/2),           side=right   STOP/SLOW paddle — upstream TCP
  [Work area: 0 to +workAreaLength]
  s6. C-027    at +(workAreaLength + 10), side=right   STOP/SLOW paddle — downstream TCP
  s7. C-022    at +(workAreaLength + LD), side=right   "End Road Work"

Signs for APPROACH B — opposing direction traffic (the open lane flowing through):
  s8.  C-018-1A at +(workAreaLength + LD + 2*A), side=left  "Road Work Ahead" (furthest from work zone)
  s9.  C-019    at +(workAreaLength + LD + A),   side=left  "One Lane Road Ahead"
  s10. C-001-1  at +(workAreaLength + LD + 20),  side=left  "Traffic Control Person Ahead"
  s11. C-027    at +(workAreaLength + 10),        side=left  STOP/SLOW paddle — opposing TCP
  s12. C-022    at -(LM + B + 2*A),              side=left  "End Road Work" for opposing end

LAYOUT B — MULTILANE ROAD, RIGHT LANE CLOSED (Figures 8.6, 9.6):
No TCPs needed unless requested. Traffic stays in left lanes.
  1. C-018-1A at -(3*A + LM + B), side=right   "Road Work Ahead"
  2. C-013-R   at -(2*A + LM + B), side=right  "Right Lane Closed Ahead"
  3. C-013-R   at -(A + LM + B),  side=right   "Right Lane Closed Ahead" (repeat)
  4. C-017-3L  at -(LM + B),      side=right   Merge left arrow
  5. C-022     at +(workAreaLength + LD), side=right  "End Road Work"

LAYOUT C — MULTILANE ROAD, LEFT LANE CLOSED (Figures 8.7, 9.7):
  Mirror of Layout B: use C-013-L and C-017-3R instead.

LAYOUT D — TWO-LANE TWO-WAY, BRIEF DURATION <15 MIN (Figure 7.4):
  1. C-004    at -(A + LM + B),    side=right  "Road Work Ahead" (brief sign)
  2. C-001-1  at -(LM + B + 20),  side=right  "Traffic Control Person Ahead"
  3. C-027    at -(B/2),           side=right  STOP/SLOW paddle

== SELECTION RULES ==
- Two-lane road + one lane closed → LAYOUT A (TCPs required by MOTI)
- Multilane + right lane → LAYOUT B
- Multilane + left lane → LAYOUT C
- Brief duration (<15 min) → LAYOUT D (C-004 instead of C-018-1A)
- Night work: same sign layout, note additional lighting required
- If advisory speed is ≥30 km/h below posted: add C-003 between signs s1 and s2

== OUTPUT (valid JSON only, no markdown, no backticks, no explanation) ==
{
  "layoutRef": "Fig.7.8.1",
  "summary": "one sentence describing the TMP setup",
  "reasoning": "layout chosen, speed used, distances calculated",
  "suggestedComments": "Plan is prepared according to the BC TMM MOTI 2020\\nFig.7.8.1 — Two-Lane Two-Way, Right Lane Closed, with TCPs\\nTCPs assist traffic, pedestrians, cyclists when required\\nDistance between signs may be shortened due to urban conditions\\nSpeed: 50 km/h",
  "signs": [
    {"id":"s1","code":"C-018-1A","label":"Road Work Ahead","distanceMeters":-185,"side":"right","note":"3A from taper"}
  ],
  "cones": {"taperLengthMeters":35,"bufferLengthMeters":30,"spacingMeters":10},
  "workAreaLengthMeters": 30
}
side: "right"=right shoulder of traffic flow direction, "left"=left shoulder, "center"=middle.
id: unique string (s1, s2, s3...).
layoutRef: official MOTI figure reference used (e.g. "Fig.7.8.1", "Fig.8.6", "Fig.7.4").
suggestedComments: multi-line string with MOTI reference, layout name, standard notes, and speed — use \\n for newlines.
ALWAYS generate ALL signs for the chosen layout (Approach A + Approach B for Layout A = 12 signs minimum).`;

    const A_SPACING  = { 50:40,  60:60,  70:80,  80:100, 90:150, 100:150, 110:200, 120:200 };
    const B_BUFFER   = { 50:30,  60:40,  70:60,  80:80,  90:110, 100:140, 110:170, 120:200 };
    const LM_TAPER   = { 50:35,  60:55,  70:160, 80:190, 90:210, 100:230, 110:250, 120:280 };
    const spd = parseInt(details.speedLimit) || 50;
    const A   = A_SPACING[spd]  || A_SPACING[50];
    const B   = B_BUFFER[spd]   || B_BUFFER[50];
    const LM  = LM_TAPER[spd]   || LM_TAPER[50];
    const isMultilane = /multi|highway|freeway|divided|2\+|3\+|4\+|lane\s*\d/i.test(details.lanesAffected || "");
    const roadType = isMultilane ? "MULTILANE" : "TWO-LANE TWO-WAY";

    const userMsg = `Generate a MOTI 2020-compliant TMP. Output valid JSON only — no markdown, no backticks, no prose.

SITE DETAILS:
Location: ${workArea.label || workArea.address || "BC, Canada"}
Posted speed limit: ${spd} km/h
Lane(s) affected: ${details.lanesAffected}
Road type: ${roadType}
Work type: ${details.workType}
Time of day: ${details.timeOfDay}
Traffic travel direction: ${details.trafficDirection}bound
Work area length: 30 metres
Site notes: ${details.notes || "None"}
Flaggers / TCPs required: ${details.needsFlaggers === true ? "YES — include C-001-1 TCP Ahead and C-027 STOP/SLOW paddle signs" : details.needsFlaggers === false ? "NO — no flagger signs needed" : "unknown — include if MOTI requires it for this road type and speed"}
Work duration: ${details.workDuration === "brief" ? "BRIEF (<15 min) — use C-004 not C-018-1A; Layout D" : details.workDuration === "long" ? "LONG (>1 day) — use C-018-1A; barricades at both ends" : "SHORT (single day) — use C-018-1A for long setups or C-004 for simple"}

PRE-CALCULATED VALUES FOR ${spd} km/h:
Sign spacing A = ${A}m | Buffer B = ${B}m | Merge taper LM = ${LM}m

CRITICAL RULES:
- Select the correct layout (A, B, C, or D) based on road type, lanes affected, and duration
- Use exact distanceMeters numbers: sign1 at -(2*A+LM+B), sign2 at -(A+LM+B), TCP at -(LM+B+20), merge arrow at -(LM+B)
- Do NOT include any measurement objects — signs only
- If flaggers=YES or Layout A: include C-027 STOP/SLOW paddles at both ends of work area
- Include C-022 (End Road Work) downstream after work area
- Output valid JSON only`;

    try {
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-haiku-4-5", max_tokens: 2048, system: GEN_SYSTEM, messages: [{ role: "user", content: userMsg }] }),
      });
      if (!r.ok) { const e = await r.text(); console.error("[generate-tmp]", e); return json(res, 502, { error: "AI error" }); }
      const data = await r.json();
      const text = data.content?.[0]?.text || "";
      console.log("[generate-tmp] raw:", text.slice(0, 500));
      let layout;
      try {
        // Strip markdown fences, then extract the first complete JSON object
        const stripped = text.replace(/```json\s*/gi, "").replace(/```\s*/gi, "").trim();
        const start = stripped.indexOf("{");
        const end   = stripped.lastIndexOf("}");
        if (start === -1 || end === -1) throw new Error("no JSON object found");
        layout = JSON.parse(stripped.slice(start, end + 1));
      } catch (e) {
        console.error("[generate-tmp] parse error:", e.message, "raw:", text.slice(0, 300));
        return json(res, 502, { error: "AI returned invalid layout" });
      }
      layout.bearing = DIRECTION_BEARING[details.trafficDirection] ?? 0;
      layout.workAreaCenter = { lat: workArea.lat, lng: workArea.lng };
      return json(res, 200, layout);
    } catch (err) {
      console.error("[generate-tmp] error:", err.message);
      return json(res, 500, { error: "Internal error" });
    }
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
