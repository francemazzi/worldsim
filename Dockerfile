# Stage 1 – build
FROM node:22-slim AS builder
WORKDIR /app
COPY package*.json .npmrc ./
RUN npm ci --ignore-scripts
COPY src/ src/
COPY examples/ examples/
COPY tsconfig.json tsup.config.ts ./
RUN npm run build

# Stage 2 – run
FROM node:22-slim AS runner
WORKDIR /app
COPY --from=builder /app/dist/ dist/
COPY --from=builder /app/examples/ examples/
COPY --from=builder /app/package.json /app/package-lock.json /app/.npmrc ./
RUN npm ci --omit=dev --ignore-scripts
EXPOSE 4400
CMD ["node", "dist/cli/bin.js", "demo", "--host", "0.0.0.0", "--no-open"]
