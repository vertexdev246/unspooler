/**
 * Text-level encodings that wrap JavaScript before it is ever parseable as the
 * real program: URL-encoded bookmarklets, data: URLs, HTML <script> carriers,
 * invisible (zero-width / Hangul filler) bit encodings and 0/1 binary text.
 * All decoding is pure string work — nothing is executed.
 *
 * unwrapEncoding(code) -> { code, technique, why } for ONE layer, or null.
 * Call it repeatedly to peel nested layers.
 */

const utf8 = (bytes) => new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
const tryUtf8 = (bytes) => {
  try {
    return utf8(bytes);
  } catch {
    return null;
  }
};

// Decoded text must look like source, so random data is never "unwrapped".
const looksLikeJs = (s) =>
  !!s && /[;(){}=]/.test(s) && !/[\x00-\x08\x0e-\x1f\ufffd]/.test(s);

function percentUrl(code) {
  const m = /^\s*javascript:([\s\S]*)$/i.exec(code);
  if (!m) return null;
  let body = m[1].trim();
  // decode once; leave the body alone if it is not percent-encoded
  if (/%[0-9a-f]{2}/i.test(body)) {
    try {
      body = decodeURIComponent(body);
    } catch {
      return null;
    }
  }
  return { code: body, technique: "javascript: URL", why: "input starts with javascript:" };
}

function dataUrl(code) {
  const m = /^\s*data:(?:text|application)\/(?:x-)?(?:java|ecma)script((?:;[^;,]*)*),([\s\S]*)$/i.exec(code);
  if (!m) return null;
  let body;
  try {
    if (/;base64/i.test(m[1])) {
      const bin = atob(m[2].replace(/\s+/g, ""));
      body = tryUtf8(Array.from(bin, (c) => c.charCodeAt(0)));
    } else body = decodeURIComponent(m[2]);
  } catch {
    return null;
  }
  return body == null ? null : { code: body, technique: "data: URL", why: "input is a JavaScript data: URL" };
}

function htmlScripts(code) {
  if (!/^\s*(<!doctype html|<html|<head|<body|<script)\b/i.test(code)) return null;
  const parts = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (let m; (m = re.exec(code)); ) {
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[1])?.[1];
    if (type && !/^(module|(text|application)\/(x-)?(java|ecma)script)$/i.test(type)) continue;
    if (m[2].trim()) parts.push(m[2].trim());
  }
  if (!parts.length) return null;
  return { code: parts.join(";\n"), technique: "HTML <script> extraction", why: `${parts.length} inline script(s) in an HTML document` };
}

// Zero-width / Hangul-filler pairs used as binary digits.
const INVISIBLE_PAIRS = [
  ["\uffa0", "\u3164"], // halfwidth Hangul filler / Hangul filler ("InvisibleJS")
  ["\u200b", "\u200c"],
  ["\u200c", "\u200d"],
  ["\u200b", "\u200d"],
];

function bitsToText(bits) {
  if (!bits.length || bits.length % 8) return null;
  const bytes = [];
  for (let i = 0; i < bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return tryUtf8(bytes);
}

function invisible(code) {
  for (const [a, b] of INVISIBLE_PAIRS) {
    const run = new RegExp(`[${a}${b}]{64,}`).exec(code)?.[0];
    if (!run) continue;
    for (const [zero, one] of [[a, b], [b, a]]) {
      const text = bitsToText(Array.from(run, (c) => (c === zero ? "0" : c === one ? "1" : "")).join(""));
      if (looksLikeJs(text)) return { code: text, technique: "invisible-character encoding", why: `${run.length} invisible characters used as bits` };
    }
  }
  return null;
}

function binaryText(code) {
  if (!/^[01\s]{64,}$/.test(code)) return null;
  const text = bitsToText(code.replace(/\s+/g, ""));
  return looksLikeJs(text) ? { code: text, technique: "binary text", why: "input is only 0 and 1 digits" } : null;
}

const DECODERS = [percentUrl, dataUrl, htmlScripts, invisible, binaryText];

export function unwrapEncoding(code) {
  for (const decode of DECODERS) {
    const r = decode(code);
    if (r && r.code !== code) return r;
  }
  return null;
}
