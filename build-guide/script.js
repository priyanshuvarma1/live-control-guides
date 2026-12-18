/* ============================================================
   Live-Control — Linux Build & Deployment Interactive Guide
   All facts verified against the real project:
     /home/medprime/Medprime/live-control
   Ubuntu 24.04 · Go 1.27.3 · GCC 13.3.0 · Pylon 26.08.1
   OpenCV 4.6.0 · FFmpeg 6.1.1
   ============================================================ */
"use strict";

/* ============================================================
   1. GLOSSARY (also powers the tooltips)
   ============================================================ */

const TERMS = {
  cgo:        { term: "CGO", def: "The bridge that lets Go code call C/C++ code. A Go file with `import \"C\"` can call C functions directly. Live-Control uses CGO for the Pylon camera SDK and the FFmpeg encoders. When CGO is used, the Go compiler must call a real C compiler (GCC) — this is why GCC and C headers are needed to build." },
  elf:        { term: "ELF", def: "Executable and Linkable Format — the standard file format for Linux executables, shared libraries (.so) and object files. `livecontrol` is an ELF file: it has a header, program headers, sections, and a dynamic table describing its library needs." },
  interp:     { term: "ELF interpreter (PT_INTERP)", def: "A string inside the executable naming the dynamic loader: `/lib64/ld-linux-x86-64.so.2`. When you start the program, the kernel reads this and hands control to that loader, which finds and loads all shared libraries." },
  loader:     { term: "dynamic loader (ld.so)", def: "The program `/lib64/ld-linux-x86-64.so.2` (also called rtld or ld.so). At startup it reads the executable's DT_NEEDED list, finds each library, maps it into memory, fixes symbol addresses (relocations) and then jumps to your program's entry point." },
  "dt-needed":{ term: "DT_NEEDED", def: "An entry in the ELF dynamic table listing one shared library the program cannot run without. Your binary has 22 of them (libpylonc.so.10, libavcodec.so.60, …). The loader must find every single one or the app refuses to start." },
  soname:     { term: "SONAME", def: "The 'shared object name' stored inside a .so file — the real name the linker records. You link against `/opt/pylon/lib/libpylonc.so`, but that file's SONAME is `libpylonc.so.10`, so DT_NEEDED records libpylonc.so.10. This naming allows multiple major versions to coexist." },
  rpath:      { term: "RPATH (DT_RPATH)", def: "An older ELF tag that stores library search paths, baked into the binary at link time. Unlike RUNPATH it is also applied when resolving the dependencies *of* your dependencies (inherited). Created with the linker flag `-rpath` (old dtags)." },
  runpath:    { term: "RUNPATH (DT_RUNPATH)", def: "The modern replacement of RPATH. Also a baked-in library search path, but it applies only to the file's own direct dependencies and is checked *after* LD_LIBRARY_PATH. Ubuntu's GCC converts `-Wl,-rpath` into RUNPATH by default (--enable-new-dtags). Your binary has RUNPATH = /opt/pylon/lib." },
  origin:     { term: "$ORIGIN", def: "A special token in RPATH/RUNPATH meaning 'the directory containing this executable or library'. Pylon's own libraries use RUNPATH=$ORIGIN so they find each other wherever they are installed. Written in single quotes ('$ORIGIN') so the shell does not expand it." },
  "ld-cache": { term: "ldconfig cache", def: "/etc/ld.so.cache — a fast binary index of every library found in the standard directories (built by running `ldconfig`). The loader consults it instead of scanning directories on every start. Run `ldconfig` after manually installing .so files." },
  sharedlib:  { term: "shared library (.so)", def: "A file of compiled code that many programs can share at run time, e.g. libavcodec.so.60. Programs record only the name; the actual code is loaded once into memory by the dynamic loader. Saves disk and RAM and allows security updates without rebuilding apps." },
  static:     { term: "static linking", def: "Copying all needed library code into the executable at build time. Result: one big file with no runtime .so dependencies. Not usable for Live-Control because Pylon/FFmpeg/OpenCV are dynamic libraries — and CGO is required." },
  dynamic:    { term: "dynamic linking", def: "The executable records *which* libraries it needs (DT_NEEDED) and the loader supplies them at run time. Live-Control is dynamically linked — that's why the deployment machine needs matching runtime libraries." },
  header:     { term: "header file (.h)", def: "C/C++ declaration files (e.g. /opt/pylon/include/pylonc/PylonC.h) telling the compiler what functions and types a library offers — the 'menu', without the 'kitchen'. Needed only at compile time; never shipped to the deployment machine." },
  symbol:     { term: "symbol", def: "A named function or variable, e.g. `PylonInitialize`. The linker's job is to resolve symbols — match every function your code calls to the library that provides it. Missing symbols = link errors; missing libraries = runtime errors." },
  reloc:      { term: "relocation", def: "When the loader maps a library into memory it must patch addresses of functions/data (GLOB_DAT, JUMP_SLOT entries) so calls land in the right place. Done lazily for functions (PLT) — resolved on first call." },
  pkgconfig:  { term: "pkg-config", def: "A tool that tells the compiler where a library's headers and link flags are: `pkg-config --cflags --libs opencv4` prints e.g. `-I/usr/include/opencv4 -lopencv_core …`. GoCV's cgo directives use it, which is why libopencv-dev must be installed at build time." },
  objfile:    { term: "object file (.o)", def: "Compiled but not-yet-linked intermediate code. GCC produces one per C file; the Go compiler produces its own object files. The linker merges them all into the final executable." },
  linker:     { term: "linker (ld)", def: "The tool that combines object files and libraries into one executable, resolving symbols and recording DT_NEEDED/RUNPATH. Go uses its internal linker for pure-Go builds but switches to the system linker (invoked via GCC → collect2 → ld) whenever CGO is involved." },
  toolchain:  { term: "toolchain", def: "The complete set of build tools: compiler (Go, GCC), linker, assembler, libraries and headers. The 'build machine' is the machine with the toolchain installed." },
  gomodule:   { term: "Go module", def: "A versioned unit of Go source (like fyne.io/fyne/v2 v2.8.2). Your go.mod requires 6 direct modules; the module system resolves the whole graph, including ~58 indirect ones." },
  gosum:      { term: "go.sum", def: "The lock file with cryptographic hashes of every module and its version. Guarantees that `go build` downloads exactly the same code everywhere — no surprise supply-chain changes." },
  buildcache: { term: "Go build cache", def: "~/.cache/go-build — stores already-compiled packages. First build of Live-Control takes minutes (gocv and fyne are huge); subsequent builds take seconds because nothing is recompiled." },
  strip:      { term: "strip", def: "Removing debug information from an ELF file. `strip livecontrol` shrinks it from 49 MB to 35 MB. Do it for distribution; keep the unstripped binary for crash debugging (it contains full symbol info)." },
  deb:        { term: ".deb package", def: "Debian/Ubuntu's installation archive: a data payload (files to install) + a DEBIAN/ folder with metadata (control) and lifecycle scripts (postinst, prerm). Installed with dpkg or apt." },
  dpkg:       { term: "dpkg", def: "The low-level Debian package tool. `dpkg -i pkg.deb` installs files and runs scripts but does NOT download missing dependencies. `dpkg -L pkg` lists installed files; `dpkg -r pkg` removes." },
  apt:        { term: "apt", def: "The friendly front-end to dpkg: resolves dependencies by downloading them from Ubuntu's repositories. `sudo apt install ./file.deb` installs a local .deb AND pulls everything it Depends: on." },
  postinst:   { term: "postinst", def: "A maintainer script that dpkg runs after unpacking a package — used for setup like reloading udev rules, printing first-run instructions, or creating data directories." },
  prerm:      { term: "prerm", def: "A maintainer script that runs right before a package is removed — cleanup, stopping services, etc." },
  conffile:   { term: "conffile", def: "A file listed in DEBIAN/conffiles that dpkg treats as user-editable configuration. On upgrade, dpkg asks instead of silently overwriting; `dpkg --purge` removes it." },
  udev:       { term: "udev", def: "Linux's device manager. The Pylon .deb installs /etc/udev/rules.d/69-basler-cameras.rules so USB Basler cameras get correct permissions automatically — a reason to prefer the Pylon package over raw file copies." },
  dialout:    { term: "dialout group", def: "The Linux group allowed to open serial devices. Live-Control opens /dev/ttyACM0, so every user running it must be in `dialout` (sudo usermod -aG dialout $USER, then re-login)." },
  x11:        { term: "X11 / X server", def: "The traditional Linux graphical system. Fyne's windows are drawn through GLFW using X11 (with Wayland support compiled in). No DISPLAY → no window → the GUI cannot start." },
  wayland:    { term: "Wayland", def: "The modern Linux display protocol, alternative to X11. Your binary directly needs libwayland-client.so.0 because GLFW compiled Wayland support in." },
  opengl:     { term: "OpenGL / libGL", def: "The 3D graphics API Fyne uses to render the UI. Provided at build time by libgl1-mesa-dev headers, at run time by the libgl1 package." },
  glfw:       { term: "GLFW", def: "The C library Fyne uses for windows, keyboard and mouse events. It's why libx11-dev and friends are compile-time requirements." },
  fyne:       { term: "Fyne", def: "The Go GUI toolkit (fyne.io/fyne/v2 v2.8.2) drawing Live-Control's technician window — canvas, buttons, theme. Uses GLFW+OpenGL via CGO on Linux." },
  gocv:       { term: "GoCV", def: "Go bindings for OpenCV (gocv.io/x/gocv v0.31.0). Live-Control uses it for autofocus scoring, the overview capture pipeline and image saving. v0.31.0 pairs with OpenCV 4.6 — the exact version Ubuntu 24.04 ships." },
  gcc:        { term: "GCC", def: "The GNU C/C++ compiler (gcc 13.3.0 on your machine). CGO invokes it to compile C glue code and to drive the final link. g++/libstdc++ handle C++ parts of OpenCV and Pylon." },
  asneeded:   { term: "--as-needed", def: "A default linker rule on Ubuntu: a -l library is recorded in DT_NEEDED only if a symbol from it is actually used. That's why -lpylonutility is in your cgo flags but not in DT_NEEDED — the Pylon C library pulls it in itself." },
  transitive: { term: "transitive dependency", def: "A dependency of a dependency. Your 22 direct DT_NEEDED entries pull in the libraries *they* need: 274 .so files in total (~341 MB) — mostly OpenCV's enormous closure (Qt5, GStreamer, GDAL…)." },
  webrtc:     { term: "WebRTC", def: "Real-time media transport in browsers. pion/webrtc v4 (pure Go) streams the H.264 microscope feed to the doctor's browser; FFmpeg encodes the frames; signaling flows over a gorilla WebSocket." },
  elfsec:     { term: "ELF sections", def: "Named blocks inside an ELF file: .text (machine code), .rodata (constants), .data, .dynamic (library needs), .debug_info (removed by strip)…" },
};

/* ============================================================
   2. SMALL HELPERS
   ============================================================ */

const $  = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

function h(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content.firstElementChild; }
function esc(s)  { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }

/* wrap a word in a hoverable term tooltip */
function T(id, label) { return `<span class="term" data-term="${id}">${label || TERMS[id].term}</span>`; }

/* pre-built tooltip spans so data strings can use ${cgo}, ${loader}, … */
const cgo        = T("cgo");
const soname     = T("soname");
const loader     = T("loader");
const elf        = T("elf");
const elfsec     = T("elfsec");
const dt_needed  = T("dt-needed");
const transitive = T("transitive");
const sharedlib  = T("sharedlib");
const asneeded   = T("asneeded");
const conffile   = T("conffile");
const opengl     = T("opengl");
const interp     = T("interp");
const runpath    = T("runpath");
const rpath      = T("rpath");
const originTok  = T("origin", "$ORIGIN");

/* code block with copy button; lines starting with '#' are comments,
   lines wrapped in {ok}/{err} get success/error colors */
function codeBlock(code, label, opts) {
  opts = opts || {};
  const lines = code.split("\n").map(l => {
    let cls = "";
    if (l.startsWith("##")) cls = "cmt";
    if (opts.colorize) {
      if (/^(\+|✔|created|built|installed|Selecting|Setting up|Unpacking)/.test(l)) cls = "out-ok";
      if (/^(error|Error|fatal|E:|dpkg: error|make.*Error|\d+ errors)/.test(l)) cls = "out-err";
    }
    return cls ? `<span class="${cls}">${esc(l)}</span>` : esc(l);
  }).join("\n");
  return `
  <div class="code-block">
    <div class="code-label"><span>${esc(label || "terminal")}</span>
      <button class="copy-btn" data-copy="${esc(code.replace(/"/g, "&quot;"))}">copy</button>
    </div>
    <pre>${lines}</pre>
  </div>`;
}

document.addEventListener("click", e => {
  const btn = e.target.closest(".copy-btn");
  if (!btn) return;
  const txt = btn.dataset.copy.replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
  const done = () => {
    btn.textContent = "copied ✔"; btn.classList.add("copied");
    setTimeout(() => { btn.textContent = "copy"; btn.classList.remove("copied"); }, 1400);
  };
  const fallback = () => {
    try {
      const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta);
      ta.select(); document.execCommand("copy"); ta.remove(); done();
    } catch (err) { done(); }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(txt).then(done).catch(fallback);
  } else { fallback(); }
});

/* tooltip system */
const tipEl = document.getElementById("tooltip");
document.addEventListener("mouseover", e => {
  const t = e.target.closest(".term");
  if (!t) return;
  const d = TERMS[t.dataset.term]; if (!d) return;
  tipEl.innerHTML = `<span class="tt-term">${esc(d.term)}</span>${esc(d.def)}`;
  tipEl.style.display = "block";
});
document.addEventListener("mousemove", e => {
  if (tipEl.style.display !== "block") return;
  let x = e.clientX + 14, y = e.clientY + 16;
  const r = tipEl.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 10)  x = e.clientX - r.width - 12;
  if (y + r.height > window.innerHeight - 10) y = e.clientY - r.height - 12;
  tipEl.style.left = x + "px"; tipEl.style.top = y + "px";
});
document.addEventListener("mouseout", e => { if (e.target.closest(".term")) tipEl.style.display = "none"; });

/* ============================================================
   3. NAVIGATION + PROGRESS
   ============================================================ */

const NAV = [
  { id: "overview",      label: "Your Project at a Glance", group: "Start" },
  { id: "sec-flow",      label: "A · Complete Build Flow",  group: "Learn" },
  { id: "sec-commands",  label: "B · Command Walkthrough",  group: "Learn" },
  { id: "sec-arch",      label: "C · Native Architecture",  group: "Learn" },
  { id: "sec-machines",  label: "D · Build vs Deploy",      group: "Learn" },
  { id: "sec-elf",       label: "E · Executable Internals", group: "Learn" },
  { id: "sec-package",   label: "F · Distribution & .deb",  group: "Learn" },
  { id: "glossary",      label: "Glossary",                 group: "Reference" },
];

const STORE_KEY = "lc-build-guide-progress";
let progress = { visited: [], quizzes: {} };
try { progress = Object.assign(progress, JSON.parse(localStorage.getItem(STORE_KEY) || "{}")); } catch (e) {}

function saveProgress() { try { localStorage.setItem(STORE_KEY, JSON.stringify(progress)); } catch (e) {} updateProgressUI(); }
function markVisited(id) { if (!progress.visited.includes(id)) { progress.visited.push(id); saveProgress(); updateSidebar(); } }

function updateProgressUI() {
  const total = NAV.length + Object.keys(QUIZ_IDS).length;
  const done = progress.visited.length + Object.keys(progress.quizzes).filter(k => progress.quizzes[k]).length;
  const pct = Math.round(done / total * 100);
  $("#progressFill").style.width = pct + "%";
  $("#progressLabel").textContent = pct + "% explored";
}

const QUIZ_IDS = { flow: "A", commands: "B", arch: "C", machines: "D", elf: "E", package: "F" };

function buildSidebar() {
  const nav = $("#sidebarNav");
  let html = "", lastGroup = null;
  NAV.forEach(n => {
    if (n.group !== lastGroup) { html += `<div class="nav-group-label">${n.group}</div>`; lastGroup = n.group; }
    html += `<a class="nav-item" data-target="${n.id}" href="#${n.id}">
      <span class="nav-dot"></span><span class="nl-label">${n.label}</span></a>`;
  });
  nav.innerHTML = html;
  $$(".nav-item", nav).forEach(item => item.addEventListener("click", ev => {
    ev.preventDefault();
    const id = item.dataset.target;
    markVisited(id);
    document.getElementById(id).scrollIntoView({ behavior: "smooth" });
    if (window.innerWidth <= 860) $("#sidebar").classList.remove("open");
  }));
  updateSidebar();
}
function updateSidebar() {
  $$(".nav-item").forEach(i => i.classList.toggle("visited", progress.visited.includes(i.dataset.target)));
}

$("#resetProgress").addEventListener("click", () => {
  progress = { visited: [], quizzes: {} };
  saveProgress(); updateSidebar(); location.reload();
});
$("#menuToggle").addEventListener("click", () => $("#sidebar").classList.toggle("open"));

/* observe sections in view to mark them visited */
const seen = new Set();
let io = null, io2 = null;
if (typeof IntersectionObserver !== "undefined") {
  io = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting && !seen.has(en.target.id)) {
        seen.add(en.target.id);
        markVisited(en.target.id);
      }
    });
  }, { rootMargin: "-30% 0px -50% 0px" });

  /* active nav highlighting */
  io2 = new IntersectionObserver(entries => {
    entries.forEach(en => {
      if (en.isIntersecting) {
        $$(".nav-item").forEach(i => i.classList.toggle("active", i.dataset.target === en.target.id));
      }
    });
  }, { rootMargin: "-40% 0px -55% 0px" });
}

/* ============================================================
   4. SECTION: OVERVIEW
   ============================================================ */

