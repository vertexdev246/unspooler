import { EditorView, basicSetup } from "codemirror";
import { EditorState, Compartment } from "@codemirror/state";
import { keymap, placeholder as cmPlaceholder } from "@codemirror/view";
import { javascript } from "@codemirror/lang-javascript";
import { oneDark } from "@codemirror/theme-one-dark";
import { SAMPLES, sampleLabel } from "./samples.js";
import { GROUPS } from "./supported.js";

const $ = (id) => document.getElementById(id);

/* ---------------- theme ---------------- */
const themeCompartments = [];
function prefersDark() {
  const forced = document.documentElement.getAttribute("data-theme");
  if (forced) return forced === "dark";
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}
function cmTheme() {
  return prefersDark() ? oneDark : [];
}
function applyTheme() {
  for (const { view, comp } of themeCompartments) {
    view.dispatch({ effects: comp.reconfigure(cmTheme()) });
  }
}
(function initTheme() {
  const saved = localStorage.getItem("unspooler-theme");
  if (saved) document.documentElement.setAttribute("data-theme", saved);
})();
$("theme").addEventListener("click", () => {
  const next = prefersDark() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("unspooler-theme", next); } catch {}
  applyTheme();
});

/* ---------------- editors ---------------- */
function makeEditor(parent, { readOnly, doc, placeholder, onDocChange }) {
  const theme = new Compartment();
  const exts = [
    basicSetup,
    javascript(),
    theme.of(cmTheme()),
    EditorView.theme({ "&": { height: "100%" } }),
    EditorView.lineWrapping,
  ];
  if (readOnly) exts.push(EditorState.readOnly.of(true), EditorView.editable.of(false));
  if (placeholder) exts.push(cmPlaceholder(placeholder));
  if (onDocChange) exts.push(EditorView.updateListener.of((u) => { if (u.docChanged) onDocChange(); }));
  const view = new EditorView({ doc: doc || "", extensions: exts, parent });
  themeCompartments.push({ view, comp: theme });
  return view;
}

if (/Mac|iPhone|iPad/.test(navigator.platform)) $("run").querySelector("kbd").textContent = "⌘ ⏎";

const input = makeEditor($("input"), {
  readOnly: false,
  doc: "",
  placeholder: "Paste obfuscated JavaScript here, open a file or try an example.",
});
const output = makeEditor($("output"), { readOnly: true, placeholder: "Readable output appears here." });

function getInput() { return input.state.doc.toString(); }
function setOutput(text) {
  output.dispatch({ changes: { from: 0, to: output.state.doc.length, insert: text } });
}

/* ---------------- worker ---------------- */
// The worker is built next to this file, under the name build.mjs fills in; avoid the literal new URL(...,import.meta.url)
// pattern so esbuild leaves it alone and it resolves at runtime from assets/.
const base = import.meta.url;
let worker = null;
let requestId = 0; // replies to older runs are ignored
function spawnWorker() {
  worker?.terminate();
  worker = new Worker(new URL("./" + __WORKER_FILE__, base), { type: "module" });
  worker.onmessage = onMessage;
  worker.onerror = (e) => { setRunning(false); showError(e.message || "Worker error"); };
}
spawnWorker();

let running = false;
let steps = [];
let files = [];
let filesFromBundle = false; // bundle modules are replaced by the next run, archive entries are not
let finalCode = "";
let selectedStep = -1; // -1: the final result

function run() {
  if (running) return;
  const code = getInput().trim();
  if (!code) { showError("Paste some obfuscated JavaScript first."); return; }
  setRunning(true);
  setStatus('<span class="spinner"></span>Unspooling…');
  if (filesFromBundle) {
    files = [];
    renderFiles([]);
    filesFromBundle = false;
  }
  resetResults();
  setOutput("");
  worker.postMessage({ type: "run", id: ++requestId, code, keepFiles: files.length > 0, options: { rename: $("rename").checked, companions: vmFile ? [vmFile.text] : [] } });
}

