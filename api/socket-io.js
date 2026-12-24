import http from "http";
import { Server } from "socket.io";
import { Redis } from "@upstash/redis";
import crypto from "crypto";

export const config = { maxDuration: 300 };

const redis = Redis.fromEnv();

const CODE_TTL = 300;
const SESSION_TTL = 300;
const RATE_LIMIT_WINDOW = 60000;
const RATE_LIMIT_MAX = 10;

function generateCode() {
  return String(crypto.randomInt(100000, 999999));
}

function generateToken() {
  return crypto.randomBytes(16).toString("hex");
}

async function checkRateLimit(ip) {
  const key = `rate:${ip}`;
  const current = await redis.incr(key);
  if (current === 1) {
    await redis.expire(key, RATE_LIMIT_WINDOW / 1000);
  }
  return current <= RATE_LIMIT_MAX;
}

const server = http.createServer();
const io = new Server(server, {
  path: "/api/socket-io/socket.io",
  transports: ["websocket"],
  cors: { origin: "*" },
});

io.on("connection", (socket) => {
  socket.on("receiver:create", async (cb) => {
    try {
      const sessionId = crypto.randomUUID();
      const code = generateCode();
      const token = generateToken();

      await redis.set(`session:${sessionId}`, JSON.stringify({
        id: sessionId,
        status: "waiting",
        createdAt: Date.now(),
      }), { ex: SESSION_TTL });

      await redis.set(`code:${code}`, sessionId, { ex: CODE_TTL });
      await redis.set(`qr:${token}`, sessionId, { ex: CODE_TTL });

      socket.join(`session:${sessionId}`);
      socket.data.sessionId = sessionId;
      socket.data.role = "receiver";

      cb({ sessionId, code, token });
    } catch (e) {
      cb({ error: "SERVER_ERROR" });
    }
  });

  socket.on("sender:join", async ({ code, token }, cb) => {
    try {
      const ip = socket.handshake.address;
      const allowed = await checkRateLimit(ip);
      if (!allowed) {
        return cb({ error: "RATE_LIMITED" });
      }

      let sessionId = null;
      if (code) {
        sessionId = await redis.getdel(`code:${code}`);
      } else if (token) {
        sessionId = await redis.getdel(`qr:${token}`);
      }

      if (!sessionId) {
        return cb({ error: "INVALID_CODE" });
      }

      const claimed = await redis.set(
        `session:${sessionId}:sender`,
        socket.id,
        { nx: true, ex: SESSION_TTL }
      );

      if (!claimed) {
        return cb({ error: "SESSION_BUSY" });
      }

      socket.join(`session:${sessionId}`);
      socket.data.sessionId = sessionId;
      socket.data.role = "sender";

      io.to(`session:${sessionId}`).emit("sender:joined", { socketId: socket.id });
      cb({ ok: true, sessionId });
    } catch (e) {
      cb({ error: "SERVER_ERROR" });
    }
  });

  socket.on("signal", async ({ sessionId, target, data }) => {
    if (!sessionId || !target || !data) return;
    const senderId = await redis.get(`session:${sessionId}:sender`);
    const receiverRoom = io.sockets.adapter.rooms.get(`session:${sessionId}`);
    if (!receiverRoom) return;

    io.to(`session:${sessionId}`).emit("signal", {
      from: socket.id,
      data,
    });
  });

  socket.on("receiver:accept", async ({ sessionId }) => {
    if (!sessionId) return;
    await redis.set(`session:${sessionId}:accepted`, "1", { ex: SESSION_TTL });
    io.to(`session:${sessionId}`).emit("accepted");
  });

  socket.on("receiver:decline", async ({ sessionId }) => {
    if (!sessionId) return;
    await redis.del(`session:${sessionId}:sender`);
    io.to(`session:${sessionId}`).emit("declined");
  });

  socket.on("stop", async ({ sessionId }) => {
    if (!sessionId) return;
    await redis.del(`session:${sessionId}`);
    await redis.del(`session:${sessionId}:sender`);
    await redis.del(`session:${sessionId}:accepted`);
    io.to(`session:${sessionId}`).emit("stopped");
  });

  socket.on("disconnect", async () => {
    const sessionId = socket.data.sessionId;
    const role = socket.data.role;
    if (!sessionId) return;

    if (role === "sender") {
      await redis.del(`session:${sessionId}:sender`);
      io.to(`session:${sessionId}`).emit("sender:left");
    }
  });
});

export default server;