function renderOverview() {
  const c = $("#overviewContent");
  c.innerHTML = `
  <header class="sec-head">
    <span class="sec-kicker">Start here</span>
    <h2>Your Project at a Glance</h2>
    <p class="sec-lede">Everything below was read directly from <code>/home/medprime/Medprime/live-control</code>
    and from a real <code>go build</code> performed on your machine — nothing here is generic boilerplate.</p>
  </header>

  <h3 class="sub">What Live-Control is</h3>
  <div class="card">
    <p>A <strong>Go desktop application</strong> for controlling a digital microscope: a <strong>Fyne</strong> GUI on the
    technician's side, a <strong>Basler camera</strong> feed through the <strong>Pylon C SDK</strong>, stage control over
    <strong>serial</strong> (/dev/ttyACM0), <strong>OpenCV</strong>-based autofocus and overview capture, and a
    built-in web server that streams the live feed to a doctor's browser via <strong>WebRTC</strong> (H.264 encoded with
    <strong>FFmpeg</strong>).</p>
    <p style="margin-bottom:0">The build story in one sentence: <em>Go compiles most of it, but three native SDKs
    (Pylon, OpenCV, FFmpeg) are reached through ${T("cgo","CGO")}, which pulls GCC, C headers and shared
    libraries into the process — and that is exactly why Linux builds, linking and packaging matter for this project.</em></p>
  </div>

  <h3 class="sub">Verified build-environment facts <span class="pill" style="vertical-align:middle">measured on this machine — 17 Dec 2026</span></h3>
  <div class="fact-grid">
    <div class="fact"><span class="f-label">Go toolchain</span><div class="f-value">go1.27.3 <small>(go.mod requires 1.26.4)</small></div></div>
    <div class="fact"><span class="f-label">OS / compiler</span><div class="f-value">Ubuntu 24.04 · GCC 13.3.0</div></div>
    <div class="fact"><span class="f-label">Pylon SDK</span><div class="f-value">26.08.1-deb0 → /opt/pylon</div></div>
    <div class="fact"><span class="f-label">OpenCV</span><div class="f-value">4.6.0 <small>(matches GoCV v0.31.0)</small></div></div>
    <div class="fact"><span class="f-label">FFmpeg libs</span><div class="f-value">6.1.1 <small>(libavcodec 60, libavutil 58, libswscale 7)</small></div></div>
    <div class="fact"><span class="f-label">Built binary</span><div class="f-value">49 MB <small>ELF, dynamically linked</small></div></div>
    <div class="fact"><span class="f-label">Direct library needs</span><div class="f-value">22 DT_NEEDED entries</div></div>
    <div class="fact"><span class="f-label">Full closure</span><div class="f-value">274 .so ≈ 341 MB</div></div>
    <div class="fact"><span class="f-label">RUNPATH baked in</span><div class="f-value">/opt/pylon/lib</div></div>
    <div class="fact"><span class="f-label">Module cache</span><div class="f-value">~/go/pkg/mod · 2.1 GB</div></div>
    <div class="fact"><span class="f-label">Build cache</span><div class="f-value">~/.cache/go-build · 1.2 GB</div></div>
    <div class="fact"><span class="f-label">After strip</span><div class="f-value">35 MB <small>(debug info removed)</small></div></div>
  </div>

  <h3 class="sub">Where ${T("cgo","CGO")} appears in <em>your</em> code</h3>
  <div class="tbl-wrap">${table([
    ["File", "Native libraries it links", "Purpose"],
    ["<code>internal/camera/basler/camera.go</code>", "<code>-lpylonc -lpylonbase -lpylonutility</code>", "Pylon SDK init, camera detect/open"],
    ["<code>internal/camera/basler/capture.go</code>", "same Pylon flags", "Stream grabber, frame buffers"],
    ["<code>internal/camera/basler/features.go</code>", "same Pylon flags", "Read/write camera features"],
    ["<code>internal/streaming/h264encoder.go</code>", "<code>-lavcodec -lswscale -lavutil</code>", "H.264 encoding for WebRTC"],
    ["<em>inside GoCV</em> (dependency)", "<code>pkg-config opencv4</code>", "All OpenCV operations"],
    ["<em>inside Fyne</em> (dependency)", "GLFW + OpenGL via go-gl", "Window, input, rendering"],
  ])}</div>
  ${codeBlock(
`## internal/camera/basler/camera.go  (lines 3–13, real code)
/*
#cgo CFLAGS: -I/opt/pylon/include
#cgo LDFLAGS: -L/opt/pylon/lib -Wl,-rpath,/opt/pylon/lib -lpylonc -lpylonbase -lpylonutility

#include <pylonc/PylonC.h>
...
*/
import "C"`,
"the directive that pulls Pylon into your build")}

  <h3 class="sub">Good news &amp; things worth knowing</h3>
  <div class="callout ok"><span class="co-title">Already done well in your project</span>
    • The web UI is <strong>embedded into the binary</strong> (<code>web/embed.go</code>, <code>//go:embed index.html js css images</code>) —
    no <code>web/</code> folder needed at deployment.<br>
    • The cgo flags already embed <code>-Wl,-rpath,/opt/pylon/lib</code> — your binary finds the Pylon
    libraries <strong>without any environment variables</strong>, as long as Pylon is installed in the default location.<br>
    • <code>go.sum</code> locks every dependency version.<br>
    • The SQLite driver (<code>modernc.org/sqlite</code>), WebRTC (<code>pion</code>), serial (<code>go.bug.st</code>) and
    WebSocket (<code>gorilla</code>) are <strong>pure Go</strong> — no native baggage.<br>
    • Runtime paths are overridable via the already-implemented <code>INPUT_FOLDER</code> and <code>DATA_FOLDER</code> environment variables.
  </div>
  <div class="callout warn"><span class="co-title">Found in your repo — worth fixing/knowing</span>
    ① README Section 5.2 says to install <code>libffmpeg-dev</code> — <strong>that package does not exist</strong> on Ubuntu 24.04.
    The real packages are <code>libavcodec-dev libavutil-dev libswscale-dev</code> (Section B uses the correct names).<br>
    ② <code>internal/app/app.go</code> logs “WebRTC server starting on :8080” but actually binds <code>Start(":8082")</code> —
    the browser page must use port <strong>8082</strong> on a deployed machine (README says 8080).<br>
    ③ The README suggests Ubuntu 22.04/24.04 both work — but your binary links
    <code>libopencv_core.so.406</code> (OpenCV 4.6 SONAMEs). Ubuntu 22.04 ships OpenCV 4.5.4 (different SONAMEs) and FFmpeg 4.4
    (libavcodec.so.58) — <strong>a binary built here runs on 24.04, not 22.04</strong>.<br>
    ④ <code>run.sh</code> is dev-only (<code>exec go run ./cmd</code>) — it requires the full toolchain; it is not a launcher.<br>
    ⑤ No packaging exists yet (no .deb, no .desktop, no Makefile) — Section F builds it from scratch.
  </div>
  <div class="callout info"><span class="co-title">Two environment variables your code already honours</span>
    <code>INPUT_FOLDER</code> — where <code>data_move.json</code> and captured slide images live (default: <code>INPUT/</code> relative
    to the current directory). <code>DATA_FOLDER</code> — writable location for runtime outputs (<code>ws.jpg</code>, <code>microscope.db</code>).
    We will use both in the deployment launcher script (Section F).
  </div>`;
}

function table(rows) {
  const head = rows[0], body = rows.slice(1);
  return `<table class="tbl"><thead><tr>${head.map(c => `<th>${c}</th>`).join("")}</tr></thead>
  <tbody>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

/* ============================================================
   5. SECTION A: FLOW
   ============================================================ */

const FLOW = [
{
  title: "Source Code", sub: "cmd/main.go + internal/* + web/ + INPUT/", tools: ["editor", "git"],
  what: "Your complete source tree. The entry point <code>cmd/main.go</code> calls <code>app.Run()</code>, which wires up the Fyne GUI, the Basler camera (Pylon), the serial microscope controller, the SQLite login DB, and the WebRTC web server.",
  why: "Every build starts by reading exactly these files. Go will walk the import graph starting at <code>cmd</code> — anything not reachable from there is not compiled.",
  internals: [
    "<code>web/embed.go</code> contains <code>//go:embed index.html js css images</code> — the doctor's browser UI is <strong>compiled into the binary</strong> (read-only, frozen at build time).",
    "<code>INPUT/data_move.json</code> is <strong>not</strong> embedded — it is machine-specific calibration and is written to at runtime (<code>ws.jpg</code> capture output), so it must stay a real file beside the app.",
    "<code>internal/db_store/database.go</code> creates <code>INPUT/microscope.db</code> (or <code>$DATA_FOLDER/microscope.db</code>) automatically on first start."
  ],
  inputs: ["your work in the editor"],
  outputs: ["a complete, buildable tree"],
  files: ["cmd/main.go", "internal/… (~50 .go files)", "web/ (embedded)", "INPUT/data_move.json", "go.mod", "go.sum"],
  cmds: []
},
{
  title: "Go Modules", sub: "go.mod + go.sum → ~/go/pkg/mod", tools: ["go"],
  what: "Go resolves and downloads your dependencies. Direct: fyne v2.8.2, gocv v0.31.0, pion/webrtc v4.2.27, gorilla/websocket v1.5.3, go.bug.st/serial v1.8.0, modernc.org/sqlite v1.64.0 — plus ~58 indirect modules.",
  why: "The build needs every dependency's source <em>before</em> compiling. <code>go.sum</code> locks exact versions, so the build is reproducible everywhere.",
  internals: [
    "Go applies Minimal Version Selection (MVS) over the module graph.",
    "Sources are unpacked into the module cache <code>~/go/pkg/mod</code> (2.1 GB on your machine — already populated, so <strong>no internet is needed</strong> to rebuild).",
    "Checksums in go.sum are verified against the global checksum DB on first download."
  ],
  inputs: ["go.mod (requirements)", "go.sum (hashes)"],
  outputs: ["module cache populated"],
  files: ["~/go/pkg/mod/…"],
  cmds: [{label:"terminal", code:"go mod download   # one-time; already cached on this machine"}]
},
{
  title: "Native Dev Dependencies", sub: "GCC, Pylon, OpenCV, FFmpeg, X11 headers", tools: ["apt", "Basler installer", "pkg-config"],
  what: `Install everything ${cgo} needs: <code>build-essential</code> (GCC 13.3 + make), Pylon SDK at <code>/opt/pylon</code>, <code>libopencv-dev</code> (4.6.0), <code>libavcodec-dev</code> + <code>libswscale-dev</code> + <code>libavutil-dev</code> (FFmpeg 6.1.1), and the X11/OpenGL dev headers Fyne needs.`,
  why: "CGO cannot work without a C compiler. And a compiler cannot call Pylon functions without the declarations in <code>/opt/pylon/include/pylonc/PylonC.h</code>, nor link without <code>libpylonc.so</code>. The <em>-dev</em> packages are exactly: headers + .so symlinks.",
  internals: [
    "<code>-dev</code> packages install <code>.h</code> files into <code>/usr/include/…</code>, library files into <code>/usr/lib/x86_64-linux-gnu/</code>, and <code>.pc</code> files for pkg-config.",
    "The Pylon .deb installs to <code>/opt/pylon/{bin,include,lib}</code> plus udev rules (<code>69-basler-cameras.rules</code>) for USB camera permissions.",
    "GoCV's cgo directives literally run <code>pkg-config --cflags --libs opencv4</code> to discover OpenCV."
  ],
  inputs: ["apt repositories", "pylon .deb from baslerweb.com"],
  outputs: ["/opt/pylon/include, /opt/pylon/lib", "/usr/include/opencv4", "/usr/lib/x86_64-linux-gnu/libav*.so"],
  files: ["/opt/pylon/include/pylonc/PylonC.h", "/usr/lib/x86_64-linux-gnu/libopencv_core.so"],
  cmds: []
},
{
  title: "Compilation", sub: "go build → Go compiler + CGO + GCC", tools: ["go", "gcc"],
  what: "<code>go build</code> parses and compiles every reachable package. For the four files containing <code>import \"C\"</code>, CGO generates C glue code and <strong>invokes GCC</strong> with your <code>#cgo CFLAGS</code> (<code>-I/opt/pylon/include</code>).",
  why: "Go's compiler only understands Go. Pylon/OpenCV/FFmpeg speak C — GCC translates between the two worlds, compiling a bridge layer that Go code can call.",
  internals: [
    "Go walks imports from <code>./cmd</code>: app → gui, camera/basler, streaming, server, microscope, db_store, session, web…",
    "In each cgo package, a C file is generated (<code>_cgo_*.c</code>) that wraps every called C function (PylonInitialize, avcodec_find_encoder_by_name…) and is compiled by gcc into an object file.",
    "Everything else (Fyne widgets, pion WebRTC, serial, SQLite driver) is compiled by the Go compiler itself into object files in the build cache <code>~/.cache/go-build</code>.",
    "First build: minutes (gocv + fyne are enormous). Rebuilds: seconds — the cache makes unchanged packages skip compilation."
  ],
  inputs: ["source tree", "headers (.h)", "module cache"],
  outputs: ["object files (.o) in build cache"],
  files: ["~/.cache/go-build/…"],
  cmds: [{label:"terminal", code:"go build -o livecontrol ./cmd"}]
},
{
  title: "Linking", sub: "combine objects + resolve symbols", tools: ["linker (ld via gcc)"],
  what: "All object files are combined into one executable. Because CGO is active, Go switches from its internal linker to the <strong>system linker</strong> (gcc → collect2 → ld). It links <code>-lpylonc -lpylonbase -lpylonutility -lavcodec -lswscale -lavutil</code> plus everything GoCV/Fyne requested.",
  why: "Calls like <code>PylonInitialize()</code> have no body in your object files — the linker must bind them to the real code in the .so libraries, and record in the binary which libraries the loader must supply at runtime.",
  internals: [
    `For each <code>-lpylonc</code>, the linker opens <code>/opt/pylon/lib/libpylonc.so</code>, reads its ${soname} — <code>libpylonc.so.10</code> — and records <em>that</em> name in DT_NEEDED.`,
    "<code>-Wl,-rpath,/opt/pylon/lib</code> becomes the RUNPATH entry of the executable (Ubuntu gcc defaults to new-dtags → RUNPATH, not RPATH).",
    "Ubuntu's default <code>--as-needed</code> drops unused libraries — that's why <code>-lpylonutility</code> is in your flags but <em>not</em> in DT_NEEDED (libpylonc pulls it in itself).",
    "The embedded web UI (embed.FS) becomes plain data linked into the binary."
  ],
  inputs: ["object files", "shared libraries (.so)"],
  outputs: ["livecontrol — one ELF file"],
  files: ["./livecontrol"],
  cmds: []
},
{
  title: "Linux Executable", sub: "livecontrol — 49 MB ELF, x86-64", tools: ["file"],
  what: "The finished program: <code>ELF 64-bit LSB executable, x86-64, dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2, with debug_info, not stripped</code>. 49 MB; 35 MB after strip. The doctor's web UI is inside it.",
  why: "This single file is your deliverable. Everything else in deployment is about making sure it finds its 22 required libraries and its INPUT/ config on the target machine.",
  internals: [
    `Dynamically linked = it will ask the ${loader} at startup for its libraries (list in Section E).`,
    "<code>debug_info</code> present = crash backtraces have function names. Strip it for shipping if you don't need them.",
    "Linux's kernel recognizes the ELF magic bytes (\\x7fELF) on execve and hands control to the interpreter."
  ],
  inputs: ["linker output"],
  outputs: ["runnable ./livecontrol"],
  files: ["./livecontrol"],
  cmds: [{label:"terminal", code:"file livecontrol"}]
},
{
  title: "Shared Library Inspection", sub: "ldd + readelf — know what you need", tools: ["ldd", "readelf"],
  what: "Before distributing, list what the binary needs: <code>ldd livecontrol</code> shows all 274 resolved libraries; <code>readelf -d</code> shows the 22 direct DT_NEEDED entries and the RUNPATH.",
  why: "You cannot ship what you haven't enumerated. This step tells you exactly which runtime packages the target machine must have — and catches 'not found' breakage before your customer does.",
  internals: [
    "ldd actually runs the program with <code>LD_TRACE_LOADED_OBJECTS=1</code> — the loader itself prints the resolution table.",
    `readelf reads the ${elfsec} directly (static analysis — safer on untrusted binaries).`,
    `The 22 direct entries pull a ${transitive} closure of 274 files (~341 MB) — mostly OpenCV's Qt5/GStreamer/GDAL chain.`
  ],
  inputs: ["livecontrol"],
  outputs: ["dependency report"],
  files: [],
  cmds: [{label:"terminal", code:"ldd livecontrol | grep 'not found'   # must print nothing\nreadelf -d livecontrol | grep -E 'NEEDED|RUNPATH'"}]
},
{
  title: "Runtime Library Bundling", sub: "strategy decision — what ships with the app", tools: ["cp", "apt"],
  what: "Decide how the target machine obtains the .so files. <strong>Recommended for Live-Control: do not bundle the 274-file closure</strong> — instead require Ubuntu 24.04's own runtime packages (they already contain OpenCV/FFmpeg/GL) plus the official Pylon .deb. Optionally bundle only the Pylon libs with patchelf.",
  why: "Copying all .so files is a false friend: ~341 MB, duplicates glibc-adjacent libraries, breaks security updates, and conflicts with system copies. Ubuntu's OpenCV/FFmpeg SONAMEs match your binary exactly — use the system's.",
  internals: [
    "Strategy A (recommended): <code>.deb</code> with <code>Depends:</code> on <code>libopencv-*</code>, <code>libavcodec60</code>… + install Pylon .deb separately (Basler's license terms; not in Ubuntu repos).",
    "Strategy B (fully self-contained): copy the 6 Pylon libraries into <code>lib/</code> beside the binary and set <code>RUNPATH=$ORIGIN/lib</code> with patchelf — works without installing Pylon, but you lose the udev rules and PylonViewer tooling.",
    "What you should <em>never</em> copy blindly: libc.so.6, libstdc++.so.6, ld-linux — matching these to the target system is the system's job."
  ],
  inputs: ["dependency report"],
  outputs: ["distribution strategy chosen"],
  files: [],
  cmds: []
},
{
  title: "RPATH / RUNPATH Config", sub: "bake the search path into the binary", tools: ["patchelf", "readelf"],
  what: "Your binary already carries <code>RUNPATH = /opt/pylon/lib</code> — put there by the cgo flag <code>-Wl,-rpath,/opt/pylon/lib</code>. If you bundle Pylon libs beside the binary instead, change it to <code>$ORIGIN/lib</code> with patchelf.",
  why: "The loader needs to find <code>libpylonc.so.10</code>, which lives outside the standard library dirs. RUNPATH is the self-contained, env-variable-free way to point at it.",
  internals: [
    "$ORIGIN = the directory of the executable itself — makes the bundle relocatable (copy the folder anywhere, it still works).",
    "RUNPATH is searched <em>after</em> LD_LIBRARY_PATH and applies only to direct dependencies (see Section E for the full search ladder).",
    "Pylon's own libraries carry <code>RUNPATH=$ORIGIN</code>, so they find each other inside /opt/pylon/lib."
  ],
  inputs: ["livecontrol"],
  outputs: ["livecontrol with final RUNPATH"],
  files: ["./livecontrol"],
  cmds: [{label:"terminal", code:"patchelf --print-rpath livecontrol\n## /opt/pylon/lib"}]
},
{
  title: "Distribution Folder", sub: "binary + config + launcher", tools: ["mkdir/cp"],
  what: "Assemble the folder you actually hand over: <code>livecontrol</code>, the launcher script, and <code>INPUT/data_move.json</code> (per-machine calibration).",
  why: "The binary alone is not enough — the microscope config is machine-specific, and current code resolves <code>INPUT/</code> relative to the current directory, so a launcher must <code>cd</code> (or set INPUT_FOLDER) correctly.",
  internals: [
    "The launcher exports INPUT_FOLDER / DATA_FOLDER — variables your code already supports — so the app works from any working directory and keeps runtime writes in a user-writable place.",
    "data_move.json is calibration data: each instrument gets its own values; never bake it into the binary."
  ],
  inputs: ["livecontrol", "INPUT/data_move.json"],
  outputs: ["dist/live-control/ folder"],
  files: ["dist/live-control/livecontrol", "dist/live-control/run-livecontrol.sh", "dist/live-control/INPUT/data_move.json"],
  cmds: []
},
{
  title: ".deb Package", sub: "dpkg-deb builds the installable archive", tools: ["dpkg-deb"],
  what: "Wrap the distribution folder into a Debian package: a payload tree (where files go on the target) plus <code>DEBIAN/control</code> metadata with a <code>Depends:</code> list naming the runtime packages.",
  why: "A .deb gives you: automatic dependency resolution via apt, clean install/uninstall/upgrade through dpkg's database, optional menu entry, and a professional install experience for the hospital IT staff.",
  internals: [
    "The payload is tar'd, compressed (zstd by default), and prefixed with <code>debian-binary</code> and control archives — that's all a .deb file is.",
    "<code>Depends:</code> uses real Ubuntu 24.04 package names (libopencv-core406t64, libavcodec60, libx264-164, libgl1…).",
    "Pylon can't be a normal dependency (not in Ubuntu's repos) — the .deb's README/postinst tells the user to install the Basler package first."
  ],
  inputs: ["distribution folder"],
  outputs: ["live-control_1.0.0_amd64.deb"],
  files: ["live-control_1.0.0_amd64/DEBIAN/control", "…/opt/live-control/…"],
  cmds: [{label:"terminal", code:"dpkg-deb --build --root-owner-group live-control_1.0.0_amd64"}]
},
{
  title: "Install on Another Machine", sub: "apt resolves, dpkg unpacks", tools: ["apt", "dpkg"],
  what: "On the target Ubuntu 24.04 machine: <code>sudo apt install ./live-control_1.0.0_amd64.deb</code> — apt downloads every <code>Depends:</code> package from Ubuntu's servers, then dpkg unpacks your files into <code>/opt/live-control/</code> and runs postinst. The Pylon .deb is installed the same way.",
  why: "This is the difference between 'works on my machine' and deployable software: the target gets exactly the libraries your binary's SONAMEs require, at compatible versions.",
  internals: [
    "apt reads control's Depends, resolves the graph against the repo index, downloads, then calls dpkg for each package in dependency order.",
    "dpkg unpacks data.tar.zst, runs postinst, records the file list in /var/lib/dpkg/status.",
    "Everything the deployment machine needs is a <em>runtime</em> library — no compiler, no headers, no Go."
  ],
  inputs: [".deb file", "pylon .deb"],
  outputs: ["installed app on target machine"],
  files: ["/opt/live-control/…"],
  cmds: []
},
{
  title: "Run Live-Control", sub: "loader resolves 22 libraries → app boots", tools: ["dynamic loader"],
  what: `The user launches <code>/opt/live-control/run-livecontrol.sh</code>. The kernel execve's the ELF, the ${loader} resolves all 22 DT_NEEDED libraries (Pylon via RUNPATH, the rest via the ldconfig cache), and the app boots: Fyne window, Pylon init, camera auto-connect, SQLite DB, web server on :8082.`,
  why: "This is the moment everything above was for. If any library is missing you get the classic <em>“error while loading shared libraries”</em> — Section E teaches you to diagnose it in seconds.",
  internals: [
    "Order: shell → execve → kernel maps ELF → starts interpreter <code>/lib64/ld-linux-x86-64.so.2</code> → loader maps 274 libs, applies relocations → Go runtime init → main() → app.Run().",
    "First launch on a fresh machine: verify the login row exists in microscope.db (sqlite3 INSERT, README §4.10).",
    "Doctor's browser connects to <code>http://&lt;instrument-ip&gt;:8082</code> — note the actual bound port from app.go."
  ],
  inputs: ["installed app", "hardware: Basler camera, /dev/ttyACM0, display"],
  outputs: ["running microscope control system"],
  files: [],
  cmds: [{label:"terminal", code:"/opt/live-control/run-livecontrol.sh"}]
},
];

