"use strict";

const fs = require("fs");
const path = require("path");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("url");
const { ROOT_DIR, createMockHexo } = require("./helpers/mock-hexo");
const registerVendorAssets = require("../scripts/vendor-assets");

function buildSampleTiffBuffer() {
  // Build a valid little-endian TIFF with IFD0 + ExifIFD + GPSIFD
  const buf = new ArrayBuffer(512);
  const view = new DataView(buf);
  const bytes = new Uint8Array(buf);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) bytes[offset + i] = str.charCodeAt(i);
    bytes[offset + str.length] = 0;
    return str.length + 1;
  };
  const writeEntry = (offset, tag, type, count, valOrOff) => {
    view.setUint16(offset, tag, true);
    view.setUint16(offset + 2, type, true);
    view.setUint32(offset + 4, count, true);
    if (type === 3 && count === 1) {
      view.setUint16(offset + 8, valOrOff, true);
    } else {
      view.setUint32(offset + 8, valOrOff, true);
    }
  };
  const writeRational = (offset, num, den) => {
    view.setUint32(offset, num, true);
    view.setUint32(offset + 4, den, true);
  };
  const writeSRational = (offset, num, den) => {
    view.setInt32(offset, num, true);
    view.setInt32(offset + 4, den, true);
  };

  // TIFF Header (II, 42, IFD0 at offset 8)
  view.setUint16(0, 0x4949, false);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);

  // IFD0 at offset 8: 4 entries (Make, Model, ExifIFD, GPSIFD)
  view.setUint16(8, 4, true);
  let dataPos = 300;
  const makeOff = dataPos;
  const makeLen = writeStr(dataPos, "Apple");
  dataPos += makeLen;
  const modelOff = dataPos;
  const modelLen = writeStr(dataPos, "iPhone 17 Pro Max");
  dataPos += modelLen;

  const exifIfdOff = 64;
  const gpsIfdOff = 210;

  writeEntry(10, 0x010f, 2, makeLen, makeOff);
  writeEntry(22, 0x0110, 2, modelLen, modelOff);
  writeEntry(34, 0x8769, 4, 1, exifIfdOff);
  writeEntry(46, 0x8825, 4, 1, gpsIfdOff);
  view.setUint32(58, 0, true);

  // ExifIFD at offset 64: 9 entries
  view.setUint16(exifIfdOff, 9, true);
  const expOff = dataPos;
  writeRational(expOff, 1, 638);
  dataPos += 8;
  const fnumOff = dataPos;
  writeRational(fnumOff, 28, 10);
  dataPos += 8;
  const evOff = dataPos;
  writeSRational(evOff, 0, 10);
  dataPos += 8;
  const dateOff = dataPos;
  const dateLen = writeStr(dataPos, "2026:11:30 12:35:33");
  dataPos += dateLen;
  const lensOff = dataPos;
  const lensLen = writeStr(dataPos, "Telephoto Camera 100mm f/2.8");
  dataPos += lensLen;

  let e = exifIfdOff + 2;
  writeEntry(e, 0x829a, 5, 1, expOff); e += 12; // ExposureTime
  writeEntry(e, 0x829d, 5, 1, fnumOff); e += 12; // FNumber
  writeEntry(e, 0x8827, 3, 1, 40); e += 12; // ISO
  writeEntry(e, 0x9003, 2, dateLen, dateOff); e += 12; // DateTimeOriginal
  writeEntry(e, 0x9204, 10, 1, evOff); e += 12; // ExposureBiasValue
  writeEntry(e, 0x9207, 3, 1, 5); e += 12; // MeteringMode: Multi-segment
  writeEntry(e, 0xa403, 3, 1, 0); e += 12; // WhiteBalance: Auto
  writeEntry(e, 0xa405, 3, 1, 100); e += 12; // FocalLengthIn35mmFormat
  writeEntry(e, 0xa434, 2, lensLen, lensOff); e += 12; // LensModel
  view.setUint32(e, 0, true);

  // GPSIFD at offset 210: 4 entries (31°13'49.44" N, 121°28'25.32" E)
  view.setUint16(gpsIfdOff, 4, true);
  const latOff = dataPos;
  writeRational(latOff, 31, 1);
  writeRational(latOff + 8, 13, 1);
  writeRational(latOff + 16, 4944, 100);
  dataPos += 24;
  const lonOff = dataPos;
  writeRational(lonOff, 121, 1);
  writeRational(lonOff + 8, 28, 1);
  writeRational(lonOff + 16, 2532, 100);
  dataPos += 24;

  let g = gpsIfdOff + 2;
  // GPSLatitudeRef "N\0" fits inline in 4 bytes
  view.setUint16(g, 0x0001, true);
  view.setUint16(g + 2, 2, true);
  view.setUint32(g + 4, 2, true);
  bytes[g + 8] = "N".charCodeAt(0);
  bytes[g + 9] = 0;
  g += 12;
  writeEntry(g, 0x0002, 5, 3, latOff); g += 12;
  view.setUint16(g, 0x0003, true);
  view.setUint16(g + 2, 2, true);
  view.setUint32(g + 4, 2, true);
  bytes[g + 8] = "E".charCodeAt(0);
  bytes[g + 9] = 0;
  g += 12;
  writeEntry(g, 0x0004, 5, 3, lonOff); g += 12;
  view.setUint32(g, 0, true);

  return new Uint8Array(buf, 0, dataPos);
}