function onMessage(e) {
  const msg = e.data || {};
  if (msg.id !== requestId) return;
  if (msg.type === "step") {
    steps[msg.step.index] = msg.step;
    renderSteps();
    showDrawer(files.length ? currentTab : "steps");
    setStatus('<span class="spinner"></span>Unspooling… step ' + steps.length);
  } else if (msg.type === "done") {
    setRunning(false);
    hideStatus();
    if (window.matchMedia("(max-width: 760px)").matches) $("result").scrollIntoView();
    steps = msg.steps;
    finalCode = msg.code;
    selectedStep = -1;
    if (msg.modules) {
      files = msg.modules;
      filesFromBundle = true;
      renderFiles(files);
    }
    setOutput(msg.code);
    renderDetection(msg.detection, msg.steps.length);
    renderStats(msg);
    renderSteps();
    renderText("trace", formatTrace(msg.trace));
    renderText("disassembly", msg.disassembly);
    if (msg.steps.length || files.length || msg.trace) showDrawer(files.length ? currentTab : "steps");
    if (msg.virtualized) showVmNotice(msg.virtualized);
  } else if (msg.type === "binary") {
    setRunning(false);
    hideStatus();
    files = msg.files;
    onBinary(msg);
  } else if (msg.type === "stepCode") {
    if (msg.index === selectedStep) setOutput(msg.code);
  } else if (msg.type === "fileCode") {
    loadSource(msg.code);
    filesFromBundle = false; // opened from the list: keep the list
    run();
  } else if (msg.type === "error") {
    setRunning(false);
    showError(msg.error);
  }
}

/* ---------------- binary input (.jsc / .asar) ---------------- */
function loadSource(text) {
  input.dispatch({ changes: { from: 0, to: input.state.doc.length, insert: text } });
}

async function openFile(file) {
  if (!file) return;
  if (running) spawnWorker(); // drop the run in progress
  setRunning(false);
  files = [];
  renderFiles([]);
  resetResults();
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const binary = /\.(jsc|asar)$/i.test(file.name) || (head.length >= 4 && head[2] === 0xde && head[3] === 0xc0) || (head[0] === 4 && head[1] === 0 && head[2] === 0 && head[3] === 0);
  if (!binary) {
    loadSource(await file.text());
    hideStatus();
    return;
  }
  loadSource("");
  setOutput("");
  setRunning(true);
  setStatus('<span class="spinner"></span>Reading ' + escapeHtml(file.name) + "…");
  const buffer = await file.arrayBuffer();
  worker.postMessage({ type: "binary", id: ++requestId, buffer, name: file.name }, [buffer]);
}

function onBinary(msg) {
  renderFiles(files, msg.notes);
  const usable = files.filter((f) => f.size != null);
  if (msg.kind === "asar") {
    showDrawer("files");
    if (!files.length) showError("No scripts found in this archive.");
    return;
  }
  if (msg.kind === "jsc") showDrawer("files");
  if (usable.length) openEntry(files.indexOf(usable[0]));
  else showError(files[0]?.error || "Nothing readable in this file.");
}

function openEntry(index) {
  const f = files[index];
  if (!f || running) return;
  for (const [i, li] of [...$("files").querySelectorAll("li.item")].entries()) li.classList.toggle("active", i === index);
  if (f.error) return showError(f.path + ": " + f.error);
  if (f.size == null) return showError(f.path + " is not a script.");
  worker.postMessage({ type: "fileCode", id: requestId, index });
}

/* ---------------- results drawer ---------------- */
let currentTab = "steps";
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const size = (n) => (n < 1024 ? n + " B" : n < 1048576 ? (n / 1024).toFixed(1) + " KB" : (n / 1048576).toFixed(1) + " MB");

function resetResults() {
  steps = [];
  finalCode = "";
  selectedStep = -1;
  renderSteps();
  renderText("trace", "");
  renderText("disassembly", "");
  $("stats").textContent = "";
  if (!files.length) $("drawer").hidden = true;
  else showDrawer("files");
}

