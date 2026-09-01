import socket from '@ohos.net.socket';
import util from '@ohos.util';
import common from '@ohos.app.ability.common';

// H5 静态资源后缀 → MIME（缺省 application/octet-stream）
const MIME_MAP: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.ply': 'application/octet-stream',
  '.spz': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
  '.ico': 'image/x-icon'
};

/**
 * 极简本地静态服务器（基于 @ohos.net.socket TCPSocket）。
 * 用途：把 rawfile/www 下的共享 H5 以 http://localhost:<port> 提供给 <Web> 组件，
 * 使 getUserMedia 处于安全上下文（localhost 属安全上下文），相机取流可用。
 * 仅处理单请求/单连接的 HTTP/1.0 风格，足够 H5 页面与资源加载（浏览器会并发多连接）。
 */
export class LocalHttpServer {
  private srv: socket.TCPSocket | null = null;
  private rm: common.ResourceManager;
  private port: number = 8080;

  constructor(context: common.Context) {
    this.rm = context.resourceManager;
  }

  async start(): Promise<number> {
    for (let p = 8080; p <= 8099; p++) {
      try {
        const srv = socket.constructTCPSocketInstance();
        await srv.bind({ address: 'localhost', port: p });
        await srv.listen(50);
        srv.on('connect', (client: socket.TCPSocketConnection) => {
          this.handleClient(client);
        });
        this.srv = srv;
        this.port = p;
        return p;
      } catch (err) {
        console.warn(`[LocalHttpServer] 端口 ${p} 占用，尝试下一个:`, err);
      }
    }
    throw new Error('LocalHttpServer: 无可用端口 (8080-8099)');
  }

  stop(): void {
    if (this.srv) {
      try {
        this.srv.close();
      } catch (err) {
        console.warn('[LocalHttpServer] close 异常:', err);
      }
      this.srv = null;
    }
  }

  private handleClient(client: socket.TCPSocketConnection): void {
    client.on('message', (data: socket.SocketMessageInfo) => {
      const buf: ArrayBuffer = data.message as ArrayBuffer;
      const req = util.TextDecoder.create('utf-8').decodeToString(new Uint8Array(buf));
      const firstLine = req.split('\r\n')[0] || '';
      const m = firstLine.match(/^(\S+)\s+(\S+)/);
      const path = m ? m[2] : '/';
      this.respond(client, path);
    });
    client.on('close', () => {
      // 连接关闭，无需处理
    });
  }

  private async respond(client: socket.TCPSocketConnection, path: string): Promise<void> {
    let rel = decodeURIComponent(path.split('?')[0]);
    if (rel === '/' || rel === '') {
      rel = '/index.html';
    }
    const rawPath = 'www' + (rel.startsWith('/') ? rel : '/' + rel);
    try {
      const content: Uint8Array = this.rm.getRawFileContent(rawPath);
      const ext = rawPath.substring(rawPath.lastIndexOf('.'));
      const mime = MIME_MAP[ext] ?? 'application/octet-stream';
      const header = `HTTP/1.1 200 OK\r\nContent-Type: ${mime}\r\nContent-Length: ${content.length}\r\nConnection: close\r\n\r\n`;
      const headerBytes = new util.TextEncoder().encodeInto(header);
      const out = new Uint8Array(headerBytes.length + content.length);
      out.set(headerBytes, 0);
      out.set(content, headerBytes.length);
      await client.send({ data: out.buffer });
    } catch (err) {
      const body = '404 Not Found';
      const header = `HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`;
      const bytes = new util.TextEncoder().encodeInto(header);
      try {
        await client.send({ data: bytes.buffer });
      } catch (e) {
        console.warn('[LocalHttpServer] 404 响应发送失败:', e);
      }
    } finally {
      try {
        client.close();
      } catch (e) {
        // ignore
      }
    }
  }
}
