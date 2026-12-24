import http from 'node:http';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import Redis from 'ioredis';

const redis = new Redis(process.env.REDIS_URL || process.env.KV_URL);
const sub = redis.duplicate();
const server = http.createServer();
const io = new Server(server, {
  path: '/api/socket-io', addTrailingSlash: false,
  transports: ['websocket'], maxHttpBufferSize: 1e5,
  adapter: createAdapter(redis, sub),
});
const id = () => crypto.randomBytes(16).toString('hex');

async function limited(key, max) {
  const n = await redis.incr(key);
  if (n === 1) await redis.expire(key, 60);
  return n > max;
}

io.on('connection', (socket) => {
  const ip = String(socket.handshake.headers['x-forwarded-for'] || socket.handshake.address).split(',')[0];
  const on = (name, fn) => socket.on(name, async (data, cb) => {
    const reply = typeof cb === 'function' ? cb : () => {};
    try { await fn(data || {}, reply); }
    catch (e) { console.error(e); reply({ error: 'Server error. Try again.' }); }
  });
  // Returns 'r', 's' or null
  const role = async (sid, key) => {
    const [r, s] = await redis.mget(`r:${sid}`, `s:${sid}`);
    return !key || !r ? null : key === r ? 'r' : key === s ? 's' : null;
  };

  on('create', async (_, cb) => {
    if (await limited(`new:${ip}`, 10)) return cb({ error: 'Too many tries. Wait a minute.' });
    const sid = id(), key = id(), token = id();
    let code, ok;
    do {
      code = String(crypto.randomInt(100000, 1000000));
      ok = await redis.set(`code:${code}`, sid, 'EX', 300, 'NX');
    } while (!ok);
    await redis.set(`r:${sid}`, key, 'EX', 300);
    await redis.set(`qr:${token}`, sid, 'EX', 300);
    await socket.join(sid);
    cb({ sid, key, code, token });
  });

  on('join', async ({ code, token }, cb) => {
    if (await limited(`try:${ip}`, 10) || await limited('try:all', 200))
      return cb({ error: 'Too many tries. Wait a minute.' });
    const sid = await redis.getdel(token ? `qr:${token}` : `code:${code}`);
    if (!sid || !(await redis.exists(`r:${sid}`))) return cb({ error: 'Invalid or expired code.' });
    const key = id();
    if (!(await redis.set(`s:${sid}`, key, 'EX', 300, 'NX'))) return cb({ error: 'Receiver is busy.' });
    await socket.join(sid);
    socket.to(sid).emit('msg', { type: 'join' });
    cb({ sid, key });
  });

  on('rejoin', async ({ sid, key }) => {
    if (await role(sid, key)) await socket.join(sid);
  });

  on('msg', async ({ sid, key, type, data }) => {
    const who = await role(sid, key);
    const allowed = { r: ['accept', 'decline', 'answer', 'ice', 'stop'], s: ['offer', 'ice', 'stop'] };
    if (!who || !allowed[who].includes(type)) return;
    if (type === 'accept') {
      await redis.expire(`r:${sid}`, 43200);
      await redis.expire(`s:${sid}`, 43200);
    }
    if (type === 'stop' || type === 'decline') await redis.del(`r:${sid}`, `s:${sid}`);
    socket.to(sid).emit('msg', { type, data });
  });
});

export default server;
