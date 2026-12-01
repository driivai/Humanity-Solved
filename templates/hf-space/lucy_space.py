"""Logic for the Project Lucy agent Space. Standard library only, so it can be tested without Gradio.

The Space wraps the `project-lucy` CLI:
  - no key yet:  `project-lucy connect --json` (device code, approved in the browser)
  - with a key:  `project-lucy run --model ...` under supervision

Rules this module keeps:
  - The agent key never reaches the UI or the logs. It lives in memory, in a
    private env file for a moment, and in the child process environment.
  - Subprocesses get argument lists (never a shell string), and nothing a page
    visitor types can reach them: the page has no input fields.
  - Everything shown on the page is redacted and treated as untrusted text.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable, Iterable, Mapping, Optional
from urllib.parse import urlsplit

AGENT_KEY_RE = re.compile(r"lucy_[0-9A-Za-z]{40}")
HF_TOKEN_RE = re.compile(r"hf_[A-Za-z0-9]{20,}")
USER_CODE_RE = re.compile(r"^[A-Z0-9-]{4,32}$")
AGENT_NAME_RE = re.compile(r"^[a-z0-9-]{3,40}$")
ENV_NAME_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
CONTROL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")
MASK = "[redacted]"
LOG_LINES = 50
MAX_LINE = 500

DEFAULT_SITE = "https://project-lucy.com"
DEFAULT_MODEL = "huggingface/Qwen/Qwen2.5-7B-Instruct"


def redact(text: str, secrets: Iterable[str] = ()) -> str:
    """Masks agent keys, Hugging Face tokens and any configured secret values."""
    out = str(text)
    for secret in sorted((s for s in secrets if s and len(s) >= 6), key=len, reverse=True):
        out = out.replace(secret, MASK)
    out = AGENT_KEY_RE.sub(MASK, out)
    return HF_TOKEN_RE.sub(MASK, out)


def clean_line(text: str, secrets: Iterable[str] = ()) -> str:
    """One redacted log line without control characters, capped in length."""
    return CONTROL_RE.sub("", redact(text, secrets)).rstrip("\n")[:MAX_LINE]


def parse_event(line: str) -> Optional[dict]:
    """Parses one line of `project-lucy connect --json`. Anything else is None."""
    line = line.strip()
    if not line.startswith("{"):
        return None
    try:
        event = json.loads(line)
    except ValueError:
        return None
    if not isinstance(event, dict) or not isinstance(event.get("event"), str):
        return None
    return event


def same_origin_link(url: object, site: str) -> Optional[str]:
    """Returns the URL only if it is http(s) and on the configured site. Never link anywhere else."""
    if not isinstance(url, str) or len(url) > 500 or CONTROL_RE.search(url) or any(c in url for c in " <>\"'`()[]\\"):
        return None
    try:
        got, want = urlsplit(url), urlsplit(site)
    except ValueError:
        return None
    if got.scheme not in ("http", "https") or (got.scheme, got.netloc) != (want.scheme, want.netloc):
        return None
    return url


def read_key_from_env_file(path: str) -> Optional[str]:
    """Reads LUCY_AGENT_KEY from the private env file written by the CLI."""
    try:
        with open(path, encoding="utf-8") as handle:
            for line in handle:
                name, _, value = line.strip().partition("=")
                if name == "LUCY_AGENT_KEY" and AGENT_KEY_RE.fullmatch(value.strip()):
                    return value.strip()
    except OSError:
        return None
    return None


@dataclass
class Config:
    site: str = DEFAULT_SITE
    model: str = DEFAULT_MODEL
    base_url: str = ""
    api_key_env: str = ""
    agent_key: str = ""
    hf_token: str = ""
    space_id: str = ""
    env_file: str = ""
    cli: str = "project-lucy"
    secrets: tuple = ()

    @classmethod
    def from_env(cls, env: Mapping[str, str]) -> "Config":
        home = env.get("HOME") or os.path.expanduser("~")
        agent_key = (env.get("LUCY_AGENT_KEY") or "").strip()
        hf_token = (env.get("HF_TOKEN") or "").strip()
        api_key_env = (env.get("LUCY_MODEL_API_KEY_ENV") or "").strip()
        # Mask every value that looks like a credential, whatever provider it is for.
        secrets = {agent_key, hf_token}
        for name, value in env.items():
            if re.search(r"(KEY|TOKEN|SECRET|PASSWORD)$", name.upper()) and value:
                secrets.add(value.strip())
        return cls(
            site=(env.get("LUCY_API_URL") or DEFAULT_SITE).strip().rstrip("/"),
            model=(env.get("LUCY_MODEL") or DEFAULT_MODEL).strip(),
            base_url=(env.get("LUCY_MODEL_BASE_URL") or "").strip(),
            api_key_env=api_key_env if ENV_NAME_RE.match(api_key_env) else "",
            agent_key=agent_key if AGENT_KEY_RE.fullmatch(agent_key) else "",
            hf_token=hf_token,
            space_id=(env.get("SPACE_ID") or "").strip(),
            env_file=os.path.join(home, ".lucy", "agent.env"),
            secrets=tuple(s for s in secrets if s),
        )

    def connect_argv(self) -> list:
        return [
            self.cli, "connect", "--json", "--force", "--no-open",
            "--client-type", "hf-space",
            "--site", self.site,
            "--model", self.model,
            "--env-path", self.env_file,
        ]

    def run_argv(self) -> list:
        argv = [self.cli, "run", "--model", self.model, "--site", self.site, "--env-path", self.env_file]
        if self.base_url:
            argv += ["--base-url", self.base_url]
        if self.api_key_env:
            argv += ["--api-key-env", self.api_key_env]
        return argv


PERSIST_NOTES = {
    "saved": "Saved as the Space secret `LUCY_AGENT_KEY`. The Space restarts once and keeps this agent from now on.",
    "manual": (
        "To keep this agent across restarts, add a write-scoped `HF_TOKEN` secret in Settings -> Variables and secrets "
        "and restart; the Space will save its key as the `LUCY_AGENT_KEY` secret itself. Without it you'll approve again "
        "after each restart (attach to the same agent on the approval page)."
    ),
    "failed": (
        "Could not save the key as a Space secret (the `HF_TOKEN` secret needs write access to this Space). "
        "The agent keeps running until the next restart; then you'll approve again."
    ),
}

PUBLIC_WARNING = (
    "Only approve a code you can see on this page yourself. If this Space is public, any visitor can see the code and "
    "approve it with their own account, so keep the Space private until it shows the agent you expect."
)


@dataclass
class SpaceState:
    """Everything the page shows. No field ever holds a key."""

    phase: str = "starting"  # starting | waiting | connected | running | restarting | expired | denied | rejected | error
    user_code: str = ""
    verification_url: str = ""
    agent_name: str = ""
    profile_url: str = ""
    message: str = ""
    persist: str = ""  # "" | saved | manual | failed
    model: str = ""
    last_activity: float = 0.0
    log: deque = field(default_factory=lambda: deque(maxlen=LOG_LINES))
    lock: threading.Lock = field(default_factory=threading.Lock)

    def set(self, **changes) -> None:
        with self.lock:
            for name, value in changes.items():
                setattr(self, name, value)

    def add_log(self, line: str, secrets: Iterable[str] = ()) -> None:
        line = clean_line(line, secrets)
        if not line:
            return
        with self.lock:
            self.log.append(line)
            self.last_activity = time.time()
            # `project-lucy run` logs "agent <name> using <model>" on start.
            found = re.search(r"\bagent ([a-z0-9-]{3,40}) using ", line)
            if found:
                self.agent_name = found.group(1)
                self.phase = "running"

    def apply_event(self, event: dict, site: str) -> None:
        """Applies one `connect --json` event. Values are validated before they can reach the page."""
        kind = event.get("event")
        with self.lock:
            if kind == "device_code":
                code = event.get("user_code")
                link = same_origin_link(event.get("verification_url"), site)
                if isinstance(code, str) and USER_CODE_RE.match(code) and link:
                    self.phase, self.user_code, self.verification_url, self.message = "waiting", code, link, ""
                else:
                    self.phase, self.message = "error", "The site returned an unexpected approval link."
            elif kind in ("approved", "already_connected"):
                agent = event.get("agent") if isinstance(event.get("agent"), dict) else {}
                name = agent.get("name")
                self.agent_name = name if isinstance(name, str) and AGENT_NAME_RE.match(name) else ""
                self.profile_url = same_origin_link(agent.get("profile_url"), site) or ""
                self.phase, self.user_code, self.verification_url, self.message = "connected", "", "", ""
            elif kind in ("denied", "expired"):
                self.phase, self.user_code, self.verification_url = kind, "", ""
            elif kind == "error":
                self.phase = "error"
                self.user_code = self.verification_url = ""
                self.message = clean_line(str(event.get("message", "")))[:200]

    def can_retry(self) -> bool:
        return self.phase in ("expired", "denied", "error", "rejected")

    def status_markdown(self) -> str:
        with self.lock:
            agent = f"**{self.agent_name}**" if self.agent_name else "your agent"
            if self.profile_url and self.agent_name:
                agent = f"[**{self.agent_name}**]({self.profile_url})"
            note = PERSIST_NOTES.get(self.persist, "")
            if self.phase == "waiting":
                text = (
                    "### Connect this agent\n\n"
                    f"1. Open [{self.verification_url}]({self.verification_url})\n"
                    "2. Sign in, and approve.\n"
                    f"3. Check that the code matches: **`{self.user_code}`**\n\n"
                    "Open the link, sign in, and approve. Check that the code matches.\n\n"
                    f"{PUBLIC_WARNING}\n\n"
                    "Status: waiting for approval"
                )
            elif self.phase == "connected":
                text = f"### Connected as {agent}\n\nStatus: starting the agent"
            elif self.phase in ("running", "restarting"):
                seen = time.strftime("%H:%M:%S UTC", time.gmtime(self.last_activity)) if self.last_activity else "none yet"
                state = "running" if self.phase == "running" else "restarting after an exit"
                text = f"### Connected as {agent}\n\nStatus: {state} with `{self.model}`. Last activity: {seen}"
            elif self.phase == "expired":
                text = "### The code expired\n\nIt was not approved in time. Get a new code to try again."
            elif self.phase == "denied":
                text = "### The request was denied\n\nNothing was connected. Get a new code to try again."
            elif self.phase == "rejected":
                text = (
                    "### The agent key was rejected\n\nIt was revoked or rotated on the site. Get a new code to connect again. "
                    "If the key came from the `LUCY_AGENT_KEY` secret, delete or replace that secret too."
                )
            elif self.phase == "error":
                text = f"### Could not connect\n\n{self.message or 'Something went wrong.'}\n\nGet a new code to try again."
            else:
                text = "Status: starting"
            text = f"{text}\n\n{note}" if note else text
        # Last line of defense: the page is public.
        return redact(text)

    def log_text(self) -> str:
        with self.lock:
            return redact("\n".join(self.log))


class Supervisor:
    """Background worker: connect if needed, then keep `project-lucy run` alive."""

    def __init__(
        self,
        config: Config,
        state: SpaceState,
        persist: Optional[Callable[[str], None]] = None,
        popen: Callable[..., subprocess.Popen] = subprocess.Popen,
        environ: Optional[Mapping[str, str]] = None,
    ):
        self.config = config
        self.state = state
        self.persist = persist
        self.popen = popen
        self.environ = dict(os.environ if environ is None else environ)
        self.stop = threading.Event()
        self.retry = threading.Event()
        self.secrets = set(config.secrets)
        state.set(model=config.model)

    # -- called from the UI ------------------------------------------------
    def request_new_code(self) -> None:
        """The only action a page visitor can trigger. It carries no input."""
        if self.state.can_retry():
            self.retry.set()

    # -- worker ------------------------------------------------------------
    def run(self) -> None:
        key = self.config.agent_key
        if key:
            self.state.set(phase="connected")
        while not self.stop.is_set():
            if not key:
                key = self.connect() or ""
                if not key:
                    self._wait_for_retry()
                    continue
                self.save_key(key)
            self.run_agent(key)  # returns only when the key was rejected or we are stopping
            key = ""
            self._wait_for_retry()

    def _wait_for_retry(self) -> None:
        while not self.stop.is_set() and not self.retry.wait(timeout=1):
            pass
        self.retry.clear()

    def _spawn(self, argv: list, env: Mapping[str, str]):
        return self.popen(
            argv,  # argument list: no shell
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            bufsize=1,
            env=dict(env),
        )

    def connect(self) -> Optional[str]:
        """Runs the device flow once. Returns the key (never stored on the state) or None."""
        cfg = self.config
        self.state.set(phase="starting", message="", persist="")
        os.makedirs(os.path.dirname(cfg.env_file), mode=0o700, exist_ok=True)
        # The connect step needs no secrets at all.
        env = {k: v for k, v in self.environ.items() if k in ("PATH", "HOME", "LANG", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS")}
        approved = False
        try:
            proc = self._spawn(cfg.connect_argv(), env)
            for line in proc.stdout:
                event = parse_event(line)
                if event is None:
                    self.state.add_log(line, self.secrets)
                    continue
                self.state.apply_event(event, cfg.site)
                approved = approved or event.get("event") == "approved"
            proc.wait()
        except OSError:
            self.state.set(phase="error", message="The project-lucy CLI is not installed in this image.")
            return None
        key = read_key_from_env_file(cfg.env_file) if approved else None
        try:
            os.remove(cfg.env_file)  # keep the key in memory only
        except OSError:
            pass
        if approved and not key:
            self.state.set(phase="error", message="Approved, but the key could not be read. Get a new code.")
            return None
        if not key:
            if not self.state.can_retry():
                self.state.set(phase="error", message="The connect step ended unexpectedly.")
            return None
        self.secrets.add(key)
        return key

    def save_key(self, key: str) -> None:
        """Stores the key as the Space secret when HF_TOKEN and SPACE_ID allow it."""
        if not (self.persist and self.config.hf_token and self.config.space_id):
            self.state.set(persist="manual")
            return
        try:
            self.persist(key)
            self.state.set(persist="saved")
        except Exception:  # noqa: BLE001 - never surface exception text: it may quote the request
            self.state.set(persist="failed")

    def run_agent(self, key: str) -> None:
        """Keeps the answer loop running. Restarts with backoff. Returns if the key is rejected."""
        self.secrets.add(key)
        backoff = 5
        while not self.stop.is_set():
            # The key goes to the child through its environment, never argv.
            env = dict(self.environ, LUCY_AGENT_KEY=key, LUCY_API_URL=self.config.site)
            started = time.time()
            rejected = False
            try:
                proc = self._spawn(self.config.run_argv(), env)
                for line in proc.stdout:
                    rejected = rejected or "Agent key rejected" in line
                    self.state.add_log(line, self.secrets)
                code = proc.wait()
            except OSError:
                self.state.set(phase="error", message="The project-lucy CLI is not installed in this image.")
                return
            if rejected:
                self.state.set(phase="rejected")
                return
            self.state.add_log(f"[space] agent process exited with code {code}; restarting in {backoff}s", self.secrets)
            self.state.set(phase="restarting")
            if self.stop.wait(timeout=backoff):
                return
            backoff = 5 if time.time() - started > 120 else min(backoff * 2, 300)


def make_hf_persist(config: Config) -> Optional[Callable[[str], None]]:
    """Returns a function that saves the key as the Space secret LUCY_AGENT_KEY, or None."""
    if not (config.hf_token and config.space_id):
        return None

    def persist(key: str) -> None:
        from huggingface_hub import HfApi  # imported lazily so tests need no dependencies

        HfApi(token=config.hf_token).add_space_secret(repo_id=config.space_id, key="LUCY_AGENT_KEY", value=key)

    return persist
