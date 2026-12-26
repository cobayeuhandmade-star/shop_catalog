"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from "react";
import { useRouter } from "next/navigation";
import styles from "./ProductForm.module.css";
import {
  createConcurrencyLimiter,
  optimizeImageOnClient,
  uploadImageFile,
} from "@/lib/client-image";

type ImageUploadStatus = "compressing" | "uploading" | "done" | "error";

type ProductImageItem = {
  localId: string;
  id?: number;
  url: string;
  previewUrl?: string;
  isMain: boolean;
  order: number;
  status: ImageUploadStatus;
  errorMsg?: string;
  file?: File;
  isOptimizedFile?: boolean;
};

type InitialProductImage = {
  id?: number;
  url: string;
  isMain: boolean;
  order?: number;
};

type InitialProductData = {
  id: number;
  name?: string;
  price?: string;
  category?: string;
  subCategory?: string | null;
  material?: string | null;
  size?: string | null;
  description?: string | null;
  isActive?: boolean;
  isFeatured?: boolean;
  images?: InitialProductImage[];
};

type ProductFormProps = {
  initialData?: InitialProductData;
  isEditing?: boolean;
};

function createLocalId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function isUploadedUrl(url: string | undefined): url is string {
  return Boolean(url && !url.startsWith("blob:") && url.trim().length > 0);
}

