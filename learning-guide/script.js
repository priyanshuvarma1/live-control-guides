/* ════════════════════════════════════════════════════════════════════
   Live-Control Linux Build & Deployment Guide — interactivity + data
   All facts below were verified against the actual repository.
   ════════════════════════════════════════════════════════════════════ */
"use strict";

/* ═════════════════════════ DATA · FLOW NODES ═════════════════════════ */

const FLOW = [
  {
    id: "src", num: 1, title: "Source Code", sub: "what you start with",
    what: "The Live-Control tree: the entry point cmd/main.go, nine internal/ packages (app, gui, camera/basler, microscope, streaming, server, session, db_store, data), the doctor's browser UI in web/, and the per-machine config INPUT/data_move.json.",
    why: "Everything downstream derives from these files. Two properties shape the whole pipeline: three parts of the code call C libraries (basler → Pylon, h264encoder → FFmpeg, gocv → OpenCV), and web/embed.go uses go:embed to compile the browser page INTO the binary — so the .deb never needs to ship web/.",
    tools: "editor, git",
    input: "—",
    output: "a complete Go source tree",
    files: ["cmd/main.go", "internal/* (9 pkgs)", "web/ (embedded)", "INPUT/data_move.json", "go.mod + go.sum"],
    cmd: "ls cmd internal web INPUT"
  },
  {
    id: "modules", num: 2, title: "Go Modules", sub: "go.mod → module cache",
    what: "go.mod declares module github.com/live-control (go 1.26.4) and six direct dependencies. go mod download fetches each module — plus ~50 indirect ones — into ~/go/pkg/mod, checking every zip against the cryptographic hashes locked in go.sum.",
    why: "The Go compiler needs all dependency sources locally. After this one-time (per machine) download, builds work fully offline — the cache even survives Go upgrades.",
    tools: "go module system",
    input: "go.mod + go.sum",
    output: "~/go/pkg/mod populated",
    files: ["fyne.io/fyne/v2 v2.8.2", "gocv.io/x/gocv v0.31.0", "github.com/pion/webrtc/v4", "go.bug.st/serial", "gorilla/websocket", "modernc.org/sqlite (pure Go)"],
    cmd: "go mod download"
  },
  {
    id: "native", num: 3, title: "Native Development Dependencies", sub: "what Go cannot provide",
    what: "Installed once, outside the project: GCC 13.3.0 (via build-essential), the Basler Pylon SDK at /opt/pylon (headers + libraries), OpenCV 4.6.0 dev (libopencv-dev), FFmpeg 6.1.1 dev (libavcodec-dev, libavutil-dev, libswscale-dev + libx264), and the X11/OpenGL dev packages Fyne needs to compile its GLFW backend.",
    why: "cgo needs a real C toolchain to compile the C parts; the C compiler needs every library's .h headers to type-check and the .so files to link. None of this comes from Go — and none of it is needed on the target machine later (stages 8–12 replace it).",
    tools: "apt · Basler installer",
    input: "Ubuntu 24.04 LTS",
    output: "a machine that can compile Live-Control",
    files: ["/opt/pylon/include/pylonc/PylonC.h", "/usr/include/opencv4/…", "/usr/include/x86_64-linux-gnu/libavcodec/", "libgl1-mesa-dev, xorg-dev …"],
    cmd: "sudo apt install -y build-essential pkg-config libopencv-dev libavcodec-dev libavutil-dev libswscale-dev"
  },
  {
    id: "compile", num: 4, title: "Compilation", sub: "Go compiler + cgo + gcc",
    what: "go build starts at ./cmd, resolves the import graph, and compiles each package. The two packages you wrote with cgo — internal/camera/basler and internal/streaming — plus gocv and Fyne's Linux backend get special treatment: cgo splits every file carrying import \"C\" into a Go half (.cgo1.go) and a C half (.cgo2.c). The C halves are compiled by gcc (after the preprocessor pastes in PylonC.h, avcodec.h …); the Go halves by the Go compiler.",
    why: "One binary, two compilers. The Go compiler cannot read C; gcc cannot read Go. cgo is the translator that lets both halves call each other.",
    tools: "go · cgo · preprocessor · gcc",
    input: "source + headers + module cache",
    output: "object code for every package (cached in GOCACHE)",
    files: ["camera.cgo1.go (Go half)", "camera.cgo2.c (C half)", "…/*.o object files"],
    cmd: "go build -trimpath -ldflags \"-s -w\" -o dist/live-control.bin ./cmd"
  },
  {
    id: "link", num: 5, title: "Linking", sub: "objects → one executable",
    what: "The Go linker (using the system linker via gcc for the cgo parts) combines all object files and shared libraries into one executable. It writes one DT_NEEDED entry per linked shared library — 22 in total — and the RUNPATH /opt/pylon/lib, which comes from the flag -Wl,-rpath,/opt/pylon/lib in cgo_linux.go. -s -w strips debug symbols; -trimpath removes build-machine paths from the binary.",
    why: "This is the moment the binary's runtime destiny is recorded: which libraries the loader will have to find, and one extra place to look for them.",
    tools: "Go linker + system linker (collect2/ld)",
    input: "all .o files + -l flags",
    output: "a runnable ELF file",
    files: ["DT_NEEDED × 22", "RUNPATH /opt/pylon/lib", "BuildID (sha1)"],
    cmd: "readelf -d dist/live-control.bin | grep -E 'NEEDED|RUNPATH'"
  },
  {
    id: "binary", num: 6, title: "Linux Executable", sub: "dist/live-control.bin",
    what: "35,730,888 bytes of ELF64 x86-64, dynamically linked, stripped. The doctor's web UI (web/) is embedded inside it. On your dev PC it runs immediately — the RUNPATH finds Pylon, Ubuntu's system paths find OpenCV/FFmpeg/glibc.",
    why: "On the build machine this is already 'done'. On a clean machine it would fail instantly: 20 of its 22 direct dependencies (and ~250 transitive ones) simply don't exist there. Everything after this stage exists to fix that without installing anything on the target.",
    tools: "(verification only: file, ldd, readelf)",
    input: "—",
    output: "runs on THIS machine only",
    files: ["dist/live-control.bin"],
    cmd: "file dist/live-control.bin"
  },
  {
    id: "inspect", num: 7, title: "Shared Library Inspection", sub: "ldd + readelf + the closure",
    what: "ldd runs the dynamic loader in trace mode and resolves the full dependency closure — 274 libraries on this machine (22 direct + everything they pull in transitively). readelf -d shows the raw DT_NEEDED + RUNPATH. Your collect-libs.sh automates exactly this, recursively, and then simulates the target machine to prove nothing resolves outside the bundle.",
    why: "You cannot bundle what you haven't enumerated. And ldd has a blind spot: libraries Pylon dlopen()s at runtime (libpylon_TL_*.so, libgxapi, liblog4cpp) are invisible to it — a missing liblog4cpp caused the GenApi crash on the first VM deploy. That's why the script also bundles the dlopen-only extras and verify-bundle.sh replays the Pylon sequence.",
    tools: "ldd · readelf · strace",
    input: "dist/live-control.bin",
    output: "the list of every .so that must ship",
    files: ["274-entry closure", "22 direct DT_NEEDED", "dlopen extras (strace)"],
    cmd: "ldd dist/live-control.bin | wc -l"
  },
  {
    id: "bundle", num: 8, title: "Runtime Library Bundling", sub: "collect-libs.sh",
    what: "Every closure library is copied into the staging tree: non-Pylon → opt/live-control/lib (259 files, 307 MB), Pylon → opt/pylon/lib (107 MB — selectively: ~1.3 GB of unused viewer/Qt/CoaXPress parts are skipped, but dlopen-only transport layers and gentlproducer/ are included). Each file is copied under the SONAME the loader looks for (cp -L flattens symlink chains). glibc-family libs are NEVER bundled. A glibc symbol audit and a VM-resolution simulation validate the result.",
    why: "This is what makes the package self-contained. The glibc rule is critical: glibc must come from the target OS (bundling it crashes processes); shipping works forward-compatible — the bundle requires at most GLIBC_2.38, any newer target glibc satisfies it.",
    tools: "packaging/collect-libs.sh",
    input: "dist/live-control.bin + /opt/pylon/lib",
    output: "dist/staging/opt/{live-control,pylon}/lib/",
    files: ["259 bundled .so (307 MB)", "pylon subset (107 MB)", "INPUT/ template"],
    cmd: "./packaging/collect-libs.sh"
  },
  {
    id: "launcher", num: 9, title: "Launcher Configuration", sub: "/usr/bin/live-control",
    what: "A 6-line shell script installed as /usr/bin/live-control: it exports LD_LIBRARY_PATH=/opt/live-control/lib:/opt/pylon/lib and INPUT_FOLDER=/opt/live-control/INPUT, then execs the binary.",
    why: "Chosen over patchelf --set-rpath, deliberately: LD_LIBRARY_PATH covers EVERY library lookup in the process — including dlopen()ed Pylon transport layers and transitive deps — while a RUNPATH on the binary only covers its own direct DT_NEEDED list. It also leaves the ELF untouched.",
    tools: "build-deb.sh (heredoc)",
    input: "—",
    output: "/usr/bin/live-control",
    files: ["launcher script", "INPUT_FOLDER=/opt/live-control/INPUT"],
    cmd: "cat /usr/bin/live-control   # after install"
  },
  {
    id: "stage", num: 10, title: "Distribution Folder", sub: "dist/staging/",
    what: "The complete directory tree exactly as it will appear on the target machine: opt/live-control/{live-control.bin, lib/, INPUT/data_move.json}, opt/pylon/lib/, usr/bin/live-control, usr/share/applications + pixmaps (menu entry + icon), and DEBIAN/{control, postinst, conffiles, md5sums}.",
    why: "dpkg-deb packs this tree verbatim. Archive paths are relative-to-/, so 'staging/opt/live-control' becomes '/opt/live-control' at install time. Building the tree as a real directory makes it inspectable and testable before packing.",
    tools: "build-deb.sh",
    input: "binary + libs + config",
    output: "dist/staging/ (~450 MB)",
    files: ["DEBIAN/control", "DEBIAN/postinst", "DEBIAN/conffiles", "DEBIAN/md5sums", "live-control.desktop"],
    cmd: "find dist/staging -maxdepth 3 -type d"
  },
  {
    id: "deb", num: 11, title: ".deb Package", sub: "dpkg-deb --build",
    what: "dpkg-deb --build --root-owner-group wraps the staging tree into dist/live-control_1.0.0-1_amd64.deb (≈125 MB): an ar archive containing debian-binary, control.tar.zst (metadata) and data.tar.zst (the tree, zstd-compressed). Depends is empty.",
    why: "A .deb gives you one file that any Debian/Ubuntu system can install, verify, upgrade and cleanly remove with built-in tools (dpkg/apt) — no custom installer logic to maintain.",
    tools: "dpkg-deb",
    input: "dist/staging/",
    output: "dist/live-control_1.0.0-1_amd64.deb",
    files: ["ar members: debian-binary, control.tar.zst, data.tar.zst"],
    cmd: "dpkg-deb --build --root-owner-group dist/staging dist/live-control_1.0.0-1_amd64.deb"
  },
  {
    id: "deploy", num: 12, title: "Deployment Machine", sub: "install & run",
    what: "sudo dpkg -i unpacks data.tar.zst into /, runs postinst (INPUT permissions, menu database), registers the package. The user launches 'Live Control' from the menu → /usr/bin/live-control → the binary + bundled libs + the machine's own glibc. Required from the target: glibc ≥ 2.38 (Ubuntu 23.10+; 24.04 = 2.39), an X11 display, dialout group for /dev/ttyACM0. NOT required: Go, GCC, Pylon SDK, dev packages, internet, apt.",
    why: "That's the goal: the instrument PC is a black box that receives one file and just works — verified before shipping by verify-bundle.sh (Pylon emulator smoke test) and the VM-resolution simulation.",
    tools: "dpkg · the launcher · the loader",
    input: "live-control_1.0.0-1_amd64.deb",
    output: "a running microscope application",
    files: ["/opt/live-control/", "/opt/pylon/lib/", "/usr/bin/live-control", "menu entry + icon"],
    cmd: "sudo dpkg -i live-control_1.0.0-1_amd64.deb"
  }
];

