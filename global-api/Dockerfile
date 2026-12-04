FROM oven/bun:1 AS base
WORKDIR /app

# ── Install ALL deps (needed for build) ──────────────────────
FROM base AS deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# ── Build ────────────────────────────────────────────────────
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN bun run build

# ── Production deps only ─────────────────────────────────────
FROM base AS prod-deps
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

# ── Production image ─────────────────────────────────────────
FROM base AS production
ENV NODE_ENV=production

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/drizzle ./drizzle
COPY --from=build /app/package.json ./package.json
COPY src/common/database/migrate.ts ./migrate.ts

EXPOSE 8001

HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=20s \
  CMD bun -e "fetch('http://localhost:8001/api/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

COPY entrypoint.sh .
RUN chmod +x entrypoint.sh

# Drop root. The oven/bun base image provides an unprivileged `bun` account
# (uid 1000) — verify with `docker run --rm oven/bun:1 id bun`.
#
# UPLOAD_DIR (/app/uploads) is a NAMED VOLUME, and Docker only applies the
# image's ownership to one that is empty and being mounted for the FIRST time.
# So this mkdir+chown is what makes a freshly-created volume writable — but it
# does NOT repair a volume that already exists. If uploads or generated
# ODR/statement PDFs fail with EACCES on an existing environment, fix that
# volume directly:
#
#   docker run --rm -v <project>_uploads:/v alpine chown -R 1000:1000 /v
#
# Chowning the host directory does nothing here: a named volume lives under
# /var/lib/docker/volumes/, not in the compose directory. (An earlier version of
# this comment advised exactly that, and it cost a debugging session.)
#
# MAP_DIR needs no equivalent — the map is a read-only bind mount and nothing
# writes to it. The app dir itself is root-owned and only read, which is fine.
RUN mkdir -p /app/uploads && chown -R bun:bun /app/uploads
USER bun

CMD ["./entrypoint.sh"]
