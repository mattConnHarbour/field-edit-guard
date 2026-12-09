import { Server } from '@hocuspocus/server';

const server = Server.configure({
  address: '127.0.0.1',
  port: 8768,
  quiet: true,
});

await server.listen();
