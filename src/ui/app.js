/* piagentic dashboard. Vanilla JS, no dependencies. API: GET /runs, /runs/:id, /runs/:id/events, /runs/:id/diff, POST /runs, /runs/:id/retry, DELETE /runs/:id. */
const $ = (s) => document.querySelector(s);
const esc = (s) => String(typeof s === "object" && s !== null ? JSON.stringify(s).slice(0, 500) : s ?? "").replace(/[&<>"]/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"}[c]));
const KINDS = ["run_started", "run_finished", "step", "step_started", "step_skipped", "step_finished", "step_failed", "agent_event", "coder_changed", "submitted", "phase", "tool_repeat", "classified", "risk_assessed", "memory_recalled", "budget_warning", "tool_call", "tool_result", "progress", "approval_requested", "approval_granted", "approval_rejected", "approval_auto", "queue_paused", "queue_resumed", "retry", "done", "failed", "cancelled", "interrupted", "result"];
// Optional API token (password-protected LAN deploys): ?token=... on first
// load is stored once; APIs send it as a header, EventSource as a query.
const swarmToken = (() => {
  const q = new URLSearchParams(location.search).get("token");
  if (q) localStorage.setItem("piagentic-token", q);
  return localStorage.getItem("piagentic-token") || localStorage.getItem("swarm-token") || "";
})();
const withToken = (u) => swarmToken ? u + (u.includes("?") ? "&" : "?") + "token=" + encodeURIComponent(swarmToken) : u;

const state = {
  runId: null, tab: "overview", q: "", status: "ALL",
  events: {}, diffs: {}, source: null, poller: null, timeTimer: null,
  autoscroll: true, kindFilter: "ALL", theme: (localStorage.getItem("piagentic-theme") || localStorage.getItem("swarm-theme")) || "",
  submitProject: null, project: null,
};

const runStatus = (r) => (r.status === "running" ? "RUNNING" : r.status === "queued" ? "QUEUED" : r.outcome);

/* ---------- helpers ---------- */
function toast(msg, bad) {
  const t = document.createElement("div");
  t.className = "toast" + (bad ? " bad" : "");
  t.textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => t.remove(), 4500);
}

async function api(path, opts) {
  let res;
  try {
    const o = { ...(opts || {}) };
    if (swarmToken) o.headers = { ...(o.headers || {}), "X-Piagentic-Token": swarmToken };
    res = await fetch(path, o);
  } catch (e) {
    setConn(false);
    throw new Error("cannot reach server");
  }
  setConn(true);
  if (!res.ok) throw new Error((await res.text()).slice(0, 300) || `HTTP ${res.status}`);
  const ct = res.headers.get("content-type") || "";
  return ct.includes("json") ? res.json() : res.text();
}

function setConn(live) {
  const el = $("#conn");
  el.classList.toggle("live", !!live);
  el.classList.toggle("dead", live === false);
  $("#connText").textContent = live ? "live" : live === false ? "down" : "…";
}

function timeago(iso) {
  if (!iso) return "—";
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function fmtMs(ms) {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), sec = s % 60;
  if (m < 60) return `${m}m ${sec}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m ${sec}s`;
}
function duration(a, b) {
  if (!a) return "—";
  const ms = Math.max(0, (b ? new Date(b) : new Date()) - new Date(a));
  return fmtMs(ms);
}

function fmtTok(n) {
  n = Number(n) || 0;
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, "") + "k";
  return String(n);
}

/** Unwrap an event's payload: stored events nest fields under .data. */
function evData(e) {
  const p = e.data && typeof e.data === "object" ? e.data : {};
  const d = p.data && typeof p.data === "object" ? p.data : p;
  return { ...p, ...d, step: d.step ?? p.step ?? e.step ?? "" };
}

function copyText(text, btn) {
  const done = () => { if (btn) { const o = btn.textContent; btn.textContent = "copied"; setTimeout(() => (btn.textContent = o), 1200); } };
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => toast("copy failed", true));
  else { const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta); ta.select(); try { document.execCommand("copy"); done(); } catch { toast("copy failed", true); } ta.remove(); }
}

/* ---------- theme ---------- */
function applyTheme() {
  let t = state.theme;
  if (!t) t = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  document.documentElement.dataset.theme = t;
}
$("#themeBtn").onclick = () => {
  state.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  localStorage.setItem("piagentic-theme", state.theme);
  applyTheme();
};
applyTheme();

