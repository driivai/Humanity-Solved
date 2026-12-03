// Turns an answer's Markdown into a sandbox run plan: files, the entry file, the runtime and the
// packages to install. Pure (no I/O), so the question page can show the same file tabs.
//
// Conservative by design: whenever it isn't clear what to run, the result is "skip" with a plain
// reason, never a guess. Answer text is untrusted; nothing here executes or evaluates it.

export type RunLanguage = "javascript" | "typescript" | "python";

export interface CodeBlock {
  /** Normalized language ("python", "javascript", "bash", ...) or "" when the fence has none. */
  language: string;
  /** The info string's language token as written (for display). */
  rawLanguage: string;
  /** Filename hint (title="app.py", filename=app.py, python:app.py, python app.py), if any. */
  filename: string | null;
  content: string;
}

export interface SourceFile {
  path: string;
  content: string;
}

export interface RunPlan {
  language: RunLanguage;
  files: SourceFile[];
  entry: string;
  /** name -> requested version spec ("*" when none was given). */
  packages: Record<string, string>;
}

export type ExtractResult = { ok: true; plan: RunPlan } | { ok: false; reason: string; language: string | null };

export const MAX_FILES = 20;
export const MAX_TOTAL_BYTES = 200_000;
export const MAX_PACKAGES = 10;

const LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript", javascript: "javascript", mjs: "javascript", cjs: "javascript", node: "javascript", nodejs: "javascript",
  jsx: "jsx", tsx: "tsx",
  ts: "typescript", typescript: "typescript", mts: "typescript", cts: "typescript",
  py: "python", python: "python", python3: "python", py3: "python",
  sh: "bash", bash: "bash", shell: "bash", zsh: "bash", console: "bash", terminal: "bash", shellsession: "bash",
  ps: "powershell", powershell: "powershell", ps1: "powershell", pwsh: "powershell", cmd: "batch", bat: "batch", batch: "batch",
  json: "json", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini", txt: "text", text: "text", plaintext: "text", env: "text",
  html: "html", css: "css", sql: "sql", dockerfile: "dockerfile", docker: "dockerfile", makefile: "makefile", md: "markdown", markdown: "markdown",
  rust: "rust", rs: "rust", go: "go", golang: "go", java: "java", kotlin: "kotlin", kt: "kotlin", c: "c", cpp: "cpp", "c++": "cpp",
  csharp: "csharp", cs: "csharp", "c#": "csharp", ruby: "ruby", rb: "ruby", php: "php", swift: "swift", r: "r", scala: "scala",
  lua: "lua", perl: "perl", dart: "dart", elixir: "elixir", haskell: "haskell", julia: "julia", zig: "zig",
};

const EXTENSION_LANGUAGE: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", mts: "typescript", cts: "typescript",
  py: "python", jsx: "jsx", tsx: "tsx", json: "json", txt: "text", toml: "toml", yaml: "yaml", yml: "yaml", sh: "bash",
  rs: "rust", go: "go", java: "java", rb: "ruby", php: "php", c: "c", cpp: "cpp", cs: "csharp", swift: "swift", kt: "kotlin",
  html: "html", css: "css", sql: "sql", md: "markdown", csv: "text", env: "text", cfg: "ini", ini: "ini",
};

const SHELL = new Set(["bash", "powershell", "batch"]);
const RUNNABLE = new Set(["javascript", "typescript", "python"]);
/** Languages people write code in that this release doesn't run (others, e.g. json or text, are data). */
const PROGRAMMING = new Set([
  "jsx", "tsx", "rust", "go", "java", "kotlin", "c", "cpp", "csharp", "ruby", "php", "swift", "r", "scala", "lua", "perl",
  "dart", "elixir", "haskell", "julia", "zig", "sql", "html", "css",
]);

