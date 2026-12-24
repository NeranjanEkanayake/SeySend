import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import { pinoHttp } from "pino-http";
import { config } from "./config.js";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { errorHandler } from "./lib/errors.js";
import { ensureStorage } from "./lib/storage.js";
import { attachRealtime } from "./realtime/server.js";
import { authRouter } from "./routes/auth.js";
import { usersRouter } from "./routes/users.js";
import { groupsRouter } from "./routes/groups.js";
import { contactsRouter } from "./routes/contacts.js";
import { conversationsRouter } from "./routes/conversations.js";
import { uploadsRouter } from "./routes/uploads.js";
import { mediaRouter } from "./routes/media.js";
import { templatesRouter, webhookRouter } from "./routes/whatsapp.js";
import { managementRouter } from "./routes/templateManagement.js";
import { waLinesRouter } from "./routes/waLines.js";
import { departmentsRouter } from "./routes/departments.js";

const downloadsDir = process.env.DOWNLOADS_DIR
  ? path.resolve(process.env.DOWNLOADS_DIR)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../deploy/downloads");

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", config.TRUST_PROXY);

app.use(helmet());
app.use(
  pinoHttp({
    logger,
    // Query parameters can include webhook verification and signed media tokens.
    serializers: { req: (req) => ({id:req.id,method:req.method}) },
    autoLogging: { ignore: (req) => req.url === "/api/health" || !!req.url?.startsWith("/api/template-management") },
    customProps: () => ({}),
  }),
);
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || config.CORS_ORIGINS.includes(origin)),
    methods: ["GET", "POST", "PATCH", "DELETE"],
    allowedHeaders: ["Authorization", "Content-Type"],
    maxAge: 600,
  }),
);

// Webhook must see the raw body for signature verification, so it's mounted before express.json().
app.use("/api/webhooks/whatsapp", webhookRouter);

app.use(express.json({ limit: "2mb" }));
// Per-IP (not global). Shared office NAT can host many staff on one public IP, so keep this
// high enough for concurrent inbox use. Auth login has its own stricter limiter.
app.use(
  "/api",
  rateLimit({ windowMs: 60_000, limit: 1200, standardHeaders: "draft-7", legacyHeaders: false }),
);

app.get("/api/health", async (_req, res) => {
  await prisma.$queryRaw`SELECT 1`;
  res.json({ ok: true, dryRun: config.WA_DRY_RUN });
});

// Local/dev: serve installers + version.json (prod Caddy serves /downloads from deploy/downloads)
app.use(
  "/downloads",
  express.static(downloadsDir, {
    fallthrough: true,
    index: false,
    setHeaders(res) {
      res.setHeader("Cache-Control", "no-cache");
    },
  }),
);

app.use("/api/auth", authRouter);
app.use("/api/users", usersRouter);
app.use("/api/wa-lines", waLinesRouter);
app.use("/api/departments", departmentsRouter);
app.use("/api/groups", groupsRouter);
app.use("/api/contacts", contactsRouter);
app.use("/api/conversations", conversationsRouter);
app.use("/api/uploads", uploadsRouter);
app.use("/api/media", mediaRouter);
app.use("/api/templates", templatesRouter);
app.use("/api/template-management", managementRouter);

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});
app.use(errorHandler);

async function main() {
  await ensureStorage();
  const server = http.createServer(app);
  attachRealtime(server);
  server.listen(config.PORT, () => {
    logger.info({ port: config.PORT, dryRun: config.WA_DRY_RUN }, "API listening");
  });

  const shutdown = () => {
    logger.info("API shutting down");
    server.close(async () => {
      await prisma.$disconnect();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, "API failed to start");
  process.exit(1);
});
