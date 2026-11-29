# ---- 1) build the React client ----
FROM node:22-alpine AS client
WORKDIR /app/client
COPY client/package.json ./
RUN npm install --no-audit --no-fund
COPY client/ ./
RUN npm run build

# ---- 2) runtime: the API has zero npm dependencies ----
FROM node:22-alpine
ENV NODE_ENV=production PORT=4000 DATA_DIR=/data
WORKDIR /app
COPY server/ ./server/
COPY --from=client /app/client/dist ./client/dist
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:4000/api/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/src/index.js"]