/* ═════════════════ DATA · COMMAND EXPLORER (★ feature) ═════════════════ */

const EXPLORER = [
  {
    id: "gobuild", label: "go build", cmd: "go build -trimpath -ldflags \"-s -w\" -o dist/live-control.bin ./cmd",
    output: "(no output — silence is success)  →  dist/live-control.bin, 35,730,888 bytes",
    steps: [
      { t: "Go reads the source tree", d: "go build starts at the package argument ./cmd — a folder containing package main (cmd/main.go). It follows every import: internal/app → gui, camera/basler, microscope, streaming, server, session, db_store… Each package must compile; each import must match a version in go.mod, checked against the hashes in go.sum." },
      { t: "Go compiles the pure-Go packages", d: "The Go compiler turns every pure-Go package (app, gui, server, pion/webrtc, gorilla…) into object code, cached in GOCACHE for instant rebuilds. At this point web/embed.go's go:embed directive also pulls index.html, js/, css/ and images/ into the binary as read-only data — the doctor's UI becomes part of the executable." },
      { t: "cgo invokes the native compiler", d: "Three code areas import \"C\" or wrap C: internal/camera/basler (Pylon), internal/streaming/h264encoder.go (FFmpeg) and gocv (OpenCV). For each such file cgo generates a Go half (.cgo1.go) and a C half (.cgo2.c), then gcc compiles the C half — preprocessing #include <pylonc/PylonC.h> first, using the #cgo flags (-I/opt/pylon/include, -lavcodec …, pkg-config opencv4)." },
      { t: "Linking takes place", d: "The Go linker combines all objects and the gcc-produced .o files. For every -l library it records a DT_NEEDED entry (22 total: libpylonc.so.10, libavcodec.so.60, libopencv_core.so.406 …) and writes RUNPATH /opt/pylon/lib from the -Wl,-rpath flag. The system linker (invoked via gcc) performs the final native link." },
      { t: "Flags sculpt the binary", d: "-s -w tell the linker to strip the symbol table and DWARF debug info — the binary is ~34% smaller and 'stripped'. -trimpath rewrites recorded paths so /home/medprime/... never appears inside the binary — reproducible builds, no info leak." },
      { t: "The executable is written", d: "One ELF file lands at the -o path: dist/live-control.bin — 35,730,888 bytes, ELF64 x86-64, dynamically linked with interpreter /lib64/ld-linux-x86-64.so.2. On this machine it is immediately runnable; on a clean machine it would fail until stages 8–12 bundle its libraries." }
    ]
  },
  {
    id: "moddownload", label: "go mod download", cmd: "go mod download",
    output: "(no output on success — modules land in ~/go/pkg/mod)",
    steps: [
      { t: "go.mod is read", d: "The module line (github.com/live-control) plus the require blocks declare the six direct dependencies and ~50 indirect ones, pinned to exact versions: fyne v2.8.2, gocv v0.31.0, pion/webrtc v4.2.27, serial v1.8.0, websocket v1.5.3, modernc/sqlite v1.64.0." },
      { t: "go.sum is consulted", d: "Every module version has a cryptographic hash recorded in go.sum. Downloads are verified against it — a tampered or corrupted module aborts the build instead of silently compiling." },
      { t: "Modules are fetched", d: "Each module's .zip is downloaded (from proxy.golang.org by default) and extracted into ~/go/pkg/mod/<module>@<version>/. From now on, builds read from this cache — no network needed." },
      { t: "The cache is shared", d: "The cache is content-addressed and global to the user: every Go project on the machine shares it, and go clean -cache is never needed for modules. This is why your README notes 'no internet needed to build' once the cache is warm." }
    ]
  },
  {
    id: "ldd", label: "ldd", cmd: "ldd dist/live-control.bin",
    output: "… libpylonc.so.10 => /opt/pylon/lib/libpylonc.so.10\n    libavcodec.so.60 => /lib/x86_64-linux-gnu/libavcodec.so.60\n    … 274 entries, 0 missing …",
    steps: [
      { t: "ldd runs the loader in trace mode", d: "ldd doesn't parse the file itself — it executes the dynamic loader (/lib64/ld-linux-x86-64.so.2) with special environment variables that make it print each library it loads instead of running the program." },
      { t: "DT_NEEDED entries are resolved", d: "The loader reads the 22 DT_NEEDED names and walks the search order for each: LD_LIBRARY_PATH → RUNPATH (/opt/pylon/lib) → ld.so cache → system dirs. libpylonc.so.10 is found via RUNPATH; libavcodec.so.60 via the system cache." },
      { t: "Recursion happens", d: "Each found library has its own DT_NEEDED list — the loader resolves those too, and so on. Your binary's closure: 274 libraries. ldd prints the whole map, two columns: SONAME => resolved path." },
      { t: "Missing libraries are reported", d: "Any name with no hit prints '=> not found'. Your collect-libs.sh runs this same check first and aborts the packaging if anything is unresolved on the build machine — a missing build-time lib almost guarantees a broken bundle." },
      { t: "The blind spot is remembered", d: "ldd only shows link-time dependencies. Pylon dlopen()s its transport layers (libpylon_TL_*.so, libgxapi, liblog4cpp) at runtime — invisible here. That's why the bundling script copies Pylon's dlopen-only files explicitly and why the smoke test exists." }
    ]
  },
  {
    id: "dpkgdeb", label: "dpkg-deb --build", cmd: "dpkg-deb --build --root-owner-group dist/staging dist/live-control_1.0.0-1_amd64.deb",
    output: "dpkg-deb: building package 'live-control' in 'dist/live-control_1.0.0-1_amd64.deb'.",
    steps: [
      { t: "DEBIAN/control is validated", d: "dpkg-deb reads the metadata (Package, Version, Architecture, Description…) and sanity-checks it. Installed-Size was already computed by build-deb.sh via du -sk of the staging tree." },
      { t: "The control archive is made", d: "Everything under dist/staging/DEBIAN/ (control, postinst, conffiles, md5sums) is tarred and zstd-compressed into control.tar.zst. Scripts keep their executable bits — postinst must run after install." },
      { t: "The data archive is made", d: "Every other file in the staging tree (binary, 366 bundled libraries, INPUT config, launcher, desktop entry — ~450 MB) becomes data.tar.zst. This is the slow step (a few minutes) — it compresses ~450 MB into ~125 MB." },
      { t: "The ar archive is assembled", d: "An ar archive wraps the three members: debian-binary (the string '2.0' — the format version), control.tar.zst, data.tar.zst. --root-owner-group strips your username: files become root:root, so they install with correct ownership on the target." }
    ]
  },
  {
    id: "dpkgi", label: "dpkg -i", cmd: "sudo dpkg -i live-control_1.0.0-1_amd64.deb",
    output: "Unpacking live-control (1.0.0-1) …\nSetting up live-control (1.0.0-1) …\nProcessing triggers for desktop-file-utils …",
    steps: [
      { t: "The archive is unpacked", d: "dpkg opens the .deb (an ar archive), reads control.tar.zst first and registers the package metadata in its database (/var/lib/dpkg/status), then extracts data.tar.zst into /. staging/opt/live-control/… becomes /opt/live-control/… — ~450 MB of files land on disk." },
      { t: "Dependencies are checked", d: "dpkg reads the Depends: field — which is empty in your package by design. Nothing else must be installed; there is nothing to resolve, no apt, no network. (With apt install ./file.deb, Ubuntu would additionally try to resolve dependencies from online repos.)" },
      { t: "Files are registered", d: "Every file path is stored in /var/lib/dpkg/info/live-control.list along with the md5sums — the basis for dpkg -L (list files) and dpkg -V (verify integrity) later." },
      { t: "postinst runs", d: "The package's maintainer script DEBIAN/postinst executes with the 'configure' argument: chmod 0777 /opt/live-control/INPUT (the app writes ws.jpg there at runtime), chmod 0666 data_move.json (edited per machine), update-desktop-database (refreshes the application-menu index)." },
      { t: "The menu entry appears", d: "usr/share/applications/live-control.desktop is now indexed — 'Live Control' shows up in the application menu with the icon from usr/share/pixmaps/live-control.png. Clicking it runs Exec=/usr/bin/live-control — the launcher." }
    ]
  },
  {
    id: "launcher", label: "live-control (run)", cmd: "/usr/bin/live-control",
    output: "the Live Control window opens; camera auto-connects; :8080 serves the doctor's page",
    steps: [
      { t: "The launcher script runs", d: "/usr/bin/live-control is a POSIX shell script. It exports LD_LIBRARY_PATH=/opt/live-control/lib:/opt/pylon/lib (bundled libraries take priority over anything installed on the machine) and INPUT_FOLDER=/opt/live-control/INPUT, then execs the binary — replacing itself, so signals like Ctrl-C go directly to the app." },
      { t: "The kernel reads the ELF", d: "execve() hands dist/live-control.bin to the kernel. It maps the program headers (segments) into memory, reads PT_INTERP and starts the program named there: the dynamic loader /lib64/ld-linux-x86-64.so.2 — the first user-space code of your program that actually runs." },
      { t: "The loader resolves DT_NEEDED", d: "For each of the 22 SONAMEs it walks the search order. LD_LIBRARY_PATH (set by the launcher) is searched before everything else — every library resolves from /opt/live-control/lib or /opt/pylon/lib. Only glibc (libc, libm, libstdc++…) comes from /lib/x86_64-linux-gnu — the target's own, never bundled." },
      { t: "Relocations are applied", d: "Calls compiled into your binary — C.PylonInitialize(), C.avcodec_find_encoder()… — are 'unresolved symbols' until now. The loader patches each call site with the real address inside the mapped libpylonc.so.10 / libavcodec.so.60. This is dynamic linking in action." },
      { t: "The Go runtime boots", d: "Entry point 0x410ea0 starts the Go runtime (schedulers, GC), which calls main → app.Run(): the Fyne window opens on the X11 display, Pylon enumerates cameras, the SQLite login DB opens from INPUT/, and the HTTP+WebRTC server starts listening on :8080." },
      { t: "…and later: dlopen", d: "When Pylon opens a camera it dlopen()s the transport layers (libpylon_TL_gige.so / _usb.so, found via $ORIGIN inside /opt/pylon/lib). These lookups are invisible to ldd — the exact blind spot that once crashed the first VM deploy and that verify-bundle.sh now tests for." }
    ]
  }
];

/* ═════════════════════════ DATA · COMMAND CARDS ═════════════════════════ */

