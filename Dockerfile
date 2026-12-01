# UsmonovTeam: website + API + Telegram bot in one container
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx vite build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
COPY server.ts firebase-applet-config.json ./
COPY src ./src
COPY data/catalog.json ./data/catalog.json
COPY public ./public
EXPOSE 3000
CMD ["npx", "tsx", "server.ts"]
