const encoder = new TextEncoder();

export const turnPattern = /^\d{4}-W\d{2}$/;

const uniqueFailure = /UNIQUE constraint failed: ([^:]+)/;

export function base64url(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function randomToken(byteLength) {
  return base64url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function sha256(text) {
  return crypto.subtle.digest("SHA-256", encoder.encode(text));
}

/**
 * Whether a D1 write failed because `column` ("players.display_key") broke a UNIQUE or PRIMARY KEY constraint.
 * D1 gives no error code, only the message, so this reads the column list SQLite prints and compares whole names:
 * "players.github_id" does not match a failure on "players.github_id_hash".
 */
export function uniqueViolation(error, column) {
  const failed = uniqueFailure.exec(error instanceof Error ? error.message : "")?.[1];
  return failed !== undefined && failed.split(", ").includes(column);
}