const COMMANDS = [
  {
    group: "Stage 1 · Toolchain & system libraries (build machine)",
    items: [
      {
        title: "Refresh the package index",
        cmd: "sudo apt update",
        why: "apt keeps a local catalog of available packages and versions. update re-downloads it from the Ubuntu archives so the installs below can find current versions. Without it you may install stale versions or fail with 404s (the catalog moved on).",
        args: [
          ["sudo", "run as root — changing system files requires administrator rights; you'll be asked for your password"],
          ["apt", "Ubuntu's package manager: installs software from the configured online repositories"],
          ["update", "refresh the local package catalog (installs nothing by itself)"]
        ],
        output: "Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\n…\nReading package lists... Done",
        verify: "The command ends with 'Reading package lists... Done' and no errors.",
        errors: [
          { msg: "Temporary failure resolving 'archive.ubuntu.com'", fix: "No internet/DNS on the machine — check the network. (Only needed at install time; building afterwards works offline once packages are in.)" }
        ]
      },
      {
        title: "Install the C/C++ toolchain",
        cmd: "sudo apt install -y build-essential pkg-config git wget",
        why: "build-essential pulls in GCC, g++, make and the libc development headers. This project compiles C code through cgo — impossible without a C compiler. pkg-config is how gocv discovers OpenCV's include/linker flags; git and wget fetch the other SDKs.",
        args: [
          ["install", "download and unpack the named packages (and their dependencies)"],
          ["-y", "answer yes to all prompts — non-interactive"],
          ["build-essential", "meta-package: gcc, g++, make, libc6-dev (C standard-library headers)"],
          ["pkg-config", "a lookup tool: 'where are library X's headers and link flags?' — gocv's cgo uses pkg-config opencv4"],
          ["git / wget", "fetch sources / download files (Pylon SDK tarball)"]
        ],
        output: "Setting up build-essential (12.10ubuntu1) …\nSetting up gcc-13 (13.3.0-6ubuntu2~24.04.2) …",
        verify: "gcc --version  →  gcc (Ubuntu 13.3.0-6ubuntu2~24.04.2) 13.3.0\npkg-config --version  →  0.29.1",
        errors: [
          { msg: "cgo: C compiler \"gcc\" not found", fix: "build-essential isn't installed — this exact error appears later during go build. Re-run this command." }
        ]
      },
      {
        title: "Install X11/OpenGL development packages (Fyne)",
        cmd: "sudo apt install -y libgl1-mesa-dev libx11-dev libxcursor-dev libxrandr-dev libxinerama-dev libxi-dev libxxf86vm-dev xorg-dev",
        why: "Fyne renders through GLFW, which is C code compiled by your gcc against the windowing system's headers: X11 (windows, input, cursors, monitors) and OpenGL (libGL). These -dev packages provide the .h files and .so link targets. Runtime copies of most of these already exist on any desktop — but compiling needs the development versions.",
        args: [
          ["libgl1-mesa-dev", "OpenGL headers + libGL.so link target — GPU rendering"],
          ["libx11-dev", "X11 core protocol headers — windows and events"],
          ["libxcursor/xrandr/xinerama/xi-dev", "mouse cursors, monitor layout, multi-monitor, raw input"],
          ["libxxf86vm-dev", "legacy fullscreen video-mode extension"],
          ["xorg-dev", "bundle of the remaining X development libraries"]
        ],
        output: "Setting up libgl1-mesa-dev:amd64 (25.2.8…) …\n…",
        verify: "ls /usr/include/X11/Xlib.h exists.",
        errors: [
          { msg: "X11/Xlib.h: No such file or directory (during go build of fyne)", fix: "The X11 dev package is missing — install libx11-dev (this command)." }
        ]
      },
      {
        title: "Install Go",
        cmd: "sudo tar -C /usr/local -xzf go1.27.3.linux-amd64.tar.gz",
        why: "The Go toolchain. This machine uses the official tarball layout (/usr/local/go) matching go1.27.3. Alternative: sudo apt install golang-go — but Ubuntu 24.04's apt ships Go 1.22, older than go.mod's 'go 1.26.4'. That still works with network access: the toolchain-switching feature auto-downloads go1.26.4+ on demand. The tarball avoids that extra download.",
        args: [
          ["tar", "the archive extractor"],
          ["-C /usr/local", "extract into /usr/local (creating /usr/local/go) — the standard location, matches this build machine"],
          ["-xzf", "extract + gzip-decompress + use the file name"],
          ["go1.27.3.linux-amd64.tar.gz", "downloaded from go.dev/dl (pick linux-amd64)"]
        ],
        output: "(silent extraction) — afterwards add /usr/local/go/bin to PATH in ~/.profile:",
        verify: "go version  →  go version go1.27.3 linux/amd64",
        errors: [
          { msg: "go: command not found", fix: "PATH doesn't include /usr/local/go/bin — add 'export PATH=$PATH:/usr/local/go/bin' to ~/.profile and re-login." }
        ]
      }
    ]
  },
  {
    group: "Stage 2 · Native SDKs (build machine)",
    items: [
      {
        title: "Install the Basler Pylon SDK",
        cmd: "tar -xzf pylon_*_tar.gz -C /tmp && cd /tmp/pylon* && sudo tar -C /opt -xzf pylon-*.tar.gz && sudo ./setup-usb.sh",
        why: "Pylon is Basler's proprietary camera SDK — the C API your internal/camera/basler package calls directly through cgo. There is no pure-Go alternative. It must live at /opt/pylon because your cgo flags hard-code that path (-I/opt/pylon/include, -L/opt/pylon/lib).",
        args: [
          ["tar -xzf … -C /tmp", "unpack Basler's download archive to a temp folder"],
          ["sudo tar -C /opt …", "place the SDK at /opt/pylon (include/, lib/, bin/)"],
          ["setup-usb.sh", "install udev rules so USB cameras are accessible to normal users"]
        ],
        output: "pylon SDK installed at /opt/pylon (the .deb variant: sudo apt install ./pylon_*.deb does the same)",
        verify: "ls /opt/pylon/include/pylonc/PylonC.h  — file must exist.\nls /opt/pylon/lib/libpylonc.so.10 — link target exists.",
        errors: [
          { msg: "fatal error: pylonc/PylonC.h: No such file or directory", fix: "SDK not installed (or not at /opt/pylon) — the #cgo CFLAGS in internal/camera/basler/cgo_linux.go point at exactly /opt/pylon/include." }
        ]
      },
      {
        title: "Install OpenCV development package",
        cmd: "sudo apt install -y libopencv-dev",
        why: "gocv v0.31.0 binds OpenCV 4.6 — used by autofocus (Laplacian variance, thresholding), overview capture (VideoCapture from the USB camera, image writing) and the webcam package. The -dev package provides headers + unversioned .so symlinks for linking; Ubuntu 24.04's version (4.6.0) matches gocv v0.31.0 exactly.",
        args: [
          ["libopencv-dev", "OpenCV 4 core+imgproc+videoio+… headers, pkg-config file (opencv.pc), libopencv_*.so"]
        ],
        output: "Setting up libopencv-dev:amd64 (4.6.0+dfsg-13.1ubuntu1) …",
        verify: "pkg-config --modversion opencv4  →  4.6.0",
        errors: [
          { msg: "gocv build fails / undefined OpenCV symbols", fix: "OpenCV version mismatch: gocv v0.31.0 pairs with 4.6.x. If your distro ships something much newer, pin OpenCV 4.6 or adjust the gocv version." }
        ]
      },
      {
        title: "Install FFmpeg development libraries",
        cmd: "sudo apt install -y libavcodec-dev libavutil-dev libswscale-dev libx264-dev",
        why: "internal/streaming/h264encoder.go links these directly with cgo: avcodec (the H.264 encoding API), swscale (BGR/GRAY → YUV420P pixel conversion), avutil (buffers, error codes). libx264 is the actual encoder avcodec dispatches to at runtime. Dev packages on this machine: 6.1.1.",
        args: [
          ["libavcodec-dev", "avcodec.h + libavcodec.so — encode/decode API (h264encoder.go: #cgo LDFLAGS: -lavcodec)"],
          ["libswscale-dev", "swscale.h + libswscale.so — frame pixel-format conversion"],
          ["libavutil-dev", "avutil.h + libavutil.so — AVFrame, AVPacket, error handling"],
          ["libx264-dev", "the x264 encoder library avcodec's h264 encoder delegates to"]
        ],
        output: "Setting up libavcodec-dev:amd64 (7:6.1.1-3ubuntu5) …",
        verify: "dpkg -l | grep -E 'libavcodec-dev|libswscale-dev' shows ii (installed).",
        errors: [
          { msg: "fatal error: libavcodec/avcodec.h: No such file or directory", fix: "The FFmpeg dev packages aren't installed — h264encoder.go cannot compile." }
        ]
      },
      {
        title: "Serial port permission",
        cmd: "sudo usermod -aG dialout $USER",
        why: "The microscope controller appears as /dev/ttyACM0; Linux only lets members of the dialout group open serial devices. One-time setup — log out/in afterwards so the group change applies.",
        args: [
          ["usermod", "modify a user account"],
          ["-aG dialout", "append (-a!) the user to the dialout group — without -a you'd REPLACE all other groups (dangerous)"],
          ["$USER", "your own username (expanded by the shell)"]
        ],
        output: "(silent) — groups takes effect after the next login",
        verify: "groups | grep dialout  →  dialout listed",
        errors: [
          { msg: "serial connection failed: permission denied (at app runtime)", fix: "Not in dialout (or didn't re-login) — run this command, then log out and back in." }
        ]
      }
    ]
  },
  {
    group: "Stage 3 · Go dependencies",
    items: [
      {
        title: "Download the project's Go modules",
        cmd: "go mod download",
        why: "Fetches fyne, gocv, pion, gorilla, serial, modernc + ~50 indirect modules into ~/go/pkg/mod, verifying each against go.sum's hashes. Needs internet exactly once per machine — after that, builds are offline.",
        args: [
          ["go mod", "the module subcommand family (go.mod/go.sum management)"],
          ["download", "fetch all modules listed in go.mod into the shared cache"]
        ],
        output: "(silent on success)",
        verify: "go mod verify  →  all modules verified\nls ~/go/pkg/mod  →  fyne.io, gocv.io, github.com/… present",
        errors: [
          { msg: "module ...: verifying module: checksum mismatch", fix: "go.sum doesn't match the download — run 'go clean -modcache' and 'go mod download' again (or check for a MITM proxy)." }
        ]
      },
      {
        title: "Confirm CGO is enabled",
        cmd: "go env CGO_ENABLED",
        why: "CGO_ENABLED gates whether import \"C\" code is compiled at all. It defaults to 1 when a C compiler is present — this machine prints 1. It must stay 1: three parts of Live-Control cannot build without cgo. (Setting it to 0 is a common Go trick for static binaries — verified NOT applicable here.)",
        args: [
          ["go env", "print a Go environment variable"],
          ["CGO_ENABLED", "the cgo switch: 1 = compile C parts, 0 = refuse them"]
        ],
        output: "1",
        verify: "Output is 1. Also: go env GOCACHE → the build cache location.",
        errors: [
          { msg: "prints 0", fix: "Some environment or CI image disabled it: export CGO_ENABLED=1 before building." }
        ]
      }
    ]
  },
  {
    group: "Stage 4 · Build the executable",
    items: [
      {
        title: "Compile Live-Control — the exact build-deb.sh command",
        cmd: "go build -trimpath -ldflags \"-s -w\" -o dist/live-control.bin ./cmd",
        existing: true,
        why: "This is line 28 of packaging/build-deb.sh — the production build. It compiles the whole application (Go + the three cgo areas), links it, strips debug info and writes the release binary. Use the ★ explorer above to walk through everything that happens internally.",
        args: [
          ["go build", "compile + link the named packages into an executable"],
          ["-trimpath", "record only package-relative paths inside the binary — no /home/medprime/... leaks, reproducible builds"],
          ["-ldflags \"-s -w\"", "flags to the linker: -s strip symbol table, -w strip DWARF debug info → ~34% smaller binary"],
          ["-o dist/live-control.bin", "output file path (dist/ is created if missing)"],
          ["./cmd", "the package to build — the folder containing package main (cmd/main.go)"]
        ],
        output: "(silent — success prints nothing)",
        verify: "ls -l dist/live-control.bin  →  35,730,888 bytes\nfile dist/live-control.bin  →  ELF 64-bit LSB executable, x86-64 … stripped",
        errors: [
          { msg: "fatal error: pylonc/PylonC.h: No such file or directory", fix: "Pylon SDK missing — the cgo CFLAGS expect /opt/pylon/include (Stage 2)." },
          { msg: "fatal error: libavcodec/avcodec.h: No such file", fix: "FFmpeg dev packages missing (Stage 2)." },
          { msg: "cannot find package \"C\" / cgo: C compiler not found", fix: "CGO_ENABLED=0 or GCC missing (Stages 1–3)." },
          { msg: "gocv: undefined reference to cv::…", fix: "OpenCV version mismatch — gocv v0.31.0 needs OpenCV 4.6.x (check pkg-config --modversion opencv4)." }
        ]
      }
    ]
  },
  {
    group: "Stage 5 · Inspect the executable",
    items: [
      {
        title: "Identify the binary",
        cmd: "file dist/live-control.bin",
        why: "One-line sanity check: confirms you produced a real 64-bit x86 ELF, that it is dynamically linked (expects shared libraries) and stripped (release flags applied).",
        args: [
          ["file", "reads the first bytes of a file and identifies its format"],
          ["dist/live-control.bin", "the binary to inspect"]
        ],
        output: "dist/live-control.bin: ELF 64-bit LSB executable, x86-64, version 1 (SYSV),\ndynamically linked, interpreter /lib64/ld-linux-x86-64.so.2,\nBuildID[sha1]=6bb7c4b6…, for GNU/Linux 3.2.0, stripped",
        verify: "Says 'ELF 64-bit LSB executable, x86-64' — not 'shared object' (PIE) and not 'statically linked'.",
        errors: [
          { msg: "cannot open ... No such file or directory", fix: "The build didn't produce output here — rerun Stage 4 and read its errors." }
        ]
      },
      {
        title: "List shared library dependencies",
        cmd: "ldd dist/live-control.bin",
        why: "Runs the dynamic loader in trace mode and prints the full closure — every SONAME and where it resolves. This single command tells you what a clean machine will be missing. It's also the first thing collect-libs.sh runs (aborting if anything is unresolved).",
        args: [
          ["ldd", "List Dynamic Dependencies — executes the loader in listing mode"],
          ["dist/live-control.bin", "the ELF to trace"]
        ],
        output: "\tlibpylonc.so.10 => /opt/pylon/lib/libpylonc.so.10\n\tlibpylonbase.so.12 => /opt/pylon/lib/libpylonbase.so.12\n\tlibavcodec.so.60 => /lib/x86_64-linux-gnu/libavcodec.so.60\n\t… (274 entries total)\n\tlibc.so.6 => /lib/x86_64-linux-gnu/libc.so.6",
        verify: "grep -c '=>'  →  274 (full closure)\nldd … | grep 'not found'  →  empty (nothing unresolved)",
        errors: [
          { msg: "libpylonc.so.10 => not found", fix: "The RUNPATH /opt/pylon/lib doesn't resolve — Pylon SDK not installed at /opt/pylon." },
          { msg: "ldd: ldd works only on dynamic executables", fix: "You built with CGO_ENABLED=0 — rebuild properly (Stage 3)." }
        ]
      },
      {
        title: "Read the ELF dynamic section",
        cmd: "readelf -d dist/live-control.bin | grep -E 'NEEDED|RUNPATH'",
        why: "Shows the raw metadata the linker recorded: the 22 DT_NEEDED SONAMEs (the loader's shopping list) and the RUNPATH (/opt/pylon/lib — from your -Wl,-rpath flag). ldd shows resolution results; readelf shows the source of truth in the file itself.",
        args: [
          ["readelf -d", "print the .dynamic section of an ELF (tags like NEEDED, RUNPATH, INIT…)"],
          ["| grep -E 'NEEDED|RUNPATH'", "keep only the dependency and search-path lines"]
        ],
        output: "  (NEEDED)  Shared library: [libpylonc.so.10]\n  … 22 NEEDED entries …\n  (RUNPATH) Library runpath: [/opt/pylon/lib]",
        verify: "22 NEEDED lines + 1 RUNPATH line. Cross-check each NEEDED against the ldd resolution.",
        errors: [
          { msg: "readelf: Error: Not an ELF file", fix: "Wrong file path — or you're pointing it at the .deb instead of the binary." }
        ]
      }
    ]
  },
  {
    group: "Stage 6 · Package (your existing scripts)",
    items: [
      {
        title: "Full pipeline — one command",
        cmd: "./packaging/build-deb.sh",
        existing: true,
        why: "Your existing one-command pipeline: [1/4] compiles the binary, [2/4] runs collect-libs.sh (closure walk, glibc audit, VM simulation), [3/4] assembles the staging tree with launcher + Debian metadata + menu entry, [4/4] dpkg-deb builds the archive. The result needs NOTHING installed on the target — no apt, no network.",
        args: [
          ["./packaging/build-deb.sh", "bash script; set -euo pipefail aborts on the first error anywhere in the pipeline"]
        ],
        output: "== [1/4] compiling the Go binary\n== [2/4] collecting the bundled libraries\nHighest glibc symbol version required by the bundle: 2.38 (build machine: 2.39, VM: 2.41)\nVM simulation: every non-glibc dependency resolves from the bundle. OK.\n== [3/4] assembling the package\n== [4/4] dpkg-deb --build (this takes a few minutes)\nBuilt: dist/live-control_1.0.0-1_amd64.deb",
        verify: "ls -lh dist/live-control_1.0.0-1_amd64.deb  →  ≈125 MB\napt-level check: dpkg-deb -I dist/live-control_1.0.0-1_amd64.deb (prints the control file)",
        errors: [
          { msg: "FATAL: unresolved deps on the build machine", fix: "A DT_NEEDED library can't be found even where it was built — usually a broken SDK install. Fix that first; the script lists the offenders." },
          { msg: "FATAL: these libraries resolve OUTSIDE the bundle", fix: "The VM simulation caught a library resolving from your system instead of the bundle — a packaging bug in the closure walk. Read the offender list the script prints." }
        ]
      },
      {
        title: "Pylon smoke test (before shipping)",
        cmd: "./packaging/verify-bundle.sh",
        existing: true,
        why: "Compiles a small C program (packaging/pylontest.c) that replays the exact pylonc sequence PylonInitialize → Enumerate → Create → Open → Close → Terminate — with the camera emulator (PYLON_CAMEMU=1) and the launcher's LD_LIBRARY_PATH — against the STAGING bundle. Catches the dlopen-blind-spot class of bugs without a camera or a VM.",
        args: [
          ["./packaging/verify-bundle.sh", "gcc-compiles pylontest.c, then runs it with the staging bundle's library paths"]
        ],
        output: "--- running the Pylon smoke test against the staging bundle ---\nSMOKE TEST PASSED",
        verify: "'SMOKE TEST PASSED'. If it fails: rerun under strace -f -e trace=openat and look for the library that fails to open right before the abort.",
        errors: [
          { msg: "SMOKE TEST FAILED (exit 139/134)", fix: "A Pylon runtime lib is missing from the bundle (the dlopen blind spot). strace reveals which file; add it to collect-libs.sh's bundle set." }
        ]
      }
    ]
  },
  {
    group: "Stage 7 · Deploy & manage (target machine)",
    items: [
      {
        title: "Install the package",
        cmd: "sudo dpkg -i live-control_1.0.0-1_amd64.deb",
        why: "Copies the .deb to the instrument PC (USB stick, scp) and installs: unpacks data.tar.zst into /, runs postinst, registers everything. Because Depends is empty, no other package and no internet are required. Use the ★ explorer to watch the internals.",
        args: [
          ["dpkg -i", "install a .deb package file"],
          ["live-control_1.0.0-1_amd64.deb", "name_version_architecture.deb — the file built in Stage 6"]
        ],
        output: "Unpacking live-control (1.0.0-1) …\nSetting up live-control (1.0.0-1) …\nProcessing triggers for desktop-file-utils …",
        verify: "dpkg -l live-control  →  status 'ii' (installed)\nls /opt/live-control/live-control.bin exists",
        errors: [
          { msg: "dependency problems - dpkg refuses to configure", fix: "Only possible if Depends were non-empty. Your package has none — if you add some later, prefer sudo apt install ./file.deb which auto-resolves them." }
        ]
      },
      {
        title: "Run the application",
        cmd: "live-control",
        why: "Starts the app via the launcher (works from any directory; the menu entry does the same). The launcher sets LD_LIBRARY_PATH and INPUT_FOLDER, then execs the binary. First window: 700×450 'Live Control', camera auto-connects, web server on :8080.",
        args: [
          ["live-control", "/usr/bin/live-control is on the default PATH — the launcher script"]
        ],
        output: "(GUI) The Live Control window opens; log prints camera + server startup",
        verify: "Browser on the same LAN: http://<instrument-ip>:8080 → login page loads",
        errors: [
          { msg: "error while loading shared libraries: libpylonc.so.10", fix: "The launcher wasn't used (raw binary executed) or /opt/pylon/lib is missing — install the package properly." },
          { msg: "GUI doesn't start over SSH", fix: "No X display in this session — run on the machine's own desktop session (or export DISPLAY like run.sh does in dev)." },
          { msg: "no Basler camera detected", fix: "Camera/power — or Pylon runtime incomplete (the smoke test should have caught that pre-ship)." }
        ]
      },
      {
        title: "Verify & list the installation",
        cmd: "dpkg -L live-control && dpkg -V live-control",
        why: "-L lists every file the package installed (proof of what ships). -V verifies each against DEBIAN/md5sums — silent output means every file is intact; modified files are printed. Your safety net after suspecting corruption or manual tampering.",
        args: [
          ["dpkg -L", "List files owned by the package"],
          ["dpkg -V", "Verify files against recorded md5sums (conffiles that the technician edited are expected to show up — that's OK)"]
        ],
        output: "/.\n/opt\n/opt/live-control\n/opt/live-control/live-control.bin\n… (full file list)",
        verify: "-V prints nothing (or only data_move.json — an edited conffile, which is fine).",
        errors: [
          { msg: "??5????? /opt/live-control/live-control.bin", fix: "The binary differs from the md5 recorded at build — reinstall the package if unexplained." }
        ]
      },
      {
        title: "Remove / purge the package",
        cmd: "sudo dpkg -r live-control && sudo dpkg -P live-control",
        why: "-r removes the program but keeps conffiles (data_move.json) and data written at runtime (captured ws.jpg etc. in INPUT) — technician's calibration survives. -P purges those too — clean machine again. This is why conffiles exists.",
        args: [
          ["dpkg -r", "remove: delete package files, keep conffiles + runtime data"],
          ["dpkg -P", "purge: also delete conffiles (complete uninstall)"]
        ],
        output: "Removing live-control (1.0.0-1) …\n(then) Purging configuration files for live-control (1.0.0-1) …",
        verify: "dpkg -l live-control  →  no longer 'ii'; after -P the row disappears (or shows 'un').",
        errors: [
          { msg: "dpkg: warning: files list missing", fix: "Cosmetic warnings from leftover runtime files in /opt/live-control/INPUT (writable at runtime on purpose) — delete /opt/live-control manually after -P if you want a spotless machine." }
        ]
      }
    ]
  }
];