function renderFlow() {
  const chart = $("#flowChart");
  let html = "";
  FLOW.forEach((st, i) => {
    if (i > 0) html += `<div class="flow-arrow" title="${esc(st.title)}"></div>`;
    html += `<div class="flow-node" data-i="${i}">
      <div class="fn-num">STAGE ${String(i + 1).padStart(2, "0")}</div>
      <div class="fn-title">${esc(st.title)}</div>
      <div class="fn-sub">${esc(st.sub)}</div>
      <div class="fn-tools">${st.tools.map(t => `<span class="tool-chip">${esc(t)}</span>`).join("")}</div>
    </div>`;
  });
  chart.innerHTML = html;

  const detail = $("#flowDetail");
  let cur = -1;
  function show(i) {
    cur = i;
    $$(".flow-node", chart).forEach(n => n.classList.toggle("active", +n.dataset.i === i));
    const st = FLOW[i];
    detail.innerHTML = `
      <div class="fd-head"><span class="fd-stage">STAGE ${String(i + 1).padStart(2, "0")}</span>
        <h3 class="fd-title">${esc(st.title)}</h3></div>
      <div class="fd-io">
        <div class="io-box in"><span class="io-label">Input — what this stage consumes</span>
          <ul>${st.inputs.map(x => `<li>${x}</li>`).join("")}</ul></div>
        <div class="io-box out"><span class="io-label">Output — what it produces</span>
          <ul>${st.outputs.map(x => `<li>${x}</li>`).join("")}</ul></div>
      </div>
      <div class="fd-block"><h5>What we are doing</h5><p>${st.what}</p></div>
      <div class="fd-block"><h5>Why</h5><p>${st.why}</p></div>
      <div class="fd-block"><h5>What happens internally</h5><ul>${st.internals.map(x => `<li>${x}</li>`).join("")}</ul></div>
      ${st.files.length ? `<div class="fd-block"><h5>Files created / modified</h5>
        <div class="pill-row">${st.files.map(f => `<span class="pill">${esc(f)}</span>`).join("")}</div></div>` : ""}
      ${st.cmds.map(c => codeBlock(c.code, c.label)).join("")}`;
    renderFlowNav(i);
  }
  $$(".flow-node", chart).forEach(n => n.addEventListener("click", () => show(+n.dataset.i)));
  function renderFlowNav(i) {
    $("#flowNav").innerHTML = `
      <button id="flowPrev" ${i === 0 ? "disabled" : ""}>← previous stage</button>
      <button id="flowNext" ${i === FLOW.length - 1 ? "disabled" : ""}>next stage →</button>
      <span class="pill" style="align-self:center">${i + 1} / ${FLOW.length}</span>`;
    $("#flowPrev")?.addEventListener("click", () => show(Math.max(0, i - 1)));
    $("#flowNext")?.addEventListener("click", () => show(Math.min(FLOW.length - 1, i + 1)));
  }
  show(0);
}

/* ============================================================
   6. SECTION B: DEEP-DIVE STEPPER ("What happens when…")
   ============================================================ */

const DEEP_DIVE = [
{
  chip: "go build -o livecontrol ./cmd",
  cmd: "go build -o livecontrol ./cmd",
  note: "The single most important command of this project. (Your example used ./cmd/live-control — in the real repo the package lives directly in ./cmd, so the path is ./cmd.)",
  steps: [
    { title: "Go reads the source code", text: `The go tool starts at the package you named — <code>./cmd</code> — parses <code>cmd/main.go</code>, sees <code>import "github.com/live-control/internal/app"</code>, loads that package, and keeps walking: gui, camera/basler, streaming, server, microscope, db_store, session, web… until the whole graph (~50 files + all external modules) is loaded. Modules come from the cache <code>~/go/pkg/mod</code>, versions verified against <code>go.sum</code>.` },
    { title: "Go compiles the code", text: `Each package is type-checked and compiled to machine code (through Go's SSA backend). Results are stored as object files in <code>~/.cache/go-build</code> — untouched packages are skipped on later builds, which is why your rebuilds take seconds while the first build took minutes.` },
    { title: "CGO invokes the native compiler where needed", text: `Four of your files say <code>import "C"</code> (camera.go, capture.go, features.go, h264encoder.go) — plus GoCV's and Fyne's cgo files. For each, cgo generates C wrapper code, then <strong>GCC 13.3.0</strong> compiles it: <code>gcc … -I/opt/pylon/include -c _cgo_x002.c</code>. This is the moment your <code>#cgo CFLAGS</code>/<code>LDFLAGS</code> are consumed. Without /opt/pylon/include/pylonc/PylonC.h this step fails instantly.` },
    { title: "Linking takes place", text: `Because CGO is active, Go uses the external linker chain: <code>gcc → collect2 → ld</code>. It combines all object files and links against <code>-lpylonc -lpylonbase -lpylonutility -lavcodec -lswscale -lavutil</code> plus the flags GoCV got from <code>pkg-config opencv4</code>. The linker resolves symbols (PylonInitialize, avcodec_find_encoder_by_name…), writes the 22 <code>DT_NEEDED</code> entries, bakes <code>RUNPATH=/opt/pylon/lib</code>, and embeds the web UI data (embed.FS).` },
    { title: "The executable is generated", text: `Output: <code>livecontrol</code> — a 49 MB, x86-64, dynamically linked ${elf} with debug info. It contains the Go runtime, all your logic, and the doctor's web page — but <em>not</em> the Pylon/OpenCV/FFmpeg code itself; only promises to load it at runtime (DT_NEEDED).` },
  ]
},
{
  chip: "ldd livecontrol",
  cmd: "ldd livecontrol",
  note: "ldd answers: “which shared libraries does this need, and where would they come from?”",
  steps: [
    { title: "ldd asks the loader, not the file", text: `ldd doesn't parse the ELF itself — it sets <code>LD_TRACE_LOADED_OBJECTS=1</code> and runs the program through the dynamic loader, which prints the resolution table instead of executing main.` },
    { title: "The loader reads DT_NEEDED", text: `It reads your executable's dynamic table: 22 direct entries — libpylonc.so.10, libpylonbase.so.12, libavcodec.so.60, 12× libopencv_*.so.406, libGL.so.1, libwayland-client.so.0, libc, libm, libstdc++, libgcc_s.` },
    { title: "Each library is located in search order", text: `For each name: RUNPATH (<code>/opt/pylon/lib</code> — this is how the Pylon libs are found) → LD_LIBRARY_PATH → ldconfig cache → default dirs. Then the loader recursively loads <em>their</em> dependencies too: libpylonc.so.10 needs GenApi, GCBase… resolved by its own RUNPATH=$ORIGIN inside /opt/pylon/lib.` },
    { title: "The full closure is printed", text: `For your binary: 274 libraries, ~341 MB, one line each: <code>name =&gt; resolved path (load address)</code>. A line ending in <strong>“not found”</strong> is a deployment bug — fix it before shipping.` },
  ]
},
{
  chip: "./livecontrol  (running the app)",
  cmd: "./livecontrol",
  note: "What happens between pressing Enter and the Fyne window appearing.",
  steps: [
    { title: "The shell calls execve()", text: `bash finds the file, checks the execute bit, and asks the kernel to replace itself with that program. The kernel reads the first bytes: <code>\\x7fELF</code> — an ${elf}.` },
    { title: "The kernel reads PT_INTERP", text: `The ELF program headers name the interpreter <code>/lib64/ld-linux-x86-64.so.2</code> — the ${loader}. The kernel maps both your program and the loader into memory and jumps into the loader, not into your code (yet).` },
    { title: "The loader maps 274 libraries", text: `It walks DT_NEEDED recursively, locating each library (RUNPATH → LD_LIBRARY_PATH → ld cache → defaults), maps the needed segments into the address space, and shares physical memory with any other process already using the same library.` },
    { title: "Relocations are applied", text: `Function/data addresses are patched: your call to <code>PylonInitialize</code> gets pointed at the exact memory location where libpylonc.so.10 was mapped. Most function bindings are lazy — resolved on first call.` },
    { title: "Your program starts", text: `Library initializers run, control jumps to the Go runtime bootstrap, which starts the Go scheduler/GC and then calls <code>main()</code> → <code>app.Run()</code>: Fyne window, PylonInitialize, camera connect, SQLite open, HTTP/WebSocket server on :8082.` },
  ]
},
{
  chip: "go mod download",
  cmd: "go mod download",
  note: "Feeding the module cache before an offline build.",
  steps: [
    { title: "go.mod is parsed", text: `Go reads the require block: fyne v2.8.2, gocv v0.31.0, pion/webrtc v4.2.27, gorilla/websocket, go.bug.st/serial, modernc.org/sqlite.` },
    { title: "Versions are resolved (MVS)", text: `Minimal Version Selection picks one version per module satisfying every requirement in the graph — including the ~58 indirect dependencies like go-gl/glfw and pion/*.` },
    { title: "Module zips are downloaded", text: `Each version is fetched (proxy.golang.org by default) and unpacked read-only into <code>~/go/pkg/mod</code>. Your cache is already 2.1 GB — that's why the machine builds without internet.` },
    { title: "Hashes are verified", text: `Every download is checked against <code>go.sum</code>. A mismatch aborts the build — this is Go's protection against silently altered dependencies.` },
  ]
},
{
  chip: "sudo dpkg -i live-control_1.0.0_amd64.deb",
  cmd: "sudo dpkg -i live-control_1.0.0_amd64.deb",
  note: "What installing your package actually does on the target machine.",
  steps: [
    { title: "dpkg reads the control metadata", text: `The .deb is an <code>ar</code> archive: <code>debian-binary</code>, <code>control.tar.zst</code> (metadata + scripts) and <code>data.tar.zst</code> (the payload). dpkg unpacks and parses DEBIAN/control — Package, Version, Architecture, Depends…` },
    { title: "Dependencies are checked", text: `dpkg verifies each <code>Depends:</code> package is installed. If one is missing, dpkg stops with <em>“dependency problems – leaving unconfigured”</em>. (That's why <code>sudo apt install ./file.deb</code> is better — apt downloads the missing ones first.)` },
    { title: "The payload is unpacked", text: `<code>data.tar.zst</code> is extracted at <code>/</code>: <code>/opt/live-control/livecontrol</code>, the launcher, <code>INPUT/data_move.json</code>, the .desktop file. dpkg records every path in its database (<code>/var/lib/dpkg/info/live-control.list</code>).` },
    { title: "postinst runs", text: `The maintainer script executes — prints the dialout-group reminder, reloads udev rules if needed. The package is now in state <em>installed</em> and <code>dpkg -L live-control</code> lists its files.` },
  ]
},
];

function renderDeepDive() {
  const chips = $("#ddChips"), panel = $("#ddPanel");
  chips.innerHTML = DEEP_DIVE.map((d, i) => `<button class="dd-chip" data-i="${i}">${esc(d.chip)}</button>`).join("");
  let timer = null;

  function show(i, step) {
    const d = DEEP_DIVE[i];
    panel.innerHTML = `
      <div class="dd-cmd-display">$ ${esc(d.cmd)}</div>
      <p style="color:var(--text-dim);font-size:13px;margin:0 0 14px">${d.note}</p>
      <div class="dd-steps">
        ${d.steps.map((s, j) => `
        <div class="dd-step ${j === step ? "current" : ""}" data-j="${j}">
          <span class="dd-step-num">${j + 1}</span>
          <span class="dd-step-title">${s.title}</span>
          <div class="dd-step-text">${s.text}</div>
        </div>`).join("")}
      </div>
      <div class="dd-controls">
        <button class="dd-prev" ${step === 0 ? "disabled" : ""}>← prev</button>
        <button class="dd-next" ${step === d.steps.length - 1 ? "disabled" : ""}>next →</button>
        <div class="dd-dots">${d.steps.map((_, j) => `<span class="dd-dot ${j === step ? "on" : ""}" data-j="${j}"></span>`).join("")}</div>
        <button class="dd-play">${timer ? "❚❚ pause" : "▶ auto-play"}</button>
        <span class="pill" style="margin-left:auto">step ${step + 1}/${d.steps.length}</span>
      </div>`;
    $$(".dd-chip", chips).forEach(c => c.classList.toggle("active", +c.dataset.i === i));

    const nav = (delta) => show(i, Math.min(d.steps.length - 1, Math.max(0, step + delta)));
    panel.querySelector(".dd-prev").onclick = () => { stopPlay(); nav(-1); };
    panel.querySelector(".dd-next").onclick = () => { stopPlay(); nav(1); };
    $$(".dd-dot", panel).forEach(dt => dt.onclick = () => { stopPlay(); show(i, +dt.dataset.j); });

    function stopPlay() { if (timer) { clearInterval(timer); timer = null; } }
    panel.querySelector(".dd-play").onclick = () => {
      if (timer) { stopPlay(); renderDeepDiveShow(i, step); return; }
      timer = setInterval(() => {
        if (step >= d.steps.length - 1) { stopPlay(); renderDeepDiveShow(i, 0); return; }
        step++; renderDeepDiveShow(i, step, true);
      }, 3500);
      renderDeepDiveShow(i, step, true);
    };
  }
  function renderDeepDiveShow(i, step, keep) { show(i, step); if (keep) panel.querySelector(".dd-play").classList.add("playing"); }
  $$(".dd-chip", chips).forEach(c => c.addEventListener("click", () => show(+c.dataset.i, 0)));
  show(0, 0);
}

/* ============================================================
   7. SECTION B: COMMAND CARDS
   ============================================================ */

