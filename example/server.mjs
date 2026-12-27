// 注文アプリの見本。データはメモリの中だけにあり、起動し直すと空になる。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { add, cancel, list } from './orders.mjs';

const json = (response, status, value) => {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
};

createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return response.end(await readFile(new URL('./public/index.html', import.meta.url)));
  }
  if (request.method === 'GET' && pathname === '/api/orders') return json(response, 200, list());
  if (request.method === 'POST' && pathname === '/api/orders') {
    let body = '';
    for await (const part of request) body += part;
    let order;
    try { order = JSON.parse(body); } catch { return json(response, 400, { error: '読めない内容です' }); }
    const result = add(order);
    return json(response, result.error ? 400 : 201, result);
  }
  const target = pathname.match(/^\/api\/orders\/(\d+)\/cancel$/);
  if (request.method === 'POST' && target) {
    const order = cancel(Number(target[1]));
    return order ? json(response, 200, order) : json(response, 404, { error: '注文がありません' });
  }
  json(response, 404, { error: 'ありません' });
}).listen(process.env.PORT ?? 4310, '127.0.0.1', function () {
  console.log(`http://127.0.0.1:${this.address().port}`);
});