/* ═════════════════════════ DATA · COMPONENTS (Section C) ═════════════════════════ */

const COMPONENTS = [
  { e: "🐹", n: "Go compiler", d: "Turns Go source into machine code. Pure-Go packages (pion, gorilla, your app/gui/server code) need nothing but this. Also drives the whole pipeline: go build is the entry point that invokes cgo, gcc and the linker for you.", ref: "go build ./cmd — compiles ~all packages; caches results in GOCACHE" },
  { e: "🌉", n: "cgo", d: "The bridge between Go and C. When a file has import \"C\", cgo splits it into a Go half and a C half, generates wrapper functions that translate calling conventions (Go↔C) and memory rules, and passes the C half to gcc with your #cgo flags. It also lets C types (C.PYLON_DEVICE_HANDLE) appear in Go structs.", ref: "internal/camera/basler/*.go · internal/streaming/h264encoder.go — both contain import \"C\"" },
  { e: "📋", n: "C preprocessor (cpp)", d: "Runs before the C compiler and does textual copy-paste: every #include line is replaced by the full contents of the named header, #define constants are substituted, #ifdef branches selected. Your single '#include <pylonc/PylonC.h>' line expands to ~1,900 lines of C declarations. Integrated into gcc as its first stage.", ref: "#include <pylonc/PylonC.h> in camera.go — resolved against -I/opt/pylon/include" },
  { e: "🔨", n: "GCC (C compiler)", d: "Compiles the C halves that cgo generates (plus gocv's and Fyne's C code) into .o object files, then performs the final native link via the system linker (ld). Invoked by the go tool with your #cgo CFLAGS/LDFLAGS. On this machine: gcc 13.3.0.", ref: "#cgo LDFLAGS: -L/opt/pylon/lib -Wl,-rpath,/opt/pylon/lib -lpylonc -lpylonbase -lpylonutility (cgo_linux.go)" },
  { e: "🔗", n: "Linker", d: "Combines all object files into one executable. Records one DT_NEEDED entry per shared library linked and applies -Wl,-rpath as RUNPATH. Resolves symbols within the binary; cross-library symbols are left for the dynamic loader at runtime.", ref: "produced 22 DT_NEEDED + RUNPATH /opt/pylon/lib in dist/live-control.bin" },
  { e: "📄", n: "Header files (.h)", d: "Declarations — the C equivalent of an API description: function signatures, struct layouts, constants, typedefs. The compiler needs them to type-check calls (PylonInitialize takes what? returns what?). They are compile-time only and NEVER need to exist on the target machine.", ref: "/opt/pylon/include/pylonc/PylonC.h · /usr/include/x86_64-linux-gnu/libavcodec/avcodec.h · /usr/include/opencv4/…" },
  { e: "📚", n: "Shared libraries (.so)", d: "Compiled, position-independent machine code that multiple programs can share at runtime — the compiled implementation behind the headers. The SONAME (libpylonc.so.10) is the name the loader searches for. 'Native dependencies' = these files. Your app's closure: 274; bundled for shipping: 366 (incl. dlopen extras).", ref: "/opt/pylon/lib/libpylonc.so.10 · /lib/x86_64-linux-gnu/libopencv_core.so.406" },
  { e: "📷", n: "Basler Pylon SDK", d: "Basler's proprietary camera C API — enumerate, open, configure and grab frames from GigE/USB scientific cameras. Linked directly by your cgo code; its runtime subset (107 MB, selective: no viewer/Qt/CoaXPress) ships inside the .deb at /opt/pylon/lib. At runtime it dlopen()s transport layers — the ldd blind spot.", ref: "internal/camera/basler/: PylonInitialize, PylonEnumerateDevices, stream grabber, 5 buffers @30fps" },
  { e: "🚚", n: "Dynamic loader (ld-linux)", d: "/lib64/ld-linux-x86-64.so.2 — the first user-space code of your program that runs (named in PT_INTERP). Maps the program, reads DT_NEEDED, walks the search order, opens and maps each library, patches unresolved call addresses (relocations), then jumps to the entry point. Errors here are the 'cannot open shared object file' crashes.", ref: "interpreter /lib64/ld-linux-x86-64.so.2 — visible in the file output of your binary" },
  { e: "🗺️", n: "RUNPATH / RPATH", d: "Extra search directories baked into an ELF by the linker (rpath is the older, stronger variant). Your binary carries RUNPATH /opt/pylon/lib — that's how it finds Pylon on the dev machine with no env vars. Limitation: RUNPATH covers only that object's OWN direct DT_NEEDED entries — not dlopen lookups, not other libraries' deps. That's why the .deb uses LD_LIBRARY_PATH instead.", ref: "-Wl,-rpath,/opt/pylon/lib in cgo_linux.go → RUNPATH in the binary" },
  { e: "📍", n: "$ORIGIN", d: "A token the loader expands to 'the directory containing the file being loaded'. Pylon's own libraries carry $ORIGIN-based runpaths so each finds its siblings — libpylon_TL_usb.so finds libgxapi.so next to itself in /opt/pylon/lib. This is the standard mechanism for relocatable bundles and why your Pylon subset must stay together in one directory.", ref: "Pylon libs resolve libgxapi/libuxapi through $ORIGIN — noted in collect-libs.sh comments" },
  { e: "🧭", n: "LD_LIBRARY_PATH", d: "An environment variable holding extra library search directories — consulted by the loader BEFORE runpaths and system dirs, for every lookup in the process (direct, transitive and dlopen). Your launcher sets it to /opt/live-control/lib:/opt/pylon/lib, making bundled copies win over anything installed on the target.", ref: "export LD_LIBRARY_PATH=/opt/live-control/lib:/opt/pylon/lib — /usr/bin/live-control (launcher)" },
  { e: "📇", n: "pkg-config", d: "A tiny lookup tool that answers 'which flags does library X need?' from .pc files installed by -dev packages. gocv's build invokes pkg-config opencv4 to obtain the -I and -l flags for OpenCV automatically — you never wrote OpenCV's cgo flags by hand.", ref: "pkg-config --modversion opencv4 → 4.6.0 (build machine)" }
];

