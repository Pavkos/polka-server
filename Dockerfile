FROM node:24-alpine
WORKDIR /app
COPY package.json LICENSE.md worker.js server.mjs d1.mjs files.mjs public-fetch.mjs ./
COPY licenses ./licenses
COPY migrations ./migrations
ENV NODE_ENV=production NODE_OPTIONS=--disable-warning=ExperimentalWarning POLKA_DATA=/data PORT=8080
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=60s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/api/session > /dev/null || exit 1
CMD ["node", "server.mjs"]