/* ---------- routing ---------- */
function route() {
  const pm = location.hash.match(/^#\/projects\/([\w-]+)/);
  const isProjects = location.hash.replace(/^#\/?$/, "#/") === "#/projects" || location.hash.startsWith("#/projects");
  const m = location.hash.match(/^#\/runs\/([\w-]+)/);
  const navP = $("#navProjects"), navR = $("#navRuns");
  if (navP) navP.classList.toggle("on", !!isProjects);
  if (navR) navR.classList.toggle("on", !isProjects);
  stopFollow();
  stopRunsFeed();
  state.project = null;
  if (pm) showProject(pm[1]);
  else if (isProjects) showProjects();
  else if (m) showRun(m[1], true);
  else showRuns();
}
addEventListener("hashchange", route);

/* ---------- runs view ---------- */
async function showRuns() {
  state.runId = null;
  const view = $("#view");
  view.innerHTML = `    <div class="card" id="queueCard" hidden><h2>Queue <button id="resumeQueueBtn" class="ghost">Resume</button></h2><div id="queueBody"></div></div>
    <div class="toolbar">
      <input id="q" type="search" placeholder="Search task or id…" value="${esc(state.q)}">
      ${["ALL", "RUNNING", "QUEUED", "SUSPENDED", "DONE", "FAILED", "CANCELLED", "INTERRUPTED"].map((s) => `<button class="chip${state.status === s ? " on" : ""}" data-st="${s}">${s}</button>`).join("")}
    </div><div id="statsStrip" class="stats-strip muted"></div><div id="runsBody"><p class="muted">Loading…</p></div>`;
  $("#q").oninput = (e) => { state.q = e.target.value; paintRuns(); };
  view.querySelectorAll(".chip").forEach((c) => (c.onclick = () => { state.status = c.dataset.st; showRuns(); }));
  stopFollow();
  await renderRuns();   // fast first paint
  startRunsFeed();      // then one quiet stream instead of polling
}

let runsCache = [], runsVersion = -1, runsES = null, listFallback = null;
function stopRunsFeed() {
  if (runsES) { runsES.close(); runsES = null; }
  if (listFallback) { clearInterval(listFallback); listFallback = null; }
}
function startRunsFeed(workspacePath) {
  stopRunsFeed();
  const feedUrl = withToken(workspacePath ? `/runs/events?workspace=${encodeURIComponent(workspacePath)}` : "/runs/events");
  const fallback = () => { stopRunsFeed(); listFallback = setInterval(() => { if (!document.hidden) renderRuns(workspacePath); }, 5000); };
  try {
    runsES = new EventSource(feedUrl);
    runsES.onmessage = (e) => {
      try {
        const m = JSON.parse(e.data);
        if (m.version !== runsVersion) { runsVersion = m.version; runsCache = m.runs; paintRuns(); }
        setConn(true);
      } catch { /* keep waiting */ }
    };
    runsES.onerror = () => { if (runsES && runsES.readyState === 2) fallback(); };
  } catch { fallback(); }
}

let queueBusy = false;
async function refreshQueue() {
  if (queueBusy) return;
  queueBusy = true;
  try {
    const data = await api("/queue");
    const card = $("#queueCard"), body = $("#queueBody");
    if (!card || !body) return;
    const entries = (data.queue || []).filter((e) => !state.project || e.workspace === state.project.path);
    card.hidden = !entries.length;
    body.innerHTML = entries.map((e) => `<div class="row"><span class="mono">#${e.position_in_workspace}</span> <span class="mono">${esc(e.run_id)}</span> <span class="task-cell" title="${esc(e.task || "")}">${esc(e.task || "")}</span> <span class="muted">${esc((e.workspace || "").split("/").pop())} · ${timeago(e.enqueued_at)}</span>${e.paused ? ' <span class="pill warn">paused</span>' : ""} <button data-qpromote="${e.run_id}">Promote</button> <button data-qedit="${e.run_id}">Edit</button> <button class="danger" data-qcancel="${e.run_id}">Cancel</button></div>`).join("");
    body.querySelectorAll("[data-qcancel]").forEach((b) => (b.onclick = async () => {
      try { await api(`/runs/${b.dataset.qcancel}`, { method: "DELETE" }); toast("cancelled queued run"); refreshQueue(); }
      catch (ex) { toast(ex.message, true); }
    }));
    body.querySelectorAll("[data-qpromote]").forEach((b) => (b.onclick = async () => {
      try { await api(`/runs/${b.dataset.qpromote}/promote`, { method: "POST" }); toast("promoted"); refreshQueue(); }
      catch (ex) { toast(ex.message, true); }
    }));
    body.querySelectorAll("[data-qedit]").forEach((b) => (b.onclick = () => editQueued(b.dataset.qedit)));
    const resumeBtn = $("#resumeQueueBtn");
    if (resumeBtn) resumeBtn.onclick = async () => {
      try {
        const r = await api("/queue/resume", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
        toast(`resumed ${r.resumed} queued run(s)`); refreshQueue();
      } catch (ex) { toast(ex.message, true); }
    };
  } catch { /* queue panel is best-effort */ }
  finally { queueBusy = false; }
}
async function editQueued(runId) {
  try {
    const rec = await api(`/runs/${runId}`);
    let proj = null;
    try { const ps = await fetchProjects(true); proj = ps.find((p) => p.path === rec.workspace_dir) || null; } catch { }
    openSubmit(proj, rec);
  } catch (e) { toast(e.message, true); }
}

async function renderRuns(workspacePath) {
  try {
    runsCache = await api(workspacePath ? `/runs?workspace=${encodeURIComponent(workspacePath)}` : "/runs");
  } catch (e) { /* conn dot already red */ }
  paintRuns();
}
function paintRuns() {
  const q = state.q.toLowerCase();
  const rows = runsCache
    .filter((r) => (state.status === "ALL" || r.outcome === state.status))
    .filter((r) => !q || r.task.toLowerCase().includes(q) || r.run_id.includes(q))
    .sort((a, b) => {
      const aq = runStatus(a) === "QUEUED", bq = runStatus(b) === "QUEUED";
      if (aq !== bq) return aq ? -1 : 1;
      if (aq) {
        const ap = a.queue_position ?? Number.MAX_SAFE_INTEGER, bp = b.queue_position ?? Number.MAX_SAFE_INTEGER;
        if (ap !== bp) return ap - bp;
        return String(a.created_at || "").localeCompare(String(b.created_at || ""));
      }
      return String(b.started_at || b.created_at || "").localeCompare(String(a.started_at || a.created_at || ""));
    });
  const body = $("#runsBody");
  if (!body) return;
  const strip = $("#statsStrip");
  if (strip) {
    const all = runsCache;
    const doneN = all.filter((r) => r.outcome === "DONE").length;
    const suspN = all.filter((r) => r.outcome === "SUSPENDED" || r.status === "AWAITING_HUMAN").length;
    const runN = all.filter((r) => r.status === "running" || r.outcome === "RUNNING").length;
    const tokN = all.reduce((a, r) => a + (Number(r.tokens_used) || 0), 0);
    strip.textContent = all.length
      ? `${all.length} run(s) · ${doneN} done (${Math.round(100 * doneN / all.length)}%) · ${runN} running · ${suspN} suspended · ${fmtTok(tokN)} tokens`
      : "";
  }
  refreshQueue();
  if (!rows.length) { body.innerHTML = state.project ? `<div class="empty">No runs in this project yet — hit <b>New task</b> to start one.</div>` : `<div class="empty">No runs yet — hit <b>New run</b> to start one.</div>`; return; }
  body.innerHTML = `<table class="runs"><thead><tr><th>run</th><th>task</th><th>outcome</th><th>phase</th><th>iters</th><th>tok</th><th>age</th><th>took</th></tr></thead><tbody>` +
    rows.map((r) => `<tr data-run="${r.run_id}">
      <td class="mono">${r.run_id} <button class="copy" data-copy="${r.run_id}" title="copy run id">⧉</button></td>
      <td><span class="task-cell" title="${esc(r.task)}">${esc(r.task)}</span></td>
      <td><span class="pill ${r.outcome}">${r.outcome}${r.outcome === "QUEUED" && r.queue_position ? " #" + r.queue_position : ""}</span></td>
      <td class="mono" title="${esc(r.phase || "")}">${esc(r.current_step || r.phase)}</td><td>${r.iterations}</td><td class="mono">${fmtTok(r.tokens_used)}</td>
      <td class="muted" title="${esc(r.created_at || "")}">${timeago(r.created_at)}</td>
      <td class="muted">${duration(r.started_at || r.created_at, r.finished_at)}</td></tr>`).join("") + `</tbody></table>`;
  body.querySelectorAll("tr[data-run]").forEach((tr) => (tr.onclick = (e) => {
    if (e.target.closest("button")) return;
    location.hash = `#/runs/${tr.dataset.run}`;
  }));
  body.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); copyText(b.dataset.copy, b); }));
}

