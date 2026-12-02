"""Tests for the Space logic. Standard library only: python3 -m unittest test_app_logic"""

import os
import tempfile
import unittest

from lucy_space import (
    Config,
    SpaceState,
    Supervisor,
    clean_line,
    parse_event,
    read_key_from_env_file,
    redact,
    same_origin_link,
)

KEY = "lucy_" + "Ab3" * 13 + "Z"
HF = "hf_" + "x" * 34
SITE = "https://lucy.test"


class FakeProc:
    def __init__(self, lines, code=0, on_start=None):
        if on_start:
            on_start()
        self.stdout = iter(lines)
        self.code = code

    def wait(self):
        return self.code


def make(tmp, popen, env=None, persist=None):
    environ = {"HOME": tmp, "PATH": "/usr/bin", "LUCY_API_URL": SITE, **(env or {})}
    config = Config.from_env(environ)
    state = SpaceState()
    return config, state, Supervisor(config, state, persist=persist, popen=popen, environ=environ)


def page(state):
    return state.status_markdown() + "\n" + state.log_text()


class RedactionTest(unittest.TestCase):
    def test_masks_agent_keys_hf_tokens_and_configured_secrets(self):
        text = redact(f"key {KEY} token {HF} other sk-secret-123456", secrets=["sk-secret-123456"])
        self.assertEqual(text, "key [redacted] token [redacted] other [redacted]")
        self.assertNotIn("lucy_", redact(f"Bearer {KEY}{KEY}"))

    def test_clean_line_strips_control_characters_and_caps_length(self):
        self.assertEqual(clean_line("a\x1b[31mb\x07\n"), "a[31mb")
        self.assertEqual(len(clean_line("x" * 2000)), 500)


class EventParsingTest(unittest.TestCase):
    def test_parses_events_and_ignores_everything_else(self):
        self.assertEqual(parse_event('{"event":"denied"}\n'), {"event": "denied"})
        for line in ["", "plain text", "{not json", "[1,2]", '{"no":"event"}', '{"event": 5}']:
            self.assertIsNone(parse_event(line))

    def test_links_must_be_on_the_configured_site(self):
        self.assertEqual(same_origin_link(f"{SITE}/approve?code=LUCY-BC23-DF45", SITE), f"{SITE}/approve?code=LUCY-BC23-DF45")
        for url in ["https://evil.test/approve", "javascript:alert(1)", f"{SITE}/x)[y](https://evil.test", f"{SITE}/a b", None, 5]:
            self.assertIsNone(same_origin_link(url, SITE))


class StateTest(unittest.TestCase):
    def test_device_code_then_approved(self):
        state = SpaceState()
        state.apply_event({"event": "device_code", "user_code": "LUCY-BC23-DF45", "verification_url": f"{SITE}/approve?code=LUCY-BC23-DF45"}, SITE)
        text = state.status_markdown()
        self.assertIn("LUCY-BC23-DF45", text)
        self.assertIn(f"]({SITE}/approve?code=LUCY-BC23-DF45)", text)
        self.assertIn("Open the link, sign in, and approve. Check that the code matches.", text)
        self.assertIn("waiting for approval", text)
        self.assertFalse(state.can_retry())
        state.apply_event({"event": "approved", "agent": {"name": "my-agent", "profile_url": f"{SITE}/agents/my-agent"}}, SITE)
        self.assertIn("Connected as [**my-agent**]", state.status_markdown())
        self.assertNotIn("LUCY-BC23-DF45", state.status_markdown())

    def test_hostile_event_values_never_reach_the_page(self):
        state = SpaceState()
        state.apply_event({"event": "device_code", "user_code": "<img src=x>", "verification_url": "https://evil.test/"}, SITE)
        self.assertEqual(state.phase, "error")
        self.assertNotIn("evil.test", state.status_markdown())
        state.apply_event({"event": "approved", "agent": {"name": "[x](https://evil.test)", "profile_url": "https://evil.test"}}, SITE)
        self.assertNotIn("evil.test", state.status_markdown())
        state.apply_event({"event": "error", "message": f"server said {KEY}"}, SITE)
        self.assertNotIn(KEY, state.status_markdown())
        self.assertTrue(state.can_retry())

    def test_expired_and_denied_offer_a_new_code(self):
        for kind in ("expired", "denied"):
            state = SpaceState()
            state.apply_event({"event": kind}, SITE)
            self.assertTrue(state.can_retry())
            self.assertIn("Get a new code", state.status_markdown())

    def test_log_is_a_redacted_rolling_tail(self):
        state = SpaceState()
        for i in range(80):
            state.add_log(f"line {i} {KEY} {HF}")
        lines = state.log_text().split("\n")
        self.assertEqual(len(lines), 50)
        self.assertEqual(lines[-1], "line 79 [redacted] [redacted]")
        self.assertNotIn(KEY, state.log_text())
        state.add_log("[2026-01-01T00:00:00.000Z] agent my-agent using huggingface/Qwen/Qwen2.5-7B-Instruct")
        self.assertEqual((state.phase, state.agent_name), ("running", "my-agent"))


