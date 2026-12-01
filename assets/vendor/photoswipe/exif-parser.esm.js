// Lightweight, zero-dependency EXIF parser for JPEG, WebP, PNG, and AVIF/HEIF.
// Loaded lazily when the user opens the PhotoSwipe Info panel.

const exifCache = new Map();
const resolvedExifCache = new Map();

export const getCachedImageExif = (url) =>
  url && resolvedExifCache.has(url) ? resolvedExifCache.get(url) : undefined;

const METERING_MODES = {
  1: "Average",
  2: "Center-weighted",
  3: "Spot",
  4: "Multi-spot",
  5: "Multi-segment",
  6: "Partial",
};

const WHITE_BALANCE_MODES = {
  0: "Auto",
  1: "Manual",
};

const EXPOSURE_PROGRAMS = {
  1: "Manual",
  2: "Program AE",
  3: "Aperture Priority",
  4: "Shutter Priority",
  5: "Creative",
  6: "Action",
  7: "Portrait",
  8: "Landscape",
};

const COLOR_SPACES = {
  1: "sRGB",
  65535: "Uncalibrated",
};

const readAscii = (view, offset, length) => {
  const end = Math.min(view.byteLength, offset + length);
  let out = "";
  for (let i = offset; i < end; i++) {
    const code = view.getUint8(i);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
};

const hasAsciiAt = (view, offset, expected) => {
  if (offset < 0 || offset + expected.length > view.byteLength) return false;
  for (let i = 0; i < expected.length; i++) {
    if (view.getUint8(offset + i) !== expected.charCodeAt(i)) return false;
  }
  return true;
};

const readTiffValue = (view, tiffStart, type, count, valueOffset, le) => {
  const typeSizes = {
    1: 1, // BYTE
    2: 1, // ASCII
    3: 2, // SHORT
    4: 4, // LONG
    5: 8, // RATIONAL
    7: 1, // UNDEFINED
    9: 4, // SLONG
    10: 8, // SRATIONAL
  };
  const unitSize = typeSizes[type];
  if (!unitSize || count <= 0) return null;

  const byteLen = unitSize * count;
  const dataOffset =
    byteLen <= 4 ? valueOffset : tiffStart + view.getUint32(valueOffset, le);

  if (dataOffset < 0 || dataOffset + byteLen > view.byteLength) {
    return null;
  }

  if (type === 2) {
    return readAscii(view, dataOffset, count);
  }

  const readOne = (pos) => {
    switch (type) {
      case 1:
      case 7:
        return view.getUint8(pos);
      case 3:
        return view.getUint16(pos, le);
      case 4:
        return view.getUint32(pos, le);
      case 5: {
        const num = view.getUint32(pos, le);
        const den = view.getUint32(pos + 4, le);
        return den ? num / den : 0;
      }
      case 9:
        return view.getInt32(pos, le);
      case 10: {
        const num = view.getInt32(pos, le);
        const den = view.getInt32(pos + 4, le);
        return den ? num / den : 0;
      }
      default:
        return null;
    }
  };

  if (count === 1) {
    return readOne(dataOffset);
  }
  const values = [];
  for (let i = 0; i < count; i++) {
    values.push(readOne(dataOffset + i * unitSize));
  }
  return values;
};

const readIfd = (view, tiffStart, ifdOffset, le) => {
  const tags = {};
  const start = tiffStart + ifdOffset;
  if (start < 0 || start + 2 > view.byteLength) return tags;
  const entryCount = view.getUint16(start, le);
  for (let i = 0; i < entryCount; i++) {
    const entryOffset = start + 2 + i * 12;
    if (entryOffset + 12 > view.byteLength) break;
    const tag = view.getUint16(entryOffset, le);
    const type = view.getUint16(entryOffset + 2, le);
    const count = view.getUint32(entryOffset + 4, le);
    const value = readTiffValue(view, tiffStart, type, count, entryOffset + 8, le);
    if (value !== null && value !== "") {
      tags[tag] = value;
    }
  }
  return tags;
};

const dmsToDecimal = (dms, ref) => {
  if (!Array.isArray(dms) || dms.length < 3) return null;
  const [deg, min, sec] = dms.map(Number);
  if (![deg, min, sec].every(Number.isFinite)) return null;
  let dec = deg + min / 60 + sec / 3600;
  if (ref === "S" || ref === "W") dec = -dec;
  return dec;
};

const formatShutterSpeed = (seconds) => {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds >= 1) {
    const rounded = Number(seconds.toFixed(seconds >= 10 ? 0 : 1));
    return `${rounded} s`;
  }
  const denom = Math.round(1 / seconds);
  return denom > 0 ? `1/${denom} s` : `${Number(seconds.toFixed(3))} s`;
};

