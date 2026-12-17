// A fake MySQL server that answers the first handshake with a request for the password in clear
// text (an authentication switch to `mysql_clear_password`), as a machine in the middle would, and
// records every byte the client sends. A client that refuses must not send the password.
import { createServer, type Server, type Socket } from 'node:net';
import { once } from 'node:events';

export interface FakeMysql {
  port: number;
  /** Everything the client sent, in order. */
  received: Buffer[];
  /** The packets the client sent after the authentication switch request. */
  afterSwitch(): number;
  close(): Promise<void>;
}

function packet(sequence: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUIntLE(payload.length, 0, 3);
  header[3] = sequence;
  return Buffer.concat([header, payload]);
}

function handshake(): Buffer {
  const scramble = Buffer.from('abcdefghijklmnopqrst');
  // LONG_PASSWORD, CONNECT_WITH_DB, PROTOCOL_41, SECURE_CONNECTION and PLUGIN_AUTH.
  const capabilities = 0x1 | 0x8 | 0x200 | 0x8000 | 0x80000;
  const lower = Buffer.alloc(2);
  lower.writeUInt16LE(capabilities & 0xffff);
  const upper = Buffer.alloc(2);
  upper.writeUInt16LE(capabilities >>> 16);
  const status = Buffer.from([0x02, 0x00]);
  return packet(
    0,
    Buffer.concat([
      Buffer.from([0x0a]),
      Buffer.from('8.0.0-fake\0'),
      Buffer.from([1, 0, 0, 0]),
      scramble.subarray(0, 8),
      Buffer.from([0]),
      lower,
      Buffer.from([45]),
      status,
      upper,
      Buffer.from([21]),
      Buffer.alloc(10),
      scramble.subarray(8),
      Buffer.from([0]),
      Buffer.from('mysql_native_password\0'),
    ]),
  );
}

export async function startFakeMysql(): Promise<FakeMysql> {
  const received: Buffer[] = [];
  let switched = false;
  let after = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    let first = true;
    socket.on('data', (data) => {
      received.push(Buffer.from(data));
      if (switched) {
        after += 1;
        return;
      }
      if (first) {
        first = false;
        switched = true;
        socket.write(
          packet(2, Buffer.concat([Buffer.from([0xfe]), Buffer.from('mysql_clear_password\0')])),
        );
      }
    });
    socket.write(handshake());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return {
    port: address.port,
    received,
    afterSwitch: () => after,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, 'close').catch(() => undefined);
    },
  };
}
