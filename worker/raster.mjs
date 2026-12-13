// Orca v1.4.308, src/shared/file-preview/raster-image-dimensions.ts (MIT, see LICENSE).
const ICO_MAX_IMAGES = 1024;
const JPEG_START_OF_FRAME_MARKERS = /* @__PURE__ */ new Set([
  192,
  193,
  194,
  195,
  197,
  198,
  199,
  201,
  202,
  203,
  205,
  206,
  207
]);
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
function hasBytes(bytes, offset, length) {
  return offset >= 0 && length >= 0 && offset + length <= bytes.byteLength;
}
function matchesBytes(bytes, offset, expected) {
  return hasBytes(bytes, offset, expected.length) && expected.every((value, index) => bytes[offset + index] === value);
}
function matchesAscii(bytes, offset, expected) {
  if (!hasBytes(bytes, offset, expected.length)) {
    return false;
  }
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}
function readUint16Le(bytes, offset) {
  return bytes[offset] | bytes[offset + 1] << 8;
}
function readUint16Be(bytes, offset) {
  return bytes[offset] << 8 | bytes[offset + 1];
}
function readUint24Le(bytes, offset) {
  return bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16;
}
function readUint32Le(bytes, offset) {
  return (bytes[offset] | bytes[offset + 1] << 8 | bytes[offset + 2] << 16 | bytes[offset + 3] << 24) >>> 0;
}
function readUint32Be(bytes, offset) {
  return (bytes[offset] << 24 >>> 0 | bytes[offset + 1] << 16 | bytes[offset + 2] << 8 | bytes[offset + 3]) >>> 0;
}
function readInt32Le(bytes, offset) {
  return readUint32Le(bytes, offset) | 0;
}
function positiveDimensions(width, height) {
  return Number.isSafeInteger(width) && Number.isSafeInteger(height) && width > 0 && height > 0 ? { width, height } : null;
}
function readPngDimensions(bytes) {
  if (!matchesBytes(bytes, 0, PNG_SIGNATURE) || !hasBytes(bytes, 8, 16) || readUint32Be(bytes, 8) !== 13 || !matchesAscii(bytes, 12, "IHDR")) {
    return null;
  }
  return positiveDimensions(readUint32Be(bytes, 16), readUint32Be(bytes, 20));
}
function readGifDimensions(bytes) {
  if (!hasBytes(bytes, 0, 10) || !matchesAscii(bytes, 0, "GIF87a") && !matchesAscii(bytes, 0, "GIF89a")) {
    return null;
  }
  return positiveDimensions(readUint16Le(bytes, 6), readUint16Le(bytes, 8));
}
function readJpegDimensions(bytes) {
  if (!hasBytes(bytes, 0, 4) || bytes[0] !== 255 || bytes[1] !== 216) {
    return null;
  }
  let offset = 2;
  const scanEnd = bytes.byteLength;
  while (offset < scanEnd) {
    while (offset < scanEnd && bytes[offset] !== 255) {
      offset += 1;
    }
    while (offset < scanEnd && bytes[offset] === 255) {
      offset += 1;
    }
    const marker = bytes[offset];
    offset += 1;
    if (marker === void 0 || marker === 0 || marker === 217 || marker === 218) {
      return null;
    }
    if (marker === 1 || marker >= 208 && marker <= 216) {
      continue;
    }
    if (!hasBytes(bytes, offset, 2)) {
      return null;
    }
    const segmentLength = readUint16Be(bytes, offset);
    if (segmentLength < 2 || offset + segmentLength > scanEnd) {
      return null;
    }
    if (JPEG_START_OF_FRAME_MARKERS.has(marker)) {
      return segmentLength >= 7 ? positiveDimensions(readUint16Be(bytes, offset + 5), readUint16Be(bytes, offset + 3)) : null;
    }
    offset += segmentLength;
  }
  return null;
}
function readWebpDimensions(bytes) {
  if (!hasBytes(bytes, 0, 20) || !matchesAscii(bytes, 0, "RIFF") || !matchesAscii(bytes, 8, "WEBP")) {
    return null;
  }
  let offset = 12;
  while (hasBytes(bytes, offset, 8)) {
    const chunkSize = readUint32Le(bytes, offset + 4);
    const dataOffset = offset + 8;
    const dataEnd = dataOffset + chunkSize;
    if (matchesAscii(bytes, offset, "VP8X") && chunkSize >= 10 && hasBytes(bytes, dataOffset, 10)) {
      return positiveDimensions(
        readUint24Le(bytes, dataOffset + 4) + 1,
        readUint24Le(bytes, dataOffset + 7) + 1
      );
    }
    if (matchesAscii(bytes, offset, "VP8L") && chunkSize >= 5 && hasBytes(bytes, dataOffset, 5) && bytes[dataOffset] === 47) {
      const b0 = bytes[dataOffset + 1];
      const b1 = bytes[dataOffset + 2];
      const b2 = bytes[dataOffset + 3];
      const b3 = bytes[dataOffset + 4];
      return positiveDimensions(
        1 + ((b1 & 63) << 8 | b0),
        1 + ((b3 & 15) << 10 | b2 << 2 | (b1 & 192) >> 6)
      );
    }
    if (matchesAscii(bytes, offset, "VP8 ") && chunkSize >= 10 && hasBytes(bytes, dataOffset, 10) && bytes[dataOffset + 3] === 157 && bytes[dataOffset + 4] === 1 && bytes[dataOffset + 5] === 42) {
      return positiveDimensions(
        readUint16Le(bytes, dataOffset + 6) & 16383,
        readUint16Le(bytes, dataOffset + 8) & 16383
      );
    }
    if (dataEnd > bytes.byteLength) {
      return null;
    }
    offset = dataEnd + chunkSize % 2;
  }
  return null;
}
function readDibDimensions(bytes, offset) {
  if (!hasBytes(bytes, offset, 12)) {
    return null;
  }
  const headerSize = readUint32Le(bytes, offset);
  if (headerSize === 12) {
    return positiveDimensions(readUint16Le(bytes, offset + 4), readUint16Le(bytes, offset + 6));
  }
  if (headerSize < 40 || !hasBytes(bytes, offset, 12)) {
    return null;
  }
  return positiveDimensions(
    Math.abs(readInt32Le(bytes, offset + 4)),
    Math.abs(readInt32Le(bytes, offset + 8))
  );
}
function readBmpDimensions(bytes) {
  return matchesAscii(bytes, 0, "BM") ? readDibDimensions(bytes, 14) : null;
}
function readIcoDibDimensions(bytes) {
  const dib = readDibDimensions(bytes, 0);
  return dib ? positiveDimensions(dib.width, Math.ceil(dib.height / 2)) : null;
}
function readIcoDimensions(bytes) {
  if (!hasBytes(bytes, 0, 6) || readUint16Le(bytes, 0) !== 0 || readUint16Le(bytes, 2) !== 1) {
    return null;
  }
  const imageCount = readUint16Le(bytes, 4);
  if (imageCount <= 0 || imageCount > ICO_MAX_IMAGES || !hasBytes(bytes, 6, imageCount * 16)) {
    return null;
  }
  let maxWidth = 0;
  let maxHeight = 0;
  for (let index = 0; index < imageCount; index += 1) {
    const entryOffset = 6 + index * 16;
    const encodedSize = readUint32Le(bytes, entryOffset + 8);
    const imageOffset = readUint32Le(bytes, entryOffset + 12);
    if (encodedSize <= 0 || !hasBytes(bytes, imageOffset, encodedSize)) {
      return null;
    }
    const payload = bytes.subarray(imageOffset, imageOffset + encodedSize);
    const embedded = readPngDimensions(payload) ?? readIcoDibDimensions(payload);
    const width = embedded?.width ?? (bytes[entryOffset] === 0 ? 256 : bytes[entryOffset]);
    const height = embedded?.height ?? (bytes[entryOffset + 1] === 0 ? 256 : bytes[entryOffset + 1]);
    maxWidth = Math.max(maxWidth, width);
    maxHeight = Math.max(maxHeight, height);
  }
  return positiveDimensions(maxWidth, maxHeight);
}
function readRasterImageDimensions(bytes) {
  return readPngDimensions(bytes) ?? readGifDimensions(bytes) ?? readJpegDimensions(bytes) ?? readWebpDimensions(bytes) ?? readBmpDimensions(bytes) ?? readIcoDimensions(bytes);
}
export {
  readPngDimensions,
  readRasterImageDimensions
};
