import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const addr = process.env.MAGPIE_ADDR ?? '127.0.0.1:0';
const separator = addr.lastIndexOf(':');
const host = addr.slice(0, separator);
const port = Number(addr.slice(separator + 1));
const requests = [];
const crashAfterMs = Number(process.env.FAKE_GATEWAY_CRASH_AFTER_MS ?? '0');
const crashCounter = process.env.FAKE_GATEWAY_CRASH_COUNTER;
const noHello = process.env.FAKE_GATEWAY_NO_HELLO === '1';

function shouldCrashOnce() {
  if (!crashCounter) return false;
  let previous = 0;
  try {
    previous = Number(fs.readFileSync(crashCounter, 'utf8')) || 0;
  } catch {
    previous = 0;
  }
  if (previous > 0) return false;
  fs.writeFileSync(crashCounter, '1', 'utf8');
  return true;
}

function writeGatewayInfo(actualPort) {
  const configHome = process.env.XDG_CONFIG_HOME;
  if (!configHome) return;
  const file = path.join(configHome, 'magpie', 'gateway.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      addr: `127.0.0.1:${actualPort}`,
      pid: process.pid,
      role: 'serve',
      version: '0.1.4651',
      started: new Date().toISOString(),
    }),
    'utf8'
  );
}

const server = http.createServer((request, response) => {
  const url = request.url ?? '/';
  if (url === '/api/hello') {
    if (noHello) {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write(' ');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ name: 'magpie', version: '0.1.4651' }));
    return;
  }

  if (url === '/api/test/requests') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(requests));
    return;
  }

  if (url.startsWith('/v1/magpie/admin/provider/')) {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.once('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      let body = null;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      requests.push({
        path: url,
        authorization: request.headers.authorization ?? null,
        body,
      });
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"ok":true}');
    });
    return;
  }

  response.writeHead(404, { 'content-type': 'application/json' });
  response.end('{"error":"not found"}');
});

server.listen({ host, port }, () => {
  const address = server.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;
  writeGatewayInfo(actualPort);
  if (crashAfterMs > 0 && shouldCrashOnce()) {
    setTimeout(() => {
      server.close();
      process.exit(7);
    }, crashAfterMs);
  }
});

const shutdown = () => {
  server.close(() => process.exit(0));
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
