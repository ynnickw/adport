FROM node:24-alpine
WORKDIR /app
COPY shared/report.mjs shared/report.mjs
COPY discord/daily.mjs discord/daily.mjs
USER node
CMD ["node", "discord/daily.mjs"]
