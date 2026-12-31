import net from 'node:net';

export interface CapturedSmtpMessage {
  mailFrom: string;
  rcptTo: string[];
  rawMessage: string;
  headers: Map<string, string>;
  subject: string;
  text: string | null;
  html: string | null;
}

export interface FakeSmtpServerInstance {
  port: number;
  host: string;
  messages: CapturedSmtpMessage[];
  reset: () => void;
  close: () => Promise<void>;
}

function decodeQuotedPrintable(input: string): string {
  const withoutSoftBreaks = input.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < withoutSoftBreaks.length; i += 1) {
    const ch = withoutSoftBreaks.charAt(i);
    if (ch === '=' && i + 2 < withoutSoftBreaks.length) {
      const hex = withoutSoftBreaks.slice(i + 1, i + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const encoded = Buffer.from(ch, 'utf8');
    for (const b of encoded) {
      bytes.push(b);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

function decodeRfc2047(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi,
    (_full, _charset: string, encoding: string, payload: string) => {
      const enc = encoding.toUpperCase();
      if (enc === 'B') {
        return Buffer.from(payload, 'base64').toString('utf8');
      }
      return decodeQuotedPrintable(payload.replaceAll('_', ' '));
    },
  );
}

export function parseHeaderBlock(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const result = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    result.set(key, val);
  }
  return result;
}

function decodePartBody(body: string, transferEncoding: string | undefined): string {
  const enc = (transferEncoding ?? '').trim().toLowerCase();
  if (enc === 'base64') {
    return Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintable(body);
  }
  return body;
}

function extractBoundary(contentType: string | undefined): string | null {
  if (!contentType) return null;
  const match = /boundary="?([^";\s]+)"?/i.exec(contentType);
  return match?.[1] ?? null;
}

function extractMimeParts(
  headers: Map<string, string>,
  body: string,
): { text: string | null; html: string | null } {
  const contentTypeHeader = headers.get('content-type');
  const contentType = (contentTypeHeader ?? 'text/plain').toLowerCase();
  const boundary = extractBoundary(contentTypeHeader);

  if (contentType.includes('multipart/') && boundary) {
    let text: string | null = null;
    let html: string | null = null;
    const delimiter = `--${boundary}`;
    const segments = body.split(delimiter);

    for (const seg of segments) {
      const trimmed = seg.replace(/^\r?\n/, '');
      if (!trimmed || trimmed.startsWith('--')) continue;
      const splitMatch = /\r?\n\r?\n/.exec(trimmed);
      if (!splitMatch) continue;

      const partHeadersRaw = trimmed.slice(0, splitMatch.index);
      const partBodyRaw = trimmed
        .slice(splitMatch.index + splitMatch[0].length)
        .replace(/\r?\n$/, '');
      const partHeaders = parseHeaderBlock(partHeadersRaw);
      const nested = extractMimeParts(partHeaders, partBodyRaw);
      if (nested.text !== null && text === null) {
        text = nested.text;
      }
      if (nested.html !== null && html === null) {
        html = nested.html;
      }
    }

    return { text, html };
  }

  const decoded = decodePartBody(body, headers.get('content-transfer-encoding'));
  if (contentType.includes('text/html')) {
    return { text: null, html: decoded };
  }
  return { text: decoded, html: null };
}

export function parseRawSmtpMessage(
  mailFrom: string,
  rcptTo: string[],
  rawMessage: string,
): CapturedSmtpMessage {
  const splitMatch = /\r?\n\r?\n/.exec(rawMessage);
  const headerBlock = splitMatch ? rawMessage.slice(0, splitMatch.index) : rawMessage;
  const body = splitMatch ? rawMessage.slice(splitMatch.index + splitMatch[0].length) : '';
  const headers = parseHeaderBlock(headerBlock);
  const rawSubject = headers.get('subject') ?? '';
  const subject = decodeRfc2047(rawSubject);
  const { text, html } = extractMimeParts(headers, body);

  return {
    mailFrom,
    rcptTo: [...rcptTo],
    rawMessage,
    headers,
    subject,
    text,
    html,
  };
}

/**
 * Starts an in-memory local RFC 5321 SMTP capture server on 127.0.0.1 with an ephemeral port
 * so E2E tests can inspect real wire-level MIME headers, text/plain, and text/html payloads.
 */
export async function createFakeSmtpServer(): Promise<FakeSmtpServerInstance> {
  const messages: CapturedSmtpMessage[] = [];
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });

    let buffer = '';
    let inData = false;
    let currentMailFrom = '';
    let currentRcptTo: string[] = [];

    socket.write('220 localhost ESMTP FakeSmtpServer\r\n');

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');

      while (buffer.length > 0) {
        if (inData) {
          const endIdx = buffer.indexOf('\r\n.\r\n');
          if (endIdx === -1) {
            break;
          }
          const rawData = buffer.slice(0, endIdx);
          buffer = buffer.slice(endIdx + 5);
          inData = false;

          const unstuffed = rawData.replace(/\r\n\.\./g, '\r\n.');
          messages.push(parseRawSmtpMessage(currentMailFrom, currentRcptTo, unstuffed));
          currentMailFrom = '';
          currentRcptTo = [];
          socket.write('250 2.0.0 Ok: queued\r\n');
          continue;
        }

        const lineEnd = buffer.indexOf('\r\n');
        if (lineEnd === -1) {
          break;
        }

        const line = buffer.slice(0, lineEnd);
        buffer = buffer.slice(lineEnd + 2);
        const upper = line.toUpperCase();

        if (upper.startsWith('EHLO')) {
          socket.write('250-localhost\r\n250 8BITMIME\r\n');
        } else if (upper.startsWith('HELO')) {
          socket.write('250 localhost\r\n');
        } else if (upper.startsWith('MAIL FROM:')) {
          const addrMatch = /<([^>]*)>/.exec(line);
          currentMailFrom = addrMatch?.[1] ?? line.slice(10).trim();
          currentRcptTo = [];
          socket.write('250 2.1.0 Ok\r\n');
        } else if (upper.startsWith('RCPT TO:')) {
          const addrMatch = /<([^>]*)>/.exec(line);
          currentRcptTo.push(addrMatch?.[1] ?? line.slice(8).trim());
          socket.write('250 2.1.5 Ok\r\n');
        } else if (upper === 'DATA') {
          inData = true;
          socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
        } else if (upper === 'RSET') {
          currentMailFrom = '';
          currentRcptTo = [];
          socket.write('250 2.0.0 Ok\r\n');
        } else if (upper === 'NOOP') {
          socket.write('250 2.0.0 Ok\r\n');
        } else if (upper === 'QUIT') {
          socket.write('221 2.0.0 Bye\r\n');
          socket.end();
          break;
        } else {
          socket.write('502 5.5.2 Error: command not recognized\r\n');
        }
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind FakeSmtpServer');
  }

  return {
    host: '127.0.0.1',
    port: addr.port,
    messages,
    reset: () => {
      messages.length = 0;
    },
    close: async () => {
      for (const s of sockets) {
        s.destroy();
      }
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