function wrapInJpegApp1(tiffBytes) {
  const segLen = 2 + 6 + tiffBytes.length;
  const out = new Uint8Array(2 + 2 + segLen + 2);
  const view = new DataView(out.buffer);
  view.setUint16(0, 0xffd8, false); // SOI
  view.setUint16(2, 0xffe1, false); // APP1
  view.setUint16(4, segLen, false);
  out.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 6); // Exif\0\0
  out.set(tiffBytes, 12);
  view.setUint16(12 + tiffBytes.length, 0xffd9, false); // EOI
  return out.buffer;
}

function wrapInWebpExif(tiffBytes) {
  const pad = tiffBytes.length % 2;
  const riffSize = 4 + 8 + tiffBytes.length + pad;
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, riffSize, true);
  out.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  out.set([0x45, 0x58, 0x49, 0x46], 12); // EXIF
  view.setUint32(16, tiffBytes.length, true);
  out.set(tiffBytes, 20);
  return out.buffer;
}

describe("PhotoSwipe EXIF Parser & Info Panel", () => {
  it("parses real EXIF and GPS metadata from JPEG and WebP buffers", async () => {
    const modUrl = pathToFileURL(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/exif-parser.esm.js"),
    ).href;
    const { parseExifFromArrayBuffer } = await import(modUrl);

    const tiff = buildSampleTiffBuffer();

    const jpegRes = parseExifFromArrayBuffer(wrapInJpegApp1(tiff), {
      fileSize: 3879731,
      url: "https://cdn.example.com/IMG_3926.JPG",
    });
    assert.equal(jpegRes.format, "JPEG");
    assert.equal(jpegRes.fileSize, 3879731);
    assert.ok(jpegRes.exif);
    assert.equal(jpegRes.exif.camera, "Apple iPhone 17 Pro Max");
    assert.equal(jpegRes.exif.lens, "Telephoto Camera 100mm f/2.8");
    assert.equal(jpegRes.exif.iso, "ISO 40");
    assert.equal(jpegRes.exif.focusLength, "100 mm");
    assert.equal(jpegRes.exif.aperture, "ƒ2.8");
    assert.equal(jpegRes.exif.shutterSpeed, "1/638 s");
    assert.equal(jpegRes.exif.ev, "0 ev");
    assert.equal(jpegRes.exif.whiteBalance, "Auto");
    assert.equal(jpegRes.exif.meteringMode, "Multi-segment");
    assert.equal(jpegRes.exif.dateTimeOriginal.raw, "2026-11-30 12:35:33");
    assert.ok(Math.abs(jpegRes.exif.gps.lat - 31.2304) < 0.001);
    assert.ok(Math.abs(jpegRes.exif.gps.lon - 121.4737) < 0.001);

    const webpRes = parseExifFromArrayBuffer(wrapInWebpExif(tiff), {
      fileSize: 120000,
    });
    assert.equal(webpRes.format, "WebP");
    assert.equal(webpRes.exif.camera, "Apple iPhone 17 Pro Max");
    assert.equal(webpRes.exif.shutterSpeed, "1/638 s");

    // Verify fetchImageExif derives exact fileSize from buffer.byteLength even without CORS-exposed Content-Length
    const jpegBuf = wrapInJpegApp1(tiff);
    const { fetchImageExif } = await import(modUrl);
    const origFetch = global.fetch;
    try {
      global.fetch = async (url, opts) => {
        assert.equal(opts?.mode, "cors");
        assert.equal(opts?.headers, undefined, "Must use simple CORS GET without Range preflight");
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "image/jpeg" }),
          arrayBuffer: async () => jpegBuf,
        };
      };
      const fetched = await fetchImageExif("https://cdn.example.com/no-expose-headers.jpg");
      assert.equal(fetched.fileSize, jpegBuf.byteLength);
      assert.equal(fetched.format, "JPEG");
      assert.equal(fetched.exif.camera, "Apple iPhone 17 Pro Max");
    } finally {
      global.fetch = origFetch;
    }
  });

  it("registers exif-parser.esm.js in vendor assets and wires info-button in photoswipe-init.js", () => {
    const mockHexo = createMockHexo({
      themeConfig: { photoswipe: true },
    });
    registerVendorAssets(mockHexo);
    const assetPaths = mockHexo._generators["linen-vendor-assets"]({
      posts: [],
      pages: [],
    }).map((a) => a.path);
    assert.ok(
      assetPaths.includes("linen-theme/js/photoswipe/exif-parser.esm.js"),
      "vendor-assets must emit exif-parser.esm.js when photoswipe is enabled",
    );

    const initJs = fs.readFileSync(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/photoswipe-init.js"),
      "utf8",
    );
    assert.ok(initJs.includes('name: "info-button"'));
    assert.ok(initJs.includes('name: "info-panel"'));
    assert.ok(initJs.includes('import("./photoswipe/exif-parser.esm.js")'));

    const pswpCss = fs.readFileSync(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/photoswipe.css"),
      "utf8",
    );
    assert.ok(pswpCss.includes(".pswp__button--info-button"));
    assert.ok(pswpCss.includes(".pswp__info-panel"));

    const captionCss = fs.readFileSync(
      path.join(
        ROOT_DIR,
        "assets/vendor/photoswipe/photoswipe-dynamic-caption-plugin.css",
      ),
      "utf8",
    );
    assert.ok(captionCss.includes(".pswp.pswp--info-open .pswp__custom-caption"));
  });
});
