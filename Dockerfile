# syntax=docker/dockerfile:1
FROM node:24-slim

WORKDIR /app

ENV NODE_ENV=production \
    TZ=Asia/Shanghai

COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data

CMD ["node", "--disable-warning=ExperimentalWarning", "src/index.js"]