/* ═════════════════════════ DATA · MACHINES (Section D) ═════════════════════════ */

const MACHINE = {
  build: [
    { id: "go", label: "Go toolchain 1.27.3", target: false,
      build: "Compiles every Go package; drives cgo/gcc/linker. go.mod demands ≥1.26.4.",
      target: "Not needed. The Go source was already turned into machine code — no compiler exists on the instrument PC.",
      missing: "go build is impossible. Nothing else in the pipeline works." },
    { id: "gcc", label: "GCC 13.3.0 + preprocessor", target: false,
      build: "Compiles the C halves of the three cgo areas (Pylon, FFmpeg, OpenCV/GLFW) and performs the native link.",
      target: "Not needed — compilation is finished. The bundled .so files ARE the compiled result.",
      missing: "cgo fails: 'C compiler gcc not found'; the app cannot be built." },
    { id: "pylonsdk", label: "Pylon SDK (/opt/pylon)", target: false,
      build: "Headers (/opt/pylon/include) let gcc type-check Pylon calls; libs (/opt/pylon/lib) provide the link targets. The exact path is hard-coded in your #cgo flags.",
      target: "Not needed — the .deb ships a 107 MB runtime subset to /opt/pylon/lib itself. Note it lands at the SAME path, so the binary's baked RUNPATH works as a bonus on the target.",
      missing: "Build error: pylonc/PylonC.h not found." },
    { id: "opencv", label: "libopencv-dev (4.6.0)", target: false,
      build: "Headers + .so for linking gocv code (autofocus, overview capture, webcam). Version must match gocv v0.31.0.",
      target: "Not needed — the OpenCV .so files (11+ modules) are bundled in /opt/live-control/lib.",
      missing: "gocv build fails with undefined references to cv:: symbols." },
    { id: "ffmpeg", label: "FFmpeg dev libs (6.1.1)", target: false,
      build: "libavcodec/swscale/avutil headers + libs for h264encoder.go.",
      target: "Not needed — libavcodec.so.60 etc. are bundled.",
      missing: "h264encoder.go build fails: libavcodec/avcodec.h not found." },
    { id: "x11dev", label: "X11/GL dev packages", target: false,
      build: "Fyne's GLFW backend compiles against X11 and OpenGL headers.",
      target: "Not needed — the X11/GL client libraries are bundled; only the X server (display) itself must be present.",
      missing: "Fyne build fails: X11/Xlib.h not found." },
    { id: "modcache", label: "Go module cache (~/go/pkg/mod)", target: false,
      build: "All dependency sources for compilation.",
      target: "Not needed — dependencies are compiled into the binary already.",
      missing: "go build fails: missing go.sum entry / module not found." },
    { id: "dpkgdeb", label: "dpkg-deb", target: false,
      build: "Packs the staging tree into the .deb archive.",
      target: "Not needed — dpkg-deb is the BUILDER; the target uses dpkg (part of every Debian/Ubuntu base).",
      missing: "build-deb.sh fails at step 4." },
    { id: "source", label: "Project source + packaging/", target: false,
      build: "The input to everything.",
      target: "Not needed — and one of the goals of packaging: the instrument never needs sources, scripts or the repo.",
      missing: "— (this is the starting point)" }
  ],
  deploy: [
    { id: "debfile", label: "live-control_1.0.0-1_amd64.deb", target: true,
      build: "The output artifact — copied to the target by USB/scp.",
      target: "REQUIRED — the single input: sudo dpkg -i installs binary, 366 libraries, launcher, menu entry, config.",
      missing: "Nothing to install (that's the whole deployment)." },
    { id: "glibc", label: "glibc ≥ 2.38 (from the OS)", target: true,
      build: "Provides libc on the build machine; the audit ensures nothing requires newer than 2.39 symbols.",
      target: "REQUIRED — and deliberately NOT bundled. glibc must match the target's kernel/userspace; shipping a foreign glibc crashes processes. Ubuntu 24.04 = 2.39 ✓ (your VM: 2.41 ✓). Ubuntu 22.04 = 2.35 ✗ too old.",
      missing: "Errors like 'version GLIBC_2.38 not found' when running the binary." },
    { id: "display", label: "X11 display (desktop session)", target: true,
      build: "You test the GUI on your monitor.",
      target: "REQUIRED at runtime — Fyne opens a real window. Any desktop Ubuntu has it; headless/SSH sessions do not.",
      missing: "GUI fails to start (no DISPLAY) — the app needs an attached session." },
    { id: "dialout", label: "dialout group (serial access)", target: true,
      build: "Your dev user is in it already.",
      target: "REQUIRED for /dev/ttyACM0 — the stage controller. sudo usermod -aG dialout <user> + re-login, once per machine.",
      missing: "serial connection failed: permission denied — GUI starts but stage control doesn't work." },
    { id: "hardware", label: "Instruments (camera, stage, USB cam)", target: true,
      build: "Optional for building (Pylon emulator exists: PYLON_CAMEMU).",
      target: "REQUIRED for the app's actual function: Basler camera (GigE/USB), controller on /dev/ttyACM0, USB overview camera (index 0).",
      missing: "App runs, but 'no Basler camera detected' / 'microscope hello failed'." },
    { id: "network", label: "LAN (for :8080)", target: true,
      build: "—",
      target: "Needed only for the doctor's remote browser view. Install itself needs NO network.",
      missing: "App works locally; the doctor's page http://<ip>:8080 is unreachable." },
    { id: "nogo", label: "Go / GCC / SDKs / headers / apt", target: false, no: true,
      build: "All of these exist on the build machine (that's its job).",
      target: "NONE needed. The .deb is fully self-contained: Depends is empty, every non-glibc library ships inside.",
      missing: "Nothing — their absence is the design goal. (If you find yourself installing dev packages on the instrument PC, something in the bundle is broken.)" }
  ]
};

/* ═════════════════════════ DATA · FOLDER TREE (Section F) ═════════════════════════ */

const TREE = {
  name: "dist/", dir: true, open: true,
  info: "Everything the pipeline produces. Rebuildable at any time with packaging/build-deb.sh — never commit or hand-edit.",
  children: [
    { name: "live-control.bin", size: "34 MB",
      info: "The raw Go build (stage 4–6 of the flow): ELF64 x86-64, stripped, web UI embedded. Runs on the build machine; needs stages 7–11 to run anywhere else." },
    { name: "live-control_1.0.0-1_amd64.deb", size: "125 MB",
      info: "The final deliverable: ar archive = debian-binary + control.tar.zst + data.tar.zst. Name convention: package_version_architecture.deb. Depends: empty." },
    { name: "staging/", dir: true,
      info: "The exact directory tree that gets packed into the .deb (dpkg-deb --build packs this verbatim; paths become absolute at install). Built by collect-libs.sh + build-deb.sh.",
      children: [
        { name: "DEBIAN/", dir: true,
          info: "Package metadata — becomes control.tar.zst inside the .deb. All four files are generated by build-deb.sh.",
          children: [
            { name: "control", info: "Identity + dependencies: Package live-control, Version 1.0.0-1, Architecture amd64, Section science, Depends: (empty — the whole point), Description. Installed-Size computed via du -sk." },
            { name: "postinst", info: "Maintainer script, runs as root after install ('configure'): chmod 0777 INPUT (app writes ws.jpg there), chmod 0666 data_move.json (per-machine calibration edits), update-desktop-database (menu index)." },
            { name: "conffiles", info: "Marks /opt/live-control/INPUT/data_move.json as a config file — dpkg asks before overwriting a locally-edited copy on package upgrade, protecting per-unit calibration." },
            { name: "md5sums", info: "One MD5 per installed file → dpkg -V live-control verifies the entire installation later." }
          ]},
        { name: "opt/live-control/", dir: true,
          info: "The application itself — installed to /opt/live-control on the target.",
          children: [
            { name: "live-control.bin", size: "34 MB", info: "The executable (same file as dist/live-control.bin, installed 0755)." },
            { name: "INPUT/", dir: true,
              info: "Per-machine data dir; INPUT_FOLDER env var (set by the launcher) points the app here. Made world-writable by postinst.",
              children: [
                { name: "data_move.json", info: "Machine configuration/calibration: focus window, LED values, positions, pixel→stage calibration. THE file the technician edits per instrument (protected by conffiles). ws.jpg etc. get written here at runtime." }
              ]},
            { name: "lib/", dir: true, size: "307 MB",
              info: "259 bundled shared libraries — the non-glibc, non-Pylon closure: OpenCV (11 modules), FFmpeg (avcodec/swscale/avutil + x264), X11/GL client stack, and every transitive dependency. Copied under SONAMEs so DT_NEEDED resolves." }
          ]},
        { name: "opt/pylon/lib/", dir: true, size: "107 MB",
          info: "Pylon runtime subset at the EXACT path the binary's RUNPATH expects. Includes link-closure libs + dlopen-only extras: libpylon_TL_*.so transport layers, libgxapi/libuxapi (USB), gentlproducer/, liblog4cpp (the one whose absence crashed the first VM). Excluded (~1.3 GB unused): pylonviewer, Qt, CoaXPress, DataProcessing GUI." },
        { name: "usr/bin/", dir: true,
          info: "On the default PATH — the user-facing entry point.",
          children: [
            { name: "live-control", info: "The launcher: exports LD_LIBRARY_PATH=/opt/live-control/lib:/opt/pylon/lib + INPUT_FOLDER, then execs the binary. LD_LIBRARY_PATH (not rpath-patching) is used because it covers dlopen and transitive lookups too." }
          ]},
        { name: "usr/share/applications/", dir: true,
          info: "Freedesktop menu integration.",
          children: [
            { name: "live-control.desktop", info: "Menu entry: Name 'Live Control', Exec=/usr/bin/live-control, Icon=live-control, Categories=Science. After postinst runs update-desktop-database, the app appears in the application menu." }
          ]},
        { name: "usr/share/pixmaps/", dir: true,
          info: "System icon location.",
          children: [
            { name: "live-control.png", info: "The app icon — copied from internal/gui/component/micalys-logo.png by build-deb.sh." }
          ]}
      ]}
  ]
};

