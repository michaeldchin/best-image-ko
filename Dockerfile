FROM node:24-alpine

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js game.js ./
COPY public ./public

# Some NAS filesystems (UGOS, Synology) hand the build context over as
# 0600/0700, and COPY keeps those bits — the non-root `node` user then cannot
# read /app/package.json ("permission denied" at startup). Give the app files
# to `node` and make them readable.
RUN chown -R node:node /app/package.json /app/package-lock.json \
      /app/server.js /app/game.js /app/public \
 && chmod -R a+rX /app/package.json /app/package-lock.json \
      /app/server.js /app/game.js /app/public

# The image holds no state, so the non-root user needs nothing else.
USER node

ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.js"]
