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
const forkTag = 0xff;
const attestationTag = 0x00;
const unaryOps = new Set([0x02, 0x03, 0x08, 0x67, 0xf2, 0xf3]);
const binaryOps = new Set([0xf0, 0xf1]);
const maxDepth = 256;
const calendarTimeoutMs = 15000;

export const defaultCalendars = [
  "https://a.pool.opentimestamps.org",
  "https://ots.btc.catallaxy.com",
  "https://b.pool.opentimestamps.org",
  "https://a.pool.eternitywall.com",
];
export const minCalendars = 2;

function readVaruint(bytes, at) {
  let value = 0;
  for (let shift = 0; shift < 32; shift += 7) {
    if (at >= bytes.length) throw new Error("truncated varuint");
    const byte = bytes[at++];
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return [value, at];
  }
  throw new Error("varuint too long");
}

function skipBytes(bytes, at) {
  const [length, start] = readVaruint(bytes, at);
  if (start + length > bytes.length) throw new Error("truncated bytes");
  return start + length;
}

function readItem(bytes, at, depth) {
  if (at >= bytes.length) throw new Error("truncated timestamp");
  const tag = bytes[at];
  if (tag === attestationTag) return skipBytes(bytes, at + 9);
  if (unaryOps.has(tag)) return readTimestamp(bytes, at + 1, depth + 1).end;
  if (binaryOps.has(tag)) return readTimestamp(bytes, skipBytes(bytes, at + 1), depth + 1).end;
  throw new Error(`unknown tag ${tag}`);
}

function readTimestamp(bytes, at, depth) {
  if (depth > maxDepth) throw new Error("timestamp too deep");
  const items = [];
  while (bytes[at] === forkTag) {
    const end = readItem(bytes, at + 1, depth);
    items.push(bytes.subarray(at + 1, end));
    at = end;
  }
  const end = readItem(bytes, at, depth);
  items.push(bytes.subarray(at, end));
  return { items, end };
}

function timestampItems(bytes) {
  const { items, end } = readTimestamp(bytes, 0, 0);
  if (end !== bytes.length) throw new Error("trailing bytes after timestamp");
  return items;
}

async function postDigest(calendar, digest) {
  const response = await fetch(`${calendar}/digest`, {
    method: "POST",
    body: digest,
    headers: { Accept: "application/vnd.opentimestamps.v1", "User-Agent": "us-game" },
    signal: AbortSignal.timeout(calendarTimeoutMs),
  });
  if (!response.ok) throw new Error(`${calendar} answered ${response.status}`);
  return timestampItems(new Uint8Array(await response.arrayBuffer()));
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
  const items = answers.flatMap((answer) => (answer.status === "fulfilled" ? answer.value : []));
  if (answers.length - failures.length < minCalendars) {
    throw new Error(`fewer than ${minCalendars} calendars answered: ${failures.join("; ")}`);
  }
  const tree = items.flatMap((item, i) => (i < items.length - 1 ? [Uint8Array.of(forkTag), item] : [item]));
  return concat([fileMagic, Uint8Array.of(fileVersion, sha256Op), digest, ...tree]);
}
