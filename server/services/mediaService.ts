import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getDbPath } from '../db.ts';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_IMAGE_TYPES: Record<string, { ext: string; mime: string }> = {
  'image/png': { ext: '.png', mime: 'image/png' },
  'image/jpeg': { ext: '.jpg', mime: 'image/jpeg' },
  'image/jpg': { ext: '.jpg', mime: 'image/jpeg' },
  'image/webp': { ext: '.webp', mime: 'image/webp' },
  'image/gif': { ext: '.gif', mime: 'image/gif' },
};

const EXT_TO_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const SAFE_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|gif)$/i;
const SAFE_MEDIA_URL_RE = /^\/api\/media\/([1-9]\d*)\/([0-9a-f-]+\.(?:png|jpg|webp|gif))$/i;

const VALID_TILE_SIZES = new Set(['xs', 'small', 'medium', 'large']);
const VALID_TILE_BG_MODES = new Set(['default', 'product_image', 'custom_image']);
const VALID_MODULE_CODES = new Set([
  'food',
  'pharmacy',
  'clothing',
  'cafe',
  'cleaning',
  'restaurant',
  'bookstore',
]);

export function getUploadsRootDir(): string {
  const dir = path.resolve(path.dirname(getDbPath()), 'uploads');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function getStoreUploadsDir(storeId: number): string {
  if (!Number.isInteger(storeId) || storeId <= 0) {
    throw new Error('معرف المحل غير صالح.');
  }
  const root = getUploadsRootDir();
  const dir = path.resolve(root, `store-${storeId}`);
  if (!dir.startsWith(root + path.sep)) {
    throw new Error('مسار تخزين الصور غير آمن.');
  }
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function detectImageTypeFromMagicBytes(buf: Buffer): { ext: string; mime: string } | null {
  if (buf.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { ext: '.png', mime: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { ext: '.jpg', mime: 'image/jpeg' };
  }

  // GIF: GIF87a or GIF89a
  const header6 = buf.subarray(0, 6).toString('ascii');
  if (header6 === 'GIF87a' || header6 === 'GIF89a') {
    return { ext: '.gif', mime: 'image/gif' };
  }

  // WEBP: RIFF....WEBP
  const riff = buf.subarray(0, 4).toString('ascii');
  const webp = buf.subarray(8, 12).toString('ascii');
  if (riff === 'RIFF' && webp === 'WEBP') {
    return { ext: '.webp', mime: 'image/webp' };
  }

  return null;
}

export function saveStoreImageFromDataUrl(
  storeId: number,
  dataUrl: string
): { url: string; filename: string; mime: string; sizeBytes: number } {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
    throw new Error('صيغة الصورة غير صالحة. يرجى اختيار ملف صورة من الجهاز.');
  }

  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) {
    throw new Error('بيانات الصورة غير مكتملة.');
  }

  const meta = dataUrl.slice(5, commaIdx).toLowerCase();
  const match = meta.match(/^([a-z0-9/+.+-]+);base64$/);
  if (!match) {
    throw new Error('يجب أن تكون الصورة مرسلة بصيغة Base64 صالحة.');
  }

  const declaredMime = match[1];
  if (declaredMime.includes('svg') || !ALLOWED_IMAGE_TYPES[declaredMime]) {
    throw new Error('نوع الصورة غير مدعوم. الأنواع المسموحة فقط: PNG و JPG و WEBP و GIF.');
  }

  const base64Body = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64Body) {
    throw new Error('ملف الصورة فارغ.');
  }

  // Quick pre-check before allocating huge buffer
  const estimatedBytes = Math.floor((base64Body.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_BYTES + 1024) {
    throw new Error('حجم الصورة كبير جداً. الحد الأقصى المسموح به هو 5 ميجابايت.');
  }

  const buffer = Buffer.from(base64Body, 'base64');
  if (buffer.length === 0) {
    throw new Error('تعذر قراءة بيانات الصورة.');
  }
  if (buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('حجم الصورة كبير جداً. الحد الأقصى المسموح به هو 5 ميجابايت.');
  }

  const detected = detectImageTypeFromMagicBytes(buffer);
  if (!detected) {
    throw new Error('الملف المرفوع ليس صورة صالحة (PNG / JPG / WEBP / GIF).');
  }

  const storeDir = getStoreUploadsDir(storeId);
  const filename = `${crypto.randomUUID()}${detected.ext}`;
  const finalPath = path.resolve(storeDir, filename);
  if (!finalPath.startsWith(storeDir + path.sep)) {
    throw new Error('اسم الملف غير آمن.');
  }

  const tmpPath = path.resolve(storeDir, `.${filename}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, finalPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  return {
    url: `/api/media/${storeId}/${filename}`,
    filename,
    mime: detected.mime,
    sizeBytes: buffer.length,
  };
}

export function resolveSafeMediaFilePath(
  storeIdParam: string,
  filenameParam: string
): { fullPath: string; contentType: string } | null {
  if (!/^[1-9]\d*$/.test(storeIdParam)) return null;
  const storeId = Number(storeIdParam);
  if (!Number.isSafeInteger(storeId) || storeId <= 0) return null;

  const baseName = path.basename(filenameParam);
  if (baseName !== filenameParam || !SAFE_FILENAME_RE.test(baseName)) {
    return null;
  }

  const ext = path.extname(baseName).toLowerCase();
  const contentType = EXT_TO_MIME[ext];
  if (!contentType) return null;

  const root = getUploadsRootDir();
  const storeDir = path.resolve(root, `store-${storeId}`);
  if (!storeDir.startsWith(root + path.sep)) return null;

  const fullPath = path.resolve(storeDir, baseName);
  if (!fullPath.startsWith(storeDir + path.sep)) return null;

  if (!fs.existsSync(fullPath)) return null;
  const stat = fs.statSync(fullPath);
  if (!stat.isFile()) return null;

  return { fullPath, contentType };
}

export function deleteStoreMediaFile(storeId: number, urlOrFilename: string): boolean {
  if (typeof urlOrFilename !== 'string' || !urlOrFilename.trim()) return false;
  const raw = urlOrFilename.trim();

  let filename = raw;
  if (raw.startsWith('/api/media/')) {
    const m = raw.match(SAFE_MEDIA_URL_RE);
    if (!m) return false;
    if (Number(m[1]) !== storeId) {
      throw new Error('لا تملك صلاحية حذف ملف لا يتبع لهذا المحل.');
    }
    filename = m[2];
  } else if (raw.includes('/') || raw.includes('\\') || raw.includes('..')) {
    return false;
  }

  const baseName = path.basename(filename);
  if (baseName !== filename || !SAFE_FILENAME_RE.test(baseName)) {
    return false;
  }

  const root = getUploadsRootDir();
  const storeDir = path.resolve(root, `store-${storeId}`);
  if (!storeDir.startsWith(root + path.sep)) return false;

  const fullPath = path.resolve(storeDir, baseName);
  if (!fullPath.startsWith(storeDir + path.sep)) return false;

  if (!fs.existsSync(fullPath)) return false;
  fs.unlinkSync(fullPath);
  return true;
}

function sanitizeImageUrlField(value: unknown, storeId: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const m = trimmed.match(SAFE_MEDIA_URL_RE);
  if (m && Number(m[1]) === storeId) {
    return `/api/media/${storeId}/${m[2]}`;
  }
  return '';
}

export function sanitizeProductImageUrl(value: unknown, storeId: number): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const m = trimmed.match(SAFE_MEDIA_URL_RE);
  if (m && Number(m[1]) === storeId) {
    return `/api/media/${storeId}/${m[2]}`;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.slice(0, 1000);
  }
  return '';
}

export function sanitizeCashierVisualConfig(
  rawJsonOrObj: unknown,
  storeId: number
): string | null {
  let obj: unknown = rawJsonOrObj;
  if (typeof rawJsonOrObj === 'string') {
    try {
      obj = JSON.parse(rawJsonOrObj);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;

  const src = obj as Record<string, unknown>;
  const tileSize =
    typeof src.tileSize === 'string' && VALID_TILE_SIZES.has(src.tileSize)
      ? src.tileSize
      : 'medium';
  const tileBgMode =
    typeof src.tileBgMode === 'string' && VALID_TILE_BG_MODES.has(src.tileBgMode)
      ? src.tileBgMode
      : 'default';

  const rawOpacity = Number(src.cashierBgOpacity);
  const cashierBgOpacity = Number.isFinite(rawOpacity)
    ? Math.max(5, Math.min(85, Math.round(rawOpacity)))
    : 25;

  const rawTileBgOpacity = Number(src.tileBgOverlayOpacity);
  const tileBgOverlayOpacity = Number.isFinite(rawTileBgOpacity)
    ? Math.max(25, Math.min(90, Math.round(rawTileBgOpacity)))
    : 58;

  const moduleLogos: Record<string, string> = {};
  if (src.moduleLogos && typeof src.moduleLogos === 'object' && !Array.isArray(src.moduleLogos)) {
    for (const [k, v] of Object.entries(src.moduleLogos as Record<string, unknown>)) {
      if (!VALID_MODULE_CODES.has(k)) continue;
      const safe = sanitizeImageUrlField(v, storeId);
      if (safe) moduleLogos[k] = safe;
    }
  }

  const sanitized = {
    tileSize,
    tileBgMode,
    tileBgImageUrl: sanitizeImageUrlField(src.tileBgImageUrl, storeId),
    tileBgOverlayOpacity,
    cashierBgImageUrl: sanitizeImageUrlField(src.cashierBgImageUrl, storeId),
    cashierBgOpacity,
    moduleLogos,
  };

  return JSON.stringify(sanitized);
}