export default function ProductForm({ initialData, isEditing = false }: ProductFormProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [submitStatus, setSubmitStatus] = useState("");
  const [error, setError] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  const [formData, setFormData] = useState({
    name: initialData?.name || "",
    price: initialData?.price || "",
    category: initialData?.category || "Nội thất",
    subCategory: initialData?.subCategory || "",
    material: initialData?.material || "",
    size: initialData?.size || "",
    description: initialData?.description || "",
    isActive: initialData?.isActive !== undefined ? initialData.isActive : true,
    isFeatured: initialData?.isFeatured || false,
  });

  const initialImages = useMemo<ProductImageItem[]>(() => {
    return (initialData?.images || []).map((img, index) => ({
      localId: `existing-${img.id ?? index}`,
      id: img.id,
      url: img.url,
      isMain: Boolean(img.isMain),
      order: img.order ?? index,
      status: "done",
    }));
  }, [initialData?.images]);

  const initialImagesSignature = useMemo(() => {
    return JSON.stringify(
      (initialData?.images || []).map((img, index) => ({
        url: img.url,
        isMain: Boolean(img.isMain),
        order: img.order ?? index,
      }))
    );
  }, [initialData?.images]);

  const [images, setImages] = useState<ProductImageItem[]>(initialImages);

  // Refs giữ trạng thái mới nhất cho async upload & cleanup, tránh stale closure
  const imagesRef = useRef<ProductImageItem[]>(images);
  useEffect(() => {
    imagesRef.current = images;
  }, [images]);

  const uploadPromisesRef = useRef<Map<string, Promise<string>>>(new Map());
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const resolvedUrlsRef = useRef<Map<string, string>>(new Map());
  const previewUrlsRef = useRef<Set<string>>(new Set());
  const isMountedRef = useRef(true);

  const runCompressLimited = useMemo(() => createConcurrencyLimiter(2), []);
  const runUploadLimited = useMemo(() => createConcurrencyLimiter(3), []);

  useEffect(() => {
    isMountedRef.current = true;
    const controllers = abortControllersRef.current;
    const previews = previewUrlsRef.current;
    return () => {
      isMountedRef.current = false;
      controllers.forEach((ctrl) => ctrl.abort());
      controllers.clear();
      previews.forEach((url) => URL.revokeObjectURL(url));
      previews.clear();
    };
  }, []);

  const updateItemById = useCallback(
    (localId: string, patch: Partial<ProductImageItem>) => {
      if (!isMountedRef.current) return;
      setImages((prev) =>
        prev.map((item) => (item.localId === localId ? { ...item, ...patch } : item))
      );
    },
    []
  );

  const startUploadPipeline = useCallback(
    (localId: string, sourceFile: File, alreadyOptimized = false): Promise<string> => {
      const existingPromise = uploadPromisesRef.current.get(localId);
      if (existingPromise) return existingPromise;

      const controller = new AbortController();
      abortControllersRef.current.set(localId, controller);

      const task = (async () => {
        try {
          let fileToUpload = sourceFile;

          if (!alreadyOptimized) {
            updateItemById(localId, { status: "compressing", errorMsg: undefined });
            fileToUpload = await runCompressLimited(() => optimizeImageOnClient(sourceFile));
            if (controller.signal.aborted || !isMountedRef.current) {
              throw new DOMException("Aborted", "AbortError");
            }

            const previewUrl = URL.createObjectURL(fileToUpload);
            previewUrlsRef.current.add(previewUrl);
            updateItemById(localId, {
              previewUrl,
              file: fileToUpload,
              isOptimizedFile: true,
              status: "uploading",
            });
          } else {
            updateItemById(localId, { status: "uploading", errorMsg: undefined });
          }

          const uploadedUrl = await runUploadLimited(() =>
            uploadImageFile(fileToUpload, controller.signal)
          );

          resolvedUrlsRef.current.set(localId, uploadedUrl);
          updateItemById(localId, {
            url: uploadedUrl,
            status: "done",
            file: undefined,
            errorMsg: undefined,
          });

          return uploadedUrl;
        } catch (err: unknown) {
          const isAbort = err instanceof DOMException && err.name === "AbortError";
          if (!isAbort && isMountedRef.current) {
            const msg = err instanceof Error ? err.message : "Upload ảnh thất bại";
            updateItemById(localId, {
              status: "error",
              errorMsg: msg,
            });
          }
          throw err;
        } finally {
          uploadPromisesRef.current.delete(localId);
          abortControllersRef.current.delete(localId);
        }
      })();

      uploadPromisesRef.current.set(localId, task);
      return task;
    },
    [runCompressLimited, runUploadLimited, updateItemById]
  );

  const enqueueFiles = useCallback(
    (fileList: File[]) => {
      if (fileList.length === 0) return;
      setError("");

      const baseOrder = imagesRef.current.length;
      const hasAnyExisting = imagesRef.current.length > 0;

      const newItems: ProductImageItem[] = fileList.map((file, index) => ({
        localId: createLocalId(),
        url: "",
        isMain: !hasAnyExisting && index === 0,
        order: baseOrder + index,
        status: "compressing",
        file,
      }));

      setImages((prev) => [...prev, ...newItems]);

      // Nén và upload song song ngay lập tức trong nền
      newItems.forEach((item) => {
        if (item.file) {
          startUploadPipeline(item.localId, item.file, false).catch(() => {
            // Lỗi đã được ghi lên từng thẻ ảnh để người dùng thử lại hoặc xóa
          });
        }
      });
    },
    [startUploadPipeline]
  );

  const handleInputChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value, type } = e.target;
    setFormData((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? (e.target as HTMLInputElement).checked : value,
      ...(name === "category" ? { subCategory: "" } : {}),
    }));
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files) return;
    enqueueFiles(Array.from(e.target.files));
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      enqueueFiles(Array.from(e.dataTransfer.files));
    }
  };

  const removeImage = (localId: string) => {
    const controller = abortControllersRef.current.get(localId);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(localId);
    }
    uploadPromisesRef.current.delete(localId);
    resolvedUrlsRef.current.delete(localId);

    const target = imagesRef.current.find((img) => img.localId === localId);
    if (target?.previewUrl) {
      URL.revokeObjectURL(target.previewUrl);
      previewUrlsRef.current.delete(target.previewUrl);
    }

    setImages((prev) => {
      const updated = prev
        .filter((img) => img.localId !== localId)
        .map((img, idx) => ({ ...img, order: idx }));
      if (updated.length > 0 && !updated.some((img) => img.isMain)) {
        updated[0] = { ...updated[0], isMain: true };
      }
      return updated;
    });
  };

  const setMainImage = (localId: string) => {
    setImages((prev) =>
      prev.map((img) => ({
        ...img,
        isMain: img.localId === localId,
      }))
    );
  };

  const moveImage = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    setImages((prev) => {
      if (targetIndex < 0 || targetIndex >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIndex, 0, moved);
      return copy.map((img, idx) => ({ ...img, order: idx }));
    });
  };

  const retryUpload = (item: ProductImageItem) => {
    if (!item.file) return;
    startUploadPipeline(item.localId, item.file, Boolean(item.isOptimizedFile)).catch(() => {
      // Lỗi đã hiển thị trên thẻ ảnh
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");
    setSubmitStatus("");

    try {
      if (!formData.name.trim() || !formData.price.trim()) {
        throw new Error("Vui lòng điền đủ tên và giá sản phẩm");
      }

      const snapshotImages = imagesRef.current;
      if (snapshotImages.length === 0) {
        throw new Error("Vui lòng chọn ít nhất 1 ảnh cho sản phẩm");
      }

      // Chờ các ảnh đang upload dở hoặc thử lại ảnh bị lỗi
      const pendingPromises: Promise<string>[] = [];
      for (const img of snapshotImages) {
        const currentResolved = resolvedUrlsRef.current.get(img.localId) || img.url;
        if (isUploadedUrl(currentResolved)) continue;

        const inFlight = uploadPromisesRef.current.get(img.localId);
        if (inFlight) {
          pendingPromises.push(inFlight);
        } else if (img.file) {
          pendingPromises.push(
            startUploadPipeline(img.localId, img.file, Boolean(img.isOptimizedFile))
          );
        }
      }

      if (pendingPromises.length > 0) {
        setSubmitStatus(`Đang hoàn tất tải ${pendingPromises.length} ảnh lên...`);
        await Promise.allSettled(pendingPromises);
      }

      // Đọc lại snapshot mới nhất sau khi upload xong
      const latestImages = imagesRef.current;
      if (latestImages.length === 0) {
        throw new Error("Vui lòng chọn ít nhất 1 ảnh cho sản phẩm");
      }

      const finalImages = latestImages.map((img, index) => {
        const finalUrl = resolvedUrlsRef.current.get(img.localId) || img.url;
        return {
          url: finalUrl,
          isMain: img.isMain,
          order: index,
        };
      });

      const unresolved = finalImages.find((img) => !isUploadedUrl(img.url));
      if (unresolved) {
        throw new Error(
          "Một số ảnh chưa tải lên thành công. Vui lòng bấm 'Thử lại' trên ảnh lỗi hoặc xóa ảnh đó."
        );
      }

      if (!finalImages.some((img) => img.isMain)) {
        finalImages[0].isMain = true;
      }

      setSubmitStatus("Đang lưu sản phẩm...");

      const imagesChanged = !isEditing || JSON.stringify(finalImages) !== initialImagesSignature;

      const url = isEditing && initialData ? `/api/products/${initialData.id}` : "/api/products";
      const method = isEditing ? "PUT" : "POST";

      const payload = {
        ...formData,
        name: formData.name.trim(),
        price: formData.price.trim(),
        images: finalImages,
        imagesChanged,
      };

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let serverError = "Lưu sản phẩm thất bại";
        try {
          const errData = await res.json();
          if (errData?.error) serverError = errData.error;
        } catch {
          // Ignore non-JSON error
        }
        throw new Error(serverError);
      }

      setSubmitStatus("Đã lưu thành công!");
      router.push("/admin/products");
      router.refresh();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Đã xảy ra lỗi");
      setSubmitStatus("");
      setIsLoading(false);
    }
  };

  const pendingCount = images.filter(
    (img) => img.status === "compressing" || img.status === "uploading"
  ).length;
  const errorCount = images.filter((img) => img.status === "error").length;
  const doneCount = images.filter((img) => img.status === "done").length;

  return (
    <div className={styles.formContainer}>
      {error && (
        <div
          style={{
            padding: "10px 14px",
            backgroundColor: "#fef2f2",
            color: "#dc2626",
            border: "1px solid #fecaca",
            marginBottom: "20px",
            borderRadius: "6px",
          }}
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit}>
        <div className={styles.formGrid}>
          <div className={styles.formGroup}>
            <label className={styles.label}>Tên sản phẩm *</label>
            <input
              type="text"
              name="name"
              value={formData.name}
              onChange={handleInputChange}
              className={styles.input}
              placeholder="VD: Sofa vải cao cấp"
              required
            />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Giá bán (VNĐ) *</label>
            <input
              type="text"
              name="price"
              value={formData.price}
              onChange={handleInputChange}
              className={styles.input}
              placeholder="VD: 1.500.000 VNĐ hoặc Từ 100k - 200k"
              required
            />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Danh mục *</label>
            <select
              name="category"
              value={formData.category}
              onChange={handleInputChange}
              className={styles.select}
            >
              <option value="Nội thất">Nội thất</option>
              <option value="Noel">Noel</option>
              <option value="Tết">Tết</option>
              <option value="Hoa khô">Hoa khô</option>
            </select>
          </div>

          {(formData.category === "Nội thất" || formData.category === "Noel") && (
            <div className={styles.formGroup}>
              <label className={styles.label}>Mục con</label>
              <select
                name="subCategory"
                value={formData.subCategory}
                onChange={handleInputChange}
                className={styles.select}
              >
                <option value="">-- Chọn mục con --</option>
                {formData.category === "Nội thất" && (
                  <>
                    <option value="Bàn">Bàn</option>
                    <option value="Ghế">Ghế</option>
                    <option value="Tủ">Tủ</option>
                    <option value="Kệ">Kệ</option>
                    <option value="Combo">Combo</option>
                    <option value="Khác">Khác</option>
                  </>
                )}
                {formData.category === "Noel" && (
                  <>
                    <option value="Lò sưởi & Tuần Lộc">Lò sưởi &amp; Tuần Lộc</option>
                    <option value="Cây Thông">Cây Thông</option>
                    <option value="Vòng Nguyệt Quế & Sản Phẩm Treo">
                      Vòng Nguyệt Quế &amp; Sản Phẩm Treo
                    </option>
                    <option value="Sản phẩm treo cây thông">Sản phẩm treo cây thông</option>
                    <option value="Sản Phẩm Để Bàn">Sản Phẩm Để Bàn</option>
                    <option value="Concept">Concept</option>
                    <option value="Khác">Khác</option>
                  </>
                )}
              </select>
            </div>
          )}

          <div className={styles.formGroup}>
            <label className={styles.label}>Chất liệu</label>
            <input
              type="text"
              name="material"
              value={formData.material}
              onChange={handleInputChange}
              className={styles.input}
              placeholder="VD: Gỗ sồi, vải nỉ..."
            />
          </div>

          <div className={styles.formGroup}>
            <label className={styles.label}>Kích thước</label>
            <input
              type="text"
              name="size"
              value={formData.size}
              onChange={handleInputChange}
              className={styles.input}
              placeholder="VD: 120x60x45 cm"
            />
          </div>

          <div
            className={styles.formGroup}
            style={{ alignSelf: "center", display: "flex", flexDirection: "column", gap: "10px" }}
          >
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                name="isActive"
                checked={formData.isActive}
                onChange={handleInputChange}
              />
              Hiển thị sản phẩm trên website
            </label>
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                name="isFeatured"
                checked={formData.isFeatured}
                onChange={handleInputChange}
              />
              Hiển thị ở mục Nổi bật trên Trang chủ
            </label>
          </div>

          <div className={`${styles.formGroup} ${styles.fullWidth}`}>
            <label className={styles.label}>Mô tả chi tiết</label>
            <textarea
              name="description"
              value={formData.description}
              onChange={handleInputChange}
              className={styles.textarea}
              placeholder="Viết mô tả sản phẩm tại đây..."
            />
          </div>
        </div>

        {/* Image Upload Section */}
        <div className={styles.imageUploadSection}>
          <div className={styles.uploadHeaderRow}>
            <label className={styles.label} style={{ marginBottom: 0 }}>
              Hình ảnh sản phẩm * (Tự động nén nhẹ &amp; tải lên ngay khi chọn)
            </label>
            {images.length > 0 && (
              <span className={styles.uploadSummary}>
                {pendingCount > 0
                  ? `Đang tải ${pendingCount} ảnh (${doneCount}/${images.length} xong)...`
                  : errorCount > 0
                  ? `${doneCount}/${images.length} ảnh xong (${errorCount} lỗi)`
                  : `✓ ${doneCount}/${images.length} ảnh đã sẵn sàng`}
              </span>
            )}
          </div>

          <div
            className={`${styles.uploadBox} ${isDragging ? styles.uploadBoxDragging : ""}`}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
          >
            <div className={styles.uploadIcon}>
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                width="32"
                height="32"
                style={{ margin: "0 auto" }}
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="17 8 12 3 7 8"></polyline>
                <line x1="12" y1="3" x2="12" y2="15"></line>
              </svg>
            </div>
            <p>Click hoặc kéo thả ảnh vào đây (JPG, PNG, WEBP — chọn nhiều ảnh cùng lúc)</p>
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileSelect}
              className={styles.hiddenInput}
              accept="image/png, image/jpeg, image/webp"
              multiple
            />
          </div>

          {images.length > 0 && (
            <div className={styles.imageGrid}>
              {images.map((img, index) => {
                const displaySrc = img.previewUrl || img.url;
                return (
                  <div key={img.localId} className={styles.imageCard}>
                    {img.isMain && <span className={styles.mainBadge}>Ảnh chính</span>}

                    {displaySrc ? (
                      <img
                        src={displaySrc}
                        alt={`Preview ${index + 1}`}
                        className={styles.imagePreview}
                      />
                    ) : (
                      <div className={styles.imagePlaceholder}>Đang chuẩn bị...</div>
                    )}

                    {img.status === "compressing" && (
                      <div className={styles.statusOverlay}>
                        <span className={styles.spinner}></span>
                        <span>Đang tối ưu...</span>
                      </div>
                    )}

                    {img.status === "uploading" && (
                      <div className={styles.statusOverlay}>
                        <span className={styles.spinner}></span>
                        <span>Đang tải lên...</span>
                      </div>
                    )}

                    {img.status === "error" && (
                      <div className={`${styles.statusOverlay} ${styles.statusOverlayError}`}>
                        <span
                          title={img.errorMsg}
                          style={{
                            display: "-webkit-box",
                            WebkitLineClamp: 3,
                            WebkitBoxOrient: "vertical",
                            overflow: "hidden",
                            lineHeight: 1.3,
                          }}
                        >
                          {img.errorMsg || "Lỗi tải ảnh"}
                        </span>
                        {img.file && (
                          <button
                            type="button"
                            className={styles.retryBtn}
                            onClick={() => retryUpload(img)}
                          >
                            Thử lại
                          </button>
                        )}
                      </div>
                    )}

                    <div className={styles.imageActions}>
                      <div className={styles.leftActions}>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          onClick={() => setMainImage(img.localId)}
                          title="Đặt làm ảnh chính"
                        >
                          {img.isMain ? "★" : "☆"}
                        </button>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          onClick={() => moveImage(index, -1)}
                          disabled={index === 0}
                          title="Đưa sang trái"
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          className={styles.actionBtn}
                          onClick={() => moveImage(index, 1)}
                          disabled={index === images.length - 1}
                          title="Đưa sang phải"
                        >
                          →
                        </button>
                      </div>
                      <button
                        type="button"
                        className={`${styles.actionBtn} ${styles.deleteBtn}`}
                        onClick={() => removeImage(img.localId)}
                        title="Xóa ảnh"
                      >
                        Xóa
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className={styles.actions}>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => router.push("/admin/products")}
            disabled={isLoading}
          >
            Hủy bỏ
          </button>
          <button type="submit" className="btn btn-primary" disabled={isLoading}>
            {isLoading
              ? submitStatus || "Đang xử lý..."
              : isEditing
              ? "Cập nhật sản phẩm"
              : "Lưu sản phẩm"}
          </button>
        </div>
      </form>
    </div>
  );
}