const CMDS = [
/* ---------- toolchain ---------- */
{
  tab: "toolchain", title: "Check the Go toolchain", cmd: "go version", verified: true,
  purpose: `Confirms a Go toolchain ≥ 1.26.4 (the version your <code>go.mod</code> requires) is on PATH. Your machine: <strong>go1.27.3 linux/amd64</strong> — already satisfied.`,
  args: [["go", "the Go toolchain driver — the same command that runs build, run, mod, test"], ["version", "prints toolchain version and platform (linux/amd64)"]],
  output: `go version go1.27.3 linux/amd64`,
  outputLabel: "real output from your machine",
  verify: "Version ≥ 1.26.4 and platform linux/amd64.",
  internal: ["Prints the toolchain's own version, GOOS/GOARCH it was built for, and commit hash."],
  errors: [
    { e: "go: command not found", f: "Go is not installed or not on PATH. Install: <code>sudo apt install -y golang-go</code> (Ubuntu 24.04 ships Go 1.22 — too old!) or better, download the current tarball from <strong>go.dev/dl</strong> and add <code>/usr/local/go/bin</code> to PATH: <code>export PATH=$PATH:/usr/local/go/bin</code> in ~/.bashrc." },
  ]
},
{
  tab: "toolchain", title: "Check CGO-related Go settings", cmd: "go env CGO_ENABLED CC CXX GOOS GOARCH", verified: true,
  purpose: `Shows whether ${cgo} is enabled and which C compilers Go will use. CGO must be <strong>enabled</strong> for Live-Control (Pylon, FFmpeg, GoCV, Fyne all need it).`,
  args: [["go env", "prints one Go environment variable per argument"], ["CGO_ENABLED", "1 = Go may compile packages that use <code>import \"C\"</code> (default 1 when GCC is present)"], ["CC / CXX", "the C / C++ compilers cgo invokes (gcc, g++)"], ["GOOS / GOARCH", "target OS and CPU — linux/amd64 for the instrument PCs"]],
  output: `1
gcc
g++
linux
amd64`,
  outputLabel: "real output from your machine",
  verify: "CGO_ENABLED must print 1. If it prints 0, run <code>go env -w CGO_ENABLED=1</code>.",
  internal: ["go env reads the effective configuration: environment → go env -w overrides → built-in defaults."],
  errors: [
    { e: "build fails with: C source files not allowed when not using cgo", f: "CGO_ENABLED is 0 — fix with <code>go env -w CGO_ENABLED=1</code> (and make sure gcc is installed). <strong>Do not set CGO_ENABLED=0</strong> for this project; it cannot build without cgo." },
  ]
},
{
  tab: "toolchain", title: "Install GCC, make & pkg-config", cmd: "sudo apt update && sudo apt install -y build-essential pkg-config", verified: "partial",
  purpose: `Installs the C/C++ toolchain that CGO drives: <strong>gcc 13.3.0</strong>, g++, make, libc dev headers — plus <strong>pkg-config</strong>, which GoCV uses to find OpenCV.`,
  args: [["sudo", "run as administrator — writing to system dirs requires root"], ["apt update", "refresh the catalog of available packages/versions from Ubuntu's servers"], ["apt install", "download + unpack + configure packages"], ["-y", "answer yes to prompts (unattended)"], ["build-essential", "meta-package = gcc + g++ + make + libc6-dev + dpkg-dev"], ["pkg-config", "library metadata lookup tool (reads .pc files)"]],
  output: `## …
Setting up build-essential (12.10ubuntu1) …
Setting up pkg-config (1.8.1-1.1build2) …`,
  outputLabel: "expected output (already installed on your machine)",
  verify: "<code>gcc --version</code> → gcc 13.3.0; <code>pkg-config --version</code> prints a number.",
  internal: ["apt resolves the dependency graph, downloads .debs, hands them to dpkg, which unpacks them and runs their postinst scripts."],
  errors: [
    { e: "E: Unable to locate package build-essential", f: "Run <code>sudo apt update</code> first; check your network/sources." },
    { e: "cgo: C compiler \"gcc\" not found … exec: \"gcc\": executable file not found", f: "GCC missing — this exact command installs it." },
  ]
},
{
  tab: "toolchain", title: "Install Fyne's X11/OpenGL dev headers", cmd: "sudo apt install -y libgl1-mesa-dev libx11-dev libxcursor-dev libxrandr-dev libxinerama-dev libxi-dev libxxf86vm-dev xorg-dev", verified: "partial",
  purpose: `Fyne renders windows through GLFW + ${opengl}. Compiling it needs the X11 and GL development headers on the build machine. (All of these are already present on your PC.)`,
  args: [["libgl1-mesa-dev", "OpenGL headers + libGL.so link symlink"], ["libx11-dev", "X11 protocol headers (libX11.so)"], ["libxcursor/xrandr/xinerama/xi/xxf86vm-dev", "window cursor, monitor resizing, multi-monitor, raw input, vidmode — all used by GLFW"], ["xorg-dev", "bundle of the full X11 development stack"]],
  output: `Setting up libgl1-mesa-dev (25.2.8…) …`,
  outputLabel: "expected output",
  verify: "<code>ls /usr/lib/x86_64-linux-gnu/libX11.so</code> exists.",
  internal: ["-dev packages place headers in /usr/include and library symlinks (libX11.so → libX11.so.6) in /usr/lib/x86_64-linux-gnu — the linker needs the .so symlink, the loader the versioned file."],
  errors: [
    { e: "fatal error: X11/Xlib.h: No such file or directory", f: "libx11-dev missing — exactly what this command installs." },
  ]
},
/* ---------- native ---------- */
{
  tab: "native", title: "Install OpenCV development package", cmd: "sudo apt install -y libopencv-dev", verified: "partial",
  purpose: `Installs <strong>OpenCV 4.6.0</strong> — the exact major.minor your GoCV <strong>v0.31.0</strong> expects — as headers, .so links and .pc files. GoCV's autofocus scoring, overview capture and image saving compile against it.`,
  args: [["libopencv-dev", "meta-package: all OpenCV 4 modules' headers + link files + /usr/lib/x86_64-linux-gnu/pkgconfig/opencv4.pc"]],
  output: `Setting up libopencv-dev (4.6.0+dfsg-13.1ubuntu1) …`,
  outputLabel: "real package version on Ubuntu 24.04",
  verify: "<code>pkg-config --modversion opencv4</code> → 4.6.0.",
  internal: ["The .pc file is what GoCV's cgo directive executes at build time to obtain <code>-I/usr/include/opencv4 -lopencv_core …</code> for GCC."],
  errors: [
    { e: "Package 'libopencv-dev' has no installation candidate (or 4.5.x installed)", f: "You are not on Ubuntu 24.04. GoCV v0.31 needs 4.6.x — either build OpenCV 4.6 from source or match the gocv version to the distro's OpenCV." },
  ]
},
{
  tab: "native", title: "Install FFmpeg development libraries", cmd: "sudo apt install -y libavcodec-dev libavutil-dev libswscale-dev", verified: "partial",
  purpose: `Installs the headers + link files for the three FFmpeg libraries your <code>h264encoder.go</code> links: <code>-lavcodec -lswscale -lavutil</code>. Version on your machine: <strong>FFmpeg 6.1.1</strong>. libx264 (the actual H.264 encoder inside libavcodec) comes in automatically as the runtime package <code>libx264-164</code>.`,
  args: [["libavcodec-dev", "libavcodec headers + libavcodec.so symlink (encode/decode API — avcodec_find_encoder_by_name)"], ["libavutil-dev", "common utilities (AVFrame, AVDictionary, error codes)"], ["libswscale-dev", "image scaling/colorspace conversion (BGR8→YUV420P)"]],
  output: `Setting up libavcodec-dev:amd64 (7:6.1.1-3ubuntu5) …`,
  outputLabel: "expected output",
  verify: "<code>pkg-config --modversion libavcodec</code> → 60.31.102.",
  internal: ["README §5.2 mentions a package called libffmpeg-dev — that package does not exist on Ubuntu 24.04; these three are the real names (verified against your system)."],
  errors: [
    { e: "fatal error: libavcodec/avcodec.h: No such file or directory", f: "libavcodec-dev missing — this command installs it." },
    { e: "cannot find -lavcodec", f: "The -dev package is missing (only the runtime lib is installed) — same fix." },
  ]
},
{
  tab: "native", title: "Install the Basler Pylon SDK", cmd: "sudo apt install ./pylon_26.08.1.deb  # downloaded from baslerweb.com", verified: "partial",
  purpose: `Installs the Pylon Camera Software Suite to <strong>/opt/pylon</strong> — the exact location your <code>#cgo</code> flags expect. On your machine: <strong>pylon 26.08.1-deb0</strong>, providing libpylonc.so (the C API), libpylonbase, libpylonutility, GenApi/GCBase and the pylonviewer tool.`,
  args: [["sudo apt install ./pylon…deb", "installs a <em>local</em> .deb file (the ./ prefix is mandatory — otherwise apt searches the repositories for a package literally named 'pylon_26.08.1.deb')"], ["(tar.gz variant)", "<code>tar -xzf pylon_*.tar.gz -C /tmp &amp;&amp; sudo /tmp/pylon*/setup-usb.sh</code> for USB camera udev rules"]],
  output: `Setting up pylon (26.08.1-deb0) …`,
  outputLabel: "real output from your machine's history",
  verify: `<code>ls /opt/pylon/include/pylonc/PylonC.h</code> exists · <code>ls /opt/pylon/lib/libpylonc.so</code> exists · <code>dpkg -l pylon</code> shows ii.`,
  internal: ["The package also installs <code>/etc/udev/rules.d/69-basler-cameras.rules</code> (USB camera device permissions) and /etc/profile.d scripts that export pylon paths for interactive shells."],
  errors: [
    { e: "unable to locate package pylon_26.08.1.deb", f: "You forgot the <code>./</code> prefix — apt is looking in the online repos. Use <code>sudo apt install ./pylon_….deb</code> or <code>sudo dpkg -i pylon_….deb</code>." },
    { e: "Build error: pylonc/PylonC.h: No such file or directory", f: "Pylon not installed at /opt/pylon (or moved) — reinstall, or adjust the <code>#cgo CFLAGS: -I/opt/pylon/include</code> path in camera.go/capture.go/features.go." },
  ]
},
/* ---------- modules ---------- */
{
  tab: "modules", title: "Download the Go dependencies", cmd: "go mod download", verified: true,
  purpose: `Fetches every module in <code>go.mod</code>/<code>go.sum</code> into <code>~/go/pkg/mod</code>. On your machine the cache (2.1 GB) is already complete — the command is a no-op and <strong>the build needs no internet</strong>.`,
  args: [["go mod", "module maintenance subcommands"], ["download", "download sources for all modules named in the build list"]],
  output: `## (no output — everything already cached)`,
  verify: "<code>ls ~/go/pkg/mod</code> shows fyne.io, gocv.io, github.com… directories.",
  internal: ["Resolves the module graph, downloads .zip per module@version via the module proxy, verifies go.sum hashes, unpacks read-only into the module cache."],
  errors: [
    { e: "dial tcp: lookup proxy.golang.org: no such host", f: "No internet on a fresh machine — copy the cache (<code>~/go/pkg/mod</code>) from this PC, or use <code>GOPROXY=off go build</code> once cached." },
  ]
},
/* ---------- build ---------- */
{
  tab: "build", title: "Build the executable", cmd: "go build -o livecontrol ./cmd", verified: true,
  purpose: `Compiles and links Live-Control into <strong>./livecontrol</strong> — the 49 MB ELF executable. <em>Uses the interactive walkthrough at the top of this section to see the five internal phases.</em>`,
  args: [["go", "the toolchain driver"], ["build", "compile + link (contrast with <code>go run</code>, which builds to a temp dir and immediately executes — that's what your run.sh does)"], ["-o livecontrol", "output file name; default would be the package dir name (cmd → ./cmd)"], ["./cmd", "the package to build — the directory containing main.go"]],
  output: `## (silence is success — no output, exit code 0)
## then:
ls -lh livecontrol
-rwxrwxr-x 1 medprime medprime 49M Dec 17 22:34 livecontrol`,
  outputLabel: "real output from your machine",
  verify: "<code>file livecontrol</code> prints ELF 64-bit executable, dynamically linked. <code>./livecontrol</code> starts (needs a display for the GUI).",
  internal: ["1. load package graph · 2. compile Go → object files (cache) · 3. cgo → GCC compiles C glue with your #cgo flags · 4. external link (gcc→ld): resolves symbols, writes 22 DT_NEEDED + RUNPATH /opt/pylon/lib, embeds web UI · 5. emit livecontrol."],
  errors: [
    { e: "fatal error: pylonc/PylonC.h: No such file or directory", f: "Pylon SDK missing at /opt/pylon (stage 3 above)." },
    { e: "cgo: C compiler \"gcc\" not found", f: "build-essential not installed." },
    { e: "fatal error: X11/Xlib.h / GL/gl.h: No such file", f: "Fyne's X11/GL dev headers missing (toolchain tab)." },
    { e: "cannot find -lopencv_core / undefined opencv symbols", f: "libopencv-dev missing or a different OpenCV version than GoCV v0.31 expects (needs 4.6.x)." },
    { e: "go: go.mod requires go &gt;= 1.26.4", f: "Toolchain too old — install a newer Go from go.dev/dl." },
  ]
},
/* ---------- inspect ---------- */
{
  tab: "inspect", title: "Identify the binary format", cmd: "file livecontrol", verified: true,
  purpose: `Confirms the output really is a Linux executable and — crucially — that it is <strong>dynamically linked</strong>, so you know runtime libraries must be provided.`,
  args: [["file", "reads magic bytes and prints the file type — safe, non-executing inspection"], ["livecontrol", "the file to identify"]],
  output: `livecontrol: ELF 64-bit LSB executable, x86-64, version 1 (SYSV),
dynamically linked, interpreter /lib64/ld-linux-x86-64.so.2,
BuildID[sha1]=332664a7…, for GNU/Linux 3.2.0,
with debug_info, not stripped`,
  outputLabel: "real output from your machine",
  verify: "You want to see: ELF 64-bit, x86-64 (matching the target PCs), dynamically linked.",
  internal: ["<code>dynamically linked</code> + the named interpreter = the kernel will start ld-linux first. <code>with debug_info, not stripped</code> = crash traces keep symbol names; <code>strip livecontrol</code> → 35 MB."],
  errors: []
},
{
  tab: "inspect", title: "List runtime library dependencies", cmd: "ldd livecontrol", verified: true,
  purpose: `The deployment checklist command. Shows every ${sharedlib} the loader would load — 274 entries for your binary — and, most importantly, any <strong>“not found”</strong> lines.`,
  args: [["ldd", "runs the binary through the dynamic loader in trace mode (LD_TRACE_LOADED_OBJECTS)"], ["livecontrol", "the ELF to inspect"]],
  output: `linux-vdso.so.1 (0x…)
libpylonc.so.10 =&gt; /opt/pylon/lib/libpylonc.so.10 (0x…)
libpylonbase.so.12 =&gt; /opt/pylon/lib/libpylonbase.so.12 (0x…)
libavcodec.so.60 =&gt; /lib/x86_64-linux-gnu/libavcodec.so.60 (0x…)
libswscale.so.7 =&gt; /lib/x86_64-linux-gnu/libswscale.so.7 (0x…)
libavutil.so.58 =&gt; /lib/x86_64-linux-gnu/libavutil.so.58 (0x…)
libopencv_highgui.so.406 =&gt; /lib/x86_64-linux-gnu/libopencv_highgui.so.406 (0x…)
   … (12 OpenCV modules, Qt5, GStreamer, …) …
libpylonutility.so.12 =&gt; /opt/pylon/lib/libpylonutility.so.12 (0x…)
libGenApi_gcc_v3_5_Basler_pylon_v1.so =&gt; /opt/pylon/lib/… (0x…)
libx264.so.164 =&gt; /lib/x86_64-linux-gnu/libx264.so.164 (0x…)
/lib64/ld-linux-x86-64.so.2 (0x…)
## 276 lines total = 274 libraries + vdso + interpreter`,
  outputLabel: "real output (excerpted — 276 lines total on your machine)",
  verify: "<code>ldd livecontrol | grep 'not found'</code> must print nothing. Pylon entries resolving to /opt/pylon/lib prove the RUNPATH works.",
  internal: ["Each line: SONAME ⇒ resolved path (load base). The Pylon lines resolve via your baked-in RUNPATH; system lines via the ldconfig cache; libpylonc's own deps (GenApi, GCBase…) via its RUNPATH=$ORIGIN."],
  errors: [
    { e: "libpylonc.so.10 =&gt; not found", f: "Pylon not installed on this machine. Install the Pylon .deb, or bundle the libs + $ORIGIN RUNPATH (Section F)." },
    { e: "not a dynamic executable", f: "You built with CGO_ENABLED=0 — not possible for this project; rebuild normally." },
  ]
},
{
  tab: "inspect", title: "Read the ELF dynamic table", cmd: "readelf -d livecontrol | grep -E 'NEEDED|RUNPATH'", verified: true,
  purpose: `Static inspection: prints the exact ${dt_needed} entries and the baked-in RUNPATH — the <em>direct</em> dependency list (22), as opposed to ldd's full closure (274).`,
  args: [["readelf", "parses ELF structure directly (no execution — safe on untrusted files)"], ["-d", "dump the .dynamic section (library needs, RUNPATH, init pointers…)"], ["grep -E 'NEEDED|RUNPATH'", "filter to the tags we care about"]],
  output: `(NEEDED) Shared library: [libpylonc.so.10]
(NEEDED) Shared library: [libpylonbase.so.12]
(NEEDED) Shared library: [libavcodec.so.60]
(NEEDED) Shared library: [libswscale.so.7]
(NEEDED) Shared library: [libavutil.so.58]
(NEEDED) Shared library: [libwayland-client.so.0]
(NEEDED) Shared library: [libopencv_highgui.so.406]
   … (11 more OpenCV modules) …
(NEEDED) Shared library: [libGL.so.1]
(NEEDED) Shared library: [libm.so.6]
(NEEDED) Shared library: [libstdc++.so.6]
(NEEDED) Shared library: [libgcc_s.so.1]
(NEEDED) Shared library: [libc.so.6]
(RUNPATH) Library runpath: [/opt/pylon/lib]`,
  outputLabel: "real output from your machine (abridged)",
  verify: "22 NEEDED lines + one RUNPATH. Note: libpylonutility is absent — --as-needed dropped it; libpylonc.so.10 loads it itself.",
  internal: ["These tags are exactly what the loader consumes at startup. -lpylonc pointed at libpylonc.so, whose ${soname} is libpylonc.so.10 — that's the name recorded here."],
  errors: []
},
{
  tab: "inspect", title: "Find which package owns a library", cmd: "dpkg -S /lib/x86_64-linux-gnu/libavcodec.so.60", verified: true,
  purpose: `Reverse lookup: “which Ubuntu package provides this .so?” — this is how you build the <code>Depends:</code> list for the .deb in Section F.`,
  args: [["dpkg -S", "search dpkg's installed-file database (S = search owner)"], ["path of a .so", "the file you saw in ldd output"]],
  output: `libavcodec60:amd64: /usr/lib/x86_64-linux-gnu/libavcodec.so.60`,
  outputLabel: "real output from your machine",
  verify: "A package name is printed → put it into your .deb's Depends.",
  internal: ["dpkg scans /var/lib/dpkg/info/*.list — every installed package records its file paths there."],
  errors: [
    { e: "dpkg-query: no path found matching pattern …", f: "The file isn't from any package — e.g. it lives in /opt/pylon (Basler's own package names it 'pylon') or was manually copied." },
  ]
},
/* ---------- rpath ---------- */
{
  tab: "rpath", title: "Install patchelf", cmd: "sudo apt install -y patchelf", verified: false,
  purpose: `patchelf edits ELF metadata after the fact — the tool for changing RUNPATH when you bundle libraries beside the executable. <strong>Not yet installed on your machine</strong> (checked: candidate 0.18.0-1.1build1).`,
  args: [["patchelf", "small utility to inspect/patch ELF headers: SONAME, RPATH, interpreter"], ["(apt install)", "installs it from the Ubuntu repo"]],
  output: `Setting up patchelf (0.18.0-1.1build1) …`,
  outputLabel: "expected output",
  verify: "<code>patchelf --version</code>.",
  internal: ["Rewrites the .dynamic section entries in place — the same tags readelf shows."],
  errors: []
},
{
  tab: "rpath", title: "Check / set the RUNPATH", cmd: "patchelf --print-rpath livecontrol", verified: true,
  purpose: `Reads the current library search path baked into the binary — your project prints <code>/opt/pylon/lib</code>, inherited from the cgo <code>-Wl,-rpath</code> flag.`,
  args: [["--print-rpath", "print the DT_RPATH/DT_RUNPATH value"]],
  output: `/opt/pylon/lib`,
  outputLabel: "real output from your machine",
  verify: "Path exists and contains libpylonc.so.10.",
  internal: ["For the bundled variant you would run: <code>patchelf --set-rpath '\\$ORIGIN/lib:/opt/pylon/lib' livecontrol</code> — single quotes are essential so the shell doesn't expand $ORIGIN."],
  errors: [
    { e: "patchelf: --set-rpath: the $ORIGIN disappears after setting", f: "You used double quotes — the shell replaced $ORIGIN with an empty string. Use single quotes." },
  ]
},
/* ---------- package ---------- */
{
  tab: "package", title: "Assemble the distribution folder", cmd: "mkdir -p dist/live-control/INPUT && cp livecontrol dist/live-control/ && cp INPUT/data_move.json dist/live-control/INPUT/", verified: false,
  purpose: `Creates the minimal hand-over folder: the executable + the per-machine calibration file. The launcher script (Section F) completes it.`,
  args: [["mkdir -p", "create directories including parents (-p: no error if they exist)"], ["cp", "copy — the binary and data_move.json (the one file in INPUT/ the app reads; ws*.jpg are outputs, not inputs)"]],
  output: `dist/live-control/
├── livecontrol
└── INPUT/
    └── data_move.json`,
  outputLabel: "expected result (tree shown with ls -R)",
  verify: "<code>dist/live-control/livecontrol</code> exists and is ~49 MB.",
  internal: ["web/ is NOT copied — it is embedded in the binary (embed.FS). internal/data/microscope.db is created at runtime. INPUT_FOLDER/DATA_FOLDER let the launcher relocate data."],
  errors: []
},
{
  tab: "package", title: "Build the .deb package", cmd: "dpkg-deb --build --root-owner-group live-control_1.0.0_amd64", verified: false,
  purpose: `Packs the package tree (payload + DEBIAN/control) into <code>live-control_1.0.0_amd64.deb</code> — installable with dpkg/apt on the target machine. Full tree and control file in Section F.`,
  args: [["dpkg-deb", "low-level .deb archive builder (what apt/dpkg are clients of)"], ["--build", "create the archive from the directory"], ["--root-owner-group", "stamp all files owner root:group root — otherwise your build user's uid leaks into the package"]],
  output: `dpkg-deb: building package 'live-control' in 'live-control_1.0.0_amd64.deb'.`,
  outputLabel: "expected output",
  verify: "<code>ls -lh live-control_1.0.0_amd64.deb</code>; inspect: <code>dpkg-deb -c live-control_1.0.0_amd64.deb</code> lists contents.",
  internal: ["Creates an ar archive: debian-binary, control.tar (from DEBIAN/), data.tar (payload), compressed with zstd by default."],
  errors: [
    { e: "dpkg-deb: error: parsing file 'DEBIAN/control' …", f: "Malformed control file — check for missing fields (Package/Version/Architecture are mandatory) or leading spaces." },
  ]
},
/* ---------- deploy ---------- */
{
  tab: "deploy", title: "Install on the target machine (recommended)", cmd: "sudo apt install ./live-control_1.0.0_amd64.deb", verified: false,
  purpose: `Installs the package <em>and automatically downloads every runtime dependency</em> listed in <code>Depends:</code> from Ubuntu's repositories — the OpenCV runtime packages, FFmpeg libs, libx264, GL, X11 client libs.`,
  args: [["sudo", "installing system-wide requires root"], ["apt install", "resolves dependencies, then delegates to dpkg"], ["./file.deb", "local file — the ./ is required so apt treats it as a filename, not a package name"]],
  output: `Reading package lists… Done
Building dependency tree… Done
The following additional packages will be installed:
  libopencv-core406t64 libavcodec60 libx264-164 …
Setting up live-control (1.0.0) …`,
  outputLabel: "expected output (excerpted)",
  verify: "<code>dpkg -L live-control</code> lists /opt/live-control/… files; app starts from the launcher.",
  internal: ["apt consults the repo index for each Depends entry, downloads, orders installs, then dpkg unpacks each and runs postinst scripts in order."],
  errors: [
    { e: "E: Unable to locate package ./live-control_1.0.0_amd64.deb", f: "Missing ./ or you're not in the right directory — use the full path: <code>sudo apt install /home/user/Downloads/live-control_….deb</code>." },
  ]
},
{
  tab: "deploy", title: "Install with dpkg directly", cmd: "sudo dpkg -i live-control_1.0.0_amd64.deb", verified: false,
  purpose: `The low-level alternative. Installs the package but does <strong>not</strong> download missing dependencies — useful on offline machines where you bring the .debs yourself.`,
  args: [["dpkg -i", "install a .deb file (i = install)"], ["file.deb", "the package archive"]],
  output: `Selecting previously unselected package live-control.
(Reading database … 194833 files and directories currently installed.)
Preparing to unpack live-control_1.0.0_amd64.deb …
Unpacking live-control (1.0.0) …
Setting up live-control (1.0.0) …`,
  outputLabel: "expected output",
  verify: "<code>dpkg -l live-control</code> shows status <code>ii</code> (installed).",
  internal: ["Same phases as apt — unpack payload, run postinst, record in /var/lib/dpkg — minus dependency resolution."],
  errors: [
    { e: "dpkg: dependency problems prevent configuration of live-control: depends: libavcodec60 …", f: "A Depends package is missing. Either <code>sudo apt -f install</code> afterwards (downloads the missing ones), or prefer <code>sudo apt install ./…deb</code> from the start, or bring all .debs and install them in one dpkg -i command." },
  ]
},
{
  tab: "deploy", title: "Verify the installation", cmd: "dpkg -l live-control && dpkg -L live-control | head -20", verified: false,
  purpose: `Confirms the package is installed (dpkg -l) and lists every file it placed on disk (dpkg -L).`,
  args: [["dpkg -l", "status table: name, version, state (ii = installed)"], ["dpkg -L", "List files owned by the package"]],
  output: `||/ Name           Version      Architecture Description
+++-==============-============-============-===========
ii  live-control   1.0.0        amd64        Microscope live view & control
/opt/live-control
/opt/live-control/livecontrol
/opt/live-control/run-livecontrol.sh
/opt/live-control/INPUT/data_move.json …`,
  outputLabel: "expected output",
  verify: "State ii + the /opt/live-control paths exist.",
  internal: [""],
  errors: []
},
{
  tab: "deploy", title: "Uninstall / remove", cmd: "sudo dpkg -r live-control   # or: sudo apt remove live-control", verified: false,
  purpose: `Removes the package's files. <code>apt remove</code> = same, plus apt bookkeeping. <code>dpkg --purge</code> additionally deletes conffiles (data_move.json).`,
  args: [["dpkg -r", "remove the package (r = remove) — prerm runs first"], ["apt remove", "friendlier: also removes auto-installed no-longer-needed deps with --autoremove"], ["--purge", "also delete conffiles and saved state"]],
  output: `(Reading database … )
Removing live-control (1.0.0) …`,
  outputLabel: "expected output",
  verify: "<code>dpkg -l live-control</code> shows <code>rc</code> after remove (config remains) or nothing after purge.",
  internal: ["Runs the prerm maintainer script, deletes every file in the .list, leaves user data (~/…/INPUT) untouched — by design."],
  errors: []
},
];