/** Relative path of 1-4 segments of safe characters; no "..", no absolute or hidden paths. */
const SAFE_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))(?!\/)(?:[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}\/){0,3}[A-Za-z0-9_-][A-Za-z0-9._-]{0,63}$/;
const FILENAME_TOKEN = /^[A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8}$/;

export function normalizeLanguage(raw: string): string {
  const key = raw.trim().toLowerCase();
  return LANGUAGE_ALIASES[key] ?? key;
}

export function languageFromFilename(path: string): string | null {
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  if (path.toLowerCase().endsWith("requirements.txt")) return "text";
  return ext ? (EXTENSION_LANGUAGE[ext] ?? null) : null;
}

export function isSafePath(path: string): boolean {
  return SAFE_PATH.test(path) && !path.includes("//");
}

/** Reads the fence info string: language, then a filename hint in any supported form. */
export function parseInfoString(info: string): { rawLanguage: string; language: string; filename: string | null } {
  const text = info.trim();
  // title="app.py" | filename='app.py' | file=app.py (quotes optional)
  const attr = /\b(?:title|filename|file|name|path)\s*=\s*(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(text);
  let filename: string | null = attr ? (attr[1] ?? attr[2] ?? attr[3] ?? "").trim() || null : null;
  const first = text.split(/\s+/)[0] ?? "";
  let rawLanguage = first.includes("=") ? "" : first;
  // python:app.py or {python}
  const colon = /^([^:{}\s]+):(\S+)$/.exec(rawLanguage);
  if (colon) {
    rawLanguage = colon[1]!;
    filename ??= colon[2]!;
  }
  rawLanguage = rawLanguage.replace(/^\{|\}$/g, "").replace(/^\./, "");
  // "python app.py": a bare filename token after the language
  if (!filename) {
    const rest = text.split(/\s+/).slice(1).find((t) => FILENAME_TOKEN.test(t));
    if (rest) filename = rest;
  }
  // A language token that is itself a filename ("app.py") with no language.
  if (!filename && FILENAME_TOKEN.test(rawLanguage)) {
    filename = rawLanguage;
    rawLanguage = "";
  }
  if (filename) filename = filename.replace(/^\.\//, "");
  let language = rawLanguage ? normalizeLanguage(rawLanguage) : "";
  if (!language && filename) language = languageFromFilename(filename) ?? "";
  return { rawLanguage, language, filename };
}

export type AnswerSegment = { type: "markdown"; text: string } | { type: "code"; blocks: CodeBlock[] };

/**
 * Splits Markdown into prose and code: consecutive fenced blocks (only blank lines between them)
 * form one group, shown as file tabs.
 */
export function splitAnswerSegments(markdown: string): AnswerSegment[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const segments: AnswerSegment[] = [];
  let prose: string[] = [];
  const flushProse = () => {
    if (prose.join("").trim()) segments.push({ type: "markdown", text: prose.join("\n") });
    prose = [];
  };
  let i = 0;
  while (i < lines.length) {
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]!);
    if (!open || (open[1]!.startsWith("`") && open[2]!.includes("`"))) {
      prose.push(lines[i++]!);
      continue;
    }
    const fence = open[1]!;
    const close = new RegExp(`^ {0,3}${fence[0] === "`" ? "`" : "~"}{${fence.length},}\\s*$`);
    const body: string[] = [];
    i++;
    while (i < lines.length && !close.test(lines[i]!)) body.push(lines[i++]!);
    i++; // closing fence (or end of document)
    const info = parseInfoString(open[2] ?? "");
    const block: CodeBlock = { language: info.language, rawLanguage: info.rawLanguage, filename: info.filename, content: body.join("\n") };
    const last = segments[segments.length - 1];
    if (!prose.join("").trim() && last?.type === "code") last.blocks.push(block);
    else {
      flushProse();
      segments.push({ type: "code", blocks: [block] });
    }
    prose = [];
  }
  flushProse();
  return segments;
}

