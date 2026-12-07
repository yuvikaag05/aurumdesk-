FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
# Amazon RDS certificate authorities, so the database connection can be verified (sslmode=verify-full)
RUN mkdir -p certs && wget -q -O certs/rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
COPY server.js schema.sql ./
COPY public ./public
ENV NODE_ENV=production PORT=3000 NODE_EXTRA_CA_CERTS=/app/certs/rds-global-bundle.pem
USER node
EXPOSE 3000
CMD ["node","server.js"]