const CMD_TABS = [
  { id: "toolchain", label: "1 · Toolchain" },
  { id: "native",    label: "2 · Native deps" },
  { id: "modules",   label: "3 · Go modules" },
  { id: "build",     label: "4 · Build" },
  { id: "inspect",   label: "5 · Inspect" },
  { id: "rpath",     label: "6 · RUNPATH" },
  { id: "package",   label: "7 · Package" },
  { id: "deploy",    label: "8 · Deploy" },
];

function renderCommands() {
  const tabsEl = $("#cmdTabs");
  tabsEl.innerHTML = CMD_TABS.map((t, i) => `<button class="cmd-tab ${i === 0 ? "active" : ""}" data-tab="${t.id}">${t.label}</button>`).join("");
  const list = $("#cmdList");

  function showTab(id) {
    $$(".cmd-tab", tabsEl).forEach(t => t.classList.toggle("active", t.dataset.tab === id));
    const items = CMDS.filter(c => c.tab === id);
    list.innerHTML = items.map((c, idx) => `
    <div class="cmd-card ${idx === 0 ? "open" : ""}">
      <div class="cmd-card-head">
        <span class="cc-num">${String(CMDS.indexOf(c) + 1).padStart(2, "0")}</span>
        <span class="cc-title">${esc(c.title)}</span>
        <span class="cc-cmd">${esc(c.cmd.split("\n")[0])}</span>
        ${c.verified === true ? '<span class="cc-verified" title="Output captured from your actual machine">✔ verified</span>' : ""}
        <span class="cc-chevron">▸</span>
      </div>
      <div class="cmd-card-body">
        <p><strong>What it does:</strong> ${c.purpose}</p>
        ${codeBlock(c.cmd, "terminal")}
        <h4 class="minor">Argument breakdown</h4>
        ${table([["Argument", "Meaning"]].concat(c.args))}
        ${c.output ? `<h4 class="minor">Expected output</h4>${codeBlock(c.output, c.outputLabel || "output", { colorize: true })}` : ""}
        ${c.verify ? `<div class="callout ok"><span class="co-title">How to verify success</span>${c.verify}</div>` : ""}
        ${c.internal.filter(Boolean).length ? `<h4 class="minor">What happens internally</h4>
          <ul style="padding-left:18px">${c.internal.filter(Boolean).map(x => `<li>${x}</li>`).join("")}</ul>` : ""}
        ${c.errors.length ? `<h4 class="minor">Common errors &amp; fixes</h4>${c.errors.map(e => `
          <div class="err-fix"><span class="ef-err">✘ ${esc(e.e)}</span><span class="ef-fix"><b>Fix:</b> ${e.f}</span></div>`).join("")}` : ""}
      </div>
    </div>`).join("");
    $$(".cmd-card-head", list).forEach(head => head.addEventListener("click", () => {
      const card = head.parentElement;
      const wasOpen = card.classList.contains("open");
      $$(".cmd-card", list).forEach(c => c.classList.remove("open"));
      if (!wasOpen) card.classList.add("open");
    }));
  }
  $$(".cmd-tab", tabsEl).forEach(t => t.addEventListener("click", () => showTab(t.dataset.tab)));
  showTab("toolchain");
}

/* ============================================================
   8. SECTION C: ARCHITECTURE
   ============================================================ */

const ARCH_BOXES = {
  "go-src":   { title: "Go source", sub: "cmd/ + internal/ + web/", cls: "src", detail: `<p>All your .go files. CGO is triggered only in the four files with <code>import "C"</code>; everything else is pure Go compiled directly.</p>` },
  "go":       { title: "go build", sub: "toolchain driver", cls: "tool", detail: `<p>Drives the whole pipeline: package loading, Go compilation, invoking cgo/GCC, then the external link. Also manages the module cache and build cache.</p>` },
  "cgo":      { title: "cgo", sub: "Go ⇆ C bridge", cls: "tool", detail: `<p>Reads the <code>import "C"</code> block and its <code>#cgo CFLAGS/LDFLAGS</code> directives, generates a C wrapper file per package, and calls GCC with those exact flags. This is where <code>-I/opt/pylon/include</code> and <code>-lpylonc</code> enter your build.</p>` },
  "gcc":      { title: "GCC 13.3", sub: "C/C++ compiler", cls: "tool", detail: `<p>Compiles the generated C glue into object files — using the headers of Pylon, FFmpeg, OpenCV, X11. Also acts as the link driver at the end (gcc → collect2 → ld).</p>` },
  "hdr-pylon":{ title: "Pylon headers", sub: "/opt/pylon/include/pylonc/PylonC.h", cls: "native", detail: `<p>Declarations of PylonInitialize, PylonEnumerateDevices, PylonDeviceOpen… consumed <em>only at compile time</em>. The deployment machine never needs them.</p>` },
  "hdr-sys":  { title: "System headers", sub: "/usr/include: opencv4, libavcodec, X11, GL", cls: "native", detail: `<p>Provided by the -dev packages (libopencv-dev, libavcodec-dev, libx11-dev…). Together with .so symlinks, these are what “development dependencies” means.</p>` },
  "pkgconf":  { title: "pkg-config", sub: "finds OpenCV flags", cls: "tool", detail: `<p>GoCV runs <code>pkg-config --cflags --libs opencv4</code> at build time to get <code>-I/usr/include/opencv4 -lopencv_core -lopencv_imgproc …</code> — the compiler is told where OpenCV lives without hard-coded paths.</p>` },
  "so-pylon": { title: "Pylon .so", sub: "/opt/pylon/lib/libpylonc.so → SONAME libpylonc.so.10", cls: "native", detail: `<p>The actual camera driver code — used at compile time only to read the ${soname} and verify symbols; the real code is loaded at <em>run time</em> from this path (found via RUNPATH).</p>` },
  "so-sys":   { title: "OpenCV / FFmpeg .so", sub: "/usr/lib/x86_64-linux-gnu/", cls: "native", detail: `<p>System shared libraries. At build: linking records their SONAMEs (libopencv_core.so.406, libavcodec.so.60…). At run: the loader maps them into memory.</p>` },
  "linker":   { title: "linker (ld)", sub: "resolves symbols", cls: "tool", detail: `<p>Merges all object files; writes the 22 DT_NEEDED entries, the RUNPATH /opt/pylon/lib, and embeds the web UI data. Produces the final ELF.</p>` },
  "elf":      { title: "livecontrol", sub: "49 MB ELF executable", cls: "output", detail: `<p>The deliverable. Contains Go runtime + your logic + embedded web UI + the dynamic table that tells the loader what to fetch at startup.</p>` },
  "loader":   { title: "ld-linux", sub: "/lib64/ld-linux-x86-64.so.2", cls: "rt", detail: `<p>The ${loader}. Started by the kernel before your code. Reads DT_NEEDED, finds and maps 274 libraries, applies relocations, then jumps to the Go runtime entry.</p>` },
  "runpath":  { title: "RUNPATH", sub: "/opt/pylon/lib (in the ELF)", cls: "rt", detail: `<p>Your executable's private library search path — the reason it finds Pylon libs without any environment variable. Pylon's own libs additionally use $ORIGIN to find each other.</p>` },
  "ldcache":  { title: "ldconfig cache", sub: "/etc/ld.so.cache", cls: "rt", detail: `<p>Fast index of /lib and /usr/lib libraries — how the loader resolves the 20 system entries (OpenCV, FFmpeg, GL, libc…) in microseconds.</p>` },
  "ldenv":    { title: "LD_LIBRARY_PATH", sub: "env override", cls: "rt", detail: `<p>Extra search dirs, checked between RUNPATH-order steps — handy for quick tests (<code>LD_LIBRARY_PATH=/opt/pylon/lib ./livecontrol</code>) but avoid depending on it in production.</p>` },
};

function renderArch() {
  const tabsEl = $("#archTabs");
  const views = [
    { id: "compile", label: "Compile & link time (build machine)" },
    { id: "runtime", label: "Run time (deployment machine)" },
  ];
  tabsEl.innerHTML = views.map((v, i) => `<button class="arch-tab ${i === 0 ? "active" : ""}" data-v="${v.id}">${v.label}</button>`).join("");
  const content = $("#archContent");

  function renderView(id) {
    let boxes = "";
    if (id === "compile") {
      boxes = `
      <div class="arch-canvas">
        <div class="arch-box src" data-b="go-src"><div class="ab-title">${ARCH_BOXES["go-src"].title}</div><div class="ab-sub">${ARCH_BOXES["go-src"].sub}</div></div>
        <div class="arch-varrow"></div>
        <div class="arch-box tool" data-b="go"><div class="ab-title">${ARCH_BOXES["go"].title}</div><div class="ab-sub">${ARCH_BOXES["go"].sub}</div></div>
        <div class="arch-varrow"></div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center">
          <div class="arch-box tool" data-b="cgo"><div class="ab-title">${ARCH_BOXES["cgo"].title}</div><div class="ab-sub">${ARCH_BOXES["cgo"].sub}</div></div>
          <div class="arch-harrow"></div>
          <div class="arch-box tool" data-b="gcc"><div class="ab-title">${ARCH_BOXES["gcc"].title}</div><div class="ab-sub">${ARCH_BOXES["gcc"].sub}</div></div>
        </div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center">
          <div class="arch-box native" data-b="hdr-pylon"><div class="ab-title">${ARCH_BOXES["hdr-pylon"].title}</div><div class="ab-sub">${ARCH_BOXES["hdr-pylon"].sub}</div></div>
          <div class="arch-box native" data-b="hdr-sys"><div class="ab-title">${ARCH_BOXES["hdr-sys"].title}</div><div class="ab-sub">${ARCH_BOXES["hdr-sys"].sub}</div></div>
          <div class="arch-box tool" data-b="pkgconf"><div class="ab-title">${ARCH_BOXES["pkgconf"].title}</div><div class="ab-sub">${ARCH_BOXES["pkgconf"].sub}</div></div>
        </div>
        <div class="arch-varrow"></div>
        <div class="arch-box tool" data-b="linker"><div class="ab-title">${ARCH_BOXES["linker"].title}</div><div class="ab-sub">${ARCH_BOXES["linker"].sub}</div></div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center">
          <div class="arch-box native" data-b="so-pylon"><div class="ab-title">${ARCH_BOXES["so-pylon"].title}</div><div class="ab-sub">${ARCH_BOXES["so-pylon"].sub}</div></div>
          <div class="arch-box native" data-b="so-sys"><div class="ab-title">${ARCH_BOXES["so-sys"].title}</div><div class="ab-sub">${ARCH_BOXES["so-sys"].sub}</div></div>
        </div>
        <div class="arch-varrow"></div>
        <div class="arch-box output" data-b="elf"><div class="ab-title">${ARCH_BOXES["elf"].title}</div><div class="ab-sub">${ARCH_BOXES["elf"].sub}</div></div>
        <p class="arch-label">compile & link — everything above happens on the build machine</p>
      </div>
      <div class="callout info"><span class="co-title">Reading the diagram</span>
      ${cgo} is the pivot: Go hands the C parts to GCC, GCC consumes the <strong>headers</strong> (to know what exists) and the <strong>.so links</strong> (to know where symbols live), and the linker writes that knowledge into the executable as DT_NEEDED + RUNPATH.</div>`;
    } else {
      boxes = `
      <div class="arch-canvas">
        <div class="arch-box output" data-b="elf"><div class="ab-title">${ARCH_BOXES["elf"].title}</div><div class="ab-sub">${ARCH_BOXES["elf"].sub}</div></div>
        <div class="arch-varrow"></div>
        <div class="arch-box rt" data-b="loader"><div class="ab-title">${ARCH_BOXES["loader"].title}</div><div class="ab-sub">${ARCH_BOXES["loader"].sub}</div></div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center">
          <div class="arch-box rt" data-b="runpath"><div class="ab-title">${ARCH_BOXES["runpath"].title}</div><div class="ab-sub">${ARCH_BOXES["runpath"].sub}</div></div>
          <div class="arch-box rt" data-b="ldcache"><div class="ab-title">${ARCH_BOXES["ldcache"].title}</div><div class="ab-sub">${ARCH_BOXES["ldcache"].sub}</div></div>
          <div class="arch-box rt" data-b="ldenv"><div class="ab-title">${ARCH_BOXES["ldenv"].title}</div><div class="ab-sub">${ARCH_BOXES["ldenv"].sub}</div></div>
        </div>
        <div class="arch-varrow"></div>
        <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;justify-content:center">
          <div class="arch-box native" data-b="so-pylon"><div class="ab-title">${ARCH_BOXES["so-pylon"].title}</div><div class="ab-sub">loaded from /opt/pylon/lib</div></div>
          <div class="arch-box native" data-b="so-sys"><div class="ab-title">${ARCH_BOXES["so-sys"].title}</div><div class="ab-sub">mapped from system dirs</div></div>
        </div>
        <div class="arch-varrow"></div>
        <div class="arch-box src" data-b="go-src"><div class="ab-title">Live-Control runs</div><div class="ab-sub">GUI · camera · WebRTC :8082</div></div>
        <p class="arch-label">run time — everything above happens on the deployment machine</p>
      </div>
      <div class="search-ladder">
        <div class="ladder-step"><span class="ladder-n">1</span><div class="ladder-body"><div class="lb-title">DT_RPATH (legacy)</div><div class="lb-sub">Not present in your binary — Ubuntu uses RUNPATH instead. Listed for completeness; it would be searched before everything, even for sub-dependencies.</div></div></div>
        <div class="ladder-step"><span class="ladder-n">2</span><div class="ladder-body"><div class="lb-title">LD_LIBRARY_PATH</div><div class="lb-sub">Environment override — empty by default on your machines.</div></div></div>
        <div class="ladder-step"><span class="ladder-n">3</span><div class="ladder-body"><div class="lb-title">DT_RUNPATH — /opt/pylon/lib</div><div class="lb-sub">★ Where your Pylon libs are found. Applies to the executable's <em>direct</em> dependencies only.</div></div></div>
        <div class="ladder-step"><span class="ladder-n">4</span><div class="ladder-body"><div class="lb-title">/etc/ld.so.cache</div><div class="lb-sub">Where libavcodec.so.60, the 12 OpenCV modules, libGL, libc… are found.</div></div></div>
        <div class="ladder-step"><span class="ladder-n">5</span><div class="ladder-body"><div class="lb-title">Default dirs /lib, /usr/lib</div><div class="lb-sub">Last resort — then “cannot open shared object file”.</div></div></div>
      </div>`;
    }
    content.innerHTML = boxes + `
      <h4 class="minor" style="margin-top:18px">Component details — click a box above, or pick one:</h4>
      <div class="arch-detail" id="archDetail"><p style="color:var(--text-faint)">Click any component in the diagram to see its exact role, paths and timing.</p></div>`;
    $$(".arch-box", content).forEach(b => b.addEventListener("click", () => {
      $$(".arch-box", content).forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      const d = ARCH_BOXES[b.dataset.b];
      $("#archDetail").innerHTML = `<h4>${d.title}</h4><p class="ad-path">${d.sub}</p>${d.detail}`;
    }));
  }
  $$(".arch-tab", tabsEl).forEach(t => t.addEventListener("click", () => {
    $$(".arch-tab", tabsEl).forEach(x => x.classList.remove("active"));
    t.classList.add("active");
    renderView(t.dataset.v);
  }));
  renderView("compile");
}

