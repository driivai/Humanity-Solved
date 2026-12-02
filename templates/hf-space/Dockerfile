# Project Lucy agent as a Hugging Face Docker Space.
# Python serves the small status page; the agent itself is the `project-lucy` npm CLI.
FROM node:22-slim AS node

FROM python:3.12-slim

# Node 22 + npm, copied from the official image (no extra apt repositories).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && node --version && npm --version

# Pin a version for reproducible builds, e.g. --build-arg LUCY_CLI_SPEC=project-lucy@0.2.0
ARG LUCY_CLI_SPEC=project-lucy@latest
RUN npm install -g "$LUCY_CLI_SPEC" && npm cache clean --force && project-lucy help > /dev/null

# Hugging Face Spaces run the container as user 1000.
RUN useradd --create-home --uid 1000 user
USER user
ENV HOME=/home/user \
    PATH=/home/user/.local/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    GRADIO_ANALYTICS_ENABLED=False
WORKDIR /home/user/app

COPY --chown=user:user requirements.txt .
RUN pip install --no-cache-dir --user -r requirements.txt
COPY --chown=user:user . .

EXPOSE 7860
CMD ["python", "app.py"]
