# Build: docker compose up -d --build   (needs a Linux host; see README "Docker")
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm test && npm run typecheck && npm run build

FROM node:24-alpine
WORKDIR /app
# No extra packages: busybox already provides ping, arp, ip, netstat and wget.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
# Listen on the LAN so phones and laptops can open it; your router keeps it off the internet.
ENV HOST=0.0.0.0 PORT=3000 NODE_ENV=production
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" || exit 1
# Runs as root: with host networking, unprivileged ping depends on the host's ping_group_range sysctl.
CMD ["node", "server/index.ts"]
