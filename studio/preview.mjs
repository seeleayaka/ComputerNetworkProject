import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const types = { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' };
const port = 4173;
createServer(async (req, res) => {
  const path = req.url === '/' ? '/index.html' : req.url;
  if (req.headers.host === `127.0.0.1:${port}` && /^\/[\w-]+\.(html|js|css|svg)$/.test(path)) {
    try {
      const data = await readFile(new URL('./dist' + path, import.meta.url));
      res.writeHead(200, { 'Content-Type': types[path.split('.').pop()] + '; charset=utf-8' });
      res.end(data);
      return;
    } catch { /* Unknown static file. */ }
  }
  res.writeHead(404).end();
}).listen(port, '127.0.0.1', () => console.log(`只读预览 http://127.0.0.1:${port}/ · 不执行 Python`));
