FROM node:24.11.0-alpine
WORKDIR /workspace
COPY package.json package-lock.json ./
COPY apps ./apps
COPY packages ./packages
COPY fixtures ./fixtures
COPY tsconfig.json ./
RUN npm ci && npm run build
CMD ["npm", "run", "dev:demo"]
