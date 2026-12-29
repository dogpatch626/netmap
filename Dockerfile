# Build: docker compose up -d --build   (needs a Linux host; see README "Docker")
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN node server.mjs --test && npm run build

FROM node:24-alpine
WORKDIR /app
# No extra packages: busybox already provides ping, arp, ip and netstat.
COPY --from=build /app/dist ./dist
COPY server.mjs package.json ./
# Listen on the LAN so phones and laptops can open it; your router keeps it off the internet.
ENV HOST=0.0.0.0 PORT=3000
EXPOSE 3000
# Runs as root: with host networking, unprivileged ping depends on the host's ping_group_range sysctl.
CMD ["node", "server.mjs"]
