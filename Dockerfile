FROM node:24-bookworm-slim AS assets
WORKDIR /school/school-ts
COPY school-ts/package*.json ./
RUN npm ci --include=dev --no-fund --no-audit
COPY NOTICE.md ../
COPY examples/tour/ ../examples/tour/
COPY guard/lab/ ../guard/lab/
COPY school-ts/browser/ browser/
COPY school-ts/build.mjs ./
RUN npm run build && chmod -R a+rX public && npm prune --omit=dev --no-fund --no-audit

FROM node:24-bookworm-slim
WORKDIR /school
ENV NODE_ENV=production OQ_BIND=0.0.0.0
COPY --from=assets /school/school-ts/node_modules school-ts/node_modules
COPY --from=assets /school/school-ts/public school-ts/public
COPY LICENSE NOTICE.md ./
COPY docs/*openapi.json docs/
COPY migrations/*.sql migrations/
COPY examples/*.json examples/
COPY examples/tour/latex.js examples/tour/
COPY independent-bank/adapter.ts independent-bank/package.json independent-bank/
COPY school-ts/package.json school-ts/
COPY school-ts/src/ school-ts/src/
COPY school-ts/docker/ school-ts/docker/
RUN chmod -R a+rX docs migrations examples independent-bank school-ts/src school-ts/docker school-ts/package.json
WORKDIR /school/school-ts
USER node
EXPOSE 8766
CMD ["node","--import","tsx","docker/start.mjs"]
