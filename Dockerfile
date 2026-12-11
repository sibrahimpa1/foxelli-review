# Self-hosted alternative to Vercel: one container, disk storage under /data, no function time limit.
# docker build -t cut-review . && docker run -p 3000:3000 -e OPENROUTER_API_KEY=... -e SESSION_SECRET=... -e SITE_PASSWORD_HASH=... -v cut-review:/data cut-review
FROM node:26-bookworm-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
# ffmpeg-linux (ffmpeg-static 4.4.1, has drawtext) and ffprobe-static download their binaries here
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build

FROM node:26-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production REVIEW_STORE=/data PORT=3000
RUN corepack enable && useradd --system --uid 1001 app && mkdir /data && chown app /data
COPY --from=build --chown=app /app ./
USER app
EXPOSE 3000
CMD ["pnpm", "start"]