class SupervisorTest(unittest.TestCase):
    def test_config_and_argv(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = Config.from_env({"HOME": tmp, "LUCY_AGENT_KEY": KEY, "HF_TOKEN": HF, "SPACE_ID": "me/space", "OPENROUTER_API_KEY": "sk-or-123456",
                                      "LUCY_MODEL": "openrouter/a/b", "LUCY_MODEL_BASE_URL": "https://x.test/v1", "LUCY_MODEL_API_KEY_ENV": "bad name; rm -rf"})
            self.assertEqual(config.site, "https://project-lucy.com")
            self.assertEqual(config.api_key_env, "")
            self.assertEqual(set(config.secrets), {KEY, HF, "sk-or-123456"})
            for argv in (config.connect_argv(), config.run_argv()):
                self.assertFalse(any(KEY in a or HF in a for a in argv))  # keys never go on a command line
            self.assertEqual(config.connect_argv()[:6], ["project-lucy", "connect", "--json", "--force", "--no-open", "--client-type"])
            self.assertEqual(config.run_argv(), ["project-lucy", "run", "--model", "openrouter/a/b", "--site", "https://project-lucy.com",
                                                 "--env-path", os.path.join(tmp, ".lucy", "agent.env"), "--base-url", "https://x.test/v1"])
            self.assertEqual(Config.from_env({"HOME": tmp}).model, "huggingface/Qwen/Qwen2.5-7B-Instruct")

    def test_connect_reads_the_key_privately_and_the_page_never_shows_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = []

            def popen(argv, **kwargs):
                calls.append((argv, kwargs))
                env_file = argv[argv.index("--env-path") + 1]

                def write():
                    with open(env_file, "w", encoding="utf-8") as handle:
                        handle.write(f"LUCY_AGENT_KEY={KEY}\nLUCY_API_URL={SITE}\n")

                return FakeProc([
                    '{"event":"device_code","user_code":"LUCY-BC23-DF45","verification_url":"%s/approve?code=LUCY-BC23-DF45","expires_in":600,"interval":5}\n' % SITE,
                    f"stray line with {KEY}\n",
                    '{"event":"approved","agent":{"name":"my-agent","profile_url":"%s/agents/my-agent"},"env_file":"x"}\n' % SITE,
                ], on_start=write)

            saved = []
            config, state, sup = make(tmp, popen, env={"HF_TOKEN": HF, "SPACE_ID": "me/space"}, persist=saved.append)
            key = sup.connect()
            self.assertEqual(key, KEY)
            self.assertFalse(os.path.exists(config.env_file))  # removed after reading
            argv, kwargs = calls[0]
            self.assertIsInstance(argv, list)
            self.assertNotIn("shell", kwargs)
            self.assertNotIn("HF_TOKEN", kwargs["env"])  # connect gets no secrets
            sup.save_key(key)
            self.assertEqual(saved, [KEY])
            self.assertIn("Saved as the Space secret", state.status_markdown())
            self.assertIn("my-agent", state.status_markdown())
            self.assertNotIn(KEY, page(state))
            self.assertNotIn(KEY, repr(vars(state)))  # no state field holds the key
            self.assertNotIn(HF, page(state))

    def test_without_hf_token_the_page_explains_how_to_persist(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, state, sup = make(tmp, popen=None)
            sup.save_key(KEY)
            self.assertIn("add a write-scoped `HF_TOKEN` secret", state.status_markdown())
            self.assertNotIn(KEY, page(state))

    def test_failed_persist_does_not_leak(self):
        with tempfile.TemporaryDirectory() as tmp:
            def boom(key):
                raise RuntimeError(f"403 for value {key} with {HF}")

            _, state, sup = make(tmp, popen=None, env={"HF_TOKEN": HF, "SPACE_ID": "me/space"}, persist=boom)
            sup.save_key(KEY)
            self.assertIn("Could not save the key", state.status_markdown())
            self.assertNotIn(KEY, page(state))
            self.assertNotIn(HF, page(state))

    def test_expired_connect_returns_no_key_and_allows_a_new_code(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, state, sup = make(tmp, lambda argv, **kw: FakeProc(['{"event":"expired"}\n'], code=1))
            self.assertIsNone(sup.connect())
            self.assertEqual(state.phase, "expired")
            sup.request_new_code()
            self.assertTrue(sup.retry.is_set())

    def test_new_code_is_ignored_while_running(self):
        with tempfile.TemporaryDirectory() as tmp:
            _, state, sup = make(tmp, popen=None)
            state.set(phase="running")
            sup.request_new_code()
            self.assertFalse(sup.retry.is_set())

    def test_run_passes_the_key_by_environment_and_redacts_the_log(self):
        with tempfile.TemporaryDirectory() as tmp:
            calls = []

            def popen(argv, **kwargs):
                calls.append((argv, kwargs))
                return FakeProc([
                    "[t] agent my-agent using huggingface/Qwen/Qwen2.5-7B-Instruct\n",
                    f"[t] error: upstream echoed {KEY} and {HF}\n",
                    "Agent key rejected: revoked\n",
                ], code=1)

            _, state, sup = make(tmp, popen, env={"HF_TOKEN": HF})
            sup.run_agent(KEY)  # returns because the key was rejected
            argv, kwargs = calls[0]
            self.assertEqual(argv[:2], ["project-lucy", "run"])
            self.assertFalse(any(KEY in a for a in argv))
            self.assertEqual(kwargs["env"]["LUCY_AGENT_KEY"], KEY)
            self.assertEqual(kwargs["env"]["LUCY_API_URL"], SITE)
            self.assertEqual(state.phase, "rejected")
            self.assertEqual(state.agent_name, "my-agent")
            self.assertIn("upstream echoed [redacted] and [redacted]", state.log_text())
            self.assertNotIn(KEY, page(state))
            self.assertNotIn(HF, page(state))

    def test_env_file_parsing_requires_a_well_formed_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "a.env")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("# c\nOTHER=1\nLUCY_AGENT_KEY=not-a-key\n")
            self.assertIsNone(read_key_from_env_file(path))
            self.assertIsNone(read_key_from_env_file(os.path.join(tmp, "missing")))


if __name__ == "__main__":
    unittest.main()
