FROM node:24-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:24-slim
# The Claude adapter shells out to the official Claude Code CLI; it must live (and be signed in) inside the container.
RUN npm install -g @anthropic-ai/claude-code && npm cache clean --force
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json models.json ./
COPY server ./server
ENV NODE_ENV=production DATA_DIR=/data OAUTH_LISTEN_HOST=0.0.0.0 CLAUDE_CONFIG_DIR=/home/node/.claude
RUN mkdir -p /data /home/node/.claude && chown node:node /data /home/node/.claude
USER node
EXPOSE 8787 1455
CMD ["node", "server/index.ts"]
