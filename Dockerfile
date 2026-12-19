FROM node:22-alpine

WORKDIR /app

COPY package.json ./
COPY src ./src
COPY public ./public

RUN mkdir -p /app/data

ENV PORT=3000
ENV DB_PATH=/app/data/frases.db

EXPOSE 3000

CMD ["node", "src/server.js"]