/* ═════════════════════════ DATA · GLOSSARY ═════════════════════════ */

const GLOSSARY = [
  ["cgo", "Go's built-in C interoperability mechanism. A file with import \"C\" can call C functions and use C types; cgo compiles the C parts with gcc and generates bridge code. Live-Control uses it for Pylon, FFmpeg and (via gocv) OpenCV."],
  ["CGO_ENABLED", "Go environment switch (0/1) that enables or disables C compilation. Must stay 1 for this project — three code areas require it. Setting it to 0 yields a static binary but breaks this build (verified)."],
  ["ELF", "Executable and Linkable Format — the standard binary container on Linux: machine code plus headers describing how to load it, what it needs (DT_NEEDED), and metadata. Identified by the magic bytes \\x7fELF."],
  ["DT_NEEDED", "An entry in an ELF's .dynamic section naming one shared library (by SONAME) that must be found and loaded before the program runs. live-control.bin has 22; each loaded library adds its own."],
  ["SONAME", "The 'shared object name' — the library identity the loader searches for, e.g. libpylonc.so.10. Versioned to allow multiple incompatible versions to coexist. On disk it is often a symlink to libpylonc.so.10.x.y."],
  ["RUNPATH", "A directory list baked into an ELF (via -Wl,-rpath) that the loader searches for THAT object's own DT_NEEDED entries. Your binary: /opt/pylon/lib. Weaker than the legacy RPATH (which applies to the whole dependency tree)."],
  ["RPATH", "The older, stronger sibling of RUNPATH: if present, its directories apply to the loaded object AND everything it loads (transitively). Modern linkers emit RUNPATH instead; DT_RPATH only wins when RUNPATH is absent."],
  ["$ORIGIN", "Token in RUNPATH/RPATH meaning 'the directory of the file currently being loaded'. Lets bundles be relocatable and lets Pylon's libs find their siblings. Expanded by the loader, not the shell."],
  ["LD_LIBRARY_PATH", "Environment variable with extra library search directories. Consulted for EVERY lookup in the process (direct, transitive, dlopen) before runpaths and system paths. The launcher sets it to the two bundle dirs — making the .deb self-contained."],
  ["Dynamic loader (ld-linux)", "/lib64/ld-linux-x86-64.so.2 — the program named in PT_INTERP; the first user-space code that runs. Maps the program + all DT_NEEDED libraries, applies relocations, then jumps to the entry point."],
  ["ldconfig / ld.so.cache", "ldconfig scans standard library directories and builds /etc/ld.so.cache, a fast lookup index the loader consults after LD_LIBRARY_PATH/RUNPATH. Run it after hand-installing libs into system dirs."],
  ["dlopen", "C API to load a shared library at RUNTIME (not link time). dlopened libraries are invisible to ldd/DT_NEEDED — Pylon loads its transport layers this way, which caused the missing-liblog4cpp VM crash."],
  ["Relocation", "The loader's step of patching call addresses: your binary's call to PylonInitialize() has no address until the loader maps libpylonc.so.10 and writes the real one in. 'Dynamic linking' is essentially this."],
  ["Preprocessor", "First stage of C compilation (cpp). Purely textual: pastes #include files in, expands #define macros, evaluates #ifdef. gcc runs it automatically; gcc -E shows the result."],
  ["Translation unit", "One C source file after preprocessing — includes pasted in. Each .cgo2.c file and each .so was originally one translation unit. Explains why headers are re-expanded per file (and why C builds are slow with big headers)."],
  ["Linker", "Tool that combines object files into one executable/static library, or records dependencies for dynamic linking. Go uses its own linker plus the system one (external linking mode) when cgo is involved."],
  ["Static linking", "Library code is copied INTO the executable at build time — no runtime dependencies, huge binary, Go's default for pure-Go builds (CGO_ENABLED=0)."],
  ["Dynamic linking", "The executable records library names (DT_NEEDED); a loader finds and maps them at startup. Live-Control's mode — required by cgo, and the reason bundling exists."],
  ["glibc", "GNU C library — the userspace foundation every Linux program uses (libc.so.6: malloc, threads, syscalls). NEVER bundle it: it must match the target's kernel/userspace intimately. Forward-compatible: apps built against older glibc run on newer ones."],
  ["Symbol versioning (GLIBC_2.38)", "Each glibc symbol carries a version tag (e.g. GLIBC_2.38); the loader checks the target glibc provides it. Your audit guarantees the bundle needs at most 2.39 symbols — readelf --version-info reads them."],
  ["Build cache (GOCACHE)", "Directory where go build stores compiled packages, keyed by content. Makes rebuilds nearly instant and enables cross-project sharing. rm -rf dist/ never invalidates it."],
  ["Module cache (~/go/pkg/mod)", "Downloaded Go dependency sources, content-addressed, verified against go.sum. After go mod download once, builds need no network."],
  ["go.sum", "File with cryptographic hashes of every module version used. go build verifies downloads against it — tamper protection."],
  ["go:embed", "Compile-time directive that packs static files INTO the binary (web/embed.go: index.html, js/, css/, images/). This is why the .deb needs no web/ folder beside the app."],
  ["-dev package", "apt package variant containing headers + link symlinks for developers (libopencv-dev vs libopencv). The runtime copy exists on desktops already, but compiling needs the -dev one. Never needed on the deployment machine."],
  ["Staging tree", "The directory assembled exactly as it will be installed (dist/staging). dpkg-deb packs it verbatim; testable before shipping (verify-bundle.sh runs against it)."],
  [".deb", "Debian package: an ar archive of debian-binary, control.tar.zst (metadata) and data.tar.zst (files). Installed/removed/verified by dpkg; apt adds dependency resolution."],
  ["dpkg", "The low-level package tool present on every Debian/Ubuntu: -i install, -r remove, -P purge, -L list files, -V verify, -l list status."],
  ["dpkg-deb", "The .deb BUILDER tool: --build packs a staging tree, -I shows control, -c lists contents. Lives on the build machine only."],
  ["ar archive", "The ancient Unix archiver format that wraps the .deb's three members. ar t file.deb reveals them."],
  ["postinst", "Maintainer script executed after installation ('configure'). Yours fixes INPUT permissions and refreshes the menu database."],
  ["conffiles", "Debian file listing config files the admin may edit. On upgrade, dpkg prompts instead of overwriting an edited file; dpkg -r keeps them, dpkg -P deletes them."],
  ["md5sums", "Per-file checksums recorded at build; dpkg -V compares the installed files against them — instant integrity check."],
  ["patchelf", "Tool for rewriting ELF metadata post-build (e.g. --set-rpath). A valid alternative to the launcher approach — your pipeline documents why it chose LD_LIBRARY_PATH instead (dlopen coverage)."],
  ["-trimpath", "go build flag: strip build-machine paths from the binary (no /home/medprime leaks; reproducible builds)."],
  ["-ldflags \"-s -w\"", "Linker flags: -s strip symbol table, -w strip DWARF debug info. ~34% smaller release binary; costs gdb debuggability."],
  ["PIE", "Position-Independent Executable — loaded at a randomized address (security hardening). Your binary is EXEC (fixed address), typical for Go; irrelevant to the packaging flow."]
];

/* ═════════════════════════ DATA · QUIZZES ═════════════════════════ */

