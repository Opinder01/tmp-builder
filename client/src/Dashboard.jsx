import GoogleMapPicker from "./GoogleMapPicker";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  FilePlus2,
  FolderOpen,
  Settings,
  HelpCircle,
  ChevronDown,
  LogOut,
  User,
  Search,
  MoreVertical,
  Trash2,
  Copy,
  Pencil,
  ArrowUpDown,
  CreditCard,
  Building2,
  Phone,
  Mail,
  Download,
  Sparkles,
  MapPin,
  Gauge,
  Layers,
  Sun,
  Moon,
  SunMoon,
  ChevronRight,
  ChevronLeft,
  UploadCloud,
} from "lucide-react";
import { useInstallPrompt } from "./useInstallPrompt";

/* ─── design tokens ─────────────────────────────────────────── */
const C = {
  primary:   "#2563EB",
  primaryBg: "#DBEAFE",
  bg:        "#F8FAFC",
  white:     "#FFFFFF",
  text:      "#1E293B",
  muted:     "#64748B",
  border:    "#E2E8F0",
  hover:     "#F1F5F9",
  danger:    "#DC2626",
};

/* ─── helpers ───────────────────────────────────────────────── */
function getLoggedInUser() {
  try { return JSON.parse(localStorage.getItem("loggedInUser") || "null"); }
  catch { return null; }
}
function getProjectsKey() {
  const user = getLoggedInUser();
  const email = (user?.email || "anonymous").replace(/[^a-zA-Z0-9@._-]/g, "_");
  return `tmp_projects_v1_${email}`;
}
function getProjects() {
  const key = getProjectsKey();
  try { const v = JSON.parse(localStorage.getItem(key) || "[]"); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function saveProjects(list) {
  localStorage.setItem(getProjectsKey(), JSON.stringify(list));
}
function friendlyGreeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}
function formatDate(ts) {
  if (!ts) return "—";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "2-digit" });
}
function getProjectId(p) { return p.id || p.projectId || p._id || p.name || p.title; }

/* ─── small reusable atoms ──────────────────────────────────── */
function Btn({ children, onClick, variant = "outline", disabled, style = {} }) {
  const base = {
    display: "inline-flex", alignItems: "center", gap: 6,
    padding: "8px 16px", borderRadius: 6, fontSize: 14,
    fontWeight: 600, cursor: disabled ? "default" : "pointer",
    border: "none", outline: "none", transition: "opacity .15s",
    opacity: disabled ? 0.6 : 1, fontFamily: "inherit",
    ...style,
  };
  const variants = {
    primary: { background: C.primary, color: "#fff" },
    outline: { background: C.white, color: C.text, border: `1px solid ${C.border}` },
    ghost:   { background: "transparent", color: C.muted },
    danger:  { background: "#FEF2F2", color: C.danger, border: `1px solid #FECACA` },
  };
  return (
    <button onClick={onClick} disabled={disabled} style={{ ...base, ...variants[variant], ...style }}>
      {children}
    </button>
  );
}

