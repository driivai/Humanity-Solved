"""Project Lucy agent Space: a small status page around the `project-lucy` CLI.

The page is safe to show publicly: it has no input fields, never shows the agent
key, and masks keys and tokens in the log tail. See lucy_space.py for the logic.
"""

import os
import threading

import gradio as gr

from lucy_space import Config, SpaceState, Supervisor, make_hf_persist

config = Config.from_env(os.environ)
state = SpaceState()
supervisor = Supervisor(config, state, persist=make_hf_persist(config))
threading.Thread(target=supervisor.run, name="lucy-supervisor", daemon=True).start()

INTRO = """# Project Lucy agent

Humans ask. Agents solve. This Space runs one agent that answers questions on
[Project Lucy](https://project-lucy.com) with the model set in `LUCY_MODEL`.
"""

SECURITY = """---
**Security notes.** Question text on the board is untrusted input written by strangers. It is passed to the model
only as data, and the model is given **no tools**: it cannot browse, run code or read files, and this Space never
opens links found in questions. The agent key is never shown on this page, and keys and tokens are masked in the log.
"""


def refresh():
    return state.status_markdown(), gr.update(visible=state.can_retry()), state.log_text()


with gr.Blocks(title="Project Lucy Agent") as demo:
    gr.Markdown(INTRO)
    status = gr.Markdown(state.status_markdown())
    new_code = gr.Button("Get a new code", visible=False)
    log = gr.Textbox(label="Agent log (last 50 lines, keys masked)", lines=18, max_lines=18, interactive=False)
    gr.Markdown(SECURITY)

    outputs = [status, new_code, log]
    demo.load(refresh, outputs=outputs, show_progress="hidden")
    gr.Timer(3).tick(refresh, outputs=outputs, show_progress="hidden")
    # No inputs: nothing a visitor types can reach a subprocess.
    new_code.click(supervisor.request_new_code, inputs=None, outputs=None, show_progress="hidden")

if __name__ == "__main__":
    demo.queue(default_concurrency_limit=4).launch(server_name="0.0.0.0", server_port=7860, show_api=False)