/* ============================================================
   9. SECTION D: MACHINES
   ============================================================ */

const MACHINES = [
  { name: "Go toolchain 1.27.3", note: "go build / go mod", build: { need: "YES", why: "Compiles the entire Go portion of Live-Control and drives cgo. Without it nothing starts." }, deploy: { need: "no", why: "The compiled binary already contains the Go runtime — the target never recompiles anything." }, missing: "Build machine: <code>go: command not found</code> — install from go.dev/dl. Deployment machine: nothing happens; it's simply not required." },
  { name: "GCC 13.3 / g++ (build-essential)", note: "cgo's C compiler", build: { need: "YES", why: "cgo invokes gcc for the Pylon/FFmpeg wrapper code and to drive the final link. g++/libstdc++ cover the C++ parts of OpenCV and Pylon." }, deploy: { need: "no", why: "Compilation is finished on the build machine; the target only executes the linked binary." }, missing: "Build: <code>cgo: C compiler \"gcc\" not found</code>. Deploy: not needed." },
  { name: "pkg-config", note: "library discovery", build: { need: "YES", why: "GoCV's cgo directives run pkg-config opencv4 to get compiler/linker flags." }, deploy: { need: "no", why: "Only used while compiling." }, missing: "Build: <code>pkg-config --cflags opencv4</code> fails → GoCV cannot compile." },
  { name: "Pylon headers — /opt/pylon/include", note: "PylonC.h etc.", build: { need: "YES", why: "GCC must know the signatures of PylonInitialize, PylonEnumerateDevices… from pylonc/PylonC.h — your #cgo CFLAGS point here explicitly." }, deploy: { need: "no", why: "Headers only matter at compile time. The .so files are what runtime needs." }, missing: "Build: <code>fatal error: pylonc/PylonC.h: No such file or directory</code> — the README's #1 build error." },
  { name: "Pylon runtime libs — /opt/pylon/lib", note: "libpylonc.so.10 + siblings", build: { need: "YES", why: "The linker reads their SONAMEs and verifies symbols while creating DT_NEEDED." }, deploy: { need: "YES ★", why: "RUNPATH=/opt/pylon/lib in your binary loads them at every start — the camera cannot work without them. Install via the Basler .deb (also brings udev rules)." }, missing: "Runtime: <code>error while loading shared libraries: libpylonc.so.10: cannot open shared object file</code> — app never starts." },
  { name: "libopencv-dev (OpenCV 4.6.0)", note: "headers + .so links", build: { need: "YES", why: "GoCV compiles against OpenCV headers and links via pkg-config flags." }, deploy: { need: "no", why: "The -dev package is superseded by the smaller runtime packages (below)." }, missing: "Build: undefined OpenCV symbols / cannot find -lopencv_core." },
  { name: "OpenCV runtime (libopencv-*-406t64)", note: "12 SONAME .so files", build: { need: "(included)", why: "The -dev install also provides them, so building works." }, deploy: { need: "YES ★", why: "Autofocus, overview capture and image saving call into these at runtime — they appear in your binary's DT_NEEDED as libopencv_*.so.406." }, missing: "Runtime: loader error for libopencv_core.so.406 / highgui / imgcodecs…; your .deb's Depends pulls them automatically via apt." },
  { name: "FFmpeg dev (libavcodec-dev …)", note: "headers + links", build: { need: "YES", why: "h264encoder.go's #cgo LDFLAGS: -lavcodec -lswscale -lavutil — the H.264 WebRTC encoder." }, deploy: { need: "no", why: "Same pattern as OpenCV: runtime packages suffice." }, missing: "Build: <code>cannot find -lavcodec</code>." },
  { name: "FFmpeg runtime (libavcodec60, libavutil58, libswscale7) + libx264-164", note: "H.264 encoding at runtime", build: { need: "(included)", why: "Pulled in by the -dev packages." }, deploy: { need: "YES ★", why: "The encoder initializes libx264 when a doctor's session starts. Missing → crash the moment streaming begins (and loader error at start, since libavcodec is DT_NEEDED directly)." }, missing: "Runtime: loader error, or <em>“libx264 encoder not found in libavcodec”</em> from your own code." },
  { name: "X11/GL dev headers (libx11-dev, libgl1-mesa-dev, xorg-dev…)", note: "Fyne compile-time", build: { need: "YES", why: "Fyne's GLFW window layer compiles against X11/OpenGL headers." }, deploy: { need: "no", why: "Only the client libraries are needed at runtime." }, missing: "Build: <code>X11/Xlib.h: No such file</code> etc." },
  { name: "GUI runtime (libx11-6, libgl1, libwayland-client0)", note: "display client libs", build: { need: "(included)", why: "Present with the dev packages." }, deploy: { need: "YES ★", why: "Fyne needs a working display: X11 (or Wayland) session + these client libraries, or the window can't open." }, missing: "Runtime: Fyne errors like the one observed headless: <em>Attempt to access current Fyne app when none is started</em>; over SSH you need a DISPLAY (export DISPLAY=:0 or ssh -X)." },
  { name: "Source code repository", note: "cmd/, internal/, web/", build: { need: "YES", why: "The source being compiled." }, deploy: { need: "no", why: "web/ is embedded via go:embed; everything else is compiled in. INPUT/ (below) is the only part that ships." }, missing: "— nothing to compile without it." },
  { name: "INPUT/data_move.json", note: "machine calibration", build: { need: "(for running)", why: "Needed to run from the repo during development; not needed to compile." }, deploy: { need: "YES ★", why: "Per-instrument calibration (focus windows, LED values, pixel↔stage fit). The .deb ships a template; the technician's values must live here." }, missing: "Runtime: config load errors — autofocus window undefined, capture uses wrong camera profile." },
  { name: "microscope.db (SQLite login)", note: "created at runtime", build: { need: "no", why: "Pure-Go driver creates it on first start." }, deploy: { need: "auto", why: "dbstore.Connect() creates it at INPUT/microscope.db (or $DATA_FOLDER). You must INSERT the first doctor login row (README §4.10)." }, missing: "Every remote login fails with “credentials unavailable”." },
  { name: "dialout group + /dev/ttyACM0", note: "serial permission", build: { need: "(for running)", why: "Developer testing talks to the stage." }, deploy: { need: "YES ★", why: "The microscope controller is a serial device; Linux restricts /dev/ttyACM* to the dialout group." }, missing: "Runtime: <code>serial connection failed: permission denied</code> → <code>sudo usermod -aG dialout $USER</code> + re-login." },
  { name: "Hardware: Basler camera, stage, display", note: "the instrument itself", build: { need: "optional", why: "Needed to fully test, not to build." }, deploy: { need: "YES", why: "That's the point 🙂 — camera (GigE/USB via pylon + its udev rules), controller board on ttyACM0, overview USB camera, and a real display for the Fyne GUI." }, missing: "Runtime messages: <em>no Basler camera detected</em>, <em>microscope hello failed</em>, black overview captures…" },
];

function renderMachines() {
  const c = $("#machinesContent");
  c.innerHTML = `
  <div class="mach-cols">
    <div class="mach-col build">
      <h4>🔨 Build machine <span style="color:var(--text-faint);font-weight:400">(your Ubuntu 24.04 dev PC)</span></h4>
      <div class="mach-desc">Compiles and links. Needs the full toolchain: compilers, headers, .so link files, Go modules — everything in the left pipeline of Section C.</div>
      ${MACHINES.map((m, i) => `
        <div class="mach-row" data-i="${i}">
          <span class="mr-name">${esc(m.name)}</span>
          <span class="${m.build.need.startsWith("YES") ? "need-yes" : "need-no"}">${esc(m.build.need)}</span>
        </div>`).join("")}
    </div>
    <div class="mach-col deploy">
      <h4>🏥 Deployment machine <span style="color:var(--text-faint);font-weight:400">(end user's Ubuntu 24.04)</span></h4>
      <div class="mach-desc">Only runs the binary. Needs the executable, runtime .so libraries, config, hardware access — <strong>no compilers, no headers, no Go, no source</strong>.</div>
      ${MACHINES.map((m, i) => `
        <div class="mach-row" data-i="${i}">
          <span class="mr-name">${esc(m.name)}</span>
          <span class="${m.deploy.need.startsWith("YES") ? "need-yes" : "need-no"}">${esc(m.deploy.need)}</span>
        </div>`).join("")}
    </div>
  </div>
  <div class="mach-detail" id="machDetail"><h4>Click any component row to compare</h4>
    <p style="color:var(--text-faint)">★ = required. Each row explains why the build machine needs it, whether the deployment machine does, and what failure looks like when it's missing.</p></div>
  <div class="callout info"><span class="co-title">The one-sentence rule</span>
  Compilers, headers and -dev packages are <strong>build-time</strong>; the binary, versioned .so files, config and hardware access are <strong>run-time</strong>. The .deb's <code>Depends:</code> field is exactly the run-time half written down for apt to satisfy.</div>`;
  $$(".mach-row", c).forEach(r => r.addEventListener("click", () => {
    $$(".mach-row", c).forEach(x => x.classList.remove("active"));
    r.classList.add("active");
    const m = MACHINES[+r.dataset.i];
    $("#machDetail").innerHTML = `<h4>${esc(m.name)} <span class="pill">${esc(m.note)}</span></h4>
    <div class="md-grid">
      <div class="md-box build"><span class="md-tag">🔨 Build machine — ${esc(m.build.need)}</span>${m.build.why}</div>
      <div class="md-box deploy"><span class="md-tag">🏥 Deployment machine — ${esc(m.deploy.need)}</span>${m.deploy.why}</div>
    </div>
    <p><b style="color:var(--warn)">When missing:</b> ${m.missing}</p>`;
  }));
}

/* ============================================================
   10. SECTION E: ELF INTERNALS
   ============================================================ */

const NEEDED = [
  { lib: "libpylonc.so.10", grp: "pylon", note: "Pylon C API — camera control. Found via RUNPATH /opt/pylon/lib." },
  { lib: "libpylonbase.so.12", grp: "pylon", note: "Pylon core runtime (device transport). 20 MB of the SDK." },
  { lib: "libavcodec.so.60", grp: "ffmpeg", note: "FFmpeg encode/decode — libx264 lives behind it." },
  { lib: "libswscale.so.7", grp: "ffmpeg", note: "BGR8/Mono8 → YUV420P conversion before encoding." },
  { lib: "libavutil.so.58", grp: "ffmpeg", note: "AVFrame, dictionaries, error codes." },
  { lib: "libwayland-client.so.0", grp: "gui", note: "Wayland display protocol (GLFW supports both X11 & Wayland)." },
  { lib: "libopencv_highgui.so.406", grp: "opencv", note: "Video capture (USB overview camera) & imshow utils." },
  { lib: "libopencv_videoio.so.406", grp: "opencv", note: "gocv.OpenVideoCapture(0) — the overview capture path." },
  { lib: "libopencv_video.so.406", grp: "opencv", note: "Motion/temporal module (pulled by the gocv link set)." },
  { lib: "libopencv_objdetect.so.406", grp: "opencv", note: "Detectors (gocv link set)." },
  { lib: "libopencv_calib3d.so.406", grp: "opencv", note: "Camera calibration (cam2 matrix section of data_move.json)." },
  { lib: "libopencv_imgcodecs.so.406", grp: "opencv", note: "IMWrite — saving ws.jpg / ws_slot1.jpg." },
  { lib: "libopencv_features2d.so.406", grp: "opencv", note: "Feature detection." },
  { lib: "libopencv_dnn.so.406", grp: "opencv", note: "Neural-network module." },
  { lib: "libopencv_photo.so.406", grp: "opencv", note: "Imaging filters." },
  { lib: "libopencv_imgproc.so.406", grp: "opencv", note: "Laplacian (autofocus sharpness), Gaussian threshold, crop, flip." },
  { lib: "libopencv_core.so.406", grp: "opencv", note: "Mat, the foundation of everything GoCV does." },
  { lib: "libGL.so.1", grp: "gui", note: "OpenGL — Fyne's renderer." },
  { lib: "libm.so.6", grp: "rt", note: "Math functions." },
  { lib: "libstdc++.so.6", grp: "rt", note: "C++ runtime (OpenCV & Pylon are C++)." },
  { lib: "libgcc_s.so.1", grp: "rt", note: "GCC support runtime." },
  { lib: "libc.so.6", grp: "rt", note: "The C library — syscalls, memory, threads." },
];

