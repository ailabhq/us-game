const encoder = new TextEncoder();

const fileMagic = Uint8Array.from([
  0x00,
  ...encoder.encode("OpenTimestamps"),
  0x00,
  0x00,
  ...encoder.encode("Proof"),
  0x00,
  0xbf,
  0x89,
  0xe2,
  0xe8,
  0x84,
  0xe8,
  0x92,
  0x94,
]);
const fileVersion = 0x01;
const sha256Op = 0x08;
const digestLength = 32;
const forkTag = 0xff;
const attestationTag = 0x00;
const pendingTag = Uint8Array.of(0x83, 0xdf, 0xe3, 0x0d, 0x2e, 0xf9, 0x0c, 0x8e);
const binaryOps = new Set([0xf0, 0xf1]);
const unaryOps = new Map([
  [0x02, { maxMessage: 4096, result: () => 20 }],
  [0x03, { maxMessage: 4096, result: () => 20 }],
  [0x08, { maxMessage: 4096, result: () => 32 }],
  [0x67, { maxMessage: 4096, result: () => 32 }],
  [0xf2, { maxMessage: 4096, result: (length) => length }],
  [0xf3, { maxMessage: 2048, result: (length) => 2 * length }],
]);
const maxOpBytes = 4096;
const maxPayloadBytes = 8192;
const maxUriBytes = 1000;
const uriCharacters = /^[A-Za-z0-9._/:-]*$/;
const maxDepth = 256;
const maxVaruintBytes = 9;
const maxReplyBytes = 16384;
const calendarTimeoutMs = 15000;

export const defaultCalendars = [
  "https://a.pool.opentimestamps.org",
  "https://ots.btc.catallaxy.com",
  "https://b.pool.opentimestamps.org",
  "https://a.pool.eternitywall.com",
];
export const minCalendars = 2;

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.at = 0;
  }

  get done() {
    return this.at === this.bytes.length;
  }

  take(length) {
    if (this.at + length > this.bytes.length) throw new Error("truncated timestamp");
    this.at += length;
    return this.bytes.subarray(this.at - length, this.at);
  }

  varuint() {
    let value = 0;
    for (let i = 0; i < maxVaruintBytes; i++) {
      const [byte] = this.take(1);
      value += (byte & 0x7f) * 2 ** (7 * i);
      if (byte < 0x80) return value;
    }
    throw new Error("varuint too long");
  }

  varbytes(maxLength, minLength = 0) {
    const length = this.varuint();
    if (length > maxLength || length < minLength) throw new Error(`varbytes of ${length} bytes`);
    return this.take(length);
  }
}

function checkPendingAttestation(reader) {
  const tag = reader.take(pendingTag.length);
  const payload = new Reader(reader.varbytes(maxPayloadBytes));
  if (!tag.every((byte, i) => byte === pendingTag[i])) throw new Error("not a pending attestation");
  const uri = String.fromCharCode(...payload.varbytes(maxUriBytes));
  if (!payload.done || !uriCharacters.test(uri)) throw new Error("bad pending attestation URI");
}

function resultLength(messageLength, maxMessage, result) {
  if (messageLength > maxMessage || result > maxOpBytes) throw new Error("operation result too long");
  return result;
}

function readItem(reader, messageLength, depth) {
  const tag = reader.take(1)[0];
  if (tag === attestationTag) {
    checkPendingAttestation(reader);
    return null;
  }
  if (binaryOps.has(tag)) {
    const argument = reader.varbytes(maxOpBytes, 1);
    readTimestamp(reader, resultLength(messageLength, maxOpBytes, messageLength + argument.length), depth + 1);
    return String.fromCharCode(tag, ...argument);
  }
  const op = unaryOps.get(tag);
  if (!op) throw new Error(`unknown tag ${tag}`);
  readTimestamp(reader, resultLength(messageLength, op.maxMessage, op.result(messageLength)), depth + 1);
  return String.fromCharCode(tag);
}

function readTimestamp(reader, messageLength, depth) {
  if (depth >= maxDepth) throw new Error("timestamp too deep");
  const items = [];
  const ops = new Set();
  for (;;) {
    const fork = reader.bytes[reader.at] === forkTag;
    if (fork) reader.take(1);
    const start = reader.at;
    const op = readItem(reader, messageLength, depth);
    if (op !== null && ops.has(op)) throw new Error("operation repeated under one fork");
    if (op !== null) ops.add(op);
    items.push({ bytes: reader.bytes.subarray(start, reader.at), op });
    if (!fork) return items;
  }
}

function timestampItems(bytes) {
  const reader = new Reader(bytes);
  const items = readTimestamp(reader, digestLength, 0);
  if (!reader.done) throw new Error("trailing bytes after timestamp");
  return items;
}

function disjointReplies(replies) {
  const ops = new Set();
  return replies.filter((items) => {
    const leading = items.flatMap((item) => (item.op === null ? [] : [item.op]));
    if (leading.some((op) => ops.has(op))) return false;
    for (const op of leading) ops.add(op);
    return true;
  });
}

async function readReply(response) {
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxReplyBytes) throw new Error(`reply longer than ${maxReplyBytes} bytes`);
    chunks.push(chunk);
  }
  return concat(chunks);
}

async function postDigest(calendar, digest) {
  const response = await fetch(`${calendar}/digest`, {
    method: "POST",
    body: digest,
    headers: { Accept: "application/vnd.opentimestamps.v1", "User-Agent": "us-game" },
    signal: AbortSignal.timeout(calendarTimeoutMs),
  });
  if (!response.ok) throw new Error(`${calendar} answered ${response.status}`);
  return timestampItems(await readReply(response));
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export async function stampDigest(digest, calendars) {
  const answers = await Promise.allSettled(calendars.map((calendar) => postDigest(calendar, digest)));
  const failures = answers.filter((answer) => answer.status === "rejected").map((answer) => String(answer.reason));
  const kept = disjointReplies(answers.flatMap((answer) => (answer.status === "fulfilled" ? [answer.value] : [])));
  if (kept.length < minCalendars) {
    const repeated = answers.length - failures.length - kept.length;
    throw new Error(
      `fewer than ${minCalendars} calendars answered: ${[...failures, `${repeated} repeated another reply's operation`].join("; ")}`,
    );
  }
  const items = kept.flat().map((item) => item.bytes);
  const tree = items.flatMap((item, i) => (i < items.length - 1 ? [Uint8Array.of(forkTag), item] : [item]));
  return concat([fileMagic, Uint8Array.of(fileVersion, sha256Op), digest, ...tree]);
}
