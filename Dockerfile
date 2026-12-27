FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

COPY tsconfig.json tsconfig.build.json ./
COPY packages/ ./packages/
COPY docs/contracts/v1.json ./docs/contracts/v1.json
COPY twiggy-dataset/ ./twiggy-dataset/
RUN npm run build

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

EXPOSE 3000

CMD ["npm", "start"]