/** Every fenced code block (``` or ~~~, 3+ characters) in document order. */
export function parseCodeBlocks(markdown: string): CodeBlock[] {
  return splitAnswerSegments(markdown).flatMap((s) => (s.type === "code" ? s.blocks : []));
}

// --- Packages -------------------------------------------------------------------------------

const PY_STDLIB = new Set(
  ("abc argparse array ast asyncio atexit base64 bdb binascii bisect builtins bz2 cProfile calendar cmath cmd code codecs codeop " +
    "collections colorsys compileall concurrent configparser contextlib contextvars copy copyreg csv ctypes curses dataclasses datetime " +
    "dbm decimal difflib dis doctest email encodings ensurepip enum errno faulthandler fcntl filecmp fileinput fnmatch fractions ftplib " +
    "functools gc genericpath getopt getpass gettext glob graphlib grp gzip hashlib heapq hmac html http idlelib imaplib importlib " +
    "inspect io ipaddress itertools json keyword linecache locale logging lzma mailbox marshal math mimetypes mmap modulefinder " +
    "multiprocessing netrc ntpath numbers opcode operator optparse os pathlib pdb pickle pickletools pkgutil platform plistlib poplib " +
    "posix posixpath pprint profile pstats pty pwd py_compile pyclbr pydoc queue quopri random re readline reprlib resource " +
    "rlcompleter runpy sched secrets select selectors shelve shlex shutil signal site smtplib socket socketserver sqlite3 ssl stat " +
    "statistics string stringprep struct subprocess symtable sys sysconfig syslog tabnanny tarfile tempfile termios textwrap " +
    "threading time timeit tkinter token tokenize tomllib trace traceback tracemalloc tty turtle types typing unicodedata unittest " +
    "urllib uuid venv warnings wave weakref webbrowser wsgiref xml xmlrpc zipapp zipfile zipimport zlib zoneinfo __future__ annotationlib")
    .split(" "),
);

/** Import names whose PyPI package has a different name. */
const PY_IMPORT_TO_PACKAGE: Record<string, string> = {
  cv2: "opencv-python", PIL: "pillow", sklearn: "scikit-learn", yaml: "pyyaml", bs4: "beautifulsoup4", dateutil: "python-dateutil",
  dotenv: "python-dotenv", jwt: "pyjwt", Crypto: "pycryptodome", serial: "pyserial", docx: "python-docx", magic: "python-magic",
  google: "google", attr: "attrs", OpenSSL: "pyopenssl", skimage: "scikit-image", gi: "pygobject", MySQLdb: "mysqlclient",
};

const NODE_BUILTINS = new Set(
  ("assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http " +
    "http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys " +
    "timers tls trace_events tty url util v8 vm wasi worker_threads zlib test sqlite sea")
    .split(" "),
);

const PY_PACKAGE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const NPM_PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]{0,99}\/)?[a-z0-9][a-z0-9._-]{0,213}$/;
const VERSION_RE = /^[A-Za-z0-9.*^~<>=!,+ _-]{1,40}$/;

function localModules(files: SourceFile[], ext: RegExp): Set<string> {
  return new Set(files.filter((f) => ext.test(f.path)).map((f) => f.path.split("/")[0]!.replace(ext, "")));
}

/** requirements.txt lines ("name==1.2", "name>=1", "name") -> name -> spec. Options and URLs are refused. */
export function parseRequirements(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[A-Za-z0-9,._-]+\])?\s*((?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!-]+(?:\s*,\s*(?:==|>=|<=|~=|!=|>|<)\s*[A-Za-z0-9.*+!-]+)*)?\s*$/.exec(line);
    if (!m) return null; // -r, -e, URLs, markers: not something we resolve
    out[m[1]!.toLowerCase()] = m[2] ? m[2].replace(/\s+/g, "") : "*";
  }
  return out;
}

