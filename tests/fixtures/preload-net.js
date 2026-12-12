'use strict';
// Loaded with NODE_OPTIONS=--require. Records every outbound connect this process makes (http, https,
// net and tls all end in net.Socket#connect) as one JSON line appended to $PRELOAD_NET_LOG. It only
// observes; the connect goes ahead unchanged.
const fs = require('fs');
const net = require('net');
const log = process.env.PRELOAD_NET_LOG;

function note(args) {
  // net.connect hands connect() one normalized [options, callback] array.
  const a = Array.isArray(args[0]) ? args[0][0] : args[0];
  let rec;
  if (a && typeof a === 'object' && !Array.isArray(a)) rec = { host: a.host || 'localhost', port: a.port == null ? null : Number(a.port), path: a.path || null };
  else if (typeof a === 'string' && Number.isNaN(Number(a))) rec = { host: null, port: null, path: a };
  else rec = { host: typeof args[1] === 'string' ? args[1] : 'localhost', port: Number(a), path: null };
  if (log) fs.appendFileSync(log, JSON.stringify(rec) + '\n');
}
const orig = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  try { note(args); } catch (e) { if (log) fs.appendFileSync(log, JSON.stringify({ recorderError: String(e.message) }) + '\n'); }
  return orig.apply(this, args); };
if (log) fs.appendFileSync(log, JSON.stringify({ loaded: true }) + '\n');
