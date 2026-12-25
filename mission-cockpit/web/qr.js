/*
 * A QR code (ISO 18004) for the phone link: byte mode, error level M, versions 1 to 10 (213 bytes).
 * QR.matrix(text) -> rows of booleans, true = dark, without the quiet zone. Runs in Node and in the browser.
 * The text holds the page key: it stays here, and no error repeats it.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.QR = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Per version, at level M: all codewords, error-correction codewords per block, blocks, alignment pattern places.
  var V = [[26, 10, 1, []], [44, 16, 1, [6, 18]], [70, 26, 1, [6, 22]], [100, 18, 2, [6, 26]], [134, 24, 2, [6, 30]],
    [172, 16, 4, [6, 34]], [196, 18, 4, [6, 22, 38]], [242, 22, 4, [6, 24, 42]], [292, 22, 5, [6, 26, 46]], [346, 26, 5, [6, 28, 50]]];
  var MASKS = [
    function (r, c) { return (r + c) % 2 === 0; }, function (r) { return r % 2 === 0; }, function (r, c) { return c % 3 === 0; },
    function (r, c) { return (r + c) % 3 === 0; }, function (r, c) { return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; },
    function (r, c) { return r * c % 2 + r * c % 3 === 0; }, function (r, c) { return (r * c % 2 + r * c % 3) % 2 === 0; },
    function (r, c) { return ((r + c) % 2 + r * c % 3) % 2 === 0; }];

  // Multiply in GF(256), polynomial 0x11d.
  function mul(a, b) { var p = 0; for (; b; b >>= 1) { if (b & 1) p ^= a; a = (a << 1) ^ (a & 128 ? 0x11d : 0); } return p; }
  // The Reed-Solomon remainder: n error-correction codewords for one block.
  function correction(data, n) {
    var gen = [1], root = 1, i, j;
    for (i = 0; i < n; i++, root = mul(root, 2)) {
      gen.push(0);
      for (j = gen.length - 1; j > 0; j--) gen[j] ^= mul(gen[j - 1], root);
    }
    var rem = data.concat(new Array(n).fill(0));
    for (i = 0; i < data.length; i++) { var f = rem[i]; if (f) for (j = 0; j <= n; j++) rem[i + j] ^= mul(gen[j], f); }
    return rem.slice(data.length);
  }

  function codewords(bytes, version) {
    var total = V[version - 1][0], ec = V[version - 1][1], blocks = V[version - 1][2], room = total - ec * blocks, bits = [];
    function put(value, n) { while (n--) bits.push(value >> n & 1); }
    put(4, 4); put(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    put(0, Math.min(4, room * 8 - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for (var pad = 0xec; bits.length < room * 8; pad ^= 0xec ^ 0x11) put(pad, 8);
    var data = [], checks = [], at = 0, short = Math.floor(total / blocks) - ec, longFrom = blocks - total % blocks, i, b;
    for (i = 0; i < room; i++) data.push(parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
    var split = [];
    for (b = 0; b < blocks; b++) { var d = data.slice(at, at += short + (b >= longFrom ? 1 : 0)); split.push(d); checks.push(correction(d, ec)); }
    var out = [];
    [split, checks].forEach(function (list) {
      for (i = 0; i <= Math.max(short + 1, ec); i++) list.forEach(function (x) { if (i < x.length) out.push(x[i]); });
    });
    return out;
  }

  // value followed by its BCH check bits.
  function bch(value, poly, n) { var r = value << n; for (var i = 31; i >= n; i--) if (r >>> i & 1) r ^= poly << (i - n); return value << n | r; }

  // The finder, timing and alignment patterns and the version number; null where format bits and data go.
  function frame(version) {
    var size = version * 4 + 17, m = [], i, j;
    for (i = 0; i < size; i++) m.push(new Array(size).fill(null));
    function square(r, c, rad, light) { // rings around (r, c); the rings named in light stay light
      for (var y = -rad; y <= rad; y++) for (var x = -rad; x <= rad; x++) {
        if (m[r + y] && c + x >= 0 && c + x < size) m[r + y][c + x] = light.indexOf(Math.max(Math.abs(y), Math.abs(x))) < 0;
      }
    }
    square(3, 3, 4, [2, 4]); square(3, size - 4, 4, [2, 4]); square(size - 4, 3, 4, [2, 4]);
    var at = V[version - 1][3];
    at.forEach(function (r) { at.forEach(function (c) { if (m[r][c] === null) square(r, c, 2, [1]); }); });
    for (i = 8; i < size - 8; i++) { if (m[6][i] === null) m[6][i] = i % 2 === 0; if (m[i][6] === null) m[i][6] = i % 2 === 0; }
    if (version >= 7) {
      var v = bch(version, 0x1f25, 12);
      for (i = 0; i < 18; i++) { var r = Math.floor(i / 3), c = size - 11 + i % 3; m[r][c] = m[c][r] = (v >>> i & 1) === 1; }
    }
    return m;
  }

  // The 15 format bits (level M is 00, then the mask), twice, and the dark module.
  function format(m, mask) {
    var size = m.length, bits = bch(mask, 0x537, 10) ^ 0x5412;
    for (var i = 0; i < 15; i++) {
      var dark = (bits >>> i & 1) === 1;
      m[i < 6 ? i : i < 8 ? i + 1 : size - 15 + i][8] = dark;
      m[8][i < 8 ? size - 1 - i : i < 9 ? 7 : 14 - i] = dark;
    }
    m[size - 8][8] = true;
  }

  // Data goes in two columns at a time, right to left, snaking up and down, flipped by the mask.
  function fill(base, words, mask) {
    var m = base.map(function (row) { return row.slice(); }), size = m.length, bit = 0, up = true;
    format(m, mask);
    for (var right = size - 1; right > 0; right -= 2, up = !up) {
      if (right === 6) right--; // the timing column
      for (var i = 0; i < size; i++) {
        var r = up ? size - 1 - i : i;
        for (var c = right; c > right - 2; c--) {
          if (m[r][c] !== null) continue;
          var dark = bit < words.length * 8 && (words[bit >> 3] >> (7 - bit % 8) & 1) === 1;
          m[r][c] = dark !== MASKS[mask](r, c); bit++;
        }
      }
    }
    return m;
  }

  // How hard a masked code is to read (ISO 18004, 7.8.3); the lowest wins.
  function penalty(m) {
    var size = m.length, score = 0, dark = 0;
    var lines = m.concat(m.map(function (_, c) { return m.map(function (row) { return row[c]; }); }));
    lines.forEach(function (line) {
      var s = line.map(function (v) { return v ? '1' : '0'; }).join('');
      (s.match(/0{5,}|1{5,}/g) || []).forEach(function (run) { score += run.length - 2; });
      // Looks like a finder pattern: 1011101 with four light modules before or after it.
      score += 40 * (s.match(/(?=10111010000|00001011101)/g) || []).length;
    });
    for (var r = 0; r < size; r++) for (var c = 0; c < size; c++) {
      if (m[r][c]) dark++;
      if (r && c && m[r][c] === m[r - 1][c] && m[r][c] === m[r][c - 1] && m[r][c] === m[r - 1][c - 1]) score += 3;
    }
    return score + 10 * Math.floor(Math.abs(dark * 100 / (size * size) - 50) / 5);
  }

  function matrix(text) {
    var bytes = Array.from(new TextEncoder().encode(String(text))), version = 1;
    // 4 bits of mode, the length, the bytes.
    while (version <= 10 && 4 + (version < 10 ? 8 : 16) + bytes.length * 8 > (V[version - 1][0] - V[version - 1][1] * V[version - 1][2]) * 8) version++;
    if (version > 10) throw new Error('The text is too long for a QR code: ' + bytes.length + ' bytes, and 213 is the most.');
    var words = codewords(bytes, version), base = frame(version), best, low = Infinity;
    for (var mask = 0; mask < 8; mask++) {
      var m = fill(base, words, mask), p = penalty(m);
      if (p < low) { low = p; best = m; }
    }
    return best;
  }

  return { matrix: matrix };
});
