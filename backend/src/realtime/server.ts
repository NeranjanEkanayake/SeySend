import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { config } from "../config.js";
import { createRedis } from "../lib/redis.js";
import { logger } from "../lib/logger.js";
import { isManager, userFromAccessToken } from "../auth/middleware.js";
import { COMPANY_ROOM, MANAGERS_ROOM, userRoom } from "./emitter.js";

export function attachRealtime(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    path: "/api/socket.io",
    cors: { origin: config.CORS_ORIGINS, credentials: false },
    adapter: createAdapter(createRedis(), createRedis()),
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      if (typeof token !== "string") return next(new Error("unauthorized"));
      socket.data.user = await userFromAccessToken(token);
      next();
    } catch {
      next(new Error("unauthorized"));
    }
  });

  io.on("connection", (socket) => {
    const user = socket.data.user;
    socket.join(userRoom(user.id));
    socket.join(COMPANY_ROOM);
    if (isManager(user)) socket.join(MANAGERS_ROOM);
    logger.debug({ userId: user.id }, "socket connected");
  });

  return io;
}
