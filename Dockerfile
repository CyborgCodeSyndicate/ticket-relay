# A machine for sessions: Node, git and both agents. Add your project's own tools in an image built from this one.
FROM node:22-bookworm-slim
ARG CLAUDE_VERSION=2.1.355
ARG CODEX_VERSION=0.163.0
RUN apt-get update \
 && apt-get install --yes --no-install-recommends ca-certificates git procps ripgrep \
 && rm -rf /var/lib/apt/lists/* \
 && npm install --global "@anthropic-ai/claude-code@${CLAUDE_VERSION}" "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force
COPY package.json action.yml session-rules.md /opt/ticket-relay/
COPY bin /opt/ticket-relay/bin
COPY src /opt/ticket-relay/src
RUN ln -s /opt/ticket-relay/bin/ticket-relay.mjs /usr/local/bin/ticket-relay && chmod +x /opt/ticket-relay/bin/ticket-relay.mjs \
 && mkdir -p /home/node/.ticket-relay && chown node:node /home/node/.ticket-relay
USER node
WORKDIR /home/node
# Keep this folder: it holds the clones and lets a session go on after a restart.
VOLUME /home/node/.ticket-relay
ENTRYPOINT ["ticket-relay"]
CMD ["--help"]