const formatAperture = (fNumber) => {
  if (!Number.isFinite(fNumber) || fNumber <= 0) return "";
  const formatted = Number(fNumber.toFixed(fNumber < 2 ? 2 : 1));
  return `ƒ${formatted}`;
};

const formatFocalLength = (mm) => {
  if (!Number.isFinite(mm) || mm <= 0) return "";
  const formatted = Number(mm.toFixed(mm < 10 ? 1 : 0));
  return `${formatted} mm`;
};

const formatExposureBias = (ev) => {
  if (!Number.isFinite(ev)) return "";
  const rounded = Math.round(ev * 10) / 10;
  if (Math.abs(rounded) < 0.05) return "0 ev";
  return `${rounded > 0 ? "+" : ""}${rounded} ev`;
};

const parseExifDate = (dateStr, offsetStr) => {
  if (!dateStr || typeof dateStr !== "string") return "";
  // EXIF format: "YYYY:MM:DD HH:MM:SS"
  const match = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(
    dateStr.trim(),
  );
  if (!match) return dateStr.trim();
  const [, y, m, d, hh, mm, ss = "00"] = match;
  const tz =
    typeof offsetStr === "string" && /^[+-]\d{2}:\d{2}$/.test(offsetStr.trim())
      ? offsetStr.trim()
      : "";
  const iso = `${y}-${m}-${d}T${hh}:${mm}:${ss}${tz}`;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return `${y}-${m}-${d} ${hh}:${mm}:${ss}`;
  }
  return {
    raw: `${y}-${m}-${d} ${hh}:${mm}:${ss}`,
    iso,
    date: parsed,
  };
};

