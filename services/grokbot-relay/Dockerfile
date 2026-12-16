FROM node:24-alpine
WORKDIR /app
COPY server.mjs ./
RUN mkdir /data && chown node:node /data
USER node
ENV HOST=0.0.0.0 PORT=8787 RELAY_DB=/data/tasks.sqlite
EXPOSE 8787
CMD ["node", "server.mjs"]
