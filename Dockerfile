# Catriver Cost als Container für den eigenen Server: ein Image mit der
# Oberfläche (gebaut mit VITE_BACKEND=server) und dem Server aus server/.
# Anleitung: docs/eigener-server.md.
#   docker build -t haushalt .
#
# Nur HTTP auf Port 8080; HTTPS macht der Webserver davor. Die Datenbank
# (PostgreSQL) läuft außerhalb, Belege und Dokumente liegen im Volume /daten.
# Versionen sind fest, ein Update ist eine Änderung hier.

# 1. Oberfläche bauen.
FROM node:24.24.0-alpine AS oberflaeche
WORKDIR /bau
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.ts tsconfig.json tsconfig.node.json postcss.config.js tailwind.config.js ./
COPY public public
COPY src src
ENV VITE_BACKEND=server
RUN npm run build

# 2. Pakete des Servers, ohne die für Tests.
FROM node:24.24.0-alpine AS pakete
WORKDIR /bau
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

# 3. Das Image, das läuft: Node, der Server, die gebaute Oberfläche.
FROM node:24.24.0-alpine
WORKDIR /app
COPY --from=pakete /bau/node_modules server/node_modules
COPY server server
COPY --from=oberflaeche /bau/dist public
# Ohne Root. /daten gehört schon im Image dem Benutzer, damit ein neues
# Volume diese Rechte übernimmt.
RUN mkdir /daten && chown 65534:65534 /daten && chmod 700 /daten
USER 65534:65534
ENV NODE_ENV=production \
    DATEN_DIR=/daten \
    APP_DIR=/app/public
EXPOSE 8080
VOLUME /daten
HEALTHCHECK --interval=1m --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8080/gesundheit').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "server/server.mjs"]
