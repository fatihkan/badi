FROM node:20-slim

WORKDIR /app

COPY . .

# COPY keeps the modes of the build context; a checkout made under a strict
# umask would otherwise be unreadable for the unprivileged user below.
RUN npm install -g . && chmod -R a+rX /app

LABEL org.opencontainers.image.source="https://github.com/fatihkan/badi"
LABEL org.opencontainers.image.description="Badi CLI and project template package"
LABEL org.opencontainers.image.licenses="MIT"

# The CLI needs no privileges. /app stays owned by root, so it cannot be altered
# from inside the container.
USER node

ENTRYPOINT ["badi"]
