const MAX_DIMENSION = 2000;
const WEBP_QUALITY = 0.82;
const JPEG_FALLBACK_QUALITY = 0.85;
const RETRY_WEBP_QUALITY = 0.72;
const VERCEL_SAFE_BYTES = 4 * 1024 * 1024; // An toàn dưới giới hạn 4.5MB của Vercel Serverless
const ALREADY_OPTIMAL_WEBP_BYTES = 450 * 1024;
const MAX_RAW_UPLOAD_BYTES = 25 * 1024 * 1024;

type DecodedSource = {
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, targetW: number, targetH: number) => void;
  cleanup: () => void;
};

function isSupportedImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(jpe?g|png|webp|gif|avif|heic|heif|bmp)$/i.test(file.name);
}

async function decodeWithHtmlImage(file: File): Promise<DecodedSource> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Không thể giải mã ảnh'));
      el.src = objectUrl;
    });

    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (ctx, targetW, targetH) => {
        ctx.drawImage(img, 0, 0, targetW, targetH);
      },
      cleanup: () => {
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function decodeImage(file: File): Promise<DecodedSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, targetW, targetH) => {
          ctx.drawImage(bitmap, 0, 0, targetW, targetH);
        },
        cleanup: () => {
          bitmap.close();
        },
      };
    } catch {
      // Fallback sang HTMLImageElement nếu trình duyệt không hỗ trợ decode qua createImageBitmap
    }
  }
  return decodeWithHtmlImage(file);
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function replaceExtension(filename: string, ext: string): string {
  const base = filename.replace(/\.[^.]+$/, '') || 'image';
  return `${base}.${ext}`;
}

/**
 * Nén và thu nhỏ ảnh ngay trên trình duyệt trước khi upload:
 * - Giữ tỉ lệ, cạnh dài tối đa 2000px (tránh vượt giới hạn canvas trên Safari/mobile)
 * - Xuất WebP (fallback JPEG nếu trình duyệt cũ không hỗ trợ WebP)
 * - Giảm dung lượng từ vài MB xuống ~100–300KB để upload cực nhanh trên mọi mạng/máy
 */
export async function optimizeImageOnClient(file: File): Promise<File> {
  if (!isSupportedImageFile(file)) {
    throw new Error('File phải là hình ảnh (JPG, PNG, WEBP).');
  }

  if (file.size > MAX_RAW_UPLOAD_BYTES) {
    throw new Error('Ảnh quá lớn (tối đa 25MB). Vui lòng chọn ảnh nhẹ hơn.');
  }

  if (file.type === 'image/gif' && file.size <= VERCEL_SAFE_BYTES) {
    return file;
  }

  let decoded: DecodedSource | null = null;
  try {
    decoded = await decodeImage(file);
  } catch {
    if (file.size <= VERCEL_SAFE_BYTES) {
      return file;
    }
    throw new Error(
      'Trình duyệt không đọc được ảnh này hoặc ảnh quá 4MB (nếu là HEIC từ iPhone, hãy chuyển sang JPG trước).'
    );
  }

  const canvas = document.createElement('canvas');
  try {
    const { width, height } = decoded;
    if (width <= 0 || height <= 0) {
      if (file.size <= VERCEL_SAFE_BYTES) return file;
      throw new Error('Kích thước ảnh không hợp lệ.');
    }

    // Ảnh đã là WebP chuẩn và đủ nhẹ -> giữ nguyên, không nén lại gây giảm nét
    if (
      file.type === 'image/webp' &&
      width <= MAX_DIMENSION &&
      height <= MAX_DIMENSION &&
      file.size <= ALREADY_OPTIMAL_WEBP_BYTES
    ) {
      return file;
    }

    const longest = Math.max(width, height);
    const scale = longest > MAX_DIMENSION ? MAX_DIMENSION / longest : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      if (file.size <= VERCEL_SAFE_BYTES) return file;
      throw new Error('Không khởi tạo được bộ xử lý ảnh trên trình duyệt.');
    }

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    decoded.draw(ctx, targetW, targetH);

    // Giải phóng ImageBitmap sớm sau khi vẽ xong lên canvas
    decoded.cleanup();
    decoded = null;

    let blob = await canvasToBlob(canvas, 'image/webp', WEBP_QUALITY);
    if (!blob || blob.type !== 'image/webp') {
      blob = await canvasToBlob(canvas, 'image/jpeg', JPEG_FALLBACK_QUALITY);
    }

    if (blob && blob.size > 3.5 * 1024 * 1024) {
      const targetMime = blob.type === 'image/webp' ? 'image/webp' : 'image/jpeg';
      const tighter = await canvasToBlob(canvas, targetMime, RETRY_WEBP_QUALITY);
      if (tighter && tighter.size < blob.size) {
        blob = tighter;
      }
    }

    if (!blob) {
      if (file.size <= VERCEL_SAFE_BYTES) return file;
      throw new Error('Không nén được ảnh trên trình duyệt.');
    }

    if (blob.size > VERCEL_SAFE_BYTES) {
      throw new Error('Ảnh sau nén vẫn vượt 4MB. Vui lòng chọn ảnh khác nhỏ hơn.');
    }

    // Nếu ảnh gốc đã nhỏ hơn bản nén và nằm trong kích thước chuẩn
    if (
      width <= MAX_DIMENSION &&
      height <= MAX_DIMENSION &&
      file.size <= ALREADY_OPTIMAL_WEBP_BYTES &&
      blob.size >= file.size
    ) {
      return file;
    }

    const ext = blob.type === 'image/webp' ? 'webp' : 'jpg';
    return new File([blob], replaceExtension(file.name, ext), {
      type: blob.type,
      lastModified: Date.now(),
    });
  } finally {
    if (decoded) {
      decoded.cleanup();
    }
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Upload một file đã tối ưu lên /api/upload và trả về URL công khai. */
export async function uploadImageFile(
  file: File,
  signal?: AbortSignal
): Promise<string> {
  const formData = new FormData();
  formData.append('file', file);

  const res = await fetch('/api/upload', {
    method: 'POST',
    body: formData,
    signal,
  });

  if (res.status === 401) {
    throw new Error('Phiên đăng nhập đã hết hạn, vui lòng đăng nhập lại.');
  }

  let data: { url?: string; error?: string } = {};
  try {
    data = await res.json();
  } catch {
    // Ignore JSON parse error when body is empty or HTML error page (e.g., 413)
  }

  if (!res.ok || !data.url) {
    if (res.status === 413) {
      throw new Error('Ảnh vượt quá dung lượng cho phép (tối đa 4MB).');
    }
    throw new Error(data.error || 'Upload ảnh thất bại');
  }

  return data.url;
}

/** Tạo bộ giới hạn số tác vụ chạy song song (semaphore) để không nghẽn CPU/mạng trên máy yếu. */
export function createConcurrencyLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: Array<() => void> = [];

  return async function runLimited<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}
