# Used standalone (Railway, docker build) and as a Home Assistant add-on.
# The database lives in /data: mount a volume there.
# No tzdata package needed: Node bundles its own time zone data, so the build needs no network.
FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
COPY lib ./lib
COPY shared ./shared
COPY public ./public
ENV PORT=4300 DB_FILE=/data/command-center.db TZ=Europe/Warsaw
EXPOSE 4300
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