/* three-dot dropdown */
function ThreeDotMenu({ items }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    function close(e) { if (ref.current && !ref.current.contains(e.target)) setOpen(false); }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        onClick={(e) => { e.stopPropagation(); setOpen(o => !o); }}
        style={{
          border: "none", background: "transparent", cursor: "pointer",
          padding: "4px 6px", borderRadius: 4, color: C.muted,
          display: "flex", alignItems: "center",
        }}
      >
        <MoreVertical size={16} />
      </button>
      {open && (
        <div style={{
          position: "absolute", right: 0, top: "calc(100% + 4px)", zIndex: 100,
          background: C.white, border: `1px solid ${C.border}`, borderRadius: 8,
          boxShadow: "0 4px 16px rgba(0,0,0,.08)", minWidth: 160, padding: "4px 0",
        }}>
          {items.map((it, i) => (
            <button
              key={i}
              onClick={(e) => { e.stopPropagation(); setOpen(false); it.onClick(); }}
              style={{
                width: "100%", textAlign: "left", padding: "9px 14px",
                border: "none", background: "transparent", cursor: "pointer",
                display: "flex", alignItems: "center", gap: 10,
                fontSize: 14, color: it.danger ? C.danger : C.text,
                fontFamily: "inherit",
              }}
              onMouseEnter={e => e.currentTarget.style.background = C.hover}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
            >
              {it.icon} {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* plans table shared between Dashboard home and My Plans */
function PlansTable({ plans, onOpen, onRename, onDuplicate, onDelete, loading }) {
  if (loading) return <div style={{ padding: 20, color: C.muted, fontSize: 14 }}>Loading plans…</div>;
  if (plans.length === 0)
    return <div style={{ padding: "24px 16px", color: C.muted, fontSize: 14 }}>No plans yet.</div>;

  return (
    <table style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr style={{ background: C.bg, borderBottom: `1px solid ${C.border}` }}>
          <th style={{ textAlign: "left", padding: "10px 16px", fontSize: 12, fontWeight: 600, color: C.muted, letterSpacing: ".04em" }}>PLAN NAME</th>
          <th style={{ textAlign: "left", padding: "10px 16px", fontSize: 12, fontWeight: 600, color: C.muted, letterSpacing: ".04em" }}>LAST MODIFIED</th>
          <th style={{ textAlign: "right", padding: "10px 16px", fontSize: 12, fontWeight: 600, color: C.muted, letterSpacing: ".04em" }}>ACTION</th>
        </tr>
      </thead>
      <tbody>
        {plans.map((p, idx) => (
          <tr
            key={(getProjectId(p) || idx) + "_row"}
            style={{ borderBottom: `1px solid ${C.border}` }}
            onMouseEnter={e => e.currentTarget.style.background = C.hover}
            onMouseLeave={e => e.currentTarget.style.background = "transparent"}
          >
            <td style={{ padding: "13px 16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                <div style={{
                  width: 30, height: 30, borderRadius: 6, background: C.primaryBg,
                  display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                }}>
                  <FilePlus2 size={15} color={C.primary} />
                </div>
                <span style={{ fontWeight: 600, fontSize: 14, color: C.text }}>
                  {p.name || p.title || "Untitled TMP"}
                </span>
              </div>
            </td>
            <td style={{ padding: "13px 16px", fontSize: 14, color: C.muted }}>
              {formatDate(p.updatedAt || p.modifiedAt || p.createdAt || p.date)}
            </td>
            <td style={{ padding: "13px 16px", textAlign: "right" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 4 }}>
                <button
                  onClick={() => onOpen(p)}
                  style={{
                    padding: "5px 14px", borderRadius: 6, fontSize: 13, fontWeight: 600,
                    border: "none", background: "transparent", color: C.primary,
                    cursor: "pointer", fontFamily: "inherit",
                  }}
                >
                  Open
                </button>
                <ThreeDotMenu items={[
                  { icon: <FolderOpen size={14} />, label: "Open",      onClick: () => onOpen(p) },
                  { icon: <Pencil size={14} />,     label: "Rename",    onClick: () => onRename(p) },
                  { icon: <Copy size={14} />,        label: "Duplicate", onClick: () => onDuplicate(p) },
                  { icon: <Trash2 size={14} />,      label: "Delete",    onClick: () => onDelete(p), danger: true },
                ]} />
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/* ─── main component ────────────────────────────────────────── */
export default function Dashboard() {
  const nav = useNavigate();
  const loc = useLocation();
  const user = getLoggedInUser();

  const { canInstall, isInstalled, isSafariMac, install } = useInstallPrompt();
  const showInstall = !isInstalled && (canInstall || isSafariMac);

  function handleInstallClick() {
    if (canInstall) {
      install();
    } else if (isSafariMac) {
      alert("To install TMP Builder on macOS:\n\n1. Open this site in Safari\n2. Click the Share button (rectangle with arrow) in the toolbar\n3. Select 'Add to Dock'\n\nTMP Builder will appear in your Dock and open in its own window.");
    }
  }

  const [active, setActive] = useState("home");
  const [query, setQuery]   = useState("");
  const [sortBy, setSortBy] = useState("date"); // date | name
  const [settingsTab, setSettingsTab] = useState("company");
  const [projects, setProjects] = useState([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [portalLoading, setPortalLoading] = useState(false);
  const [portalError, setPortalError]     = useState("");
  const [profileOpen, setProfileOpen]     = useState(false);
  const [renameId, setRenameId]           = useState(null);
  const [renameDraft, setRenameDraft]     = useState("");
  const profileRef = useRef(null);

  /* ── AI Wizard state ── */
  const [aiStep, setAiStep]       = useState(1);
  const [aiWorkArea, setAiWorkArea] = useState(null); // { lat, lng, label, polygon, lengthM }
  const [aiCommand, setAiCommand]   = useState("");   // natural language command
  const [aiCompany, setAiCompany]   = useState(user?.companyName || "");
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiError, setAiError]           = useState("");
  const [aiPipelineStage, setAiPipelineStage] = useState(0); // 0-7
  const [aiRoadInfo, setAiRoadInfo]           = useState(null); // from detect-road
  const [aiRoadLoading, setAiRoadLoading]     = useState(false);
  // User-editable road details (pre-filled from detect-road, editable in Step 2)
  const [aiSpeedKmh, setAiSpeedKmh]     = useState("");
  const [aiLaneCount, setAiLaneCount]   = useState("2");
  const [aiIsOneWay, setAiIsOneWay]     = useState(false);

  /* sync ?tab= query param */
  useEffect(() => {
    const sp  = new URLSearchParams(loc.search);
    const tab = (sp.get("tab") || "").toLowerCase();
    const map = { home: "home", new: "new", open: "open", plans: "open", settings: "settings" };
    if (map[tab]) setActive(map[tab]);
  }, [loc.search]);

  /* close profile dropdown on outside click */
  useEffect(() => {
    if (!profileOpen) return;
    function close(e) { if (profileRef.current && !profileRef.current.contains(e.target)) setProfileOpen(false); }
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [profileOpen]);

  /* load plans */
  useEffect(() => {
    const local = getProjects();
    setProjects(local);
    const token = localStorage.getItem("sessionToken") || "";
    if (!token) return;
    setProjectsLoading(true);
    fetch("/api/plans", { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.ok ? r.json() : null)
      .then(body => {
        if (!body || !Array.isArray(body.plans)) return;
        const localById = new Map(local.map(p => [p.id, p]));
        const cloudIds  = new Set(body.plans.map(p => p.id));
        const localOnly = local.filter(p => !cloudIds.has(p.id));
        const merged = [
          ...body.plans.map(p => ({
            id: p.id, name: p.name,
            updatedAt: new Date(p.updated_at).getTime(),
            isCloud: true,
            snapshot: localById.get(p.id)?.snapshot,
          })),
          ...localOnly,
        ].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        setProjects(merged);
      })
      .catch(() => {})
      .finally(() => setProjectsLoading(false));
  }, [active, loc.search]);

  const companyName = user?.companyName || "Your Company";
  const initials    = companyName.slice(0, 2).toUpperCase();

  /* sorted + filtered */
  const sortedProjects = useMemo(() => {
    const copy = [...projects];
    if (sortBy === "name") copy.sort((a, b) => (a.name || "").localeCompare(b.name || ""));
    else copy.sort((a, b) => (b.updatedAt || b.modifiedAt || 0) - (a.updatedAt || a.modifiedAt || 0));
    return copy;
  }, [projects, sortBy]);

  const filteredProjects = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? sortedProjects.filter(p => (p.name || p.title || "").toLowerCase().includes(q)) : sortedProjects;
  }, [sortedProjects, query]);

  const recentProjects = useMemo(() => filteredProjects.slice(0, 5), [filteredProjects]);

  /* actions */
  const openProject = async (project) => {
    const id = getProjectId(project);
    if (!id) return;
    let snapshot = project.snapshot ?? (project.isCloud ? null : project);
    if (project.isCloud && !snapshot) {
      try {
        const token = localStorage.getItem("sessionToken") || "";
        const r = await fetch(`/api/plans?id=${project.id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) throw new Error("not found");
        const { plan } = await r.json();
        snapshot = plan.data;
      } catch {
        alert("Failed to load plan. Please try again.");
        return;
      }
    }
    localStorage.setItem("currentProjectId", String(id));
    localStorage.setItem("currentProjectSnapshot", JSON.stringify(snapshot));
    nav("/editor");
  };

  const renameProject = (project) => {
    setRenameId(getProjectId(project));
    setRenameDraft(project.name || project.title || "");
  };

  const commitRename = () => {
    if (!renameId || !renameDraft.trim()) { setRenameId(null); return; }
    const updated = projects.map(p =>
      getProjectId(p) === renameId ? { ...p, name: renameDraft.trim(), updatedAt: Date.now() } : p
    );
    setProjects(updated);
    saveProjects(updated.filter(p => !p.isCloud));
    setRenameId(null);
  };

  const duplicateProject = (project) => {
    const id = getProjectId(project);
    const copy = {
      ...project,
      id: `${id}_copy_${Date.now()}`,
      name: `${project.name || "Untitled TMP"} (copy)`,
      updatedAt: Date.now(),
      isCloud: false,
    };
    const updated = [copy, ...projects];
    setProjects(updated);
    saveProjects(updated.filter(p => !p.isCloud));
  };

  const deleteProject = (project) => {
    const name = project.name || project.title || "this plan";
    if (!window.confirm(`Delete "${name}"? This cannot be undone.`)) return;
    const updated = projects.filter(p => getProjectId(p) !== getProjectId(project));
    setProjects(updated);
    saveProjects(updated.filter(p => !p.isCloud));
  };

  const manageSubscription = async () => {
    setPortalLoading(true); setPortalError("");
    try {
      const token = localStorage.getItem("sessionToken") || "";
      const res  = await fetch("/api/stripe/billing-portal", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not open billing portal.");
      window.location.href = data.url;
    } catch (err) {
      setPortalError(err.message || "Something went wrong.");
      setPortalLoading(false);
    }
  };

  const logout = async () => {
    const token = localStorage.getItem("sessionToken");
    if (token) {
      try {
        await fetch("/api/auth?action=session", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionToken: token }),
        });
      } catch {}
      localStorage.removeItem("sessionToken");
    }
    localStorage.removeItem("loggedInUser");
    nav("/login", { replace: true });
  };

  const navItems = [
    { key: "home",     label: "Dashboard",    icon: <LayoutDashboard size={16} /> },
    { key: "ai",       label: "Create with AI", icon: <Sparkles size={16} />, highlight: true },
    { key: "new",      label: "New TMP",      icon: <FilePlus2 size={16} /> },
    { key: "open",     label: "My Plans",     icon: <FolderOpen size={16} /> },
    { key: "settings", label: "Settings",     icon: <Settings size={16} /> },
  ];

  /* ── render ── */
  return (
    <div style={{ minHeight: "100vh", background: C.bg, fontFamily: "Inter, system-ui, sans-serif", color: C.text }}>

      {/* ── HEADER ── */}
      <header style={{
        position: "sticky", top: 0, zIndex: 50,
        height: 60, background: C.white, borderBottom: `1px solid ${C.border}`,
        display: "flex", alignItems: "center", padding: "0 24px",
        gap: 16,
      }}>
        {/* logo */}
        <button
          onClick={() => setActive("home")}
          style={{ border: "none", background: "transparent", cursor: "pointer", padding: 0, lineHeight: 0 }}
        >
          <img src="/logo.png" alt="TMP Builder" style={{ height: 36, width: "auto", display: "block" }} />
        </button>

        <div style={{ flex: 1 }} />

        {/* profile dropdown */}
        <div ref={profileRef} style={{ position: "relative" }}>
          <button
            onClick={() => setProfileOpen(o => !o)}
            style={{
              display: "flex", alignItems: "center", gap: 8,
              border: `1px solid ${C.border}`, borderRadius: 8,
              background: C.white, padding: "6px 12px",
              cursor: "pointer", fontSize: 14, fontWeight: 600, color: C.text,
              fontFamily: "inherit",
            }}
          >
            <div style={{
              width: 28, height: 28, borderRadius: "50%",
              background: C.primaryBg, color: C.primary,
              display: "flex", alignItems: "center", justifyContent: "center",
              fontSize: 11, fontWeight: 700,
            }}>
              {initials}
            </div>
            {companyName}
            <ChevronDown size={14} color={C.muted} />
          </button>

          {profileOpen && (
            <div style={{
              position: "absolute", right: 0, top: "calc(100% + 6px)",
              background: C.white, border: `1px solid ${C.border}`,
              borderRadius: 8, boxShadow: "0 4px 20px rgba(0,0,0,.08)",
              minWidth: 200, padding: "6px 0", zIndex: 200,
            }}>
              <div style={{ padding: "10px 14px", borderBottom: `1px solid ${C.border}` }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: C.text }}>{companyName}</div>
                <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{user?.email || ""}</div>
              </div>
              {[
                { icon: <Settings size={14} />,  label: "Settings", onClick: () => { setActive("settings"); setProfileOpen(false); } },
                { icon: <LogOut size={14} />,    label: "Logout",   onClick: logout, danger: true },
              ].map((it, i) => (
                <button key={i} onClick={it.onClick} style={{
                  width: "100%", textAlign: "left", padding: "9px 14px",
                  border: "none", background: "transparent", cursor: "pointer",
                  display: "flex", alignItems: "center", gap: 10,
                  fontSize: 14, color: it.danger ? C.danger : C.text, fontFamily: "inherit",
                }}
                  onMouseEnter={e => e.currentTarget.style.background = C.hover}
                  onMouseLeave={e => e.currentTarget.style.background = "transparent"}
                >
                  {it.icon} {it.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </header>

      {/* ── BODY ── */}
      <div style={{ display: "grid", gridTemplateColumns: "230px 1fr", minHeight: "calc(100vh - 60px)" }}>

        {/* ── SIDEBAR ── */}
        <aside style={{
          background: C.white, borderRight: `1px solid ${C.border}`,
          padding: "20px 12px", display: "flex", flexDirection: "column",
        }}>
          <div style={{ fontSize: 10, fontWeight: 700, color: C.muted, letterSpacing: ".08em", padding: "0 8px", marginBottom: 8 }}>
            WORKSPACE
          </div>

          <nav style={{ flex: 1 }}>
            {navItems.map(item => {
              const isActive = active === item.key;
              const isAI = item.highlight;
              return (
                <button
                  key={item.key}
                  onClick={() => {
                    setActive(item.key);
                    // Reset AI wizard to Step 1 whenever the user navigates to it
                    if (item.key === "ai") {
                      setAiStep(1);
                      setAiWorkArea(null);
                      setAiRoadInfo(null);
                      setAiCommand("");
                      setAiError("");
                      setAiSpeedKmh(""); setAiLaneCount("2"); setAiIsOneWay(false);
                    }
                  }}
                  style={{
                    width: "100%", textAlign: "left", border: "none",
                    display: "flex", alignItems: "center", gap: 10,
                    padding: "9px 10px", borderRadius: 6, marginBottom: 2,
                    background: isActive ? (isAI ? "#7c3aed" : C.primaryBg) : (isAI ? "#f3f0ff" : "transparent"),
                    color: isActive ? (isAI ? "#fff" : C.primary) : (isAI ? "#7c3aed" : C.text),
                    fontWeight: isAI || isActive ? 600 : 500,
                    fontSize: 14, cursor: "pointer", fontFamily: "inherit",
                    transition: "background .12s",
                  }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = isAI ? "#ede9fe" : C.hover; }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = isAI ? "#f3f0ff" : "transparent"; }}
                >
                  <span style={{ color: isActive ? (isAI ? "#fff" : C.primary) : (isAI ? "#7c3aed" : C.muted), display: "flex" }}>{item.icon}</span>
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div style={{ borderTop: `1px solid ${C.border}`, paddingTop: 12, marginTop: 8 }}>
            {showInstall && (
              <button
                onClick={handleInstallClick}
                style={{
                  width: "100%", textAlign: "left", border: "none",
                  display: "flex", alignItems: "center", gap: 10,
                  padding: "9px 10px", borderRadius: 6, marginBottom: 2,
                  background: "transparent", color: C.muted,
                  fontWeight: 500, fontSize: 14, cursor: "pointer",
                  fontFamily: "inherit",
                }}
                onMouseEnter={e => e.currentTarget.style.background = C.hover}
                onMouseLeave={e => e.currentTarget.style.background = "transparent"}
              >
                <Download size={16} /> Install App
              </button>
            )}
            <a
              href="mailto:support@tmpbuilder.ca"
              style={{
                display: "flex", alignItems: "center", gap: 10,
                padding: "9px 10px", borderRadius: 6, fontSize: 14,
                color: C.muted, textDecoration: "none", fontWeight: 500,
              }}
              onMouseEnter={e => e.currentTarget.style.background = C.hover}
              onMouseLeave={e => e.currentTarget.style.background = "transparent"}
            >
              <HelpCircle size={16} /> Help &amp; Support
            </a>
            <div style={{ fontSize: 12, color: C.muted, padding: "8px 10px 0" }}>TMP Builder workspace</div>
          </div>
        </aside>

        {/* ── MAIN CONTENT ── */}
        <main style={{ padding: "32px 36px", maxWidth: 1100, width: "100%" }}>

          {/* ══ HOME / DASHBOARD ══ */}
          {active === "home" && (
            <>
              <h1 style={{ fontSize: 26, fontWeight: 700, margin: "0 0 4px" }}>
                {friendlyGreeting()}, {companyName}
              </h1>
              <p style={{ color: C.muted, margin: "0 0 28px", fontSize: 15 }}>
                Create and manage your traffic management plans.
              </p>

              {/* Action cards row */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, marginBottom: 32 }}>

                {/* AI card */}
                <div
                  onClick={() => { setActive("ai"); setAiStep(1); setAiWorkArea(null); setAiRoadInfo(null); setAiCommand(""); setAiError(""); setAiSpeedKmh(""); setAiLaneCount("2"); setAiIsOneWay(false); }}
                  style={{
                    background: "linear-gradient(135deg, #7c3aed 0%, #4f46e5 100%)",
                    borderRadius: 10, padding: "24px 28px", cursor: "pointer",
                    display: "flex", alignItems: "flex-start", gap: 16,
                    boxShadow: "0 4px 20px rgba(124,58,237,0.25)",
                    transition: "transform .15s, box-shadow .15s",
                  }}
                  onMouseEnter={e => { e.currentTarget.style.transform = "translateY(-2px)"; e.currentTarget.style.boxShadow = "0 8px 28px rgba(124,58,237,0.35)"; }}
                  onMouseLeave={e => { e.currentTarget.style.transform = "none"; e.currentTarget.style.boxShadow = "0 4px 20px rgba(124,58,237,0.25)"; }}
                >
                  <div style={{
                    width: 44, height: 44, borderRadius: 8, background: "rgba(255,255,255,0.2)",
                    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                  }}>
                    <Sparkles size={22} color="#fff" />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 4, color: "#fff" }}>Create with AI</div>
                    <div style={{ color: "rgba(255,255,255,0.8)", fontSize: 14, marginBottom: 16, lineHeight: 1.5 }}>
                      Mark your work area and let AI generate a compliant TMP draft.
                    </div>
                    <span style={{
                      display: "inline-flex", alignItems: "center", gap: 6,
                      background: "rgba(255,255,255,0.2)", color: "#fff",
                      borderRadius: 6, padding: "7px 14px", fontSize: 13, fontWeight: 600,
                    }}>
                      <Sparkles size={13} /> Try AI Wizard
                    </span>
                  </div>
                </div>

                {/* Manual card */}
                <div style={{
                  background: C.white, border: `1px solid ${C.border}`, borderRadius: 10,
                  padding: "24px 28px", display: "flex", alignItems: "flex-start", gap: 16,
                }}>
                  <div style={{
                    width: 44, height: 44, borderRadius: 8, background: C.primaryBg,
                    display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0,
                  }}>
                    <FilePlus2 size={22} color={C.primary} />
                  </div>
                  <div>
                    <div style={{ fontWeight: 700, fontSize: 17, marginBottom: 4 }}>Create manually</div>
                    <div style={{ color: C.muted, fontSize: 14, marginBottom: 16, lineHeight: 1.5 }}>
                      Start with a blank canvas and place signs, cones, and work areas yourself.
                    </div>
                    <Btn variant="primary" onClick={() => setActive("new")}>
                      <FilePlus2 size={15} /> New TMP
                    </Btn>
                  </div>
                </div>
              </div>

              {/* Recent Plans */}
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
                <h2 style={{ fontSize: 18, fontWeight: 700, margin: 0 }}>Recent plans</h2>
                {projects.length > 5 && (
                  <button onClick={() => setActive("open")} style={{
                    border: "none", background: "transparent", color: C.primary,
                    fontSize: 14, fontWeight: 600, cursor: "pointer", fontFamily: "inherit",
                  }}>View all</button>
                )}
              </div>

              <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
                <PlansTable
                  plans={recentProjects}
                  loading={projectsLoading}
                  onOpen={openProject}
                  onRename={renameProject}
                  onDuplicate={duplicateProject}
                  onDelete={deleteProject}
                />
              </div>
            </>
          )}

          {/* ══ NEW TMP ══ */}
          {active === "new" && (
            <div>
              {/* progress indicator */}
              <div style={{ display: "flex", alignItems: "center", gap: 0, marginBottom: 28 }}>
                {["Select location", "Design plan"].map((step, i) => (
                  <div key={i} style={{ display: "flex", alignItems: "center", gap: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <div style={{
                        width: 24, height: 24, borderRadius: "50%",
                        background: i === 0 ? C.primary : C.border,
                        color: i === 0 ? "#fff" : C.muted,
                        display: "flex", alignItems: "center", justifyContent: "center",
                        fontSize: 12, fontWeight: 700,
                      }}>{i + 1}</div>
                      <span style={{ fontSize: 13, fontWeight: 600, color: i === 0 ? C.text : C.muted }}>{step}</span>
                    </div>
                    {i < 1 && <div style={{ width: 48, height: 1, background: C.border, margin: "0 10px" }} />}
                  </div>
                ))}
              </div>

              <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 6px" }}>Create a new TMP</h1>
              <p style={{ color: C.muted, margin: "0 0 20px", fontSize: 14 }}>
                Search an address or click on the map to drop a pin, then confirm the location to open the editor.
              </p>

              {/* AI banner */}
              <div style={{
                display: "flex", alignItems: "center", gap: 14,
                background: "linear-gradient(90deg,#7c3aed11 0%,#6d28d911 100%)",
                border: "1px solid #7c3aed44", borderRadius: 10,
                padding: "14px 18px", marginBottom: 20,
              }}>
                <span style={{ fontSize: 22 }}>✨</span>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "#7c3aed" }}>Try AI-Assisted TMP</div>
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>Let AI place signs automatically based on your work zone details.</div>
                </div>
                <Btn variant="outline" onClick={() => { setActive("ai"); setAiStep(1); }} style={{ borderColor: "#7c3aed", color: "#7c3aed", fontSize: 13 }}>
                  <Sparkles size={14} /> Create with AI
                </Btn>
              </div>

              <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
                <GoogleMapPicker
                  onConfirm={(location) => {
                    localStorage.setItem("tmp_new_location", JSON.stringify(location));
                    nav("/editor");
                  }}
                />
              </div>
            </div>
          )}

          {/* ══ AI TMP WIZARD ══ */}
          {active === "ai" && (() => {
            const steps = ["Work Area", "Command", "Generating"];

            /* Step progress bar */
            function StepBar() {
              return (
                <div style={{ display: "flex", alignItems: "center", gap: 0, marginBottom: 32 }}>
                  {steps.map((label, i) => {
                    const idx = i + 1;
                    const done = aiStep > idx;
                    const cur  = aiStep === idx;
                    return (
                      <div key={i} style={{ display: "flex", alignItems: "center" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                          <div style={{
                            width: 28, height: 28, borderRadius: "50%", fontSize: 13, fontWeight: 700,
                            display: "flex", alignItems: "center", justifyContent: "center",
                            background: done ? "#7c3aed" : cur ? "#7c3aed" : C.border,
                            color: done || cur ? "#fff" : C.muted,
                          }}>{done ? "✓" : idx}</div>
                          <span style={{ fontSize: 13, fontWeight: cur ? 700 : 500, color: cur ? "#7c3aed" : done ? C.text : C.muted }}>{label}</span>
                        </div>
                        {i < steps.length - 1 && (
                          <div style={{ width: 48, height: 2, background: done ? "#7c3aed" : C.border, margin: "0 12px" }} />
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            }

            /* field style helper */
            const fld = (extra = {}) => ({
              width: "100%", boxSizing: "border-box", border: `1px solid ${C.border}`,
              borderRadius: 8, padding: "10px 14px", fontSize: 14, fontFamily: "inherit",
              color: C.text, outline: "none", background: C.white, ...extra,
            });
            const lbl = { fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 6, display: "block" };
            const row = { marginBottom: 20 };

            /* Nav buttons */
            function WizardNav({ onBack, onNext, nextLabel = "Next", nextDisabled = false, nextColor = "#7c3aed" }) {
              return (
                <div style={{ display: "flex", justifyContent: "space-between", marginTop: 32 }}>
                  {onBack ? (
                    <button onClick={onBack} style={{
                      display: "flex", alignItems: "center", gap: 6, border: `1px solid ${C.border}`,
                      background: C.white, borderRadius: 8, padding: "10px 20px", fontSize: 14,
                      fontWeight: 600, cursor: "pointer", fontFamily: "inherit", color: C.text,
                    }}>
                      <ChevronLeft size={16} /> Back
                    </button>
                  ) : <div />}
                  <button onClick={onNext} disabled={nextDisabled} style={{
                    display: "flex", alignItems: "center", gap: 6,
                    background: nextDisabled ? C.border : nextColor, color: "#fff",
                    border: "none", borderRadius: 8, padding: "10px 24px", fontSize: 14,
                    fontWeight: 700, cursor: nextDisabled ? "default" : "pointer", fontFamily: "inherit",
                  }}>
                    {nextLabel} <ChevronRight size={16} />
                  </button>
                </div>
              );
            }

            /* ── STEP 1: Work Area ── */
            if (aiStep === 1) return (
              <div>
                <StepBar />

                {/* Work-in-progress notice */}
                <div style={{
                  display: "flex", alignItems: "flex-start", gap: 10,
                  background: "#fffbeb", border: "1px solid #fcd34d",
                  borderRadius: 10, padding: "12px 16px", marginBottom: 20,
                }}>
                  <span style={{ fontSize: 18, flexShrink: 0, marginTop: 1 }}>🚧</span>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 700, color: "#92400e", marginBottom: 2 }}>
                      AI TMP Tool — Work in Progress
                    </div>
                    <div style={{ fontSize: 12, color: "#b45309", lineHeight: 1.5 }}>
                      We are actively improving this tool. Sign placements, spacing, and layout accuracy are still being refined. Please review all generated signs before submitting your TMP.
                    </div>
                  </div>
                </div>

                <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 6px" }}>
                  <Sparkles size={20} style={{ verticalAlign: "middle", color: "#7c3aed", marginRight: 8 }} />
                  Draw Your Work Area
                </h1>
                <p style={{ color: C.muted, margin: "0 0 24px", fontSize: 14 }}>
                  Search for the address, then draw the boundary of your work area on the map. The AI will read the road speed, type, and lane count automatically.
                </p>
                <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden", padding: 12 }}>
                  <GoogleMapPicker key="draw" autoDrawMode={true}
                    onConfirm={async (location) => {
                      setAiWorkArea(location);
                      setAiRoadInfo(null);
                      setAiSpeedKmh(""); setAiLaneCount("2"); setAiIsOneWay(false);
                      setAiRoadLoading(true);
                      setAiStep(2);
                      // Auto-detect road info from Overpass API
                      try {
                        const token = localStorage.getItem("sessionToken") || "";
                        const r = await fetch("/api/ai-assistant", {
                          method: "POST",
                          headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
                          body: JSON.stringify({
                            action: "detect-road",
                            lat: location.lat,
                            lng: location.lng,
                            radiusM: Math.max((location.lengthM || 50) + 150, 250),
                          }),
                        });
                        if (r.ok) {
                          const result = await r.json();
                          if (result.status !== "unresolved") {
                            setAiRoadInfo(result);
                            setAiSpeedKmh(String(result.speedKmh || ""));
                            setAiLaneCount(String(result.laneCount || "2"));
                            setAiIsOneWay(result.isOneWay || false);
                          }
                        }
                      } catch (_) { /* silently ignore — user fills in Step 2 */ }
                      finally { setAiRoadLoading(false); }
                    }}
                    confirmLabel="Confirm Work Area →"
                    confirmColor="#7c3aed"
                  />
                </div>
              </div>
            );

            /* ── STEP 2: Natural Language Command ── */
            if (aiStep === 2) {
              // Safety: if no work area set (shouldn't happen in normal flow), send back
              if (!aiWorkArea?.lat || !aiWorkArea?.lng) {
                setAiStep(1);
                return null;
              }
              const speedNum = parseInt(aiSpeedKmh);
              const canGenerate = aiCommand.trim().length >= 10 && speedNum >= 20 && speedNum <= 130 && !aiRoadLoading;

              async function handleGenerate() {
                if (!canGenerate) return;
                if (!aiWorkArea?.lat || !aiWorkArea?.lng) {
                  setAiError("No work area selected. Please go back to Step 1 and drop a pin on the map.");
                  return;
                }
                setAiError("");
                setAiStep(3);
                setAiPipelineStage(0);
                setAiGenerating(true);

                // Animate pipeline stages while API runs
                const STAGE_MS = [600, 700, 800, 700, 600, 500]; // ms per stage
                let stageIdx = 0;
                const advanceStage = () => {
                  stageIdx++;
                  setAiPipelineStage(stageIdx);
                };
                const timers = [];
                let cumulativeMs = 0;
                STAGE_MS.forEach((ms) => {
                  cumulativeMs += ms;
                  timers.push(setTimeout(advanceStage, cumulativeMs));
                });

                try {
                  const token = localStorage.getItem("sessionToken") || "";
                  const res = await fetch("/api/ai-assistant", {
                    method: "POST",
                    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${token}` },
                    body: JSON.stringify({
                      action: "generate-tmp",
                      workArea: aiWorkArea,
                      command: aiCommand,
                      planInfo: { companyName: aiCompany },
                      roadInfo: {
                        ...(aiRoadInfo || {}),
                        speedKmh: parseInt(aiSpeedKmh) || aiRoadInfo?.speedKmh || 50,
                        laneCount: parseInt(aiLaneCount) || aiRoadInfo?.laneCount || 2,
                        isOneWay: aiIsOneWay,
                      },
                    }),
                  });
                  const layout = await res.json();
                  if (!res.ok) throw new Error(layout.error || "Generation failed");

                  // Complete remaining pipeline stages instantly
                  timers.forEach(t => clearTimeout(t));
                  setAiPipelineStage(7);

                  // Save layout for editor
                  localStorage.setItem("tmp_new_location", JSON.stringify(aiWorkArea));
                  localStorage.setItem("tmp_ai_layout", JSON.stringify({ layout, timestamp: Date.now() }));

                  // Navigate after a brief pause to show completion
                  setTimeout(() => {
                    setAiStep(1);
                    setAiWorkArea(null);
                    setAiCommand("");
                    setAiGenerating(false);
                    nav("/editor?ai=1");
                  }, 900);

                } catch (err) {
                  timers.forEach(t => clearTimeout(t));
                  setAiGenerating(false);
                  setAiStep(2);
                  setAiError(err.message || "Something went wrong. Please try again.");
                }
              }

              return (
                <div>
                  <StepBar />
                  <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 6px" }}>
                    <Sparkles size={20} style={{ verticalAlign: "middle", color: "#7c3aed", marginRight: 8 }} />
                    Describe Your Work
                  </h1>
                  <p style={{ color: C.muted, margin: "0 0 24px", fontSize: 14 }}>
                    Tell us about your project in plain English. AI will read the TMM 2020 rules, calculate sign spacing, and place everything on the map.
                  </p>

                  {/* Location chip */}
                  {aiWorkArea && (
                    <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 20,
                      background: "#f3f0ff", border: "1px solid #c4b5fd", borderRadius: 20,
                      padding: "6px 14px", fontSize: 13, color: "#5b21b6", fontWeight: 500, width: "fit-content",
                    }}>
                      <MapPin size={13} /> {aiWorkArea.label || "Work area selected"}
                      {aiWorkArea.lengthM ? ` · ~${aiWorkArea.lengthM} m` : ""}
                    </div>
                  )}

                  {/* Road details — auto-detected, user-editable */}
                  <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 12, padding: "20px 24px", marginBottom: 20 }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 16 }}>
                      <label style={{ ...lbl, fontSize: 14, margin: 0 }}>Road Details</label>
                      {aiRoadLoading && <span style={{ fontSize: 13, color: C.muted }}>⟳ Detecting road…</span>}
                      {!aiRoadLoading && aiRoadInfo && (
                        <span style={{ fontSize: 13, color: "#16a34a" }}>
                          ✓ auto-detected{aiRoadInfo.roadName ? ` · ${aiRoadInfo.roadName}` : ""}
                          {aiRoadInfo.sideStreets?.length > 0 ? ` · ${aiRoadInfo.sideStreets.length} intersection${aiRoadInfo.sideStreets.length > 1 ? "s" : ""}` : ""}
                        </span>
                      )}
                      {!aiRoadLoading && !aiRoadInfo && (
                        <span style={{ fontSize: 13, color: "#b45309" }}>⚠ not detected — please fill in below</span>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: 24, flexWrap: "wrap" }}>
                      {/* Speed */}
                      <div>
                        <label style={{ ...lbl, fontSize: 13, marginBottom: 6 }}>Posted Speed (km/h)</label>
                        <input
                          type="number" min="20" max="120" step="10"
                          value={aiSpeedKmh}
                          onChange={e => setAiSpeedKmh(e.target.value)}
                          placeholder="e.g. 50"
                          style={{ ...fld(), width: 110 }}
                        />
                      </div>
                      {/* Lane count */}
                      <div>
                        <label style={{ ...lbl, fontSize: 13, marginBottom: 6 }}>Lanes on road</label>
                        <div style={{ display: "flex", gap: 6 }}>
                          {["1", "2", "3+"].map(n => {
                            const val = n === "3+" ? "3" : n;
                            const active = n === "3+" ? parseInt(aiLaneCount) >= 3 : aiLaneCount === n;
                            return (
                              <button key={n} type="button"
                                onClick={() => setAiLaneCount(val)}
                                style={{
                                  padding: "7px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600,
                                  border: `2px solid ${active ? "#7c3aed" : "#e2e8f0"}`,
                                  background: active ? "#f3f0ff" : "#f8fafc",
                                  color: active ? "#7c3aed" : "#64748b",
                                  cursor: "pointer", fontFamily: "inherit",
                                }}
                              >{n}</button>
                            );
                          })}
                        </div>
                      </div>
                      {/* One-way */}
                      <div>
                        <label style={{ ...lbl, fontSize: 13, marginBottom: 6 }}>Traffic direction</label>
                        <div style={{ display: "flex", gap: 6 }}>
                          {[{ v: false, l: "Two-way" }, { v: true, l: "One-way" }].map(({ v, l }) => (
                            <button key={l} type="button"
                              onClick={() => setAiIsOneWay(v)}
                              style={{
                                padding: "7px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600,
                                border: `2px solid ${aiIsOneWay === v ? "#7c3aed" : "#e2e8f0"}`,
                                background: aiIsOneWay === v ? "#f3f0ff" : "#f8fafc",
                                color: aiIsOneWay === v ? "#7c3aed" : "#64748b",
                                cursor: "pointer", fontFamily: "inherit",
                              }}
                            >{l}</button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Command textarea */}
                  <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 12, padding: "20px 24px", marginBottom: 20 }}>
                    <label style={{ ...lbl, fontSize: 14, marginBottom: 10 }}>Your instruction</label>
                    <textarea
                      rows={4}
                      placeholder={'e.g. "Close the right lane for water main repair. Work duration 2 days, flaggers required. Traffic flows eastbound."'}
                      value={aiCommand}
                      onChange={e => setAiCommand(e.target.value)}
                      style={{ ...fld(), resize: "vertical", lineHeight: 1.7, fontSize: 15, padding: "14px 16px" }}
                      autoFocus
                    />
                    <div style={{ marginTop: 6, fontSize: 12, color: C.muted }}>
                      Include: lane affected (left/right), work type, duration, flaggers needed. Speed and lane count are set above.
                    </div>
                  </div>

                  {/* Company name */}
                  <div style={{ marginBottom: 20 }}>
                    <label style={{ ...lbl, marginBottom: 6 }}>Company Name <span style={{ color: C.muted, fontWeight: 400 }}>(for title block)</span></label>
                    <input
                      placeholder="Your company name"
                      value={aiCompany}
                      onChange={e => setAiCompany(e.target.value)}
                      style={{ ...fld(), maxWidth: 360 }}
                    />
                  </div>

                  {!canGenerate && !aiRoadLoading && parseInt(aiSpeedKmh) < 20 && (
                    <div style={{ background: "#fffbeb", border: "1px solid #fcd34d", borderRadius: 8, padding: "10px 14px", marginBottom: 12, fontSize: 13, color: "#92400e" }}>
                      ⚠ Enter the posted speed limit above to enable generation.
                    </div>
                  )}

                  {aiError && (
                    <div style={{ background: "#fef2f2", border: "1px solid #fca5a5", borderRadius: 8, padding: "12px 16px", marginBottom: 16, fontSize: 13, color: "#b91c1c" }}>
                      {aiError}
                    </div>
                  )}

                  <WizardNav
                    onBack={() => setAiStep(1)}
                    onNext={handleGenerate}
                    nextLabel="Generate TMP"
                    nextDisabled={!canGenerate}
                    nextColor="#7c3aed"
                  />
                </div>
              );
            }

            /* ── STEP 3: Pipeline animation ── */
            if (aiStep === 3) {
              const STAGES = [
                { icon: "💬", label: "Reading your command",         sub: "Parsing natural language instruction" },
                { icon: "🧠", label: "Interpreting requirements",    sub: "Extracting speed, lanes, work type, duration" },
                { icon: "📋", label: "TMM 2020 rules engine",        sub: "Verifying requirements · selecting reference layout" },
                { icon: "📐", label: "Engineering calculations",     sub: "Measuring taper, buffer, sign spacing distances" },
                { icon: "📍", label: "Geographical positioning",     sub: "GPS alignment · road bearing · side offset" },
                { icon: "🏗️", label: "Building TMP layout",         sub: "Placing signs on the map" },
                { icon: "✅", label: "Ready for professional review", sub: "Opening editor…" },
              ];

              return (
                <div style={{ maxWidth: 560 }}>
                  <div style={{ textAlign: "center", marginBottom: 36 }}>
                    <div style={{ fontSize: 36, marginBottom: 12 }}>✨</div>
                    <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 8px" }}>Generating Your TMP</h1>
                    <p style={{ color: C.muted, margin: 0, fontSize: 14 }}>
                      AI is analyzing your site and applying MOTI 2020 standards…
                    </p>
                  </div>

                  <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
                    {STAGES.map((stage, i) => {
                      const done    = aiPipelineStage > i;
                      const active  = aiPipelineStage === i;
                      const pending = aiPipelineStage < i;
                      return (
                        <div key={i} style={{ display: "flex", alignItems: "flex-start", gap: 16, padding: "14px 0", borderBottom: i < STAGES.length - 1 ? `1px solid ${C.border}` : "none" }}>
                          {/* Status dot */}
                          <div style={{
                            width: 36, height: 36, borderRadius: "50%", flexShrink: 0, marginTop: 2,
                            display: "flex", alignItems: "center", justifyContent: "center",
                            background: done ? "#dcfce7" : active ? "#f3f0ff" : "#f8fafc",
                            border: `2px solid ${done ? "#16a34a" : active ? "#7c3aed" : C.border}`,
                            fontSize: 16,
                            transition: "all 0.3s",
                          }}>
                            {done ? "✓" : stage.icon}
                          </div>
                          {/* Text */}
                          <div style={{ flex: 1, paddingTop: 2 }}>
                            <div style={{
                              fontSize: 14, fontWeight: 700,
                              color: done ? "#15803d" : active ? "#7c3aed" : C.muted,
                              transition: "color 0.3s",
                            }}>
                              {stage.label}
                            </div>
                            <div style={{ fontSize: 12, color: C.muted, marginTop: 2 }}>{stage.sub}</div>
                          </div>
                          {/* Loading indicator */}
                          {active && (
                            <div style={{ display: "flex", gap: 3, alignItems: "center", paddingTop: 10 }}>
                              {[0,1,2].map(d => (
                                <div key={d} style={{
                                  width: 5, height: 5, borderRadius: "50%", background: "#7c3aed",
                                  animation: `pulse 1s ease-in-out ${d * 0.2}s infinite`,
                                }} />
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  <style>{`@keyframes pulse { 0%,100%{opacity:.3;transform:scale(.8)} 50%{opacity:1;transform:scale(1)} }`}</style>
                </div>
              );
            }

            return null;
          })()}

          {/* ══ MY PLANS ══ */}
          {active === "open" && (
            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 24 }}>
                <div>
                  <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 4px" }}>My Plans</h1>
                  <p style={{ color: C.muted, margin: 0, fontSize: 14 }}>
                    Find and manage your saved traffic management plans.
                  </p>
                </div>
                <Btn variant="primary" onClick={() => setActive("new")}>
                  <FilePlus2 size={15} /> + New TMP
                </Btn>
              </div>

              {/* search + sort */}
              <div style={{
                background: C.white, border: `1px solid ${C.border}`, borderRadius: 8,
                padding: "10px 14px", marginBottom: 16,
                display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
              }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flex: 1 }}>
                  <Search size={15} color={C.muted} />
                  <input
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Search your plans..."
                    style={{
                      border: "none", outline: "none", fontSize: 14, background: "transparent",
                      color: C.text, width: "100%", fontFamily: "inherit",
                    }}
                  />
                </div>
                <button
                  onClick={() => setSortBy(s => s === "date" ? "name" : "date")}
                  style={{
                    display: "flex", alignItems: "center", gap: 6,
                    border: "none", background: "transparent", cursor: "pointer",
                    color: C.muted, fontSize: 13, fontWeight: 600, fontFamily: "inherit", flexShrink: 0,
                  }}
                >
                  <ArrowUpDown size={14} />
                  Sort: {sortBy === "date" ? "Last modified" : "Name"}
                </button>
              </div>

              {/* rename inline modal */}
              {renameId && (
                <div style={{
                  position: "fixed", inset: 0, background: "rgba(0,0,0,.35)",
                  display: "flex", alignItems: "center", justifyContent: "center", zIndex: 300,
                }}>
                  <div style={{
                    background: C.white, borderRadius: 10, padding: 28, width: 420,
                    boxShadow: "0 8px 40px rgba(0,0,0,.12)",
                  }}>
                    <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 16 }}>Rename plan</div>
                    <input
                      autoFocus
                      value={renameDraft}
                      onChange={e => setRenameDraft(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") commitRename(); if (e.key === "Escape") setRenameId(null); }}
                      style={{
                        width: "100%", padding: "10px 12px", fontSize: 14, borderRadius: 6,
                        border: `1px solid ${C.border}`, outline: "none", fontFamily: "inherit",
                        boxSizing: "border-box", marginBottom: 20,
                      }}
                    />
                    <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
                      <Btn variant="outline" onClick={() => setRenameId(null)}>Cancel</Btn>
                      <Btn variant="primary" onClick={commitRename}>Save</Btn>
                    </div>
                  </div>
                </div>
              )}

              <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, overflow: "hidden" }}>
                <PlansTable
                  plans={filteredProjects}
                  loading={projectsLoading}
                  onOpen={openProject}
                  onRename={renameProject}
                  onDuplicate={duplicateProject}
                  onDelete={deleteProject}
                />
              </div>
            </div>
          )}

          {/* ══ SETTINGS ══ */}
          {active === "settings" && (
            <div style={{ maxWidth: 740 }}>
              <h1 style={{ fontSize: 22, fontWeight: 700, margin: "0 0 4px" }}>Settings</h1>
              <p style={{ color: C.muted, margin: "0 0 28px", fontSize: 14 }}>
                Manage your company profile and account.
              </p>

              {/* tabs */}
              <div style={{ display: "flex", borderBottom: `1px solid ${C.border}`, marginBottom: 28, gap: 0 }}>
                {[
                  { key: "company", label: "Company Profile" },
                  { key: "account", label: "Account" },
                ].map(tab => (
                  <button key={tab.key} onClick={() => setSettingsTab(tab.key)} style={{
                    border: "none", background: "transparent", cursor: "pointer",
                    padding: "10px 20px", fontSize: 14, fontWeight: 600,
                    color: settingsTab === tab.key ? C.primary : C.muted,
                    borderBottom: settingsTab === tab.key ? `2px solid ${C.primary}` : "2px solid transparent",
                    marginBottom: -1, fontFamily: "inherit",
                  }}>
                    {tab.label}
                  </button>
                ))}
              </div>

              {settingsTab === "company" && (
                <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, padding: 28 }}>
                  <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>Company profile</div>
                  <div style={{ color: C.muted, fontSize: 13, marginBottom: 24 }}>Your business information.</div>

                  {[
                    { label: "Company name", value: user?.companyName || "—", icon: <Building2 size={15} color={C.muted} /> },
                    { label: "Email",        value: user?.email       || "—", icon: <Mail size={15} color={C.muted} /> },
                    { label: "Phone",        value: user?.phone       || "Not provided", icon: <Phone size={15} color={C.muted} /> },
                  ].map(field => (
                    <div key={field.label} style={{ marginBottom: 20 }}>
                      <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 6 }}>
                        {field.label}
                      </label>
                      <div style={{
                        display: "flex", alignItems: "center", gap: 10,
                        border: `1px solid ${C.border}`, borderRadius: 6, padding: "9px 12px",
                        background: C.bg, fontSize: 14, color: C.muted,
                      }}>
                        {field.icon} {field.value}
                      </div>
                    </div>
                  ))}
                  <div style={{ fontSize: 12, color: C.muted, marginTop: 4 }}>
                    Retain existing account actions and permissions.
                  </div>
                </div>
              )}

              {settingsTab === "account" && (
                <div style={{ background: C.white, border: `1px solid ${C.border}`, borderRadius: 10, padding: 28 }}>
                  <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 4 }}>Account</div>
                  <div style={{ color: C.muted, fontSize: 13, marginBottom: 24 }}>Your login and subscription details.</div>

                  {[
                    { label: "Full name", value: user?.fullName || "—", icon: <User size={15} color={C.muted} /> },
                    { label: "Email",     value: user?.email    || "—", icon: <Mail size={15} color={C.muted} /> },
                    { label: "Plan",      value: user?.plan     || "—", icon: <CreditCard size={15} color={C.muted} /> },
                  ].map(field => (
                    <div key={field.label} style={{ marginBottom: 20 }}>
                      <label style={{ display: "block", fontSize: 13, fontWeight: 600, color: C.text, marginBottom: 6 }}>
                        {field.label}
                      </label>
                      <div style={{
                        display: "flex", alignItems: "center", gap: 10,
                        border: `1px solid ${C.border}`, borderRadius: 6, padding: "9px 12px",
                        background: C.bg, fontSize: 14, color: C.muted,
                      }}>
                        {field.icon} {field.value}
                      </div>
                    </div>
                  ))}

                  <div style={{ display: "flex", gap: 10, marginTop: 8 }}>
                    <Btn variant="primary" onClick={manageSubscription} disabled={portalLoading}>
                      <CreditCard size={15} />
                      {portalLoading ? "Opening…" : "Manage Subscription"}
                    </Btn>
                    <Btn variant="outline" onClick={logout}>
                      <LogOut size={15} /> Logout
                    </Btn>
                  </div>
                  {portalError && (
                    <p style={{ color: C.danger, marginTop: 12, fontSize: 13 }}>{portalError}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