const parseTiffBuffer = (view, tiffStart) => {
  if (tiffStart < 0 || tiffStart + 8 > view.byteLength) return null;
  const byteOrder = view.getUint16(tiffStart, false);
  let le;
  if (byteOrder === 0x4949) le = true; // II
  else if (byteOrder === 0x4d4d) le = false; // MM
  else return null;

  if (view.getUint16(tiffStart + 2, le) !== 42) return null;
  const firstIfdOffset = view.getUint32(tiffStart + 4, le);
  const ifd0 = readIfd(view, tiffStart, firstIfdOffset, le);

  const exifIfdOffset = ifd0[0x8769];
  const exifIfd =
    typeof exifIfdOffset === "number"
      ? readIfd(view, tiffStart, exifIfdOffset, le)
      : {};

  const gpsIfdOffset = ifd0[0x8825];
  const gpsIfd =
    typeof gpsIfdOffset === "number"
      ? readIfd(view, tiffStart, gpsIfdOffset, le)
      : {};

  const make = typeof ifd0[0x010f] === "string" ? ifd0[0x010f].trim() : "";
  const model = typeof ifd0[0x0110] === "string" ? ifd0[0x0110].trim() : "";
  let camera = model;
  if (make && model) {
    camera = model.toLowerCase().startsWith(make.toLowerCase())
      ? model
      : `${make} ${model}`;
  } else if (make) {
    camera = make;
  }

  const lensMake =
    typeof exifIfd[0xa433] === "string" ? exifIfd[0xa433].trim() : "";
  const lensModel =
    typeof exifIfd[0xa434] === "string" ? exifIfd[0xa434].trim() : "";
  let lens = lensModel;
  if (lensMake && lensModel) {
    lens = lensModel.toLowerCase().startsWith(lensMake.toLowerCase())
      ? lensModel
      : `${lensMake} ${lensModel}`;
  } else if (lensMake) {
    lens = lensMake;
  }

  const isoRaw = exifIfd[0x8827] ?? exifIfd[0x8833];
  const isoVal = Array.isArray(isoRaw) ? isoRaw[0] : isoRaw;
  const iso =
    Number.isFinite(Number(isoVal)) && Number(isoVal) > 0
      ? `ISO ${Math.round(Number(isoVal))}`
      : "";

  const focal35 = Number(exifIfd[0xa405]);
  const focalActual = Number(exifIfd[0x920a]);
  const focusLength =
    Number.isFinite(focal35) && focal35 > 0
      ? formatFocalLength(focal35)
      : formatFocalLength(focalActual);
  const actualFocalLength =
    Number.isFinite(focalActual) &&
    focalActual > 0 &&
    Number.isFinite(focal35) &&
    focal35 > 0 &&
    Math.abs(focal35 - focalActual) > 1
      ? formatFocalLength(focalActual)
      : "";

  const aperture = formatAperture(Number(exifIfd[0x829d]));
  const shutterSpeed = formatShutterSpeed(Number(exifIfd[0x829a]));
  const ev =
    exifIfd[0x9204] !== undefined
      ? formatExposureBias(Number(exifIfd[0x9204]))
      : "";

  const dateTimeOriginal = parseExifDate(
    exifIfd[0x9003] || exifIfd[0x9004] || ifd0[0x0132],
    exifIfd[0x9011] || exifIfd[0x9012] || exifIfd[0x9010],
  );

  const whiteBalance =
    exifIfd[0xa403] !== undefined ? WHITE_BALANCE_MODES[exifIfd[0xa403]] || "" : "";
  const meteringMode =
    exifIfd[0x9207] !== undefined ? METERING_MODES[exifIfd[0x9207]] || "" : "";
  const exposureProgram =
    exifIfd[0x8822] !== undefined ? EXPOSURE_PROGRAMS[exifIfd[0x8822]] || "" : "";
  const colorSpace =
    exifIfd[0xa001] !== undefined ? COLOR_SPACES[exifIfd[0xa001]] || "" : "";
  const software =
    typeof ifd0[0x0131] === "string" ? ifd0[0x0131].trim() : "";

  const exifWidth = Number(exifIfd[0xa002]) || 0;
  const exifHeight = Number(exifIfd[0xa003]) || 0;

  const lat = dmsToDecimal(gpsIfd[0x0002], gpsIfd[0x0001]);
  const lon = dmsToDecimal(gpsIfd[0x0004], gpsIfd[0x0003]);
  const gps =
    lat !== null && lon !== null && (lat !== 0 || lon !== 0)
      ? { lat, lon }
      : null;

  const hasAny = Boolean(
    camera ||
      lens ||
      iso ||
      focusLength ||
      aperture ||
      shutterSpeed ||
      ev ||
      dateTimeOriginal ||
      whiteBalance ||
      meteringMode ||
      gps,
  );
  if (!hasAny) return null;

  return {
    camera,
    lens,
    iso,
    focusLength,
    actualFocalLength,
    aperture,
    shutterSpeed,
    ev,
    dateTimeOriginal,
    whiteBalance,
    meteringMode,
    exposureProgram,
    colorSpace,
    software,
    exifWidth,
    exifHeight,
    gps,
  };
};

const findJpegExifOffset = (view) => {
  if (view.byteLength < 4 || view.getUint16(0, false) !== 0xffd8) return -1;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    if (view.getUint8(offset) !== 0xff) break;
    while (offset < view.byteLength && view.getUint8(offset) === 0xff) {
      offset++;
    }
    if (offset >= view.byteLength) break;
    const marker = view.getUint8(offset);
    offset++;
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
    if (offset + 2 > view.byteLength) break;
    const segLen = view.getUint16(offset, false);
    if (segLen < 2) break;
    if (marker === 0xe1 && hasAsciiAt(view, offset + 2, "Exif\0\0")) {
      return offset + 8;
    }
    offset += segLen;
  }
  return -1;
};

const findWebpExifOffset = (view) => {
  if (
    view.byteLength < 12 ||
    !hasAsciiAt(view, 0, "RIFF") ||
    !hasAsciiAt(view, 8, "WEBP")
  ) {
    return -1;
  }
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (hasAsciiAt(view, offset, "EXIF")) {
      if (dataStart + 6 <= view.byteLength && hasAsciiAt(view, dataStart, "Exif\0\0")) {
        return dataStart + 6;
      }
      return dataStart;
    }
    offset = dataStart + size + (size % 2);
  }
  return -1;
};