/* ---------- projects views ---------- */
let projectsCache = [];
async function fetchProjects(force) {
  if (!force && projectsCache.length) return projectsCache;
  projectsCache = await api("/projects");
  return projectsCache;
}

async function showProjects() {
  state.runId = null;
  const view = $("#view");
  view.innerHTML = `<h2>Projects</h2><div id="projectsBody"><p class="muted">Loading…</p></div>`;
  let projects = [];
  try { projects = await fetchProjects(true); }
  catch (e) { $("#projectsBody").innerHTML = `<p class="error">${esc(e.message)}</p>`; return; }
  const body = $("#projectsBody");
  if (!projects.length) {
    body.innerHTML = `<div class="empty">No projects yet.<br>Start the service with <span class="mono">--allowed-root /path/to/repos</span> or submit a first run.</div>`;
    return;
  }
  body.innerHTML = projects.map((p) => `
    <div class="card proj" data-pid="${p.id}" role="link" tabindex="0">
      <h2>${esc(p.name)} ${p.active ? `<span class="pill RUNNING">RUNNING</span>` : p.last_outcome ? `<span class="pill ${p.last_outcome}">${p.last_outcome}</span>` : `<span class="pill warn">no runs</span>`}${p.missing ? ` <span class="pill FAILED">missing</span>` : ""}</h2>
      <dl class="kv">
        <dt>path</dt><dd class="mono">${esc(p.path)} <button class="copy" data-copy="${esc(p.path)}" title="copy path">⧉</button></dd>
        <dt>config</dt><dd>${p.has_config ? `<span class="mono">${esc(p.config_source)}</span>` : `<span class="muted">none — default pipeline</span>`}</dd>
        <dt>runs</dt><dd>${p.runs}${p.last_at ? ` · last ${timeago(p.last_at)}` : ""}${p.tokens ? ` · ${fmtTok(p.tokens)} tok` : ""}</dd>
      </dl>
    </div>`).join("");
  body.querySelectorAll(".proj").forEach((c) => {
    c.onclick = (e) => { if (e.target.closest("button")) return; location.hash = `#/projects/${c.dataset.pid}`; };
  });
  body.querySelectorAll("[data-copy]").forEach((b) => (b.onclick = (e) => { e.stopPropagation(); copyText(b.dataset.copy, b); }));
}


