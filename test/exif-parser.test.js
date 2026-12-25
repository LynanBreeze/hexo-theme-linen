"use strict";

const fs = require("fs");
const path = require("path");
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("url");
const { ROOT_DIR, createMockHexo } = require("./helpers/mock-hexo");
const registerVendorAssets = require("../scripts/vendor-assets");

function buildSampleTiffBuffer(overrides = {}) {
  const {
    lensMake = "",
    lensModel = "Telephoto Camera 100mm f/2.8",
    focal35 = 100,
    fNum = [28, 10],
  } = overrides;
  // Build a valid little-endian TIFF with IFD0 + ExifIFD + GPSIFD
  const buf = new ArrayBuffer(768);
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
  let dataPos = 320;
  const makeOff = dataPos;
  const makeLen = writeStr(dataPos, "Apple");
  dataPos += makeLen;
  const modelOff = dataPos;
  const modelLen = writeStr(dataPos, "iPhone 17 Pro Max");
  dataPos += modelLen;

  const exifIfdOff = 64;
  const gpsIfdOff = 230;

  writeEntry(10, 0x010f, 2, makeLen, makeOff);
  writeEntry(22, 0x0110, 2, modelLen, modelOff);
  writeEntry(34, 0x8769, 4, 1, exifIfdOff);
  writeEntry(46, 0x8825, 4, 1, gpsIfdOff);
  view.setUint32(58, 0, true);

  // ExifIFD at offset 64: 9 or 10 entries
  const exifEntryCount = lensMake ? 10 : 9;
  view.setUint16(exifIfdOff, exifEntryCount, true);
  const expOff = dataPos;
  writeRational(expOff, 1, 638);
  dataPos += 8;
  const fnumOff = dataPos;
  writeRational(fnumOff, fNum[0], fNum[1]);
  dataPos += 8;
  const evOff = dataPos;
  writeSRational(evOff, 0, 10);
  dataPos += 8;
  const dateOff = dataPos;
  const dateLen = writeStr(dataPos, "2026:11:30 12:35:33");
  dataPos += dateLen;
  const lensOff = dataPos;
  const lensLen = writeStr(dataPos, lensModel);
  dataPos += lensLen;
  let lensMakeOff = 0;
  let lensMakeLen = 0;
  if (lensMake) {
    lensMakeOff = dataPos;
    lensMakeLen = writeStr(dataPos, lensMake);
    dataPos += lensMakeLen;
  }

  let e = exifIfdOff + 2;
  writeEntry(e, 0x829a, 5, 1, expOff); e += 12; // ExposureTime
  writeEntry(e, 0x829d, 5, 1, fnumOff); e += 12; // FNumber
  writeEntry(e, 0x8827, 3, 1, 40); e += 12; // ISO
  writeEntry(e, 0x9003, 2, dateLen, dateOff); e += 12; // DateTimeOriginal
  writeEntry(e, 0x9204, 10, 1, evOff); e += 12; // ExposureBiasValue
  writeEntry(e, 0x9207, 3, 1, 5); e += 12; // MeteringMode: Multi-segment
  writeEntry(e, 0xa403, 3, 1, 0); e += 12; // WhiteBalance: Auto
  writeEntry(e, 0xa405, 3, 1, focal35); e += 12; // FocalLengthIn35mmFormat
  if (lensMake) {
    writeEntry(e, 0xa433, 2, lensMakeLen, lensMakeOff); e += 12; // LensMake
  }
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

function makeIsoBox(type, payload) {
  const body = payload instanceof Uint8Array ? payload : new Uint8Array(payload || 0);
  const out = new Uint8Array(8 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const arr of arrays) {
    out.set(arr, pos);
    pos += arr.length;
  }
  return out;
}

function buildSampleAvif({ tc = 13, includeTmap = false, includeAuxGainMap = false, includeClli = false } = {}) {
  const ftypPayload = new Uint8Array([
    0x61, 0x76, 0x69, 0x66, // major_brand: avif
    0x00, 0x00, 0x00, 0x00, // minor_version
    0x61, 0x76, 0x69, 0x66, // compatible: avif
    0x6d, 0x69, 0x66, 0x31, // compatible: mif1
  ]);
  const ftyp = makeIsoBox("ftyp", ftypPayload);

  const metaChildren = [];

  if (includeTmap) {
    // infe v2 with item_type "tmap"
    const infePayload = new Uint8Array([
      0x02, 0x00, 0x00, 0x00, // version=2, flags=0
      0x00, 0x02, // item_id=2
      0x00, 0x00, // item_protection_index=0
      0x74, 0x6d, 0x61, 0x70, // item_type="tmap"
      0x00, // item_name=""
    ]);
    const infe = makeIsoBox("infe", infePayload);
    const iinfHeader = new Uint8Array([0x00, 0x00, 0x00, 0x00, 0x00, 0x01]);
    metaChildren.push(makeIsoBox("iinf", concatBytes(iinfHeader, infe)));
  }

  const ipcoChildren = [];
  if (tc !== null) {
    const colrPayload = new Uint8Array(11);
    const colrView = new DataView(colrPayload.buffer);
    colrPayload.set([0x6e, 0x63, 0x6c, 0x78], 0); // "nclx"
    colrView.setUint16(4, tc === 16 || tc === 18 ? 9 : 1, false); // cp: BT.2020 or BT.709
    colrView.setUint16(6, tc, false); // transfer_characteristics
    colrView.setUint16(8, tc === 16 || tc === 18 ? 9 : 1, false); // mc
    colrPayload[10] = 0x80; // full_range=1
    ipcoChildren.push(makeIsoBox("colr", colrPayload));
  }
  if (includeAuxGainMap) {
    const urn = "urn:com:apple:photo:2020:aux:hdrgainmap\0";
    const auxPayload = new Uint8Array(4 + urn.length);
    for (let i = 0; i < urn.length; i++) auxPayload[4 + i] = urn.charCodeAt(i);
    ipcoChildren.push(makeIsoBox("auxC", auxPayload));
  }
  if (includeClli) {
    ipcoChildren.push(makeIsoBox("clli", new Uint8Array([0x03, 0xe8, 0x01, 0x90])));
  }

  if (ipcoChildren.length > 0) {
    const ipco = makeIsoBox("ipco", concatBytes(...ipcoChildren));
    metaChildren.push(makeIsoBox("iprp", ipco));
  }

  const metaFullBoxHeader = new Uint8Array(4); // version=0, flags=0
  const meta = makeIsoBox("meta", concatBytes(metaFullBoxHeader, ...metaChildren));
  return concatBytes(ftyp, meta).buffer;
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
    assert.ok(initJs.includes("new URL(import.meta.url).search"));
    assert.ok(initJs.includes("import(`./photoswipe/photoswipe.esm.min.js${moduleQuery}`)"));
    assert.ok(initJs.includes("import(`./photoswipe/exif-parser.esm.js${moduleQuery}`)"));
    assert.ok(initJs.includes("parsed.isHdr"));
    assert.ok(initJs.includes('lightbox.on("bgClickAction"'));
    assert.ok(initJs.includes('lightbox.on("imageClickAction"'));
    assert.ok(initJs.includes('lightbox.on("tapAction"'));
    assert.ok(initJs.includes('wbPrefix: "白平衡"'));
    assert.ok(initJs.includes('Auto: "自动"'));
    assert.ok(initJs.includes('"Multi-segment": "多区测光"'));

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

  it("detects HDR in AVIF (nclx PQ/HLG, tmap, auxC gainmap, clli), PNG cICP, and JPEG XMP gainmap", async () => {
    const modUrl = pathToFileURL(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/exif-parser.esm.js"),
    ).href;
    const { parseExifFromArrayBuffer } = await import(modUrl);

    const avifPq = parseExifFromArrayBuffer(buildSampleAvif({ tc: 16 }), {
      url: "https://cdn.example.com/photo-pq.avif",
    });
    assert.equal(avifPq.format, "AVIF");
    assert.equal(avifPq.isHdr, true);
    assert.equal(avifPq.hdr, "HDR");

    const avifHlg = parseExifFromArrayBuffer(buildSampleAvif({ tc: 18 }), {
      url: "https://cdn.example.com/photo-hlg.avif",
    });
    assert.equal(avifHlg.format, "AVIF");
    assert.equal(avifHlg.isHdr, true);
    assert.equal(avifHlg.hdr, "HDR");

    const avifSdr = parseExifFromArrayBuffer(buildSampleAvif({ tc: 13 }), {
      url: "https://cdn.example.com/photo-sdr.avif",
    });
    assert.equal(avifSdr.format, "AVIF");
    assert.equal(avifSdr.isHdr, false);
    assert.equal(avifSdr.hdr, "");

    const avifTmap = parseExifFromArrayBuffer(
      buildSampleAvif({ tc: 13, includeTmap: true }),
    );
    assert.equal(avifTmap.isHdr, true);
    assert.equal(avifTmap.hdr, "HDR");

    const avifAux = parseExifFromArrayBuffer(
      buildSampleAvif({ tc: 13, includeAuxGainMap: true }),
    );
    assert.equal(avifAux.isHdr, true);
    assert.equal(avifAux.hdr, "HDR");

    const avifClli = parseExifFromArrayBuffer(
      buildSampleAvif({ tc: null, includeClli: true }),
    );
    assert.equal(avifClli.isHdr, true);
    assert.equal(avifClli.hdr, "HDR");

    // PNG with cICP PQ chunk
    const pngSig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const cicpChunk = new Uint8Array([
      0x00, 0x00, 0x00, 0x04, // length = 4
      0x63, 0x49, 0x43, 0x50, // "cICP"
      9, 16, 0, 1, // BT.2020, PQ, RGB, full range
      0x00, 0x00, 0x00, 0x00, // CRC placeholder
    ]);
    const pngHdr = parseExifFromArrayBuffer(concatBytes(pngSig, cicpChunk).buffer);
    assert.equal(pngHdr.format, "PNG");
    assert.equal(pngHdr.isHdr, true);
    assert.equal(pngHdr.hdr, "HDR");

    // JPEG with Ultra HDR XMP gainmap vs SDR JPEG
    const xmpPrefix = "http://ns.adobe.com/xap/1.0/\0";
    const xmpBody = '<rdf:Description hdrgm:Version="1.0"/>';
    const xmpPayload = new TextEncoder().encode(xmpPrefix + xmpBody);
    const app1Len = 2 + xmpPayload.length;
    const jpegHdrBytes = new Uint8Array(2 + 2 + app1Len + 2);
    const jpegView = new DataView(jpegHdrBytes.buffer);
    jpegView.setUint16(0, 0xffd8, false);
    jpegView.setUint16(2, 0xffe1, false);
    jpegView.setUint16(4, app1Len, false);
    jpegHdrBytes.set(xmpPayload, 6);
    jpegView.setUint16(6 + xmpPayload.length, 0xffd9, false);

    const jpegHdr = parseExifFromArrayBuffer(jpegHdrBytes.buffer);
    assert.equal(jpegHdr.format, "JPEG");
    assert.equal(jpegHdr.isHdr, true);
    assert.equal(jpegHdr.hdr, "HDR");

    const jpegSdr = parseExifFromArrayBuffer(wrapInJpegApp1(buildSampleTiffBuffer()));
    assert.equal(jpegSdr.isHdr, false);
    assert.equal(jpegSdr.hdr, "");
  });

  it("formats raw Apple iPhone EXIF LensModel into Photos-style camera names", async () => {
    const modUrl = pathToFileURL(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/exif-parser.esm.js"),
    ).href;
    const { parseExifFromArrayBuffer } = await import(modUrl);

    const cases = [
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 17 Pro Max back triple camera 6.765mm f/1.78",
          focal35: 24,
          fNum: [178, 100],
        },
        expected: "Main Camera — 24 mm ƒ1.78",
      },
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 17 Pro Max back triple camera 6.765mm f/1.78",
          focal35: 48,
          fNum: [178, 100],
        },
        expected: "Main Camera — 48 mm ƒ1.78",
      },
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 17 Pro Max back triple camera 2.22mm f/2.2",
          focal35: 13,
          fNum: [22, 10],
        },
        expected: "Ultra Wide Camera — 13 mm ƒ2.2",
      },
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 17 Pro Max back triple camera 15.66mm f/2.8",
          focal35: 100,
          fNum: [28, 10],
        },
        expected: "Telephoto Camera — 100 mm ƒ2.8",
      },
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 16 Pro front TrueDepth camera 2.69mm f/1.9",
          focal35: 23,
          fNum: [19, 10],
        },
        expected: "Front TrueDepth Camera — 23 mm ƒ1.9",
      },
      {
        opts: {
          lensMake: "Apple",
          lensModel: "iPhone 11 Pro back triple camera 6mm f/2.0",
          focal35: 52,
          fNum: [20, 10],
        },
        expected: "Telephoto Camera — 52 mm ƒ2",
      },
    ];

    for (const { opts, expected } of cases) {
      const res = parseExifFromArrayBuffer(
        wrapInJpegApp1(buildSampleTiffBuffer(opts)),
      );
      assert.equal(res.exif.lens, expected);
    }
  });

  it("prefers JPEG SOF dimensions (respecting Orientation) over bogus EXIF PixelXDimension/PixelYDimension", async () => {
    const modUrl = pathToFileURL(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/exif-parser.esm.js"),
    ).href;
    const { parseExifFromArrayBuffer } = await import(modUrl);

    const buildTiffWithDims = (exifW, exifH, orientation) => {
      const buf = new ArrayBuffer(128);
      const view = new DataView(buf);
      view.setUint16(0, 0x4949, false);
      view.setUint16(2, 42, true);
      view.setUint32(4, 8, true);
      // IFD0 at 8: Orientation (0x0112) + ExifIFD (0x8769)
      view.setUint16(8, 2, true);
      view.setUint16(10, 0x0112, true);
      view.setUint16(12, 3, true);
      view.setUint32(14, 1, true);
      view.setUint16(18, orientation, true);
      view.setUint16(22, 0x8769, true);
      view.setUint16(24, 4, true);
      view.setUint32(26, 1, true);
      view.setUint32(30, 40, true);
      // ExifIFD at 40: ISO (0x8827) + PixelXDimension (0xa002) + PixelYDimension (0xa003)
      view.setUint16(40, 3, true);
      view.setUint16(42, 0x8827, true);
      view.setUint16(44, 3, true);
      view.setUint32(46, 1, true);
      view.setUint16(50, 200, true);
      view.setUint16(54, 0xa002, true);
      view.setUint16(56, 4, true);
      view.setUint32(58, 1, true);
      view.setUint32(62, exifW, true);
      view.setUint16(66, 0xa003, true);
      view.setUint16(68, 4, true);
      view.setUint32(70, 1, true);
      view.setUint32(74, exifH, true);
      return buf;
    };

    const wrapWithSof0 = (tiffBuf, sofW, sofH) => {
      const app1 = new Uint8Array(wrapInJpegApp1(new Uint8Array(tiffBuf)));
      // Strip trailing EOI (2 bytes), append SOF0 (11 bytes), then EOI (2 bytes)
      const out = new Uint8Array(app1.length - 2 + 11 + 2);
      out.set(app1.subarray(0, app1.length - 2), 0);
      const sofOff = app1.length - 2;
      const view = new DataView(out.buffer);
      view.setUint16(sofOff, 0xffc0, false);
      view.setUint16(sofOff + 2, 9, false);
      out[sofOff + 4] = 8;
      view.setUint16(sofOff + 5, sofH, false);
      view.setUint16(sofOff + 7, sofW, false);
      out[sofOff + 9] = 3;
      view.setUint16(sofOff + 11, 0xffd9, false);
      return out.buffer;
    };

    const normal = parseExifFromArrayBuffer(
      wrapWithSof0(buildTiffWithDims(1, 1, 1), 1920, 1280),
    );
    assert.equal(normal.width, 1920);
    assert.equal(normal.height, 1280);
    assert.equal(normal.exif.exifWidth, 1920);
    assert.equal(normal.exif.exifHeight, 1280);

    const rotated = parseExifFromArrayBuffer(
      wrapWithSof0(buildTiffWithDims(1, 1, 6), 1920, 1280),
    );
    assert.equal(rotated.width, 1280);
    assert.equal(rotated.height, 1920);
    assert.equal(rotated.exif.exifWidth, 1280);
    assert.equal(rotated.exif.exifHeight, 1920);

    const initJs = fs.readFileSync(
      path.join(ROOT_DIR, "assets/vendor/photoswipe/photoswipe-init.js"),
      "utf8",
    );
    assert.ok(initJs.includes("ctx.width || (parsed && parsed.width) || real.exifWidth"));
  });
});