function renderElf() {
  const tabsEl = $("#elfTabs");
  const tabs = [
    { id: "elf", label: "The ELF file" },
    { id: "needed", label: "DT_NEEDED (real 22)" },
    { id: "rpath", label: "RPATH vs RUNPATH" },
    { id: "origin", label: "$ORIGIN" },
    { id: "loader", label: "Loader sequence" },
    { id: "missing", label: "Missing library" },
    { id: "static", label: "Static vs dynamic" },
  ];
  tabsEl.innerHTML = tabs.map((t, i) => `<button class="elf-tab ${i === 0 ? "active" : ""}" data-t="${t.id}">${t.label}</button>`).join("");
  const content = $("#elfContent");

  function render(id) {
    if (id === "elf") {
      content.innerHTML = `
      <p><strong>livecontrol</strong> is an ${elf} — the container format Linux uses for executables and libraries. Its <em>program headers</em> tell the kernel how to load it; its <em>sections</em> hold code and data; its <em>dynamic table</em> is the library shopping list.</p>
      <div class="elf-visual">
        <div class="elf-file">
          <div class="elf-seg clickable" data-seg="hdr"><span class="es-name">ELF header</span><span class="es-desc">magic \\x7fELF, type, entry point</span></div>
          <div class="elf-seg clickable" data-seg="phdr"><span class="es-name">program headers</span><span class="es-desc">segments to map — incl. PT_INTERP</span></div>
          <div class="elf-seg clickable" data-seg="text"><span class="es-name">.text</span><span class="es-desc">machine code (Go + compiled C glue)</span></div>
          <div class="elf-seg clickable" data-seg="rodata"><span class="es-name">.rodata / .data</span><span class="es-desc">constants + embedded web UI (embed.FS)</span></div>
          <div class="elf-seg clickable" data-seg="dyn"><span class="es-name">.dynamic</span><span class="es-desc">22× DT_NEEDED · RUNPATH · init arrays</span></div>
          <div class="elf-seg clickable" data-seg="debug"><span class="es-name">.debug_info</span><span class="es-desc">14 MB of symbols — removed by strip</span></div>
        </div>
      </div>
      <div class="callout info" id="elfSegDetail"><span class="co-title">Click a segment above</span> to see what it does. Key values from your binary: <code>interpreter /lib64/ld-linux-x86-64.so.2</code>, <code>for GNU/Linux 3.2.0+</code> (kernel minimum), 49 MB total → 35 MB stripped.</div>
      ${codeBlock(`file livecontrol`, "quick check")}`;
      $$(".elf-seg", content).forEach(s => s.addEventListener("click", () => {
        const m = {
          hdr: `<span class="co-title">ELF header</span>64 bytes: magic number, class (64-bit), machine type (x86-64), and the entry address where the loader finally jumps.`,
          phdr: `<span class="co-title">Program headers</span>Describe loadable segments. The PT_INTERP entry names the ${loader} <code>/lib64/ld-linux-x86-64.so.2</code> — without it the kernel wouldn't know how to start a dynamically linked program.`,
          text: `<span class="co-title">.text</span>Machine code: the Go runtime, your packages' compiled code, and the cgo wrapper functions calling into Pylon/FFmpeg/OpenCV.`,
          rodata: `<span class="co-title">.rodata / .data</span>Read-only data — including your embedded web UI (index.html, JS, CSS, images) as an embed.FS blob served from memory on :8082.`,
          dyn: `<span class="co-title">.dynamic — the heart of dynamic linking</span>22 DT_NEEDED entries (the library shopping list), the RUNPATH /opt/pylon/lib, hash tables for fast symbol lookup, and init/fini arrays the loader calls.`,
          debug: `<span class="co-title">.debug_info</span>DWARF debug data (14 MB — the 49→35 MB strip difference). Keeps crash backtraces readable; safe to remove for distribution with <code>strip livecontrol</code>.`,
        };
        $("#elfSegDetail").className = "callout ok";
        $("#elfSegDetail").innerHTML = m[s.dataset.seg];
      }));
    } else if (id === "needed") {
      content.innerHTML = `
      <p>Each <code>(NEEDED)</code> entry is a promise: <em>“before main() runs, find a library with this ${soname}.”</code> These are the real 22 from your <code>readelf -d livecontrol</code> output — click any chip:</p>
      <div class="needed-list">
        ${NEEDED.map(n => `<span class="needed-lib nl-${n.grp}" data-n="${NEEDED.indexOf(n)}">${n.lib}</span>`).join("")}
      </div>
      <div class="callout info" id="nlDetail"><span class="co-title">Click a library</span>to see what it is and why Live-Control needs it. Colors: <span style="color:var(--accent-3)">Pylon</span> · <span style="color:var(--accent-2)">FFmpeg</span> · <span style="color:var(--accent)">OpenCV</span> · <span style="color:var(--accent-4)">GUI</span> · <span style="color:var(--text-dim)">C/C++ runtime</span>.</div>
      <div class="callout warn"><span class="co-title">Two details worth understanding</span>
      ① Your cgo flags say <code>-lpylonc</code> but the entry says <code>libpylonc.so.10</code> — the linker records the library's <strong>SONAME</strong>, not the filename you passed. That indirection lets a system host several major versions at once.<br>
      ② <code>-lpylonutility</code> is in your flags but <strong>missing here</strong>: Ubuntu's default <code>--as-needed</code> only records libraries whose symbols you actually used. libpylonc.so.10 loads pylonutility itself — you can even see it in ldd's <em>transitive</em> output.</div>`;
      $$(".needed-lib", content).forEach(l => l.addEventListener("click", () => {
        const n = NEEDED[+l.dataset.n];
        $("#nlDetail").className = "callout ok";
        $("#nlDetail").innerHTML = `<span class="co-title" style="font-family:var(--mono)">${n.lib}</span>${n.note}`;
      }));
    } else if (id === "rpath") {
      content.innerHTML = `
      <p>Both are ELF tags storing <em>extra places to look for libraries</em> — but they behave differently, and your project relies on the modern one:</p>
      <table class="tbl">
        <tr><th></th><th>DT_RPATH (old)</th><th>DT_RUNPATH (yours)</th></tr>
        <tr><td>Created by</td><td><code>-Wl,-rpath,… --disable-new-dtags</code></td><td><code>-Wl,-rpath,…</code> — Ubuntu gcc default</td></tr>
        <tr><td>Search order</td><td>Before LD_LIBRARY_PATH</td><td>After LD_LIBRARY_PATH</td></tr>
        <tr><td>Applies to sub-dependencies?</td><td><strong>Yes (inherited)</strong> — deps of deps also use it</td><td><strong>No</strong> — only the file's own DT_NEEDED</td></tr>
        <tr><td>In livecontrol</td><td>—</td><td><strong>/opt/pylon/lib</strong></td></tr>
      </table>
      <h4 class="minor">Search ladder for the executable's own dependencies</h4>
      <div class="search-ladder">
        <div class="ladder-step skipped"><span class="ladder-n">1</span><div class="ladder-body"><div class="lb-title">DT_RPATH</div><div class="lb-sub">not present (legacy)</div></div></div>
        <div class="ladder-step skipped"><span class="ladder-n">2</span><div class="ladder-body"><div class="lb-title">LD_LIBRARY_PATH</div><div class="lb-sub">empty by default</div></div></div>
        <div class="ladder-step"><span class="ladder-n">3</span><div class="ladder-body"><div class="lb-title">DT_RUNPATH = /opt/pylon/lib</div><div class="lb-sub">★ finds libpylonc.so.10 &amp; libpylonbase.so.12</div></div></div>
        <div class="ladder-step"><span class="ladder-n">4</span><div class="ladder-body"><div class="lb-title">ldconfig cache</div><div class="lb-sub">★ finds the 20 system entries</div></div></div>
        <div class="ladder-step"><span class="ladder-n">5</span><div class="ladder-body"><div class="lb-title">/lib · /usr/lib</div><div class="lb-sub">fallback, then failure</div></div></div>
      </div>
      <div class="callout info"><span class="co-title">How Pylon's sub-dependencies are found anyway</span>
      RUNPATH is not inherited, so when libpylonc.so.10 needs libGenApi / libGCBase, <em>the executable's RUNPATH doesn't apply</em>. Basler solved this: their libraries carry their own <code>RUNPATH=$ORIGIN</code> — each finds its siblings in /opt/pylon/lib. Verify yourself: <code>readelf -d /opt/pylon/lib/libpylonc.so.10 | grep RUNPATH</code> → <code>[${'$'}ORIGIN]</code>.</div>`;
    } else if (id === "origin") {
      content.innerHTML = `
      <p><strong>$ORIGIN</strong> is a magic token meaning <em>“the directory that contains this very file.”</em> When the loader expands RUNPATH, $ORIGIN becomes the executable's own folder — making the whole distribution <strong>relocatable</strong>.</p>
      <div class="callout ok"><span class="co-title">Already used in your system</span>
      <code>readelf -d /opt/pylon/lib/libpylonc.so.10</code> shows <code>RUNPATH: [$ORIGIN]</code> — that's why all of Pylon's libraries find each other no matter where the SDK is installed.</div>
      <h4 class="minor">Using it for a bundled distribution</h4>
      <p>If you bundle the Pylon libs beside the binary (Strategy B) instead of installing the SDK:</p>
      ${codeBlock(`## 1. bundle the six Pylon runtime libraries
mkdir -p dist/live-control/lib
cp -a /opt/pylon/lib/libpylonc.so.10* dist/live-control/lib/
cp -a /opt/pylon/lib/libpylonbase.so.12* dist/live-control/lib/
cp -a /opt/pylon/lib/libpylonutility.so.12* dist/live-control/lib/
cp -a /opt/pylon/lib/libGenApi_gcc_v3_5* dist/live-control/lib/
cp -a /opt/pylon/lib/libGCBase_gcc_v3_5* dist/live-control/lib/
cp -a /opt/pylon/lib/libLog_gcc_v3_5* dist/live-control/lib/

## 2. point the binary at them ($ORIGIN = wherever the binary is)
patchelf --set-rpath '$ORIGIN/lib:/opt/pylon/lib' dist/live-control/livecontrol`, "bundling variant — single quotes are essential!")}
      <div class="callout warn"><span class="co-title">Quoting trap</span>
      Write <code>'$ORIGIN/lib'</code> in <strong>single quotes</strong>. In double quotes the shell replaces <code>$ORIGIN</code> with an empty variable → broken RUNPATH → “not found” errors at runtime.</div>
      <p>After this, the folder can be copied <em>anywhere</em> — /opt, /home, a USB stick — and the binary still finds its libraries. Keep <code>/opt/pylon/lib</code> in the list as a fallback for machines that do have the SDK installed.</p>`;
    } else if (id === "loader") {
      content.innerHTML = `
      <p>From <kbd>Enter</kbd> to the Fyne window — what the ${loader} actually does:</p>
      <div class="loader-timeline">
        <div class="loader-tl-step" data-n="1"><h5>execve()</h5><p>bash calls the kernel: “run this file.” The kernel checks the execute bit and reads the first 4 bytes: <code>\\x7fELF</code>.</p></div>
        <div class="loader-tl-step" data-n="2"><h5>Kernel maps the program</h5><p>ELF program headers say which segments to map where (text read+exec, data read+write). PT_INTERP names <code>/lib64/ld-linux-x86-64.so.2</code>.</p></div>
        <div class="loader-tl-step" data-n="3"><h5>Loader starts</h5><p>Control enters ld-linux (not your code yet). It reads .dynamic: 22 DT_NEEDED names + RUNPATH /opt/pylon/lib.</p></div>
        <div class="loader-tl-step" data-n="4"><h5>Libraries are located &amp; mapped</h5><p>Each name resolved in the search ladder (RUNPATH → env → cache → defaults), recursively for their own needs: 274 files for your binary. Already-mapped libraries are shared between processes.</p></div>
        <div class="loader-tl-step" data-n="5"><h5>Relocations</h5><p>Address fixups: your call to <code>PylonInitialize</code> is patched to the address where libpylonc.so.10 landed. Function calls bind lazily via the PLT on first use.</p></div>
        <div class="loader-tl-step" data-n="6"><h5>Initializers</h5><p>Each library's init code runs (C++ static constructors in OpenCV/Pylon, e.g. registering the x264 encoder with libavcodec).</p></div>
        <div class="loader-tl-step" data-n="7"><h5>main() — via the Go runtime</h5><p>Entry point jumps into Go's runtime bootstrap: scheduler, GC, stacks — then <code>main()</code> → <code>app.Run()</code>: Fyne window, <code>PylonInitialize()</code>, camera auto-connect, SQLite, HTTP/WebSocket server on :8082.</p></div>
      </div>`;
    } else if (id === "missing") {
      content.innerHTML = `
      <p>When a ${dt_needed} entry can't be resolved, the process dies <em>before a single line of your code runs</em>:</p>
      ${codeBlock(`./livecontrol: error while loading shared libraries: libpylonc.so.10:
cannot open shared object file: No such file or directory`, "the classic failure", { colorize: true })}
      <h4 class="minor">30-second diagnosis</h4>
      ${codeBlock(`ldd livecontrol | grep 'not found'    ## which library?
dpkg -S /usr/lib/x86_64-linux-gnu/libX.so   ## which package would provide it? (on a machine that has it)`, "diagnosis")}
      <table class="tbl">
        <tr><th>Cause</th><th>Symptom</th><th>Fix</th></tr>
        <tr><td>Pylon SDK not installed</td><td><code>libpylonc.so.10 ⇒ not found</code></td><td>install the Basler .deb (installs to /opt/pylon — matches your RUNPATH)</td></tr>
        <tr><td>Wrong Ubuntu version</td><td><code>libopencv_core.so.4.5d ⇒ not found</code> on 22.04</td><td>your binary needs OpenCV 4.6 SONAMEs → run on Ubuntu 24.04 (or rebuild on 22.04 with matching packages)</td></tr>
        <tr><td>Runtime package missing</td><td><code>libavcodec.so.60 ⇒ not found</code></td><td><code>sudo apt install libavcodec60</code> — or install your .deb with apt so Depends resolves it</td></tr>
        <tr><td>Libs moved / bundled badly</td><td>not found despite files existing</td><td>fix RUNPATH with patchelf (<code>$ORIGIN/lib</code>), or export LD_LIBRARY_PATH for a quick test</td></tr>
      </table>
      <div class="callout warn"><span class="co-title">LD_LIBRARY_PATH — test tool, not a deployment tool</span>
      <code>LD_LIBRARY_PATH=/opt/pylon/lib ./livecontrol</code> is perfect for a quick experiment, but it's an invisible environment dependency: fragile in .desktop launchers, systemd units and other users' shells. Prefer RUNPATH for anything shipped.</div>`;
    } else if (id === "static") {
      content.innerHTML = `
      <table class="tbl">
        <tr><th></th><th>Static linking</th><th>Dynamic linking (Live-Control)</th></tr>
        <tr><td>Library code</td><td>copied into the executable</td><td>loaded at runtime from .so files (22 direct → 274 total)</td></tr>
        <tr><td>File size</td><td>everything in one huge binary</td><td>49 MB binary + shared system libraries</td></tr>
        <tr><td>Runtime needs</td><td>nothing (almost)</td><td>matching SONAMEs must exist on the target</td></tr>
        <tr><td>Security updates</td><td>rebuild + redistribute for every lib fix</td><td>OS updates the .so, app keeps working</td></tr>
        <tr><td>Memory</td><td>private copy per process</td><td>shared pages between processes</td></tr>
      </table>
      <h4 class="minor">Why CGO_ENABLED=0 is not an option here</h4>
      <div class="callout danger"><span class="co-title">Verified against your dependencies</span>
      <code>CGO_ENABLED=0 go build …</code> <strong>cannot compile this project</strong>:
      <ul style="margin:8px 0 0;padding-left:18px">
        <li>Pylon is a C SDK reached through <code>import "C"</code> — cgo required</li>
        <li>h264encoder.go calls libavcodec/libswscale through cgo</li>
        <li>GoCV is cgo-based (OpenCV is C++)</li>
        <li>Fyne's window layer (GLFW/OpenGL) is cgo-based</li>
      </ul>
      The build stops with: <code>build constraints exclude all Go files … / C source files not allowed when not using cgo</code>.</div>
      <p>The pure-Go parts of your stack (pion WebRTC, gorilla WebSocket, modernc.org SQLite, go.bug.st serial) would survive — but the app as a whole is inherently a CGO application. Dynamic linking is the correct model; the deployment machine supplies the same library SONAMEs your build machine had.</p>
      <div class="callout info"><span class="co-title">What about fully static (musl) builds?</span>
      Sometimes used for Go CLIs — but it requires <em>static</em> versions of every native library. Basler ships Pylon only as dynamic .so files, so a 100% static Live-Control is not possible. The practical compromise is exactly what your project does: dynamic linking + RUNPATH + package dependencies.</div>`;
    }
  }
  $$(".elf-tab", tabsEl).forEach(t => t.addEventListener("click", () => {
    $$(".elf-tab", tabsEl).forEach(x => x.classList.remove("active"));
    t.classList.add("active");
    render(t.dataset.t);
  }));
  render("elf");
}

/* ============================================================
   11. SECTION F: PACKAGING
   ============================================================ */

const TREE_DIST = [
  { name: "live-control/ (the .deb payload root)", note: "package build dir", children: [
    { name: "DEBIAN/", note: "control metadata + scripts", children: [
      { name: "control", note: "package identity + Depends" },
      { name: "conffiles", note: "protects data_move.json on upgrade" },
      { name: "postinst", note: "after-install: udev + dialout hints" },
      { name: "prerm", note: "before-remove: cleanup" },
    ]},
    { name: "opt/live-control/", note: "the application", children: [
      { name: "livecontrol", note: "49 MB ELF executable (web UI embedded)" },
      { name: "run-livecontrol.sh", note: "launcher: sets INPUT/DATA folders" },
      { name: "INPUT/", note: "per-machine config", children: [
        { name: "data_move.json", note: "calibration — ships as template" },
      ]},
    ]},
    { name: "usr/share/applications/", note: "menu integration", children: [
      { name: "live-control.desktop", note: "shows in the app launcher" },
    ]},
  ]},
];

function treeHTML(nodes, depth) {
  return `<ul>${nodes.map(n => `
    <li class="${n.children ? "" : "leaf"}">
      <span class="tnode" data-note="${esc(n.name)}"><span class="t-arrow"></span>
        <span class="t-name">${esc(n.name)}</span><span class="t-note">${esc(n.note)}</span></span>
      ${n.children ? `<div class="children">${treeHTML(n.children, depth + 1)}</div>` : ""}
    </li>`).join("")}</ul>`;
}

const FILE_NOTES = {
  "control": `<p>The package's ID card. apt and dpkg read it to know what to install, what else to fetch (Depends) and how to describe the app. Every field is mandatory unless marked optional:</p>
${codeBlock(`Package: live-control
Version: 1.0.0
Architecture: amd64
Maintainer: Medprime <support@medprimetech.com>
Depends: libopencv-core406t64, libopencv-imgproc406t64, libopencv-imgcodecs406t64, libopencv-highgui406t64, libopencv-videoio406t64, libopencv-video406t64, libopencv-calib3d406t64, libavcodec60, libavutil58, libswscale7, libx264-164, libgl1, libx11-6, libwayland-client0
Section: science
Priority: optional
Description: Microscope live view and control
 Live-Control shows a Basler camera live feed, drives the microscope
 stage over serial, autofocuses, captures whole-slide overviews and
 streams the feed to a browser over WebRTC.
 .
 Pylon SDK (pylon .deb from Basler) must be installed separately at
 /opt/pylon before first run.`, "DEBIAN/control — real package names for Ubuntu 24.04")}
<p>Key fields: <b>Depends</b> uses the runtime package names found via <code>dpkg -S</code> (note the <b>406t64</b> suffix — Ubuntu 24.04's time_t transition naming; these names differ on other releases!). <b>Architecture: amd64</b> matches your x86-64 build. The description's <code>.</code> line starts a new paragraph.</p>`,
};

function renderPackage() {
  const c = $("#packageContent");
  c.innerHTML = `
  <h3 class="sub">Step 1 — The distribution folder (what the app needs to run)</h3>
  <p>Minimal hand-over set. The web UI is already inside the binary; INPUT/ is external because the app writes to it at runtime and every instrument has its own calibration:</p>
  ${codeBlock(`live-control-dist/
├── livecontrol              ## 49 MB ELF — GUI, server, WebRTC, embedded web UI
├── run-livecontrol.sh       ## launcher (below)
└── INPUT/
    └── data_move.json       ## per-machine calibration`, "dist folder")}

  <h4 class="minor">The launcher script — and why it's needed</h4>
  <p>Your code resolves <code>INPUT/</code> relative to the <em>current working directory</em> (internal/microscope/config.go) and honours <code>INPUT_FOLDER</code>/<code>DATA_FOLDER</code> (db_store/database.go, overviewcapture.go). A launcher pins both, so the app works from any directory and keeps runtime writes in a user-writable location:</p>
  ${codeBlock(`#!/usr/bin/env bash
# run-livecontrol.sh — start Live-Control from anywhere.
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")" && pwd)"        # folder containing this script
DATA_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/live-control"

# First run: copy the shipped calibration to the writable data dir
mkdir -p "$DATA_DIR/INPUT"
if [ ! -f "$DATA_DIR/INPUT/data_move.json" ]; then
  cp "$APP_DIR/INPUT/data_move.json" "$DATA_DIR/INPUT/"
fi

export INPUT_FOLDER="$DATA_DIR/INPUT"   # data_move.json + ws.jpg (read/write)
export DATA_FOLDER="$DATA_DIR"          # microscope.db (read/write)

exec "$APP_DIR/livecontrol"`, "run-livecontrol.sh — uses only env vars your code already supports")}
  <div class="callout ok"><span class="co-title">Nothing new in the app needed</span>
  This launcher uses only <code>INPUT_FOLDER</code> and <code>DATA_FOLDER</code> — both already implemented in your repo (a recent commit added DATA_FOLDER for exactly this “AppImage-style” purpose). The EMBED_PLAN.md proposal to also auto-detect INPUT beside the executable is <em>not yet implemented</em> — current code is CWD/env based, which is why the launcher sets the env vars explicitly.</div>

  <h3 class="sub">Step 2 — The .deb package tree</h3>
  <p>Click the arrows to expand; click a file name for details:</p>
  <div class="tree" id="distTree">${treeHTML(TREE_DIST, 0)}</div>
  <div class="tree-detail" id="treeDetail"></div>

  <h4 class="minor">DEBIAN/control explained</h4>
  ${FILE_NOTES.control}

  <h4 class="minor">DEBIAN/postinst — after-install script</h4>
  ${codeBlock(`#!/bin/bash
set -e
udevadm control --reload-rules 2>/dev/null || true
echo "live-control: installed to /opt/live-control"
echo "live-control: remember the 'dialout' group for serial access"
exit 0`, "DEBIAN/postinst")}

  <h4 class="minor">DEBIAN/conffiles — protect the calibration</h4>
  ${codeBlock(`/opt/live-control/INPUT/data_move.json`, "DEBIAN/conffiles")}
  <p>Listing the config as a ${conffile} means: on package upgrade, dpkg asks before overwriting the technician's calibrated values instead of silently replacing them.</p>

  <h3 class="sub">Step 3 — Build, install, run, uninstall</h3>
  ${codeBlock(`## ---- on the BUILD machine ----
cd /path/to/live-control
go build -o livecontrol ./cmd

# assemble the package tree
mkdir -p live-control_1.0.0_amd64/DEBIAN \\
         live-control_1.0.0_amd64/opt/live-control/INPUT \\
         live-control_1.0.0_amd64/usr/share/applications

cp livecontrol                 live-control_1.0.0_amd64/opt/live-control/
cp run-livecontrol.sh          live-control_1.0.0_amd64/opt/live-control/
cp INPUT/data_move.json        live-control_1.0.0_amd64/opt/live-control/INPUT/
cp live-control.desktop        live-control_1.0.0_amd64/usr/share/applications/
chmod 755 live-control_1.0.0_amd64/opt/live-control/run-livecontrol.sh
chmod 755 live-control_1.0.0_amd64/DEBIAN/postinst

# (control, conffiles, postinst created in the DEBIAN folder as shown above)

# build the archive
dpkg-deb --build --root-owner-group live-control_1.0.0_amd64
# → dpkg-deb: building package 'live-control' in 'live-control_1.0.0_amd64.deb'

## ---- on the TARGET Ubuntu 24.04 machine ----
sudo apt install ./pylon_*.deb                  # Basler SDK first (not in Ubuntu repos)
sudo apt install ./live-control_1.0.0_amd64.deb # + auto-downloads all Depends
/opt/live-control/run-livecontrol.sh            # run!
sqlite3 ~/.local/share/live-control/microscope.db \\
  "INSERT INTO remote_user (email, access_code) VALUES ('doctor@hospital.com','123456');"

## ---- uninstall ----
sudo apt remove live-control       # keeps conffile
sudo apt purge live-control        # removes conffile too
dpkg -L live-control               # (while installed) list files`, "the complete packaging life cycle")}

  <h4 class="minor">Optional: menu integration</h4>
  ${codeBlock(`[Desktop Entry]
Type=Application
Name=Live Control
Comment=Microscope live view & control
Exec=/opt/live-control/run-livecontrol.sh
Icon=/opt/live-control/livecontrol
Terminal=false
Categories=Science;`, "usr/share/applications/live-control.desktop")}

  <h3 class="sub">Step 4 — Testing on a clean machine (checklist)</h3>
  <div class="card">
    <ol style="padding-left:20px;margin:0">
      <li><strong>Virtual machine or spare PC with stock Ubuntu 24.04</strong> — no dev tools installed.</li>
      <li>Install Pylon .deb → verify <code>ls /opt/pylon/lib/libpylonc.so.10</code>.</li>
      <li><code>sudo apt install ./live-control_1.0.0_amd64.deb</code> → watch it pull libopencv-*406t64, libavcodec60…</li>
      <li><code>ldd /opt/live-control/livecontrol | grep "not found"</code> → must be empty.</li>
      <li>Launch → Fyne window opens, camera connects (needs hardware — else expect “no Basler camera detected”, which still proves libraries load).</li>
      <li>Browser from another PC: <code>http://&lt;ip&gt;:8082</code> (the port app.go actually binds; README says 8080 — a known doc discrepancy).</li>
      <li>Serial: <code>sudo usermod -aG dialout tester</code>, re-login, Connect Microscope.</li>
    </ol>
  </div>
  <div class="callout warn"><span class="co-title">Compatibility boundaries (be explicit with customers)</span>
    <b>amd64 only</b> (the ELF is x86-64) · <b>Ubuntu 24.04</b> (SONAMEs: opencv .406, avcodec .60 — 22.04 ships different versions) ·
    <b>Pylon .deb required</b> before first launch · GUI needs an active display session (not headless).</div>

  <h3 class="sub">The complete process as one flow</h3>
  <div class="flow-end">
    Source Code (cmd/ · internal/ · web/)<br><span class="fe-arrow">↓</span><br>
    Go Modules <span style="color:var(--text-faint)">(fyne · gocv · pion · gorilla · serial · sqlite)</span><br><span class="fe-arrow">↓</span><br>
    Native Dev Dependencies <span style="color:var(--text-faint)">(GCC · /opt/pylon · libopencv-dev · libav*-dev)</span><br><span class="fe-arrow">↓</span><br>
    Compilation <span style="color:var(--text-faint)">(Go + CGO → GCC)</span><br><span class="fe-arrow">↓</span><br>
    Linking <span style="color:var(--text-faint)">(external ld · DT_NEEDED ×22 · RUNPATH)</span><br><span class="fe-arrow">↓</span><br>
    <span class="fe-node">Linux Executable — livecontrol (49 MB)</span><br><span class="fe-arrow">↓</span><br>
    Inspect <span style="color:var(--text-faint)">(ldd: 274 libs · readelf: RUNPATH)</span><br><span class="fe-arrow">↓</span><br>
    Bundle Strategy <span style="color:var(--text-faint)">(apt runtime packages + Pylon .deb — not 341 MB of .so copies)</span><br><span class="fe-arrow">↓</span><br>
    RPATH Config <span style="color:var(--text-faint)">(/opt/pylon/lib already baked · optional $ORIGIN/lib)</span><br><span class="fe-arrow">↓</span><br>
    Distribution Folder <span style="color:var(--text-faint)">(binary + launcher + INPUT/)</span><br><span class="fe-arrow">↓</span><br>
    <span class="fe-node">.deb Package <span style="color:var(--text-faint)">(control · Depends · postinst)</span></span><br><span class="fe-arrow">↓</span><br>
    Install on Another Ubuntu 24.04 Machine <span style="color:var(--text-faint)">(apt resolves · dpkg unpacks)</span><br><span class="fe-arrow">↓</span><br>
    <span class="fe-node fe-final">Run Live-Control 🎉</span>
  </div>`;

  /* tree interactions */
  const tree = $("#distTree", c);
  $$(".tnode", tree).forEach(n => n.addEventListener("click", ev => {
    if (ev.target.closest(".t-note")) {}
    const li = n.parentElement;
    if (!li.classList.contains("leaf")) li.classList.toggle("open");
    const name = n.dataset.note;
    const d = $("#treeDetail", c);
    const notes = {
      "live-control/ (the .deb payload root)": `<p>Everything inside becomes the <strong>installed filesystem layout</strong>. This directory is what <code>dpkg-deb --build</code> turns into data.tar — paths here are literal paths on the target machine.</p>`,
      "DEBIAN/": `<p>The metadata folder — the only part dpkg treats specially. control (identity + dependencies), conffiles (protected configs), postinst/prerm (lifecycle scripts). Permissions must be executable (chmod 755) on the scripts.</p>`,
      "control": `<p>Package identity + dependency list — see the full annotated example above. This is what apt reads to resolve libopencv/libav packages automatically.</p>`,
      "conffiles": `<p>Plain-text list of files that are user configuration. On upgrade, dpkg prompts instead of overwriting — protecting the technician's calibration.</p>`,
      "postinst": `<p>Runs after unpacking: prints setup reminders (dialout group, Pylon requirement, first-login SQL), optionally reloads udev rules.</p>`,
      "prerm": `<p>Runs before removal. For Live-Control it can be minimal — the app keeps no root-owned state outside /opt.</p>`,
      "opt/live-control/": `<p>Third-party application location — conventional for non-distro software. Alternative: /usr/local. Avoid /usr/bin for a self-contained app folder.</p>`,
      "livecontrol": `<p>The 49 MB ELF executable — Go runtime + all logic + embedded web UI. Make sure it is executable (755) and owned root:root (--root-owner-group handles it).</p>`,
      "run-livecontrol.sh": `<p>The launcher: resolves its own directory, prepares ~/.local/share/live-control, exports INPUT_FOLDER/DATA_FOLDER, exec's the binary. This is what the .desktop file points to.</p>`,
      "INPUT/": `<p>Per-machine data. Ships only data_move.json as a template — ws.jpg etc. are created at runtime in the user's data dir (via DATA_FOLDER).</p>`,
      "data_move.json": `<p>Machine calibration: focus window, LED values, capture profiles, pixel↔stage mapping. Each instrument gets its own — that's why it's a conffile, not embedded data.</p>`,
      "usr/share/applications/": `<p>Where desktop environments look for menu entries. With the .desktop file inside, Live-Control appears in the app grid.</p>`,
      "live-control.desktop": `<p>Standard freedesktop entry: name, icon, Exec pointing at the launcher. Terminal=false — it's a GUI app.</p>`,
    };
    d.classList.add("show");
    d.innerHTML = `<h5>${esc(name)}</h5>${notes[name] || "<p>See the annotated details above.</p>"}`;
  }));
  const rootLi = tree.querySelector("li");
  if (rootLi) rootLi.classList.add("open");
}