const QUIZZES = {
  commands: [
    { q: "In 'go build -trimpath -ldflags \"-s -w\" -o dist/live-control.bin ./cmd' — what does ./cmd mean?",
      o: ["a single Go file to compile", "the package folder containing package main — the build's starting point", "the output directory", "a linker flag"],
      a: 1, e: "Go builds packages, not files: ./cmd is the directory whose main() becomes the executable's entry (cmd/main.go → internal/app.Run())." },
    { q: "What do the -ldflags \"-s -w\" accomplish?",
      o: ["Speed up compilation by skipping tests", "Strip the symbol table and debug info — the binary is ~34% smaller and shows as 'stripped'", "Enable link-time optimization", "Set the ELF interpreter path"],
      a: 1, e: "-s strips symbols, -w strips DWARF. Cost: no gdb debug info — the right trade-off for release builds, as chosen by build-deb.sh." },
    { q: "Which command proves the .deb installed correctly and all files are intact on the instrument PC?",
      o: ["dpkg -L live-control && dpkg -V live-control (silent -V output = intact)", "ldd /usr/bin/live-control", "go build ./cmd", "apt update"],
      a: 0, e: "-L lists every installed file (from live-control.list); -V re-checks each against DEBIAN/md5sums. ldd on the launcher script is meaningless — it's a shell script, not an ELF." }
  ],
  flow: [
    { q: "In which order does packaging/build-deb.sh run its four stages?",
      o: ["collect → compile → assemble → build", "compile → collect → assemble → build", "assemble → compile → collect → build", "compile → assemble → build → collect"],
      a: 1, e: "Exactly as its echo lines show: [1/4] go build, [2/4] collect-libs.sh, [3/4] assemble launcher + DEBIAN metadata, [4/4] dpkg-deb --build." },
    { q: "Stage 6 produces a binary that runs on the build machine but nowhere else. What makes stages 8–12 necessary?",
      o: ["The binary is missing the web UI until packaging", "20 of its 22 direct dependencies (and ~250 transitive ones) don't exist on a clean machine", "The binary needs a Go runtime installed on the target", "dpkg must recompile it for the target CPU"],
      a: 1, e: "It is dynamically linked: the loader must find every DT_NEEDED library (plus dlopen extras). Clean machines don't have Pylon, OpenCV or FFmpeg — so the pipeline bundles all 366 of them." },
    { q: "What does the launcher stage (9) do that the binary's baked RUNPATH cannot?",
      o: ["Strip debug information at install time", "Make every library lookup (incl. dlopen and transitive deps) find the bundled copies", "Compress the libraries on first run", "Set the camera's pixel format"],
      a: 1, e: "RUNPATH only covers the binary's own direct DT_NEEDED entries. LD_LIBRARY_PATH from the launcher covers EVERY lookup in the process — including Pylon's dlopen()ed transport layers." }
  ],
  arch: [
    { q: "During compilation of basler/camera.go, what does the preprocessor do with '#include <pylonc/PylonC.h>'?",
      o: ["Compiles PylonC.h into an object file", "Textually pastes the header's ~1,900 lines of declarations into the cgo-generated C file", "Links libpylonc.so.10 into the binary", "Downloads the Pylon SDK headers"],
      a: 1, e: "The preprocessor is pure text substitution — run by gcc as its first stage, on every file containing the include." },
    { q: "What does cgo produce for camera.go (a file containing import \"C\")?",
      o: ["A single combined object file", "A Go half (.cgo1.go) for the Go compiler and a C half (.cgo2.c) for gcc", "A Python bridge script", "Two separate executables that communicate over IPC"],
      a: 1, e: "cgo splits each file and generates bridge functions handling the Go↔C calling-convention and memory differences." },
    { q: "Which dependency would keep compiling fine with CGO_ENABLED=0?",
      o: ["gocv (OpenCV)", "internal/camera/basler", "modernc.org/sqlite", "internal/streaming (FFmpeg encoder)"],
      a: 2, e: "modernc.org/sqlite is a pure-Go reimplementation — chosen deliberately to avoid a 4th native dependency. The other three are cgo-bound." }
  ],
  machines: [
    { q: "Does the instrument PC need the Pylon SDK (headers) installed?",
      o: ["Yes — the camera calls must be type-checked at runtime", "No — headers are compile-time only; the .deb ships the runtime libs itself", "Only for GigE cameras", "Only when the doctor's browser connects"],
      a: 1, e: "Headers only matter while gcc compiles. The 107 MB runtime subset ships inside the .deb at /opt/pylon/lib — the same path RUNPATH expects." },
    { q: "The target machine must have glibc…",
      o: ["≥ 2.38 — and it must be the OS's own (never bundled)", "exactly 2.39, bundled inside the .deb", "≥ 2.35 (Ubuntu 22.04 is fine)", "no requirement at all"],
      a: 0, e: "Bundling glibc crashes processes; the audit guarantees the bundle needs at most GLIBC_2.38 symbols. Ubuntu 24.04 (2.39) and your VM (2.41) pass — 22.04 (2.35) would NOT." },
    { q: "What is the ONE thing the technician must configure on the target machine after installing the .deb?",
      o: ["Install OpenCV", "Add the user to the dialout group (serial port)", "Set LD_LIBRARY_PATH globally", "Install the Go toolchain"],
      a: 1, e: "Everything else ships in the package. Serial access to /dev/ttyACM0 is a Linux permission, not a file you can bundle: sudo usermod -aG dialout <user>, then re-login." }
  ],
  elf: [
    { q: "What do the 22 DT_NEEDED entries in live-control.bin mean?",
      o: ["22 sections of debug info", "The SONAMEs of shared libraries the loader must find before the program can run", "22 CPU features required", "22 Go packages in the binary"],
      a: 1, e: "DT_NEEDED is the executable's library shopping list. If ANY entry can't be found, you get 'cannot open shared object file' and the program never starts." },
    { q: "RUNPATH /opt/pylon/lib on live-control.bin is searched…",
      o: ["for every library lookup in the process, including dlopen", "only when resolving the binary's own direct DT_NEEDED entries", "before LD_LIBRARY_PATH", "by dpkg during installation"],
      a: 1, e: "RUNPATH is per-object: it covers only the binary's direct dependencies. Transitive and dlopen lookups use each loaded object's own paths — which is why the launcher's LD_LIBRARY_PATH is the stronger mechanism." },
    { q: "Why does ldd not warn you about libpylon_TL_usb.so being missing from the bundle?",
      o: ["ldd only checks the first 22 dependencies", "It is dlopen()ed at runtime, so it never appears in DT_NEEDED or ldd output", "libpylon_TL_usb.so is statically linked", "ldd hides Pylon libraries for licensing reasons"],
      a: 1, e: "The dlopen blind spot — exactly what caused the GenApi/liblog4cpp crash on the first VM deploy. Your pipeline compensates by bundling the transport layers explicitly and smoke-testing with verify-bundle.sh." }
  ],
  packaging: [
    { q: "What does the empty 'Depends:' field in DEBIAN/control achieve?",
      o: ["dpkg skips integrity checks", "The package installs with zero other packages required — no apt, no network", "The package cannot be upgraded", "Dependencies are resolved from source code"],
      a: 1, e: "dpkg checks Depends before configuring; an empty list means nothing else must be present. This is what makes the .deb fully self-contained." },
    { q: "Why is INPUT/data_move.json listed in DEBIAN/conffiles?",
      o: ["To compress it better", "So dpkg asks before overwriting a technician-edited calibration file on package upgrade", "To prevent the app from reading it", "To require a config-file password at install"],
      a: 1, e: "conffiles are 'owned by the local admin': on upgrade, an edited file triggers a prompt instead of silent replacement — protecting per-machine calibration." },
    { q: "What is the difference between 'dpkg -r' and 'dpkg -P'?",
      o: ["-r removes the binary; -P removes the launcher", "-r keeps conffiles (data_move.json); -P deletes them too", "-r requires root; -P doesn't", "No difference — P is an alias"],
      a: 1, e: "Remove vs purge: -P also deletes protected conffiles. Runtime-written data in INPUT (ws.jpg …) survives both by design." }
  ]
};

/* ════════════════════════════════════════════════════════════════════
   ENGINE — rendering + interactivity
   ════════════════════════════════════════════════════════════════════ */

const $  = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));

/* ── progress (localStorage) ─────────────────────────────────────────── */
const PROG_KEY = "lc-guide-v1";
let progress = { sections: [], flow: [], explorer: [], quizzes: [] };
try { progress = Object.assign(progress, JSON.parse(localStorage.getItem(PROG_KEY) || "{}")); } catch (e) {}

const MAX = { sections: 8, flow: 12, explorer: EXPLORER.length, quizzes: Object.keys(QUIZZES).length };

function saveProgress() {
  try { localStorage.setItem(PROG_KEY, JSON.stringify(progress)); } catch (e) {}
  const total = MAX.sections + MAX.flow + MAX.explorer + MAX.quizzes;
  const done  = progress.sections.length + progress.flow.length +
                progress.explorer.length + progress.quizzes.length;
  const pct = Math.round((done / total) * 100);
  $("#progress-pct").textContent = pct + "%";
  $("#progress-fill").style.width = pct + "%";
  $("#topbar-progress-fill").style.width = pct + "%";
  const hints = [];
  if (progress.flow.length < MAX.flow)       hints.push("open flow nodes");
  if (progress.explorer.length < MAX.explorer) hints.push("finish command explorers");
  if (progress.quizzes.length < MAX.quizzes)  hints.push("complete quizzes");
  $("#progress-hint").textContent = hints.length
    ? "Left to do: " + hints.join(" · ") : "All done — you know this pipeline cold 🎉";
}

/* ── escaping (data → HTML) ──────────────────────────────────────────── */
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* ── tooltips (glossary-driven) ──────────────────────────────────────── */
const glossMap = {};
GLOSSARY.forEach(g => glossMap[g[0].toLowerCase()] = g[1]);
const TERM_ALIASES = {
  "dt-needed": "dt_needed",
  "ld-library-path": "ld_library_path",
  "origin": "$origin"
};

const tip = $("#tooltip");
document.addEventListener("mouseover", e => {
  const el = e.target.closest(".term");
  if (!el) return;
  const raw = (el.dataset.t || el.textContent).toLowerCase().trim();
  const key = TERM_ALIASES[raw] || raw;
  const def = glossMap[key];
  if (!def) return;
  tip.innerHTML = '<span class="tt-term">' + esc(el.textContent) + "</span>" + esc(def);
  tip.classList.add("show");
});
document.addEventListener("mousemove", e => {
  if (!tip.classList.contains("show")) return;
  const pad = 14;
  let x = e.clientX + pad, y = e.clientY + pad;
  const r = tip.getBoundingClientRect();
  if (x + r.width > window.innerWidth - 8)  x = e.clientX - r.width - pad;
  if (y + r.height > window.innerHeight - 8) y = e.clientY - r.height - pad;
  tip.style.left = x + "px"; tip.style.top = y + "px";
});
document.addEventListener("mouseout", e => {
  if (e.target.closest && e.target.closest(".term")) tip.classList.remove("show");
});

/* ── copy buttons ────────────────────────────────────────────────────── */
function bindCopy(btn, getText) {
  btn.addEventListener("click", () => {
    const text = getText();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok, fail);
    } else fail();
    function ok()   { flash("Copied ✓"); }
    function fail() {
      const ta = document.createElement("textarea");
      ta.value = text; document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); flash("Copied ✓"); }
      catch (e) { flash("Copy failed"); }
      document.body.removeChild(ta);
    }
    function flash(msg) {
      const old = btn.textContent;
      btn.textContent = msg; btn.classList.add("copied");
      setTimeout(() => { btn.textContent = old; btn.classList.remove("copied"); }, 1200);
    }
  });
}

/* ── A · flowchart ───────────────────────────────────────────────────── */
function renderFlow() {
  const fc = $("#flowchart");
  FLOW.forEach((n, i) => {
    const node = document.createElement("div");
    node.className = "flow-node" + (progress.flow.includes(n.id) ? " visited" : "");
    node.dataset.id = n.id;
    node.innerHTML =
      '<span class="flow-node-check">✓</span>' +
      '<div class="flow-node-head"><span class="flow-node-num">' + n.num + "</span>" +
      '<div><div class="flow-node-title">' + esc(n.title) + '</div>' +
      '<div class="flow-node-sub">' + esc(n.sub) + "</div></div></div>";
    node.addEventListener("click", () => selectFlowNode(n.id));
    fc.appendChild(node);
    if (i < FLOW.length - 1) {
      const ar = document.createElement("div");
      ar.className = "flow-arrow";
      fc.appendChild(ar);
    }
  });
}