function showDrawer(tab) {
  const available = { steps: steps.length > 0, files: files.length > 0, trace: !!$("trace").textContent, disassembly: !!$("disassembly").textContent };
  if (!available[tab]) tab = Object.keys(available).find((k) => available[k]);
  if (!tab) return ($("drawer").hidden = true);
  currentTab = tab;
  $("drawer").hidden = false;
  for (const b of $("drawer").querySelectorAll(".tab")) {
    b.hidden = !available[b.dataset.tab];
    b.classList.toggle("active", b.dataset.tab === tab);
    $(b.dataset.tab).hidden = b.dataset.tab !== tab;
  }
}

function renderSteps() {
  const list = $("steps");
  list.textContent = "";
  steps.forEach((s, i) => {
    list.appendChild(item(`${i + 1}. ${s.title}`, `${size(s.beforeSize)} → ${size(s.afterSize)}`, s.why, i === selectedStep, () => selectStep(i)));
  });
  if (finalCode) list.appendChild(item("Final result", size(finalCode.length), "", selectedStep === -1, () => selectStep(-1)));
}

function item(title, meta, detail, active, onClick) {
  const li = document.createElement("li");
  li.className = "item" + (active ? " active" : "");
  const button = document.createElement("button");
  button.type = "button";
  for (const [cls, text] of [["item-title", title], ["item-meta", meta], ["item-detail", detail]]) {
    if (!text) continue;
    const span = document.createElement("span");
    span.className = cls;
    span.textContent = text;
    button.appendChild(span);
  }
  button.addEventListener("click", onClick);
  li.appendChild(button);
  return li;
}

function selectStep(i) {
  if (running) return;
  selectedStep = i;
  renderSteps();
  if (i === -1) setOutput(finalCode);
  else worker.postMessage({ type: "stepCode", id: requestId, index: i });
}

function renderFiles(list, notes = []) {
  const el = $("files");
  el.textContent = "";
  list.forEach((f, i) => {
    const meta = [f.kind, f.v8 && String(f.v8).replace(/^(V8 )?/, "V8 "), f.size != null && size(f.size)].filter(Boolean).join(" · ");
    const li = item(f.path, meta, f.error || "", false, () => openEntry(i));
    if (f.error) li.classList.add("failed");
    el.appendChild(li);
  });
  for (const n of notes) {
    const li = document.createElement("li");
    li.className = "note";
    li.textContent = n;
    el.appendChild(li);
  }
  if (!list.length) $("drawer").hidden = true;
}

function renderText(id, text) {
  $(id).textContent = text || "";
}

function formatTrace(trace) {
  if (!trace) return "";
  const lines = [
    "Observed by running the input in an isolated sandbox (" + trace.reason + ").",
    trace.timedOut ? "Stopped: time or memory limit reached." : trace.error ? "Ended with: " + trace.error : "Ran to completion.",
    "",
    ...(trace.events.length ? trace.events : ["(no observable calls)"]),
  ];
  for (const g of trace.generated) lines.push("", `--- source passed to ${g.kind} ---`, g.code);
  return lines.join("\n");
}

for (const b of document.querySelectorAll("#drawer .tab")) b.addEventListener("click", () => showDrawer(b.dataset.tab));