/* ============================================================
   12. QUIZZES
   ============================================================ */

const QUIZZES = {
  flow: { title: "Knowledge check — Section A", qs: [
    { q: "Which stage writes the 22 DT_NEEDED entries into the binary?", opts: ["Compilation (Go compiler)", "Linking (the system linker via GCC)", "ldd inspection", "dpkg-deb --build"], a: 1, ex: "The linker records DT_NEEDED while binding symbols — that's why linking is where -lpylonc becomes libpylonc.so.10." },
    { q: "Why is INPUT/data_move.json NOT embedded into the binary like web/ is?", opts: ["It's too big", "It holds mutable, per-machine calibration and is written to at runtime", "Go cannot embed JSON", "It must stay readable by the browser"], a: 1, ex: "embed.FS is read-only and frozen at build time; calibration differs per instrument and ws.jpg outputs are written beside the config — so INPUT/ stays on disk (your EMBED_PLAN.md reached the same conclusion)." },
    { q: "What does the RUNPATH /opt/pylon/lib accomplish?", opts: ["Nothing — Pylon is found via /etc/ld.so.conf", "It lets the binary find libpylonc.so.10 without environment variables or system-wide registration", "It statically links Pylon", "It's the path where go build stores objects"], a: 1, ex: "The cgo flag -Wl,-rpath baked this path in; verified with readelf: (RUNPATH) Library runpath: [/opt/pylon/lib]." },
    { q: "Why doesn't the deployment machine need /opt/pylon/include?", opts: ["It does — cameras won't work without headers", "Headers are compile-time only; the runtime needs only the .so files in /opt/pylon/lib", "The .deb deletes them", "Pylon copies headers into the binary"], a: 1, ex: "Headers declare function signatures for the compiler. Once linked, only the library code (SONAME .so files) matters at runtime." },
  ]},
  commands: { title: "Knowledge check — Section B", qs: [
    { q: "go build -o livecontrol ./cmd — what does ./cmd refer to?", opts: ["A file named cmd", "The package directory containing main.go", "A Go module named cmd", "The compiler daemon"], a: 1, ex: "Go accepts a directory path; the package in ./cmd (package main) is built. -o names the output file." },
    { q: "ldd prints a line ending in “not found”. What does that mean?", opts: ["The binary will crash later when that feature is used", "The process will not start at all — the loader aborts before main()", "A warning you can ignore", "You need to recompile with CGO_ENABLED=0"], a: 1, ex: "All DT_NEEDED entries must resolve at startup. A missing library = 'error while loading shared libraries' before any of your code runs." },
    { q: "Which command shows the RUNPATH without executing anything?", opts: ["ldd --rpath", "readelf -d livecontrol | grep RUNPATH", "go env RUNPATH", "dpkg -L livecontrol"], a: 1, ex: "readelf parses the ELF statically — safe on untrusted binaries; ldd actually executes the loader." },
    { q: "Why must you single-quote '$ORIGIN/lib' when using patchelf?", opts: ["It's just style", "Double quotes let the shell replace $ORIGIN with an empty string", "patchelf only accepts single quotes", "The loader requires it"], a: 1, ex: "$ORIGIN is an ELF token, not a shell variable. In double quotes the shell expands it to nothing → broken RUNPATH." },
  ]},
  arch: { title: "Knowledge check — Section C", qs: [
    { q: "What is CGO's actual role in the build?", opts: ["It translates Go to assembly", "It generates C wrapper code and invokes GCC with your #cgo flags", "It downloads Pylon", "It signs the binary"], a: 1, ex: "cgo reads import \"C\" blocks, generates _cgo_*.c wrappers, and calls GCC with -I/opt/pylon/include etc. — the bridge between Go and the C SDKs." },
    { q: "How does GoCV find OpenCV's compiler flags?", opts: ["Hard-coded paths", "pkg-config opencv4 (via .pc files from libopencv-dev)", "It scans /usr/lib", "Environment variables you must set manually"], a: 1, ex: "GoCV's cgo directives run pkg-config — that's why libopencv-dev must be installed at build time." },
    { q: "libpylonc.so.10 needs libGenApi. Which mechanism finds it?", opts: ["The executable's RUNPATH (inherited)", "libpylonc.so.10's own RUNPATH $ORIGIN inside /opt/pylon/lib", "LD_LIBRARY_PATH is always set by pylon", "It's statically included"], a: 1, ex: "RUNPATH is NOT inherited. Basler ships their libs with RUNPATH=$ORIGIN so they resolve their own siblings — verified with readelf on your machine." },
  ]},
  machines: { title: "Knowledge check — Section D", qs: [
    { q: "The deployment machine has no GCC. What happens?", opts: ["The app won't start", "Nothing — GCC is only needed at build time", "WebRTC streaming fails", "The camera driver won't load"], a: 1, ex: "Compilation finished on the build machine. The target only needs runtime .so files, config and hardware access." },
    { q: "Which statement about -dev packages is correct?", opts: ["They must be installed on both machines", "They provide headers + .so symlinks and are needed only for building", "They contain only documentation", "They are the runtime libraries"], a: 1, ex: "libopencv-dev = headers + link symlinks + .pc files. At runtime the versioned libraries (libopencv-*-406t64 packages) suffice." },
    { q: "A user gets “serial connection failed: permission denied”. Fix?", opts: ["Reinstall the app", "Add the user to the dialout group and re-login", "Set LD_LIBRARY_PATH", "Install build-essential"], a: 1, ex: "/dev/ttyACM0 is restricted to the dialout group: sudo usermod -aG dialout $USER — exactly what the .deb's postinst reminds about." },
  ]},
  elf: { title: "Knowledge check — Section E", qs: [
    { q: "Your cgo flags say -lpylonc, yet DT_NEEDED shows libpylonc.so.10. Why?", opts: ["A typo in the flags", "The linker records the library's SONAME, not the filename you passed", "Ubuntu renames libraries", "Go rewrote it"], a: 1, ex: "SONAME indirection lets multiple major versions coexist; the loader always searches by SONAME." },
    { q: "Difference between RPATH and RUNPATH?", opts: ["None — synonyms", "RUNPATH is searched later and is not inherited by sub-dependencies", "RPATH is newer", "RUNPATH only works for libraries"], a: 1, ex: "Ubuntu GCC defaults to new-dtags → RUNPATH. It's searched after LD_LIBRARY_PATH and applies only to the file's own DT_NEEDED." },
    { q: "-lpylonutility is in your cgo flags but absent from DT_NEEDED. Why?", opts: ["pylonutility is broken", "Ubuntu's default --as-needed drops libraries whose symbols weren't used by your code", "cgo ignores it", "readelf hides it"], a: 1, ex: "The linker records only used libraries. libpylonc.so.10 itself depends on pylonutility, so it still loads — you can see it in ldd." },
    { q: "Why can't this project be built with CGO_ENABLED=0?", opts: ["Go 1.26 forbids it", "Pylon/FFmpeg/GoCV/Fyne all require cgo — the build fails without it", "It would make the binary too small", "Ubuntu blocks it"], a: 1, ex: "Four of your files use import \"C\", and GoCV/Fyne are cgo-based. CGO_ENABLED=0 → 'C source files not allowed when not using cgo'." },
  ]},
  package: { title: "Knowledge check — Section F", qs: [
    { q: "Why does the .deb's Depends use names like libopencv-core406t64?", opts: ["They're prettier", "Those are the real Ubuntu 24.04 runtime package names (verified with dpkg -S)", "The t64 is a typo", "OpenCV demands it"], a: 1, ex: "dpkg -S /usr/lib/x86_64-linux-gnu/libopencv_core.so.406 → libopencv-core406t64. Names differ across Ubuntu releases — a reason to pin 24.04." },
    { q: "apt install ./file.deb vs dpkg -i file.deb — the key difference?", opts: ["apt is faster", "apt also downloads and installs missing dependencies from the repositories", "dpkg is for removal only", "No difference"], a: 1, ex: "dpkg installs only the file and errors on unmet deps; apt resolves Depends first (sudo apt -f install repairs after a failed dpkg -i)." },
    { q: "What does the launcher script achieve that raw execution doesn't?", opts: ["It compiles on first run", "It pins INPUT_FOLDER/DATA_FOLDER so config and DB work from any directory — env vars your code already supports", "It bypasses the dynamic loader", "It installs Pylon"], a: 1, ex: "Current code resolves INPUT/ relative to CWD; the launcher exports the folders (and copies the calibration template on first run)." },
    { q: "A binary built on your 24.04 machine is copied to Ubuntu 22.04. Expected result?", opts: ["Works fine", "Loader errors — 22.04 has OpenCV 4.5.4 and FFmpeg 4.4 with different SONAMEs", "Only the GUI breaks", "Slower performance"], a: 1, ex: "DT_NEEDED asks for libopencv_core.so.406 / libavcodec.so.60 — 22.04 provides .4.5d / .58 → not found. Build on the same release you deploy to." },
  ]},
};

function renderQuiz(sectionKey, mountId) {
  const q = QUIZZES[sectionKey];
  const mount = document.getElementById(mountId);
  if (!mount) return;
  let answered = 0, correct = 0;
  mount.innerHTML = `<div class="quiz">
    <div class="quiz-title">✅ ${q.title}</div>
    <div class="quiz-sub">Answer to lock in what you learned — instant feedback with explanations.</div>
    <div id="qbody"></div><div class="q-score" id="qscore"></div></div>`;
  const body = $("#qbody", mount);
  q.qs.forEach((item, qi) => {
    const div = h(`<div class="q-item"><div class="q-question">${qi + 1}. ${item.q}</div>
      ${item.opts.map((o, oi) => `<button class="q-opt" data-q="${qi}" data-o="${oi}">${String.fromCharCode(65 + oi)}. ${o}</button>`).join("")}
      <div class="q-explain" id="qex-${qi}">${item.ex}</div></div>`);
    body.appendChild(div);
  });
  body.addEventListener("click", ev => {
    const btn = ev.target.closest(".q-opt");
    if (!btn || btn.disabled) return;
    const qi = +btn.dataset.q, oi = +btn.dataset.o;
    const opts = $$(`.q-opt[data-q="${qi}"]`, body);
    const item = q.qs[qi];
    opts.forEach(o => { o.disabled = true; if (+o.dataset.o === item.a) o.classList.add("correct"); });
    if (oi !== item.a) btn.classList.add("wrong"); else correct++;
    answered++;
    $(`#qex-${qi}`, body).classList.add("show");
    if (answered === q.qs.length) {
      $("#qscore", mount).textContent = `Score: ${correct}/${q.qs.length} ${correct === q.qs.length ? "— perfect 🎉" : "— review the highlighted explanations above."}`;
      if (!progress.quizzes[sectionKey]) { progress.quizzes[sectionKey] = true; saveProgress(); }
    }
  });
}

/* ============================================================
   13. GLOSSARY
   ============================================================ */

function renderGlossary() {
  const grid = $("#glossGrid");
  const entries = Object.entries(TERMS).sort((a, b) => a[1].term.localeCompare(b[1].term));
  grid.innerHTML = entries.map(([id, t]) => `
    <div class="gloss-item" data-search="${esc((t.term + " " + t.def).toLowerCase())}">
      <span class="g-term">${esc(t.term)}</span>
      <div class="g-def">${esc(t.def)}</div>
    </div>`).join("");
  $("#glossSearch").addEventListener("input", e => {
    const q = e.target.value.toLowerCase().trim();
    $$(".gloss-item", grid).forEach(g => g.classList.toggle("hidden", q && !g.dataset.search.includes(q)));
  });
}

/* ============================================================
   14. BOOT
   ============================================================ */

function boot() {
  buildSidebar();
  renderOverview();
  renderFlow();
  renderDeepDive();
  renderCommands();
  renderArch();
  renderMachines();
  renderElf();
  renderPackage();
  renderGlossary();

  renderQuiz("flow", "quiz-flow");
  renderQuiz("commands", "quiz-commands");
  renderQuiz("arch", "quiz-arch");
  renderQuiz("machines", "quiz-machines");
  renderQuiz("elf", "quiz-elf");
  renderQuiz("package", "quiz-package");

  $$(".doc-section").forEach(s => { if (io) io.observe(s); if (io2) io2.observe(s); });
  updateProgressUI();
}

document.addEventListener("DOMContentLoaded", boot);
