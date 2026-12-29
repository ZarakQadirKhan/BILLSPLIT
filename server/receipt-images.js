import sharp from "sharp";

// Fit long paper edges on a small luminance map. Use only consistent, high
// contrast boundaries. Keep the original photo for comparison in every case.
function edges(p, w, h) {
  const fit = (side) => {
    const points = [];
    for (let y = Math.floor(h * 0.1); y < h * 0.9; y += 3) {
      let best = 23,
        xBest;
      for (let i = 3; i < w * 0.36; i++) {
        const x = side === 1 ? i : w - 1 - i;
        const delta = p[y * w + x + side * 2] - p[y * w + x - side * 2];
        if (delta > best) {
          best = delta;
          xBest = x;
        }
      }
      if (xBest != null) points.push([y / h, xBest / w]);
    }
    if (points.length < h * 0.12) return null;
    const mean = (fn) =>
      points.reduce((s, [y, x]) => s + fn(y, x), 0) / points.length;
    const a = mean((y) => y),
      b = mean((y, x) => x);
    const slope = mean((y, x) => (y - a) * (x - b)) / mean((y) => (y - a) ** 2);
    const line = (y) => b + slope * (y - a);
    return Math.abs(slope) < 0.25 &&
      mean((y, x) => Math.abs(x - line(y))) < 0.025
      ? line
      : null;
  };
  const l = fit(1),
    r = fit(-1);
  return l && r && [0, 1].every((y) => r(y) - l(y) > 0.38) ? [l, r] : null;
}

export async function receiptViews(bytes) {
  const {
    data,
    info: { width: w, height: h },
  } = await sharp(bytes, { limitInputPixels: 20000000 })
    .rotate()
    .resize({
      width: 2000,
      height: 2400,
      fit: "inside",
      withoutEnlargement: true,
    })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { width: w, height: h, channels: 1 };
  const map = await sharp(data, { raw })
    .resize(240, 320, { fit: "fill" })
    .greyscale()
    .raw()
    .toBuffer();
  const lines = edges(map, 240, 320);
  const background = await sharp(data, { raw })
    .blur(Math.max(4, w / 60))
    .greyscale()
    .raw()
    .toBuffer();
  const width = lines
    ? Math.ceil(w * (lines[1](0.5) - lines[0](0.5) + 0.06))
    : w;
  const out = Buffer.alloc(width * h);
  for (let y = 0; y < h; y++) {
    const left = lines ? Math.max(0, lines[0](y / h) - 0.03) : 0;
    const right = lines ? Math.min(1, lines[1](y / h) + 0.03) : 1;
    for (let x = 0; x < width; x++) {
      const i = y * w + Math.floor(w * (left + (x / width) * (right - left)));
      out[y * width + x] = Math.min(
        255,
        (240 * data[i]) / Math.max(32, background[i]),
      );
    }
  }
  const corrected = sharp(out, { raw: { width, height: h, channels: 1 } });
  const crop = (start, end) =>
    corrected
      .clone()
      .extract({
        left: 0,
        top: Math.floor(start * h),
        width,
        height: Math.floor((end - start) * h),
      })
      .jpeg({ quality: 92 })
      .toBuffer();
  return Promise.all([crop(0, 0.92), crop(0.42, 1)]);
}

// Overlap bands because headers, wrapped rows and footers vary in height.
// Keep the item names beside the prices, including on rotated receipts.
export async function priceViews(enhanced, indices, count) {
  const {width,height}=await sharp(enhanced).metadata();
  const bands=new Set(indices.map(index=>Math.floor(3*(index+0.5)/count)));
  return Promise.all([...bands].map(band=>{
    const top=Math.floor(height*band*0.22);
    return sharp(enhanced).extract({left:0,top,width,height:Math.min(height-top,Math.ceil(height*0.56))})
      .resize({width:Math.min(1900,width*2)}).sharpen().jpeg({quality:95}).toBuffer();
  }));
}
