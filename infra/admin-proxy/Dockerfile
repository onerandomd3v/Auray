FROM node:24-alpine
ENV NODE_ENV=production PORT=3002
WORKDIR /app
COPY server.mjs ./server.mjs
USER node
EXPOSE 3002
CMD ["node", "server.mjs"]
