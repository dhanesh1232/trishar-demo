FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY data ./data
# Reminders live here, on the named volume from docker-compose.yml.
RUN mkdir store && chown node:node store
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]