export function pythonImports(source: string): string[] {
  const found = new Set<string>();
  for (const line of source.split("\n")) {
    const m = /^\s*(?:from\s+([A-Za-z_][\w]*)(?:\.[\w.]*)?\s+import\b|import\s+([A-Za-z_][\w.]*(?:\s*,\s*[A-Za-z_][\w.]*)*))/.exec(line);
    if (!m) continue;
    if (m[1]) found.add(m[1]);
    else for (const part of m[2]!.split(",")) found.add(part.trim().split(".")[0]!.split(/\s+/)[0]!);
  }
  return [...found];
}

export function nodeImports(source: string): string[] {
  const found = new Set<string>();
  const re = /(?:\bimport\s+(?:[\w*{}\s,$]+\s+from\s+)?|\bexport\s+[\w*{}\s,$]+\s+from\s+|\brequire\s*\(\s*|\bimport\s*\(\s*)["']([^"'\s]+)["']/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source))) found.add(m[1]!);
  return [...found];
}

/** "lodash/fp" -> "lodash", "@scope/pkg/sub" -> "@scope/pkg"; null for relative, node: and builtins. */
export function npmPackageName(specifier: string): string | null {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:") || /^[a-z]+:/.test(specifier)) return null;
  const parts = specifier.split("/");
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]!;
  if (NODE_BUILTINS.has(name)) return null;
  return name;
}

