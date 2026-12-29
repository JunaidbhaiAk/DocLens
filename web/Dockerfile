FROM node:26-slim AS base
WORKDIR /app

FROM base AS deps
COPY package*.json ./
RUN npm ci

FROM base AS build
ARG API_INTERNAL_URL=http://api:4000
ARG CHAT_INTERNAL_URL=
ENV API_INTERNAL_URL=${API_INTERNAL_URL}
ENV CHAT_INTERNAL_URL=${CHAT_INTERNAL_URL}
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY package*.json tsconfig.json next.config.ts postcss.config.mjs ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM base AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
COPY --from=build /app/public ./public
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY forwarded-for.cjs ./forwarded-for.cjs

EXPOSE 3000
CMD ["node", "--require", "./forwarded-for.cjs", "server.js"]
