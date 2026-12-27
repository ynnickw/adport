FROM node:24-alpine
WORKDIR /app
COPY browser/report.mjs browser/report.mjs
COPY discord/daily.mjs discord/daily.mjs
USER node
CMD ["node", "discord/daily.mjs"]