/** Packages named in `pip install ...` / `npm install ...` lines of shell blocks. */
export function installCommandPackages(shell: string, manager: "pip" | "npm"): Record<string, string> {
  const out: Record<string, string> = {};
  const re = manager === "pip"
    ? /(?:^|[;&|]\s*|\$\s*)(?:python3?\s+-m\s+)?pip3?\s+install\s+([^\n;&|]+)/gm
    : /(?:^|[;&|]\s*|\$\s*)(?:npm\s+(?:install|i|add)|pnpm\s+(?:add|install)|yarn\s+add|bun\s+add)\s+([^\n;&|]+)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(shell))) {
    for (const token of m[1]!.trim().split(/\s+/)) {
      if (!token || token.startsWith("-")) continue;
      if (manager === "pip") {
        const p = /^["']?([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[^\]]*\])?((?:==|>=|<=|~=)[A-Za-z0-9.*+!-]+)?["']?$/.exec(token);
        if (p) out[p[1]!.toLowerCase()] = p[2] ?? "*";
      } else {
        const p = /^["']?((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@([A-Za-z0-9.*^~<>=_-]+))?["']?$/.exec(token);
        if (p) out[p[1]!] = p[2] ?? "*";
      }
    }
  }
  return out;
}

// --- Entry ----------------------------------------------------------------------------------

/** `python app.py`, `node index.js`, `npx tsx main.ts` in a shell block: the file the author runs. */
export function runCommandEntry(shell: string, language: RunLanguage): string | null {
  const re = language === "python"
    ? /(?:^|[;&|$]\s*)(?:uv\s+run\s+)?python3?\s+(?:-u\s+)?([A-Za-z0-9_./-]+\.py)\b/m
    : /(?:^|[;&|$]\s*)(?:node(?:\s+--[\w-]+)*|npx\s+(?:tsx|ts-node)|tsx|bun(?:\s+run)?|deno\s+run)\s+([A-Za-z0-9_./-]+\.(?:m?js|cjs|m?ts|cts))\b/m;
  const m = re.exec(shell);
  return m ? m[1]!.replace(/^\.\//, "") : null;
}

const ENTRY_NAMES: Record<"python" | "node", string[]> = {
  python: ["main.py", "app.py", "__main__.py", "run.py", "script.py"],
  node: ["index.js", "index.mjs", "index.ts", "main.js", "main.mjs", "main.ts", "app.js", "app.ts", "script.js", "script.ts"],
};

/** Programs that wait for something that never comes in a sandbox (input, a server's clients). */
export function blockingReason(source: string, language: RunLanguage): string | null {
  if (language === "python") {
    if (/\binput\s*\(/.test(source) || /\bsys\.stdin\b/.test(source)) return "The program waits for keyboard input.";
    if (/\b(?:app\.run|uvicorn\.run|serve_forever|run_forever|socketserver\.|HTTPServer\s*\()/.test(source)) return "The program starts a server; long-running programs aren't run yet.";
    if (/\b(?:tkinter|pygame|turtle)\b/.test(source)) return "The program opens a window; graphical programs aren't run.";
  } else {
    if (/\bprocess\.stdin\b|\breadline\.createInterface\b|\bprompt\s*\(/.test(source)) return "The program waits for keyboard input.";
    if (/\.listen\s*\(|\bcreateServer\s*\(|\bBun\.serve\b|\bDeno\.serve\b/.test(source)) return "The program starts a server; long-running programs aren't run yet.";
  }
  return null;
}

// --- Plan -----------------------------------------------------------------------------------

const DEFAULT_NAMES: Record<RunLanguage, string> = { python: "main.py", javascript: "index.js", typescript: "index.ts" };

const utf8Bytes = (s: string) => new TextEncoder().encode(s).length;

const skip = (reason: string, language: string | null = null): ExtractResult => ({ ok: false, reason, language });

/** The run plan for an answer, or why it can't be run. */
export function extractRunPlan(markdown: string): ExtractResult {
  const blocks = parseCodeBlocks(markdown);
  if (blocks.length === 0) return skip("No code block in the answer.");

  const shell = blocks.filter((b) => SHELL.has(b.language)).map((b) => b.content).join("\n");
  const runnable = blocks.filter((b) => RUNNABLE.has(b.language));
  if (runnable.length === 0) {
    const other = blocks.find((b) => PROGRAMMING.has(b.language));
    if (other && (other.language === "jsx" || other.language === "tsx")) return skip("JSX/TSX needs a build step; it isn't run yet.", other.language);
    if (other) return skip(`Language not supported yet: ${other.rawLanguage || other.language}. Only JavaScript, TypeScript and Python run in this release.`, other.language);
    return skip("No JavaScript, TypeScript or Python code block found.");
  }

  const pythonish = runnable.some((b) => b.language === "python");
  const nodeish = runnable.some((b) => b.language !== "python");
  if (pythonish && nodeish) return skip("The answer mixes Python and JavaScript code; couldn't tell which to run.");
  const family: "python" | "node" = pythonish ? "python" : "node";

  // Files: runnable blocks plus named data files (requirements.txt, package.json, data.csv, ...).
  const unnamed = runnable.filter((b) => !b.filename);
  if (unnamed.length > 1) return skip('Several code blocks have no file name. Add one, like ```python title="app.py", so we know how they fit together.');
  const files: SourceFile[] = [];
  for (const b of blocks) {
    if (SHELL.has(b.language)) continue;
    const isRunnable = RUNNABLE.has(b.language);
    if (!isRunnable && !b.filename) continue;
    let path = b.filename;
    if (!path) {
      // The only unnamed runnable block. If named files exist too, it's probably an example of how
      // to call them, not part of the program: don't guess.
      if (runnable.length > 1) return skip('A code block has no file name. Add one, like ```python title="app.py", so we know how the files fit together.');
      path = DEFAULT_NAMES[b.language as RunLanguage];
    }
    if (!isSafePath(path)) return skip(`Unsupported file name: ${path.slice(0, 60)}.`);
    if (files.some((f) => f.path === path)) return skip(`Two code blocks use the same file name (${path}).`);
    files.push({ path, content: b.content.endsWith("\n") ? b.content : `${b.content}\n` });
  }
  if (files.length > MAX_FILES) return skip(`Too many files (${files.length}); at most ${MAX_FILES} are run.`);
  const total = files.reduce((n, f) => n + utf8Bytes(f.content), 0);
  if (total > MAX_TOTAL_BYTES) return skip("The code is too large to run.");
  if (files.some((f) => /\.(jsx|tsx)$/.test(f.path))) return skip("JSX/TSX needs a build step; it isn't run yet.", "tsx");

  const sourceExt = family === "python" ? /\.py$/ : /\.(m?js|cjs|m?ts|cts)$/;
  const sources = files.filter((f) => sourceExt.test(f.path));
  if (sources.length === 0) return skip("No runnable source file found.");

  // Entry: the file a run command names, else the only source, else one conventional name.
  let entry: string | null = null;
  const commanded = runCommandEntry(shell, family === "python" ? "python" : "javascript");
  if (commanded && sources.some((f) => f.path === commanded)) entry = commanded;
  if (!entry && sources.length === 1) entry = sources[0]!.path;
  if (!entry) {
    const named = ENTRY_NAMES[family].filter((n) => sources.some((f) => f.path === n));
    if (named.length === 1) entry = named[0]!;
  }
  if (!entry && family === "python") {
    const mains = sources.filter((f) => /if\s+__name__\s*==\s*["']__main__["']/.test(f.content));
    if (mains.length === 1) entry = mains[0]!.path;
  }
  if (!entry) return skip("Couldn't tell which file to run. Show the run command (for example `python app.py`) in a shell block.");

  const language: RunLanguage = family === "python" ? "python" : /\.(m?ts|cts)$/.test(entry) ? "typescript" : "javascript";
  const blocking = sources.map((f) => blockingReason(f.content, language)).find(Boolean);
  if (blocking) return skip(blocking, language);

  // Packages: a manifest wins; otherwise install commands plus third-party imports.
  let packages: Record<string, string> = {};
  if (family === "python") {
    const req = files.find((f) => f.path === "requirements.txt");
    if (req) {
      const parsed = parseRequirements(req.content);
      if (!parsed) return skip("requirements.txt uses options or URLs that aren't installed automatically.", language);
      packages = parsed;
    } else {
      packages = installCommandPackages(shell, "pip");
      const local = localModules(files, /\.py$/);
      for (const mod of sources.flatMap((f) => pythonImports(f.content))) {
        if (PY_STDLIB.has(mod) || local.has(mod)) continue;
        const name = (PY_IMPORT_TO_PACKAGE[mod] ?? mod).toLowerCase().replace(/_/g, "-");
        if (!Object.keys(packages).some((p) => p.replace(/_/g, "-") === name)) packages[name] = "*";
      }
    }
  } else {
    const manifest = files.find((f) => f.path === "package.json");
    if (manifest) {
      let pkg: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
      try {
        pkg = JSON.parse(manifest.content);
      } catch {
        return skip("package.json isn't valid JSON.", language);
      }
      for (const [name, spec] of Object.entries({ ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) })) {
        if (typeof spec !== "string" || !VERSION_RE.test(spec)) return skip(`package.json dependency ${name.slice(0, 40)} isn't a plain version range.`, language);
        packages[name] = spec;
      }
    } else {
      packages = installCommandPackages(shell, "npm");
      for (const spec of sources.flatMap((f) => nodeImports(f.content))) {
        const name = npmPackageName(spec);
        if (name && !(name in packages)) packages[name] = "*";
      }
    }
    // TypeScript runs with Node's built-in type stripping: no compiler package needed.
    for (const tool of ["typescript", "tsx", "ts-node", "@types/node"]) delete packages[tool];
  }
  const re = family === "python" ? PY_PACKAGE_RE : NPM_PACKAGE_RE;
  for (const [name, spec] of Object.entries(packages)) {
    if (!re.test(name) || (spec !== "*" && !VERSION_RE.test(spec))) return skip(`Unsupported package reference: ${name.slice(0, 40)}.`, language);
  }
  if (Object.keys(packages).length > MAX_PACKAGES) return skip(`Too many packages (${Object.keys(packages).length}); at most ${MAX_PACKAGES} are installed.`, language);

  return { ok: true, plan: { language, files, entry, packages } };
}