function selectFlowNode(id) {
  $$(".flow-node").forEach(n => n.classList.toggle("selected", n.dataset.id === id));
  const n = FLOW.find(x => x.id === id);
  const d = $("#flow-detail");
  d.innerHTML =
    "<h4>" + n.num + " · " + esc(n.title) + "</h4>" +
    '<div class="fd-sub">' + esc(n.sub) + "</div>" +
    '<div class="fd-section"><div class="fd-label">What happens</div><div class="fd-text">' + esc(n.what) + "</div></div>" +
    '<div class="fd-section"><div class="fd-label">Why</div><div class="fd-text">' + esc(n.why) + "</div></div>" +
    '<div class="fd-section"><div class="fd-label">Tools</div><div class="fd-text">' + esc(n.tools) + "</div></div>" +
    '<div class="fd-section"><div class="fd-label">Input → Output</div><div class="fd-text">' + esc(n.input) + " → " + esc(n.output) + "</div></div>" +
    '<div class="fd-section"><div class="fd-label">Files created / involved</div><div class="fd-files">' +
      n.files.map(f => '<span class="fd-file">' + esc(f) + "</span>").join("") + "</div></div>" +
    '<div class="fd-section"><div class="fd-label">Command</div><div class="fd-cmd">' + esc(n.cmd) + "</div></div>";
  const node = $('.flow-node[data-id="' + id + '"]');
  if (node) {
    node.classList.add("visited");
    if (node.scrollIntoView) node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  if (!progress.flow.includes(id)) { progress.flow.push(id); saveProgress(); }
}

/* ── B · command explorer (★) ────────────────────────────────────────── */
let exState = { id: null, step: 0 };

function renderExplorer() {
  const tabs = $("#explorer-tabs");
  EXPLORER.forEach(c => {
    const t = document.createElement("button");
    t.className = "explorer-tab" + (progress.explorer.includes(c.id) ? " done" : "");
    t.textContent = c.label;
    t.dataset.id = c.id;
    t.addEventListener("click", () => loadExplorer(c.id, 0));
    tabs.appendChild(t);
  });
  loadExplorer(EXPLORER[0].id, 0);
}

function loadExplorer(id, step) {
  exState = { id, step };
  const c = EXPLORER.find(x => x.id === id);
  $$(".explorer-tab").forEach(t => t.classList.toggle("active", t.dataset.id === id));
  $("#explorer-cmd-text").textContent = c.cmd;
  const box = $("#explorer-steps");
  box.innerHTML = c.steps.map((s, i) =>
    '<div class="ex-step' + (i === step ? " active" : "") + '" data-i="' + i + '">' +
      '<div class="ex-step-num">Step ' + (i + 1) + " / " + c.steps.length + "</div>" +
      '<div class="ex-step-title">' + esc(s.t) + "</div>" +
      '<div class="ex-step-text">' + esc(s.d) + "</div></div>").join("");
  const dots = document.createElement("div");
  dots.className = "ex-dots";
  dots.innerHTML = c.steps.map((_, i) => '<span class="ex-dot' + (i <= step ? " on" : "") + '"></span>').join("");
  box.appendChild(dots);
  $("#explorer-step-count").textContent = step + " / " + c.steps.length;
  $("#explorer-prev").disabled = step === 0;
  $("#explorer-next").textContent = step === c.steps.length - 1 ? "Finish ✓" : "Next step →";
  $("#explorer-output").textContent = (step === c.steps.length - 1) ? c.output : "";
}

function explorerAdvance(dir) {
  const c = EXPLORER.find(x => x.id === exState.id);
  const next = exState.step + dir;
  if (next < 0) return;
  if (next >= c.steps.length) {
    if (!progress.explorer.includes(c.id)) { progress.explorer.push(c.id); saveProgress(); }
    const tab = $('.explorer-tab[data-id="' + c.id + '"]');
    if (tab) tab.classList.add("done");
    loadExplorer(c.id, c.steps.length - 1);
    return;
  }
  loadExplorer(c.id, next);
}

/* ── B · command cards ───────────────────────────────────────────────── */
function renderCommands() {
  const root = $("#commands-list");
  COMMANDS.forEach(group => {
    const g = document.createElement("div");
    g.className = "command-group";
    g.innerHTML = '<div class="command-group-title">' + group.group + "</div>";
    group.items.forEach(item => {
      const card = document.createElement("div");
      card.className = "command-card";
      const id = "c" + Math.random().toString(36).slice(2, 8);
      card.innerHTML =
        '<div class="command-card-head">' +
          '<div class="command-card-head-left">' +
            '<div class="cmd-title">' + esc(item.title) +
              (item.existing ? ' <span class="badge badge-existing">existing script</span>' : "") +
            "</div>" +
            '<div class="cmd-text">' + esc(item.cmd) + "</div>" +
          "</div>" +
          '<button class="btn btn-copy" data-copy>Copy</button>' +
        "</div>" +
        '<div class="cmd-tabs">' +
          ["why", "args", "output", "verify", "errors"].map((k, i) =>
            '<button class="cmd-tab' + (i === 0 ? " active" : "") + '" data-tab="' + k + '">' +
            { why: "What & why", args: "Arguments", output: "Expected output", verify: "Verify", errors: "Common errors" }[k] +
            "</button>").join("") +
        "</div>" +
        '<div class="cmd-tab-body active" data-body="why">' +
          '<div class="fd-text">' + esc(item.why) + "</div></div>" +
        '<div class="cmd-tab-body" data-body="args"><table class="arg-table">' +
          item.args.map(a => "<tr><td>" + esc(a[0]) + "</td><td>" + esc(a[1]) + "</td></tr>").join("") +
        "</table></div>" +
        '<div class="cmd-tab-body" data-body="output"><pre class="mini-term">' + esc(item.output) + "</pre></div>" +
        '<div class="cmd-tab-body" data-body="verify"><div class="verify-box">' + esc(item.verify) + "</div></div>" +
        '<div class="cmd-tab-body" data-body="errors">' +
          item.errors.map(e => '<div class="err-item"><div class="err-msg">' + esc(e.msg) + '</div><div class="err-fix">' + esc(e.fix) + "</div></div>").join("") +
        "</div>";
      // tab switching
      $$(".cmd-tab", card).forEach(tab => tab.addEventListener("click", () => {
        $$(".cmd-tab", card).forEach(t => t.classList.toggle("active", t === tab));
        $$(".cmd-tab-body", card).forEach(b => b.classList.toggle("active", b.dataset.body === tab.dataset.tab));
      }));
      // copy
      const cbtn = $("[data-copy]", card);
      bindCopy(cbtn, () => item.cmd);
      g.appendChild(card);
    });
    root.appendChild(g);
  });
}

/* ── C · component cards ─────────────────────────────────────────────── */
function renderComponents() {
  const root = $("#components");
  COMPONENTS.forEach(c => {
    const card = document.createElement("div");
    card.className = "comp-card";
    card.innerHTML =
      '<div class="comp-card-head"><span class="comp-emoji">' + c.e + '</span>' +
      '<span class="comp-name">' + esc(c.n) + '</span><span class="comp-hint">▸</span></div>' +
      '<div class="comp-body"><p>' + esc(c.d) + '</p><div class="comp-ref">in your project: ' + esc(c.ref) + "</div></div>";
    $(".comp-card-head", card).addEventListener("click", () => card.classList.toggle("open"));
    root.appendChild(card);
  });
}

/* ── D · machine chips ───────────────────────────────────────────────── */
function renderMachines() {
  const mk = (list, rootSel) => {
    const root = $(rootSel);
    list.forEach(c => {
      const chip = document.createElement("button");
      chip.className = "chip" + (c.no ? " no" : "");
      chip.textContent = c.label;
      chip.dataset.id = c.id;
      chip.addEventListener("click", () => {
        $$(".chip", $(rootSel)).forEach(x => x.classList.toggle("selected", x === chip));
        showMachineDetail(c);
      });
      root.appendChild(chip);
    });
  };
  mk(MACHINE.build, "#chips-build");
  mk(MACHINE.deploy, "#chips-deploy");
}

function showMachineDetail(c) {
  const d = $("#machine-detail");
  d.innerHTML =
    "<h4>" + esc(c.label) + "</h4>" +
    '<div class="md-roles">' +
      '<div class="md-role md-build"><b>Build machine</b>' + esc(c.build) + "</div>" +
      '<div class="md-role md-target"><b>Deployment machine</b>' + esc(c.target) + "</div>" +
    "</div>" +
    '<div class="md-missing">' + esc(c.missing) + "</div>";
}

/* ── F · folder tree ─────────────────────────────────────────────────── */
function renderTree() {
  const root = $("#tree");
  function build(node, parentEl) {
    const n = document.createElement("div");
    const head = document.createElement("div");
    head.className = "tree-node";
    head.innerHTML =
      (node.dir ? '<span class="t-caret">' + (node.open ? "▾" : "▸") + "</span>" : '<span class="t-caret">·</span>') +
      (node.dir ? '<span class="t-dir">' : '<span class="t-file">') + esc(node.name) + "</span>" +
      (node.size ? ' <span class="t-size">' + esc(node.size) + "</span>" : "");
    n.appendChild(head);
    let kids = null;
    if (node.dir && node.children) {
      kids = document.createElement("div");
      kids.className = "tree-children" + (node.open ? " open" : "");
      node.children.forEach(ch => build(ch, kids));
      n.appendChild(kids);
    }
    head.addEventListener("click", () => {
      $$(".tree-node").forEach(x => x.classList.remove("selected"));
      head.classList.add("selected");
      $("#tree-info").innerHTML = "<h4>" + esc(node.name) + "</h4><p>" + esc(node.info) + "</p>";
      if (kids) {
        const open = kids.classList.toggle("open");
        const caret = $(".t-caret", head);
        if (caret) caret.textContent = open ? "▾" : "▸";
      }
    });
    parentEl.appendChild(n);
  }
  build(TREE, root);
}

/* ── G · glossary ────────────────────────────────────────────────────── */
function renderGlossary() {
  const list = $("#glossary-list");
  GLOSSARY.forEach(g => {
    const el = document.createElement("div");
    el.className = "gloss-item";
    el.dataset.term = g[0].toLowerCase();
    el.innerHTML = "<dt>" + esc(g[0]) + "</dt><dd>" + esc(g[1]) + "</dd>";
    list.appendChild(el);
  });
  $("#glossary-count").textContent = GLOSSARY.length + " terms";
  $("#glossary-input").addEventListener("input", e => {
    const q = e.target.value.trim().toLowerCase();
    const qEsc = esc(q);
    let n = 0;
    $$(".gloss-item").forEach(el => {
      const term = el.dataset.term;
      const hit = !q || term.includes(q) || el.textContent.toLowerCase().includes(q);
      el.classList.toggle("hidden", !hit);
      if (hit) {
        const dt = $("dt", el);
        dt.innerHTML = qEsc ? term.replace(q, "<mark>" + qEsc + "</mark>") : esc(term);
      }
      if (hit) n++;
    });
    $("#glossary-count").textContent = n + (n === 1 ? " term" : " terms");
  });
}

/* ── quizzes ─────────────────────────────────────────────────────────── */
function renderQuiz(el) {
  const key = el.dataset.quiz;
  const qs = QUIZZES[key];
  if (!qs) return;
  const title = document.createElement("div");
  title.className = "quiz-title";
  title.textContent = "Knowledge check — " + (el.closest(".section").dataset.title || key);
  el.appendChild(title);
  let answered = 0, correct = 0;
  qs.forEach((q, qi) => {
    const box = document.createElement("div");
    box.className = "quiz-q";
    box.innerHTML = '<div class="quiz-q-text">Q' + (qi + 1) + ". " + esc(q.q) + "</div>";
    q.o.forEach((opt, oi) => {
      const b = document.createElement("div");
      b.className = "quiz-opt";
      b.innerHTML = '<span class="q-letter">' + "ABCD"[oi] + ".</span><span>" + esc(opt) + "</span>";
      b.addEventListener("click", () => {
        if (box.dataset.done) return;
        box.dataset.done = "1";
        const isRight = oi === q.a;
        $$(".quiz-opt", box).forEach((x, xi) => {
          if (xi === q.a) x.classList.add("correct");
          else if (xi === oi) x.classList.add("wrong");
          else x.classList.add("dimmed");
        });
        const ex = document.createElement("div");
        ex.className = "quiz-explain";
        ex.textContent = (isRight ? "✓ Correct — " : "✗ Not quite — ") + q.e;
        box.appendChild(ex);
        requestAnimationFrame(() => ex.classList.add("show"));
        answered++; if (isRight) correct++;
        const res = $(".quiz-result", el);
        res.textContent = answered + " / " + qs.length + " answered · " + correct + " correct";
        if (answered === qs.length) {
          if (!progress.quizzes.includes(key)) { progress.quizzes.push(key); saveProgress(); }
          el.classList.add("done");
          res.textContent += correct === qs.length ? " · perfect 🎉" : " · (re-read the section for the ones you missed)";
        }
      });
      box.appendChild(b);
    });
    el.appendChild(box);
  });
  const res = document.createElement("div");
  res.className = "quiz-result";
  el.appendChild(res);
}

/* ── nav / scroll-spy / crumb ────────────────────────────────────────── */
function setupNav() {
  const links = $$("#nav a");
  const sections = $$(".section");
  const onScroll = () => {
    let cur = sections[0];
    const y = window.scrollY + 120;
    sections.forEach(s => { if (s.offsetTop <= y) cur = s; });
    links.forEach(a => {
      const active = a.dataset.section === cur.id;
      a.classList.toggle("active", active);
      if (active) $("#crumb").textContent = cur.dataset.title || cur.id;
    });
    if (!progress.sections.includes(cur.id)) {
      progress.sections.push(cur.id);
      const navLink = $('a[data-section="' + cur.id + '"]');
      if (navLink) navLink.classList.add("visited");
      saveProgress();
    }
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  links.forEach(a => a.addEventListener("click", () => {
    setTimeout(onScroll, 50);
  }));
}

/* ── boot ────────────────────────────────────────────────────────────── */
document.addEventListener("DOMContentLoaded", () => {
  renderFlow();
  renderExplorer();
  renderCommands();
  renderComponents();
  renderMachines();
  renderTree();
  renderGlossary();
  $$(".quiz").forEach(renderQuiz);

  $("#explorer-prev").addEventListener("click", () => explorerAdvance(-1));
  $("#explorer-next").addEventListener("click", () => explorerAdvance(1));
  const explorerCopy = $(".explorer-cmd .btn-copy");
  if (explorerCopy) bindCopy(explorerCopy, () => $("#explorer-cmd-text").textContent);

  // mark previously visited nav sections
  progress.sections.forEach(id => {
    const a = $('a[data-section="' + id + '"]');
    if (a) a.classList.add("visited");
  });

  setupNav();
  saveProgress();
});
