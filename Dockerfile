# Multi-stage Docker build for AG Streaming Backend Relay Server
FROM node:20-alpine AS builder

WORKDIR /app

# Copy package files and install dependencies
COPY package*.json ./
COPY prisma ./prisma/
RUN npm ci

# Copy source code and build
COPY tsconfig.json ./
COPY src ./src
RUN npm run build
RUN npx prisma generate

# Production image
FROM node:20-alpine AS runner

# Install FFmpeg for stream multiplexing
RUN apk add --no-cache ffmpeg

WORKDIR /app

COPY package*.json ./
RUN npm ci --only=production

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma ./node_modules/@prisma
COPY public ./public

EXPOSE 3000 1935 3443

CMD ["node", "dist/server.js"]