/* ---------------- detection + stats ---------------- */
function renderDetection(det, undone) {
  const badge = $("detect");
  const best = det && det.best;
  // a weak guess at the tool's name helps nobody
  if (best && best.name && best.confidence !== "low") {
    const ed = best.edition ? ` ${best.edition}` : "";
    if (best.supported === false) {
      // recognized, but no reversal pass for it yet — don't imply success
      badge.textContent = `${best.name}${ed} · detected`;
      badge.className = "badge badge-warn";
      badge.title = "Recognized but not yet reversed — output is left as-is.\n" + (best.signals || []).join(", ");
    } else {
      badge.textContent = `${best.name}${ed}`;
      badge.className = "badge badge-ok";
      badge.title = (best.transforms || []).join(", ") || (best.signals || []).join(", ");
    }
  } else if (undone) {
    badge.textContent = "undone without a known pattern";
    badge.className = "badge badge-ok";
    badge.title = "The code does not carry a known tool's marks. It was undone by working out what it does.";
  } else {
    badge.textContent = "nothing to undo found";
    badge.className = "badge badge-muted";
    badge.title = "";
  }
}

function renderStats(r) {
  const outLen = (r.code || "").length;
  const t = r.timeMs != null ? `${r.timeMs} ms` : "";
  const notes = [...(r.notes || []), ...(r.errors || [])];
  const errs = notes.length;
  const parts = [];
  if (t) parts.push(t);
  if (r.steps?.length) parts.push(`${r.steps.length} step${r.steps.length > 1 ? "s" : ""}`);
  parts.push(`${outLen.toLocaleString()} chars`);
  if (errs) parts.push(`${errs} note${errs > 1 ? "s" : ""}`);
  $("stats").textContent = parts.join("  ·  ");
  $("stats").title = notes.map((x) => (typeof x === "string" ? x : x.message || JSON.stringify(x))).join("\n");
}

/* ---------------- js-virtualizer VM file ---------------- */
// Each js-virtualizer build shuffles its opcode numbers, and only the VM file
// generated with the script knows the mapping.
let vmFile = null; // { name, text }
let runAfterVmPick = false;

function setVmFile(f) {
  vmFile = f;
  $("vm-bar").hidden = !f;
  $("vm-name").textContent = $("vm-name").title = f ? f.name : "";
  $("vm-add").textContent = f ? "Replace VM file" : "Add VM file";
}
function pickVmFile(thenRun) {
  runAfterVmPick = thenRun;
  $("vm-file").click();
}

function showVmNotice({ count, vmPath, reason }) {
  const fns = count === 1 ? "1 function is" : `${count} functions are`;
  const wanted = vmPath ? `The script loads it as ${vmPath}.` : "";
  const text = {
    "vm-missing": `${fns} still virtualized by js-virtualizer. Add the VM file from the same build to recover the code. ${wanted}`,
    "vm-unrecognized": `${fns} still virtualized: the file you added doesn't look like a js-virtualizer VM. ${wanted}`,
    "vm-mismatch": `${fns} still virtualized: the VM file you added is from a different build. ${wanted}`,
    unsupported: `${fns} still virtualized by js-virtualizer, because the bytecode uses something Unspooler can't convert yet.`,
  }[reason];
  const action = { "vm-missing": "Add VM file", "vm-unrecognized": "Choose another file", "vm-mismatch": "Choose another file" }[reason];
  showNotice(text.trim(), action && { label: action, onClick: () => pickVmFile(true) });
}

/* ---------------- status + buttons ---------------- */
function setStatus(html) { const s = $("status"); s.innerHTML = html; s.hidden = false; s.classList.remove("error", "notice"); }
function showError(text) { const s = $("status"); s.textContent = text; s.hidden = false; s.classList.remove("notice"); s.classList.add("error"); }
function showNotice(text, action) {
  const s = $("status");
  const row = document.createElement("div");
  row.className = "status-actions";
  const button = (label, onClick) => {
    const b = document.createElement("button");
    b.className = "linklike"; b.textContent = label;
    b.addEventListener("click", onClick);
    row.append(b);
  };
  if (action) button(action.label, action.onClick);
  button("Dismiss", hideStatus);
  s.replaceChildren(text, row);
  s.hidden = false; s.classList.remove("error"); s.classList.add("notice");
}
function hideStatus() { $("status").hidden = true; }
function setRunning(on) {
  running = on;
  const b = $("run");
  b.disabled = on;
  b.querySelector("span").textContent = on ? "Working…" : "Deobfuscate";
}