const findPngExifOffset = (view) => {
  if (
    view.byteLength < 8 ||
    view.getUint32(0, false) !== 0x89504e47 ||
    view.getUint32(4, false) !== 0x0d0a1a0a
  ) {
    return -1;
  }
  let offset = 8;
  while (offset + 12 <= view.byteLength) {
    const len = view.getUint32(offset, false);
    if (hasAsciiAt(view, offset + 4, "eXIf")) {
      return offset + 8;
    }
    offset += 12 + len;
  }
  return -1;
};

const readIsoBoxHeader = (view, offset, limit) => {
  if (offset + 8 > limit) return null;
  let size = view.getUint32(offset, false);
  const type = readAscii(view, offset + 4, 4);
  let headerSize = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    const hi = view.getUint32(offset + 8, false);
    const lo = view.getUint32(offset + 12, false);
    size = hi * 0x100000000 + lo;
    headerSize = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < headerSize) return null;
  return {
    type,
    size,
    start: offset,
    dataStart: offset + headerSize,
    end: Math.min(limit, offset + size),
  };
};

const findBmffExifOffset = (view) => {
  if (view.byteLength < 12 || !hasAsciiAt(view, 4, "ftyp")) return -1;
  let offset = 0;
  let metaBox = null;
  while (offset + 8 <= view.byteLength) {
    const box = readIsoBoxHeader(view, offset, view.byteLength);
    if (!box) break;
    if (box.type === "meta") {
      metaBox = box;
      break;
    }
    offset = box.end;
  }
  if (!metaBox) return -1;

  // FullBox: 4 bytes version + flags
  let subOffset = metaBox.dataStart + 4;
  let exifItemId = -1;
  let ilocBox = null;

  while (subOffset + 8 <= metaBox.end) {
    const sub = readIsoBoxHeader(view, subOffset, metaBox.end);
    if (!sub) break;
    if (sub.type === "iinf") {
      const version = view.getUint8(sub.dataStart);
      let pos = sub.dataStart + 4;
      const entryCount =
        version === 0 ? view.getUint16(pos, false) : view.getUint32(pos, false);
      pos += version === 0 ? 2 : 4;
      for (let i = 0; i < entryCount && pos + 8 <= sub.end; i++) {
        const infe = readIsoBoxHeader(view, pos, sub.end);
        if (!infe) break;
        if (infe.type === "infe") {
          const infeVer = view.getUint8(infe.dataStart);
          if (infeVer === 2 || infeVer === 3) {
            const idPos = infe.dataStart + 4;
            const itemId =
              infeVer === 2
                ? view.getUint16(idPos, false)
                : view.getUint32(idPos, false);
            const typePos = idPos + (infeVer === 2 ? 2 : 4) + 2;
            if (hasAsciiAt(view, typePos, "Exif")) {
              exifItemId = itemId;
            }
          }
        }
        pos = infe.end;
      }
    } else if (sub.type === "iloc") {
      ilocBox = sub;
    }
    subOffset = sub.end;
  }

  if (exifItemId < 0 || !ilocBox) return -1;

  const ilocVer = view.getUint8(ilocBox.dataStart);
  let pos = ilocBox.dataStart + 4;
  if (pos + 2 > ilocBox.end) return -1;
  const sizes1 = view.getUint8(pos++);
  const sizes2 = view.getUint8(pos++);
  const offsetSize = (sizes1 >> 4) & 0xf;
  const lengthSize = sizes1 & 0xf;
  const baseOffsetSize = (sizes2 >> 4) & 0xf;
  const indexSize = ilocVer === 1 || ilocVer === 2 ? sizes2 & 0xf : 0;

  const readUintN = (n) => {
    if (n === 0) return 0;
    let val = 0;
    for (let i = 0; i < n; i++) {
      if (pos >= ilocBox.end) return 0;
      val = val * 256 + view.getUint8(pos++);
    }
    return val;
  };

  const itemCount = ilocVer < 2 ? readUintN(2) : readUintN(4);
  for (let i = 0; i < itemCount && pos < ilocBox.end; i++) {
    const itemId = ilocVer < 2 ? readUintN(2) : readUintN(4);
    if (ilocVer === 1 || ilocVer === 2) {
      readUintN(2); // construction_method
    }
    readUintN(2); // data_reference_index
    const baseOffset = readUintN(baseOffsetSize);
    const extentCount = readUintN(2);
    for (let j = 0; j < extentCount; j++) {
      if (ilocVer === 1 || ilocVer === 2) {
        readUintN(indexSize);
      }
      const extentOffset = readUintN(offsetSize);
      readUintN(lengthSize);
      if (itemId === exifItemId && j === 0) {
        const exifDataOffset = baseOffset + extentOffset;
        if (exifDataOffset + 4 > view.byteLength) return -1;
        const tiffHeaderRel = view.getUint32(exifDataOffset, false);
        const candidate = exifDataOffset + 4 + tiffHeaderRel;
        if (candidate < view.byteLength) {
          return candidate;
        }
      }
    }
  }
  return -1;
};

