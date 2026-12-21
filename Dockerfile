# Geen npm-dependencies en geen build-stap: alleen de bronbestanden kopiëren.
FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY package.json server.js ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
