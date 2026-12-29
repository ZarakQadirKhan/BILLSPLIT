// Estimate the paper boundary from the middle rows, avoiding fingers and headers.
// Use the unmodified frame if the sides cannot be distinguished confidently.
export function paperBounds(pixels, w, h) {
  const edge = (direction) => {
    const positions = [];
    for (
      let y = Math.floor(h * 0.3);
      y < h * 0.85;
      y += Math.max(1, Math.floor(h / 65))
    ) {
      let best = 24,
        pos;
      for (let i = 4; i < w * 0.35; i++) {
        const x = direction === 1 ? i : w - 1 - i;
        const delta =
          pixels[4 * (y * w + x + direction * 3) + 2] -
          pixels[4 * (y * w + x - direction * 3) + 2];
        if (delta > best) {
          pos = x;
          best = delta;
        }
      }
      if (pos != null) positions.push(pos);
    }
    positions.sort((a, b) => a - b);
    const m = positions[Math.floor(positions.length / 2)];
    return positions.filter((x) => Math.abs(x - m) < w * 0.05).length > 17
      ? m
      : null;
  };
  const a = edge(1),
    b = edge(-1);
  if (a == null || b == null || b - a < w * 0.4) return [0, w];
  return [
    Math.max(0, a - Math.ceil(w * 0.04)),
    Math.min(w, b + Math.ceil(w * 0.04)),
  ];
}

// Remove slowly varying shadows with a local background estimate for private OCR.
export function enhancePaper(p, w, h) {
  const radius = Math.max(8, Math.floor(w / 55)),
    stride = w + 1;
  const integral = new Uint32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let sum = 0;
    for (let x = 0; x < w; x++) {
      sum += p[4 * (y * w + x) + 1];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + sum;
    }
  }
  for (let y = 0; y < h; y++) {
    const t = Math.max(0, y - radius),
      b = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const l = Math.max(0, x - radius),
        r = Math.min(w, x + radius + 1);
      const mean =
        (integral[b * stride + r] -
          integral[t * stride + r] -
          integral[b * stride + l] +
          integral[t * stride + l]) /
        ((r - l) * (b - t));
      const k = 4 * (y * w + x);
      p[k] =
        p[k + 1] =
        p[k + 2] =
          Math.max(0, Math.min(255, 255 + 4 * (p[k + 1] - mean)));
    }
  }
}