const detectFormatFromBytes = (view, contentType = "", url = "") => {
  if (view.byteLength >= 2 && view.getUint16(0, false) === 0xffd8) return "JPEG";
  if (
    view.byteLength >= 12 &&
    hasAsciiAt(view, 0, "RIFF") &&
    hasAsciiAt(view, 8, "WEBP")
  ) {
    return "WebP";
  }
  if (view.byteLength >= 4 && view.getUint32(0, false) === 0x89504e47) return "PNG";
  if (view.byteLength >= 12 && hasAsciiAt(view, 4, "ftyp")) {
    const brand = readAscii(view, 8, 4).toLowerCase();
    if (brand.startsWith("avi")) return "AVIF";
    if (brand.startsWith("hei") || brand.startsWith("mif") || brand.startsWith("hevc")) {
      return "HEIF";
    }
  }
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("avif")) return "AVIF";
  if (ct.includes("webp")) return "WebP";
  if (ct.includes("heif") || ct.includes("heic")) return "HEIF";
  if (ct.includes("png")) return "PNG";
  if (ct.includes("jpeg") || ct.includes("jpg")) return "JPEG";

  const extMatch = /\.([a-z0-9]+)(?:[?#]|$)/i.exec(String(url || ""));
  if (extMatch) {
    const ext = extMatch[1].toUpperCase();
    return ext === "JPG" ? "JPEG" : ext;
  }
  return "";
};

export const parseExifFromArrayBuffer = (buffer, meta = {}) => {
  const view = new DataView(buffer);
  const format = detectFormatFromBytes(view, meta.contentType, meta.url);

  let tiffOffset = -1;
  if (format === "JPEG") tiffOffset = findJpegExifOffset(view);
  else if (format === "WebP") tiffOffset = findWebpExifOffset(view);
  else if (format === "PNG") tiffOffset = findPngExifOffset(view);
  else if (format === "AVIF" || format === "HEIF") {
    tiffOffset = findBmffExifOffset(view);
  }

  const exif = tiffOffset >= 0 ? parseTiffBuffer(view, tiffOffset) : null;
  return {
    format,
    fileSize: meta.fileSize || 0,
    exif,
  };
};

const parseTotalBytesFromHeaders = (headers, fallbackLength) => {
  const contentRange = headers.get("content-range");
  if (contentRange) {
    const match = /\/(\d+)\s*$/.exec(contentRange);
    if (match) return Number(match[1]) || 0;
  }
  const contentLength = headers.get("content-length");
  if (contentLength) {
    return Number(contentLength) || 0;
  }
  return fallbackLength || 0;
};

export const fetchImageExif = async (url) => {
  if (!url || typeof fetch !== "function") return null;
  if (exifCache.has(url)) {
    return exifCache.get(url);
  }

  const task = (async () => {
    try {
      // Use a simple CORS GET (no Range header) to avoid CORS preflight failures,
      // reuse the browser's HTTP cache for the already-displayed lightbox image,
      // read trailing EXIF chunks (WebP/PNG/AVIF), and always obtain exact byte size
      // via buffer.byteLength even when Content-Length is not CORS-exposed.
      const response = await fetch(url, { mode: "cors" });
      if (!response.ok) return null;

      const contentType = response.headers.get("content-type") || "";
      const buffer = await response.arrayBuffer();
      const fileSize =
        buffer.byteLength || parseTotalBytesFromHeaders(response.headers, 0);

      return parseExifFromArrayBuffer(buffer, {
        contentType,
        fileSize,
        url,
      });
    } catch (error) {
      return null;
    }
  })();

  exifCache.set(url, task);
  const result = await task;
  if (!result) {
    exifCache.delete(url);
  } else {
    resolvedExifCache.set(url, result);
  }
  return result;
};
