import sharp from 'sharp';

/** Ảnh upload từ admin tối đa 10MB */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

const MAX_DIMENSION = 2000;
const WEBP_QUALITY = 82;

/**
 * Chuẩn hoá ảnh: xoay theo EXIF, resize cạnh dài tối đa 2000px, nén WebP.
 * Nếu ảnh gửi lên đã là WebP đạt chuẩn (tối ưu sẵn từ trình duyệt), bỏ qua nén lại để tiết kiệm CPU.
 */
export async function optimizeImage(input: Buffer): Promise<Buffer> {
  const image = sharp(input, { failOn: 'none' });
  const meta = await image.metadata();

  const isAlreadyOptimizedWebp =
    meta.format === 'webp' &&
    (meta.width ?? 0) > 0 &&
    (meta.height ?? 0) > 0 &&
    (meta.width ?? 0) <= MAX_DIMENSION &&
    (meta.height ?? 0) <= MAX_DIMENSION &&
    (!meta.orientation || meta.orientation === 1) &&
    input.length <= 600 * 1024;

  if (isAlreadyOptimizedWebp) {
    return input;
  }

  return sharp(input, { failOn: 'none' })
    .rotate()
    .resize({
      width: MAX_DIMENSION,
      height: MAX_DIMENSION,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .webp({ quality: WEBP_QUALITY, effort: 2 })
    .toBuffer();
}

/** Resize theo chiều rộng cố định, dùng cho script tạo nhiều kích thước. */
export async function resizeToWidth(input: Buffer, width: number): Promise<Buffer> {
  return sharp(input, { failOn: 'none' })
    .rotate()
    .resize({ width, fit: 'inside', withoutEnlargement: true })
    .webp({ quality: WEBP_QUALITY, effort: 4 })
    .toBuffer();
}
