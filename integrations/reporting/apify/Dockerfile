FROM node:24-alpine
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY main.js report.js ./
USER node
CMD ["node","main.js"]
