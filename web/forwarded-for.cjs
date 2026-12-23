"use strict";

const http = require("node:http");

const PATCHED = Symbol.for("doclens.forwardedForPatched");
const PROCESSED = new WeakSet();

function collectExistingEntries(req) {
  if (Array.isArray(req.rawHeaders)) {
    const values = [];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() === "x-forwarded-for") {
        values.push(String(req.rawHeaders[i + 1]));
      }
    }
    return values;
  }
  const header = req.headers && req.headers["x-forwarded-for"];
  if (Array.isArray(header)) {
    return header.map(String);
  }
  if (typeof header === "string") {
    return [header];
  }
  return [];
}

function appendForwardedFor(req) {
  if (!req || typeof req !== "object" || PROCESSED.has(req)) {
    return;
  }
  PROCESSED.add(req);

  const remoteAddress =
    req.socket && typeof req.socket.remoteAddress === "string"
      ? req.socket.remoteAddress.trim()
      : "";
  if (!remoteAddress || !req.headers || typeof req.headers !== "object") {
    return;
  }

  const parts = collectExistingEntries(req)
    .flatMap((entry) => entry.split(","))
    .map((part) => part.trim())
    .filter(Boolean);
  parts.push(remoteAddress);
  const nextValue = parts.join(", ");

  // Next.js rewrites proxy via http-proxy without adding the peer IP, so append it before Next reads headers.
  req.headers["x-forwarded-for"] = nextValue;

  // Materialize headersDistinct before changing rawHeaders length, since Node tracks the original header count.
  const distinct = req.headersDistinct;
  if (Array.isArray(req.rawHeaders)) {
    const updated = [];
    for (let i = 0; i + 1 < req.rawHeaders.length; i += 2) {
      if (String(req.rawHeaders[i]).toLowerCase() !== "x-forwarded-for") {
        updated.push(req.rawHeaders[i], req.rawHeaders[i + 1]);
      }
    }
    updated.push("X-Forwarded-For", nextValue);
    req.rawHeaders = updated;
  }

  if (distinct && typeof distinct === "object") {
    distinct["x-forwarded-for"] = [nextValue];
  }
}

if (!http.Server.prototype[PATCHED]) {
  const originalEmit = http.Server.prototype.emit;
  http.Server.prototype.emit = function emitWithForwardedFor(event, ...args) {
    if (event === "request" || event === "upgrade") {
      appendForwardedFor(args[0]);
    }
    return originalEmit.call(this, event, ...args);
  };
  http.Server.prototype[PATCHED] = true;
}