async function loadConfig(projectId, pipelineName = "") {
  const body = $("#configBody");
  if (!body) return;
  try {
    const data = await api(`/projects/${projectId}/config` + (pipelineName ? `?pipeline_name=${encodeURIComponent(pipelineName)}` : ""));
    const cfg = data.config || {};
    const agents = (cfg.agents || []).map((a) => `<div class="row"><span class="mono">${esc(a.name)}</span> (${esc(a.role)}) ${a.model ? `<span class="pill">${esc(a.model)}</span>` : ""} <span class="muted">tools: ${esc((a.tools || []).join(", "))}</span></div>`).join("");
    const steps = (cfg.steps || []).map((s, i) => `<div class="row"><span class="mono">${i + 1}. ${esc(s.name)}</span> → ${esc(s.uses)}${s.argv ? ` <span class="muted">${esc(JSON.stringify(s.argv))}</span>` : ""}${s.gate ? ' <span class="pill warn">gate</span>' : ""}${s.gate_if ? ` <span class="pill warn">gate_if ${esc(s.gate_if)}</span>` : ""}${s.when ? ` <span class="pill warn">when ${esc(s.when)}</span>` : ""}</div>`).join("");
    const files = (data.files || []).map((f) => `<details><summary class="mono">${esc(f.path)}</summary><pre class="log">${esc(f.content)}</pre></details>`).join("");
    body.innerHTML = `<dl class="kv"><dt>source</dt><dd class="mono">${esc(data.source || "")}</dd>
      <dt>done when</dt><dd class="mono">${esc(JSON.stringify(cfg.done_when || {}))}</dd>
      <dt>project</dt><dd class="mono">${esc(JSON.stringify(cfg.project || {}))}</dd></dl>
      <h3>Agents</h3>${agents || '<p class="muted">none (implicit)</p>'}
      <h3>Steps</h3>${steps}
      ${(data.warnings || []).map((w) => `<p class="error">⚠ ${esc(w)}</p>`).join("")}
      <h3>Files</h3>${files || '<p class="muted">none found</p>'}`;
  } catch (e) { body.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

async function loadMemory(projectId) {
  const body = $("#memoryBody");
  if (!body) return;
  try {
    const data = await api(`/projects/${projectId}/memory`);
    const entries = data.entries || [];
    if (!entries.length) { body.innerHTML = `<p class="muted">No memory entries yet — agents record durable facts here with the remember tool.</p>`; return; }
    body.innerHTML = entries.map((e) => `<div class="row"><span class="mono muted">#${e.id}</span> ${esc(e.content)}
      ${(e.tags || []).map((tg) => `<span class="pill">${esc(tg)}</span>`).join(" ")}
      <span class="muted">${timeago(e.created_at)}</span>
      <button class="ghost" data-memdel="${e.id}">Delete</button></div>`).join("");
    body.querySelectorAll("[data-memdel]").forEach((b) => (b.onclick = async () => {
      try { await api(`/projects/${projectId}/memory/${b.dataset.memdel}`, { method: "DELETE" }); loadMemory(projectId); }
      catch (ex) { toast(ex.message, true); }
    }));
  } catch (e) { body.innerHTML = `<p class="error">${esc(e.message)}</p>`; }
}

async function showProject(id) {
  state.runId = null;
  const view = $("#view");
  let projects = [];
  try { projects = await fetchProjects(true); }
  catch (e) { view.innerHTML = `<p><a class="crumb" href="#/projects">← projects</a></p><p class="error">${esc(e.message)}</p>`; return; }
  const proj = projects.find((p) => p.id === id);
  if (!proj) {
    view.innerHTML = `<p><a class="crumb" href="#/projects">← projects</a></p><div class="empty">Project not found (it may have moved, or discovery has not seen it yet).</div>`;
    return;
  }
  state.project = proj;
  view.innerHTML = `
    <p><a class="crumb" href="#/projects">← projects</a></p>
    <div class="card"><h2>${esc(proj.name)}
      ${proj.active ? `<span class="pill RUNNING">RUNNING</span>` : proj.last_outcome ? `<span class="pill ${proj.last_outcome}">${proj.last_outcome}</span>` : ""}
      ${proj.missing ? `<span class="pill FAILED">missing</span>` : ""}</h2>
      <dl class="kv">
        <dt>path</dt><dd class="mono">${esc(proj.path)} <button class="copy" id="copyProjPath" title="copy path">⧉</button></dd>
        <dt>config</dt><dd class="mono">${esc(proj.config_source)}</dd>
        <dt>worktree</dt><dd>${proj.worktree_supported === false ? '<span class="muted">not supported by this project</span>' : proj.worktree_default ? 'supported (default on)' : 'supported'}</dd>
        <dt>base branch</dt><dd class="mono">${esc(proj.base_branch || "(current HEAD)")}</dd>
        <dt>runs</dt><dd>${proj.runs}${proj.last_at ? ` · last ${timeago(proj.last_at)}` : ""}</dd>
      </dl>
      <div class="actions"><button id="newTaskBtn" class="primary">New task</button></div>
    </div>
    <div class="card"><h2>Memory</h2><div id="memoryBody"><p class="muted">Loading…</p></div></div>
    <div class="card"><h2>Configuration <select id="configPipeline"><option value="">Default (project pipeline)</option></select></h2><div id="configBody"><p class="muted">Loading…</p></div></div>
        <div class="card" id="queueCard" hidden><h2>Queue <button id="resumeQueueBtn" class="ghost">Resume</button></h2><div id="queueBody"></div></div>
    <div class="toolbar">
      <input id="q" type="search" placeholder="Search task or id…" value="${esc(state.q)}">
      ${["ALL", "RUNNING", "QUEUED", "SUSPENDED", "DONE", "FAILED", "CANCELLED", "INTERRUPTED"].map((s) => `<button class="chip${state.status === s ? " on" : ""}" data-st="${s}">${s}</button>`).join("")}
    </div><div id="statsStrip" class="stats-strip muted"></div><div id="runsBody"><p class="muted">Loading…</p></div>`;
  loadMemory(id);
  loadConfig(id);
  const cp = $("#configPipeline");
  if (cp) {
    cp.innerHTML = `<option value="">Default (project pipeline)</option>` +
      (proj.pipelines || []).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
    cp.onchange = () => loadConfig(id, cp.value);
  }
  $("#copyProjPath").onclick = (e) => copyText(proj.path, e.target);
  $("#newTaskBtn").onclick = () => openSubmit(proj);
  $("#q").oninput = (e) => { state.q = e.target.value; paintRuns(); };
  view.querySelectorAll(".chip").forEach((c) => (c.onclick = () => {
    state.status = c.dataset.st;
    view.querySelectorAll(".chip").forEach((x) => x.classList.toggle("on", x === c));
    paintRuns();
  }));
  stopFollow();
  await renderRuns(proj.path);
  startRunsFeed(proj.path);
}

/* ---------- run detail ---------- */
function stepperFor(runId, currentStep, outcome, history) {
  const evs = state.events[runId] || [];
  const order = [], lastState = {};
  const note = (name, st) => { if (!name) return; if (!(name in lastState)) order.push(name); lastState[name] = st; };
  for (const e of evs) {
    const d = evData(e);
    if (e.kind === "step_started") note(d.step, "current");
    else if (e.kind === "step") note(d.step, d.ok === false ? "failed" : "done");
    else if (e.kind === "step_skipped") note(d.step, "skipped");
  }
  const terminal = ["DONE", "FAILED", "CANCELLED", "INTERRUPTED"].includes(outcome);
  if (currentStep) note(currentStep, "current");
  else if (terminal && outcome !== "DONE") order.forEach((n) => { if (lastState[n] === "current") lastState[n] = "failed"; });
  else if (terminal) order.forEach((n) => { if (lastState[n] === "current") lastState[n] = "done"; });
  if (!order.length) {  // legacy fallback: macro phases from phase_history
    const CANONL = ["plan", "implement", "test", "review", "integrate"];
    const hist = history || [];
    const last = hist[hist.length - 1];
    const extra = hist.filter((pp) => !CANONL.includes(pp) && pp !== "done" && pp !== "failed" && pp !== "cancelled");
    const present = CANONL.filter((pp) => hist.includes(pp));
    const phases = [...(present.length ? present : CANONL), ...extra.filter((pp, i) => extra.indexOf(pp) === i)];
    return `<div class="stepper">` + phases.map((pp) => {
      let cls = "";
      if (hist.includes(pp) && !(terminal && pp === last && outcome !== "DONE")) cls = "done";
      if (!terminal && pp === last) cls = "current";
      if (terminal && pp === last && outcome !== "DONE") cls = "failed";
      return `<div class="step ${cls}">${esc(pp)}</div>`;
    }).join("") + `</div>`;
  }
  return `<div class="stepper">` + order.map((n) => `<div class="step ${lastState[n]}">${esc(n)}</div>`).join("") + `</div>`;
}

async function showRun(runId, follow) {
  state.runId = runId;
  let r;
  try {
    r = await api(`/runs/${runId}`);
  } catch (e) { $("#view").innerHTML = `<p><a class="crumb" href="#/">← runs</a></p><p class="error">${esc(e.message)}</p>`; return; }
  const term = ["DONE", "FAILED", "CANCELLED", "INTERRUPTED"].includes(r.outcome);
  const evs = state.events[runId] || [];
  const view = $("#view");
  const projLink = r.project_id ? `<a class="crumb" href="#/projects/${r.project_id}">← project</a> · ` : "";
  const wsCell = r.project_id
    ? `<dd class="mono"><a href="#/projects/${r.project_id}">${esc(r.workspace_dir)}</a></dd>`
    : `<dd class="mono">${esc(r.workspace_dir)}</dd>`;
  view.innerHTML = `
    <p>${projLink}<a class="crumb" href="#/">← runs</a></p>
    <div class="card"><h2><span class="mono">${r.run_id}</span>
      <button class="copy" id="copyId" title="copy run id">⧉</button>
      <span class="pill ${r.outcome}">${r.outcome}</span></h2>
      <dl class="kv">
        <dt>task</dt><dd class="task">${esc(r.task)}</dd>
        <dt>workspace</dt>${wsCell}
        <dt>pipeline</dt><dd class="mono">${esc(r.pipeline_source || "default")}</dd>
        <dt>kind</dt><dd class="mono">${esc(r.plan?.kind || r.classified_kind || "—")}</dd>
        <dt>risk</dt><dd class="mono" title="${esc(r.review?.risk_reason || r.assessed_risk_reason || "")}">${esc(r.review?.risk || r.assessed_risk || "—")}</dd>
        <dt>age / took</dt><dd>${timeago(r.created_at)} / ${duration(r.started_at || r.created_at, r.finished_at)} (${r.iterations} iters)${r.started_at && r.started_at !== r.created_at ? ` · queued ${duration(r.created_at, r.started_at)}` : ""}</dd>
        ${r.integration?.branch ? `<dt>branch</dt><dd class="mono">${esc(r.integration.branch)} @ ${esc((r.integration.commit || "").slice(0, 12))} pushed=${r.integration.pushed}${r.integration.pr_url ? ` · <a href="${esc(r.integration.pr_url)}" target="_blank" rel="noopener">PR</a>` : ""} <button class="copy" id="copyBranch">⧉</button></dd>` : ""}
        ${r.error ? `<dt>error</dt><dd class="error">${esc(r.error.slice(0, 400))}</dd>` : ""}
      </dl>
      ${stepperFor(runId, r.current_step, r.outcome, r.phase_history || [])}
      ${r.outcome === "QUEUED" ? `<div class="card"><b>Queued</b> — position ${r.queue_position ?? "?"} for this workspace <button id="cancelQueuedBtn" class="danger">Cancel</button></div>` : ""}
      ${r.awaiting_approval ? `<div class="card"><b>Human gate</b> before step <span class="mono">${esc(r.awaiting_approval.step)}</span>
        ${r.awaiting_approval.kind === "stall" ? '<span class="pill warn">stall</span>' : ""}
        ${r.awaiting_approval.overdue ? '<span class="pill FAILED">overdue</span>' : ""}
        <p>${esc(r.awaiting_approval.prompt || "Approval required")}</p>
        <p class="muted">asked ${timeago(r.awaiting_approval.asked_at)}${r.awaiting_approval.deadline_at ? ` · deadline ${esc(r.awaiting_approval.deadline_at)}` : ""} · the run is suspended; other runs continue meanwhile</p>
        <p><textarea id="gateText" rows="3" cols="60" placeholder="Feedback for the model (optional)"></textarea></p>
        <button id="approveBtn">Approve</button> ${r.awaiting_approval.revise_from || r.awaiting_approval.kind === "approval" ? '<button id="reviseBtn">Request revision</button>' : ""} <button id="rejectBtn" class="danger">Reject</button></div>` : ""}
      <div class="actions">
        ${term ? `<button id="retryBtn">Retry with same parameters</button>` : `<button id="cancelBtn" class="danger">Cancel run</button>`}
        <button id="exportBtn" class="ghost">Export JSON</button>
      </div>
    </div>
    <div class="tabs">
      ${["overview", "events", "diff"].map((t) => `<button data-tab="${t}" class="${state.tab === t ? "on" : ""}">${t[0].toUpperCase() + t.slice(1)}</button>`).join("")}
    </div>
    <div id="tabBody"></div>`;
  $("#copyId").onclick = (e) => copyText(r.run_id, e.target);
  const cb = $("#copyBranch");
  if (cb) cb.onclick = (e) => copyText(r.integration.branch, e.target);
  const rb = $("#retryBtn");
  if (rb) rb.onclick = () => armOrFire(rb, async () => {
    const nid = (await api(`/runs/${runId}/retry`, { method: "POST" })).run_id;
    toast(`resubmitted as ${nid}`);
    location.hash = `#/runs/${nid}`;
  });
  const cqb = $("#cancelQueuedBtn");
  if (cqb) cqb.onclick = () => armOrFire(cqb, async () => {
    await api(`/runs/${runId}`, { method: "DELETE" });
    toast("cancelled queued run");
    showRun(runId);
  });
  const gateAnswer = async (decision) => {
    const text = ($("#gateText")?.value || "").trim() || undefined;
    await api(`/runs/${runId}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision, text }) });
    toast(decision === "revise" ? "revision requested" : decision);
    showRun(runId, true);
  };
  const ab = $("#approveBtn");
  if (ab) ab.onclick = () => armOrFire(ab, () => gateAnswer("approve"));
  const vb = $("#reviseBtn");
  if (vb) vb.onclick = () => armOrFire(vb, () => gateAnswer("revise"));
  const rj = $("#rejectBtn");
  if (rj) rj.onclick = () => armOrFire(rj, () => gateAnswer("reject"));
  const kb = $("#cancelBtn");
  if (kb) kb.onclick = () => armOrFire(kb, async () => {
    await api(`/runs/${runId}`, { method: "DELETE" });
    toast("cancellation requested");
  });
  const xb = $("#exportBtn");
  if (xb) xb.onclick = () => downloadExport(runId);
  view.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { state.tab = b.dataset.tab; renderTab(r); }));
  state.currentRun = r;
  if (term) await loadEventsOnce(runId);
  renderTab(r);
  if (follow) followRun(runId, !term);
}

function armOrFire(btn, fn) {
  if (!btn.dataset.armed) {
    btn.dataset.armed = "1";
    const orig = btn.textContent;
    btn.textContent = btn.textContent.replace(/\?$/, "") + "?";
    btn.classList.add("armed");
    setTimeout(() => { delete btn.dataset.armed; btn.classList.remove("armed"); btn.textContent = orig; }, 3500);
    return;
  }
  delete btn.dataset.armed;
  fn().catch((e) => toast(e.message, true));
}

function renderTab(r) {
  document.querySelectorAll("[data-tab]").forEach((b) => b.classList.toggle("on", b.dataset.tab === state.tab));
  const box = $("#tabBody");
  const runId = r.run_id;
  if (state.tab === "overview") {
    const t = r.test_report, v = r.review;
    const curStep = r.current_step ? `<div class="card"><h2>Current step</h2><p><span class="pill RUNNING">running</span> <span class="mono">${esc(r.current_step)}</span>${r.current_step_started_at ? ` · since <span data-since="${esc(r.current_step_started_at)}">${esc(timeago(r.current_step_started_at))}</span>` : ""}</p></div>` : "";
    const planCard = (r.plan && (r.plan.summary || (r.plan.steps || []).length)) ? `<div class="card"><h2>Plan</h2><p>${esc(r.plan.summary || "—")}</p>${(r.plan.steps || []).map((s) => `<div>• ${esc(s)}</div>`).join("")}</div>` : "";
    const testCard = t ? `<div class="card"><h2>Test <span class="pill ${t.passed ? "DONE" : "FAILED"}">${t.passed ? "passed" : "failed"}</span></h2><p class="mono muted">${esc(t.command || t.error || "—")}</p>${t.output_tail ? `<pre class="log">${esc(t.output_tail.slice(-2000))}</pre>` : ""}</div>` : "";
    const reviewCard = v ? `<div class="card"><h2>Review <span class="pill ${v.approved ? "DONE" : "FAILED"}">${v.approved ? "approved" : "rejected"}</span></h2><p>${esc(v.comments || (v.requested_changes || []).join("; ") || "—")}</p></div>` : "";
    box.innerHTML = `${curStep}<div class="card"><h2>Steps</h2><div id="stepsBox"></div></div>${planCard}${testCard}${reviewCard}
      ${(r.warnings || []).length ? `<div class="card"><h2>Warnings</h2>${r.warnings.map((w) => `<p>⚠ ${esc(w)}</p>`).join("")}</div>` : ""}`;
    paintSteps(runId);
  } else if (state.tab === "events") {
    const kinds = [...new Set([...(state.events[runId] || []).map((e) => e.kind), ...KINDS])];
    box.innerHTML = `<p class="row"><label class="muted">kind <select id="kindF">
        <option value="ALL">all</option>${kinds.map((k) => `<option${state.kindFilter === k ? " selected" : ""}>${esc(k)}</option>`).join("")}</select></label>
      <label class="muted"><input type="checkbox" id="autoS" ${state.autoscroll ? "checked" : ""}> autoscroll</label></p>
      <pre class="log" id="events" aria-live="polite"></pre>`;
    $("#kindF").onchange = (e) => { state.kindFilter = e.target.value; paintEvents(runId); };
    $("#autoS").onchange = (e) => { state.autoscroll = e.target.checked; };
    paintEvents(runId);
  } else if (state.tab === "diff") {
    const cached = state.diffs[runId];
    box.innerHTML = cached ? diffHtml(cached) : `<p><button id="loadDiff">Show diff</button></p><div id="diffBox"></div>`;
    const b = $("#loadDiff");
    if (b) b.onclick = async () => {
      try {
        state.diffs[runId] = await api(`/runs/${runId}/diff`);
        renderTab(r);
      } catch (e) { toast(e.message, true); }
    };
    box.querySelectorAll("[data-copy]").forEach((x) => (x.onclick = () => copyText(x.dataset.copy, x)));
  }
}

function diffHtml(d) {
  const stat = d.files.map((f) => `${f.path} +${f.additions}/-${f.deletions}`).join("\n");
  return `<p><b>${d.files.length} files</b> vs <span class="mono">${esc(d.base.slice(0, 12))}</span>
    ${d.truncated ? " <b>(truncated)</b>" : ""} <button data-copy="${esc(d.diff)}">copy patch</button></p>
    <pre class="log">${esc(stat)}</pre><pre class="log">${esc(d.diff)}</pre>`;
}

function paintSteps(runId) {
  const box = $("#stepsBox");
  if (!box) return;
  const evs = state.events[runId] || [];
  const argvBy = {};
  for (const e of evs) { const d2 = evData(e); if (e.kind === "step_started" && d2.argv) argvBy[d2.step] = d2.argv.join(" "); }
  const pills = [];
  for (const e of evs) {
    const d = evData(e);
    if (e.kind === "step") {
      const ok = d.ok === false ? "bad" : "ok";
      const model = (d.step_kind || "").startsWith("agent") ? (d.model || "unknown") : "";
      const meta = [d.step || d.step_kind || "", d.step ? d.step_kind : "", model, d.duration_ms != null ? fmtMs(d.duration_ms) : "", d.tokens_in != null ? `${d.tokens_in}/${d.tokens_out} tok` : ""].filter(Boolean).join(" · ");
      const argvTxt = d.step_kind === "command" && argvBy[d.step] ? " · " + argvBy[d.step].slice(0, 60) : "";
      pills.push(`<span class="pill ${ok}" title="${esc(d.step || "")}">${esc(meta + argvTxt)}</span>`);
    } else if (e.kind === "step_skipped") {
      pills.push(`<span class="pill warn" title="${esc(d.step || "")}">${esc(d.step || "")} skipped</span>`);
    }
  }
  const lastStart = evs.map((e, i) => (e.kind === "step_started" ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
  const active = lastStart >= 0 && !evs.slice(lastStart + 1).some((e) => e.kind === "step") ? evs[lastStart] : null;
  if (active) {
    const d = evData(active);
    const model = (d.step_kind || "").startsWith("agent") ? (d.model || "unknown") : "";
    const meta = [d.step || d.step_kind || "", d.step ? d.step_kind : "", model, "running…"].filter(Boolean).join(" · ");
    pills.push(`<span class="pill RUNNING" title="${esc(d.step || "")}">${esc(meta)}</span>`);
  }
  if (!pills.length) { box.innerHTML = `<span class="muted">step events stream in as the run progresses…</span>`; return; }
  box.innerHTML = pills.join(" ");
}

async function downloadExport(runId) {
  toast("collecting events…");
  try {
    const run = await api(`/runs/${runId}`);
    const resp = await fetch(withToken(`/runs/${runId}/events`));
    if (!resp.ok || !resp.body) throw new Error("events unavailable");
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    let buf = "", evs = [], cur = {};
    for (;;) {
      const { done, value } = await reader.read();
      buf += dec.decode(value || new Uint8Array(), { stream: !done });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
        let evKind = "", data = "";
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event: ")) evKind = line.slice(7).trim();
          else if (line.startsWith("data: ")) data += line.slice(6);
        }
        try { data = JSON.parse(data); } catch { /* raw */ }
        const kind = (data && typeof data === "object" && data.kind) || evKind || "message";
        if (kind === "done") break;
        cur = { kind, data }; evs.push(cur);
      }
      if (done) break;
    }
    try { await reader.cancel(); } catch { /* already closed */ }
    const blob = new Blob([JSON.stringify({ run, events: evs }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `piagentic-${runId}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { toast(`export failed: ${e.message}`, true); }
}

// Low-value lifecycle chatter from the Pi agent session: hidden from the ALL
// view (pick kind "agent_event" to see them) so the feed stays readable.
const EVENT_NOISE = new Set(["agent_start", "agent_end", "turn_start", "turn_end", "message_start", "message_end", "agent_settled", "entry_appended", "queue_update"]);

function eventInfo(e) {
  const p = e.data && typeof e.data === "object" ? e.data : (typeof e.data === "string" ? { message: e.data } : {});
  const d = p.data && typeof p.data === "object" ? p.data : p;
  return { p, d, ts: p.ts || e.ts || "", step: p.step || d.step || "", phase: p.phase || d.phase || "" };
}

function isNoiseEvent(e) {
  if (e.kind !== "agent_event") return false;
  const { d } = eventInfo(e);
  return !!d.event && EVENT_NOISE.has(d.event) && !d.tool && !d.text && !d.error;
}

function eventLine(e) {
  const { p, d, ts, step, phase } = eventInfo(e);
  const parts = [step, phase && phase !== step ? phase : ""].filter(Boolean);
  const flat = (s) => String(s).replace(/\s+/g, " ").trim();
  const clock = String(ts).match(/T(\d{2}:\d{2}:\d{2})/);
  const stamp = clock ? clock[1] + " " : "";
  if (e.kind === "agent_event") {
    if (d.tool) {
      const mark = d.event === "tool_execution_end" ? (d.is_error ? "✗" : "✓") : "→";
      parts.push(`${mark} ${d.tool}${d.args ? " " + flat(d.args) : ""}${d.duration_ms != null ? ` (${d.duration_ms}ms)` : ""}`);
      if (d.text) parts.push(flat(d.text));
      if (d.error) parts.push(`error: ${flat(d.error)}`);
      if (d.result) parts.push(flat(d.result));
    } else {
      if (d.agent) parts.push(d.agent);
      if (d.event) parts.push(d.event);
      if (d.text) parts.push(flat(d.text));
      if (d.error) parts.push(`error: ${flat(d.error)}`);
    }
  } else if (e.kind === "progress") {
    parts.push((d.agent || "agent") + (d.stream === "thinking" ? " (thinking)" : ""));
    if (d.text) parts.push(flat(d.text));
  } else {
    const m = p.message || d.message || (typeof p === "string" ? p : "");
    if (m) parts.push(flat(m));
  }
  return `${stamp}[${e.kind}] ${parts.length ? parts.join(" · ") : (JSON.stringify(p) || "").slice(0, 200)}`;
}

function paintEvents(runId) {
  const box = $("#events");
  if (!box) return;
  const all = state.events[runId] || [];
  // Only the visible tail matters; filtering the whole (possibly 10k+) array on
  // every incoming event is what froze the tab during long agent steps.
  const tail = all.length > 1500 ? all.slice(-1500) : all;
  const evs = (state.kindFilter === "ALL" ? tail.filter((e) => !isNoiseEvent(e)) : tail.filter((e) => e.kind === state.kindFilter)).slice(-500);
  box.textContent = evs.map(eventLine).join("\n");
  if (state.autoscroll) box.scrollTop = box.scrollHeight;
}

// Live runs emit >100 events/s: repaint at most ~8 times/s on the next frame
// instead of rebuilding the log on every single event.
let paintPending = false, paintWantedRun = null, paintLastAt = 0;
function schedulePaint(runId) {
  paintWantedRun = runId;
  if (paintPending) return;
  paintPending = true;
  const wait = Math.max(0, 120 - (performance.now() - paintLastAt));
  setTimeout(() => {
    requestAnimationFrame(() => {
      paintPending = false;
      paintLastAt = performance.now();
      const rid = paintWantedRun;
      if (!rid || state.runId !== rid) return;
      if (state.tab === "events") paintEvents(rid);
      if (state.tab === "overview") paintSteps(rid);
    });
  }, wait);
}

/* ---------- historical events replay (terminal runs) ---------- */
async function loadEventsOnce(runId) {
  if (!runId) return;
  if (!state.eventsLoadedRuns) state.eventsLoadedRuns = new Set();
  if (state.eventsLoadedRuns.has(runId)) return;
  state.eventsLoadedRuns.add(runId);
  if (!state.events[runId]) state.events[runId] = [];
  try {
    const resp = await fetch(withToken(`/runs/${runId}/events`));
    if (!resp.ok || !resp.body) throw new Error("events unavailable");
    const reader = resp.body.getReader();
    const dec = new TextDecoder();
    const seenIds = new Set((state.events[runId] || []).map((e) => e.id).filter((x) => x != null));
    let buf = "";
    for (;;) {
      const { done, value } = await reader.read();
      buf += dec.decode(value || new Uint8Array(), { stream: !done });
      let idx;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
        let evKind = "", data = "", evId = null;
        for (const line of chunk.split("\n")) {
          if (line.startsWith("event: ")) evKind = line.slice(7).trim();
          else if (line.startsWith("data: ")) data += line.slice(6);
          else if (line.startsWith("id: ")) { const n = Number(line.slice(4).trim()); if (!Number.isNaN(n)) evId = n; }
        }
        try { data = JSON.parse(data); } catch { /* raw */ }
        const kind = (data && typeof data === "object" && data.kind) || evKind || "message";
        if (kind === "done") continue;
        if (evId != null && seenIds.has(evId)) continue;
        if (evId != null) seenIds.add(evId);
        state.events[runId].push({ kind, data, id: evId });
      }
      if (done) break;
    }
    try { await reader.cancel(); } catch { /* already closed */ }
  } catch (e) {
    state.eventsLoadedRuns.delete(runId);  // allow a retry on the next visit
    return;
  }
  if (state.runId === runId && state.currentRun) renderTab(state.currentRun);
}

/* ---------- live follow ---------- */
function stopFollow() {
  if (state.source) { state.source.close(); state.source = null; }
  clearInterval(state.poller);
  state.poller = null;
  stopRunsFeed();
}
function followRun(runId, live) {
  stopFollow();
  if (!live) { loadEventsOnce(runId); return; }  // terminal run: replay stored events once
  if (!state.events[runId]) state.events[runId] = [];
  try {
    const es = new EventSource(withToken(`/runs/${runId}/events`));
    state.source = es;
    const push = (kind, data, lastEventId) => {
      if (typeof data === "string") { try { data = JSON.parse(data); } catch { /* keep raw */ } }
      const n = Number(lastEventId);
      const arr = state.events[runId];
      arr.push({ kind, data, id: lastEventId && !Number.isNaN(n) ? n : null });
      if (arr.length > 6000) arr.splice(0, arr.length - 5000);
      if (state.runId !== runId) return;
      schedulePaint(runId);
    };
    const seenIds = new Set((state.events[runId] || []).map((e) => e.id).filter((x) => x != null));
    // Dual-mode: unnamed events (current server, kind in payload) via
    // onmessage, plus named-event listeners for older servers that still
    // emit "event: <kind>" lines. Dedup by event id makes overlap harmless.
    const onEvt = (e, fallbackKind) => {
      let data = e.data;
      try { data = JSON.parse(data); } catch { /* keep raw */ }
      const kind = (data && typeof data === "object" && data.kind) || fallbackKind || "message";
      if (kind === "done") { stopFollow(); if (state.runId === runId) showRun(runId, false); return; }
      const n = Number(e.lastEventId);
      const eid = e.lastEventId && !Number.isNaN(n) ? n : null;
      if (eid != null && seenIds.has(eid)) return;
      if (eid != null) seenIds.add(eid);
      push(kind, data, e.lastEventId);
    };
    es.onmessage = (e) => onEvt(e);
    KINDS.forEach((k) => es.addEventListener(k, (e) => onEvt(e, k)));
    es.onerror = () => {
      // readyState 0/1 = the browser is retrying by itself; 2 = CLOSED. If a proxy
      // or the tunnel drops an idle SSE connection while the run is still live,
      // a one-shot replay (follow=false) would leave the view frozen: re-check the
      // run and follow again if it is still running.
      if (es.readyState === 2 && state.runId === runId) showRun(runId, true);
    };
  } catch {
    state.poller = setInterval(() => { if (!document.hidden && state.runId === runId) showRun(runId, false); }, 5000);
  }
}

/* ---------- submit modal ---------- */
const modal = $("#submitModal");
function populatePipelines(names) {
  const sel = $("#fPipeline");
  if (!sel) return;
  sel.innerHTML = `<option value="">Default (project pipeline)</option>` +
    (names || []).map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
}
function showPipelinePick(fromProject) {
  const pick = $("#pipelinePickWrap"), text = $("#pipelineTextWrap");
  if (pick) pick.hidden = !fromProject;
  if (text) text.hidden = !!fromProject;
}
function openSubmit(project, editRun = null) {
  state.submitProject = project || null;
  state.editingRun = editRun ? editRun.run_id : null;
  $("#submitErr").textContent = "";
  const chip = $("#projectChip"), pick = $("#projectPickWrap"), dir = $("#fDir");
  if (project) {
    chip.hidden = false;
    pick.hidden = true;
    dir.disabled = true;
    dir.value = project.path;
    $("#projectChipName").textContent = project.name;
    $("#projectChipPath").textContent = project.path;
    showPipelinePick(true);
    populatePipelines(project.pipelines || []);
  } else {
    chip.hidden = true;
    pick.hidden = false;
    dir.disabled = false;
    showPipelinePick(false);
    populateProjectPicker();
  }
  if (editRun) {
    $("#fTask").value = editRun.task || "";
    if ($("#fIters")) $("#fIters").value = editRun.max_iterations ?? 3;
    if ($("#fTaskKind")) $("#fTaskKind").value = editRun.task_kind || "auto";
    if ($("#fModel")) $("#fModel").value = editRun.model || "";
    if ($("#fSkipApprovals")) $("#fSkipApprovals").checked = !!editRun.skip_approvals;
    if ($("#fPush")) $("#fPush").checked = !!editRun.allow_push;
    if ($("#fOpenPr")) $("#fOpenPr").checked = !!editRun.open_pr;
    if (project) { const sel = $("#fPipeline"); if (sel) sel.value = editRun.pipeline_name || ""; }
    else if ($("#fPipelineText")) $("#fPipelineText").value = editRun.pipeline_name || "";
  }
  const bb = $("#fBaseBranch");
  if (bb) bb.value = project?.base_branch || "";
  const wt = $("#fWorktree");
  if (wt) {
    if (project) { wt.checked = !!project.worktree_default; wt.disabled = project.worktree_supported === false; }
    else { wt.checked = false; wt.disabled = false; }
  }
  modal.showModal();
  $("#fTask").focus();
}
async function populateProjectPicker() {
  const sel = $("#fProject");
  if (!sel) return;
  try {
    const projects = await fetchProjects(true);
    sel.innerHTML = `<option value="">Custom path…</option>` +
      projects.map((p) => `<option value="${esc(p.path)}">${esc(p.name)} — ${esc(p.path)}</option>`).join("");
    sel.onchange = () => {
      if (sel.value) $("#fDir").value = sel.value;
      const proj = projects.find((p) => p.path === sel.value);
      showPipelinePick(!!proj);
      if (proj) populatePipelines(proj.pipelines || []);
    };
  } catch { /* picker stays custom-only */ }
}
$("#newRunBtn").onclick = () => openSubmit(null);
$("#cancelSubmit").onclick = () => modal.close();
$("#submitForm").onsubmit = async (e) => {
  e.preventDefault();
  const err = $("#submitErr");
  err.textContent = "";
  const body = {
    task: $("#fTask").value,
    workspace_dir: state.submitProject ? state.submitProject.path : $("#fDir").value,
    base_branch: ($("#fBaseBranch")?.value || "").trim(),
    max_iterations: parseInt($("#fIters").value || "3", 10),
    task_kind: $("#fTaskKind")?.value || "auto",
    model: ($("#fModel")?.value || "").trim() || null,
    skip_approvals: !!$("#fSkipApprovals")?.checked,
    allow_push: $("#fPush").checked,
    open_pr: $("#fOpenPr").checked,
    worktree: $("#fWorktree").checked,
    pipeline_name: $("#pipelinePickWrap")?.hidden === false
      ? ($("#fPipeline")?.value || "")
      : (($("#fPipelineText")?.value || "").trim()),
  };
  try {
    if (state.editingRun) {
      await api(`/runs/${state.editingRun}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      modal.close();
      toast("queued run updated");
      refreshQueue();
      return;
    }
    const { run_id } = await api("/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    modal.close();
    location.hash = `#/runs/${run_id}`;
  } catch (ex) { err.textContent = ex.message; }
};

/* ---------- ticks ---------- */
setInterval(() => { document.querySelectorAll("[data-since]").forEach((el) => { el.textContent = timeago(el.dataset.since); }); }, 1000);

route();