/* ---------------- controls ---------------- */
$("run").addEventListener("click", run);
document.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); run(); }
});

$("clear").addEventListener("click", () => {
  input.dispatch({ changes: { from: 0, to: input.state.doc.length, insert: "" } });
  if (running) spawnWorker();
  setRunning(false);
  requestId++;
  files = [];
  renderFiles([]);
  resetResults();
  setOutput("");
  setVmFile(null);
  hideStatus();
  $("detect").textContent = "no input"; $("detect").className = "badge badge-muted"; $("detect").title = "";
  $("stats").textContent = "";
});

const examples = $("examples");
for (const g of GROUPS) {
  const ids = g.tools.flatMap((x) => x.samples ?? []);
  if (!ids.length) continue;
  const group = document.createElement("optgroup");
  group.label = g.title;
  for (const id of ids) group.append(new Option(sampleLabel(SAMPLES[id]), id));
  examples.append(group);
}
let sampleRequest = 0;
async function openSample(id) {
  if (!SAMPLES[id]) return;
  const mine = ++sampleRequest;
  $("clear").click();
  setStatus('<span class="spinner"></span>Loading the example…');
  try {
    const r = await fetch(`samples/${id}.js`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const code = await r.text();
    if (mine !== sampleRequest) return;
    loadSource(code);
    run();
  } catch (e) {
    if (mine === sampleRequest) showError(`Could not load the example (${e.message}).`);
  }
}
examples.addEventListener("change", () => {
  const id = examples.value;
  examples.value = "";
  openSample(id);
});

/* ---------------- list of supported tools ---------------- */
$("supported").addEventListener("click", (e) => {
  const b = e.target.closest("[data-sample]");
  if (!b) return;
  $("work").scrollIntoView();
  openSample(b.dataset.sample);
});
$("find").addEventListener("input", () => {
  const words = $("find").value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const g of document.querySelectorAll(".group")) {
    let here = 0;
    for (const li of g.querySelectorAll("li[data-name]")) {
      li.hidden = !words.every((w) => li.dataset.name.includes(w));
      if (!li.hidden) here++;
    }
    g.hidden = !here;
    shown += here;
  }
  $("none").hidden = shown > 0;
});

$("file").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = "";
  await openFile(f);
});

// drag & drop anywhere; capture phase so the editor does not insert the file as text
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); }, true);
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.stopPropagation();
  openFile(e.dataTransfer.files[0]);
}, true);

$("vm-add").addEventListener("click", () => pickVmFile(false));
$("vm-remove").addEventListener("click", () => setVmFile(null));
$("vm-file").addEventListener("change", async (e) => {
  const f = e.target.files && e.target.files[0];
  if (!f) return;
  setVmFile({ name: f.name, text: await f.text() });
  e.target.value = "";
  if (runAfterVmPick) run();
});

$("paste").addEventListener("click", async () => {
  try {
    const text = await navigator.clipboard.readText();
    input.dispatch({ changes: { from: 0, to: input.state.doc.length, insert: text } });
  } catch {
    showError("The browser blocked clipboard access. Paste with Ctrl+V or ⌘V instead.");
  }
});

$("copy").addEventListener("click", async () => {
  const text = output.state.doc.toString();
  if (!text) return;
  try { await navigator.clipboard.writeText(text); flash($("copy"), "Copied"); }
  catch { showError("Could not copy to clipboard."); }
});

$("download").addEventListener("click", () => {
  const text = output.state.doc.toString();
  if (!text) return;
  const blob = new Blob([text], { type: "text/javascript" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "deobfuscated.js"; a.click();
  URL.revokeObjectURL(url);
});

function flash(btn, label) {
  const old = btn.textContent; btn.textContent = label;
  setTimeout(() => (btn.textContent = old), 1200);
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", () => {
  if (!localStorage.getItem("unspooler-theme")) applyTheme();
});
