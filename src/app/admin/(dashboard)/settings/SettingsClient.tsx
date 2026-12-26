"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { useRouter } from "next/navigation";
import styles from "./page.module.css";
import {
  createConcurrencyLimiter,
  optimizeImageOnClient,
  uploadImageFile,
} from "@/lib/client-image";

type GalleryImage = {
  id: number;
  url: string;
  title: string | null;
};

type SettingsClientProps = {
  initialAboutImage: string;
  initialGallery: GalleryImage[];
};

export default function SettingsClient({ initialAboutImage, initialGallery }: SettingsClientProps) {
  const router = useRouter();

  // States cho About Image
  const [aboutImage, setAboutImage] = useState(initialAboutImage);
  const [aboutPendingUpload, setAboutPendingUpload] = useState(false);
  const [hasNewAboutImage, setHasNewAboutImage] = useState(false);
  const [isSavingAbout, setIsSavingAbout] = useState(false);
  const aboutInputRef = useRef<HTMLInputElement>(null);
  const aboutUploadPromiseRef = useRef<Promise<string> | null>(null);
  const aboutUploadedUrlRef = useRef<string | null>(null);
  const aboutPreviewUrlRef = useRef<string | null>(null);
  const aboutAbortRef = useRef<AbortController | null>(null);

  // States cho Gallery
  const [gallery, setGallery] = useState<GalleryImage[]>(initialGallery);
  const [isUploadingGallery, setIsUploadingGallery] = useState(false);
  const [galleryProgress, setGalleryProgress] = useState("");
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const runCompressLimited = useMemo(() => createConcurrencyLimiter(2), []);
  const runUploadLimited = useMemo(() => createConcurrencyLimiter(3), []);

  useEffect(() => {
    return () => {
      aboutAbortRef.current?.abort();
      if (aboutPreviewUrlRef.current) {
        URL.revokeObjectURL(aboutPreviewUrlRef.current);
      }
    };
  }, []);

  // --- LOGIC CHO ABOUT IMAGE ---
  const handleAboutFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || !e.target.files[0]) return;
    const file = e.target.files[0];
    if (aboutInputRef.current) aboutInputRef.current.value = "";

    aboutAbortRef.current?.abort();
    const controller = new AbortController();
    aboutAbortRef.current = controller;
    aboutUploadedUrlRef.current = null;
    setHasNewAboutImage(true);
    setAboutPendingUpload(true);

    const promise = (async () => {
      const optimized = await optimizeImageOnClient(file);
      if (controller.signal.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }

      if (aboutPreviewUrlRef.current) {
        URL.revokeObjectURL(aboutPreviewUrlRef.current);
      }
      const preview = URL.createObjectURL(optimized);
      aboutPreviewUrlRef.current = preview;
      setAboutImage(preview);

      const url = await uploadImageFile(optimized, controller.signal);
      aboutUploadedUrlRef.current = url;
      setAboutPendingUpload(false);
      return url;
    })().catch((err) => {
      setAboutPendingUpload(false);
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        alert(err instanceof Error ? err.message : "Upload ảnh thất bại");
      }
      throw err;
    });

    aboutUploadPromiseRef.current = promise;
  };

  const saveAboutImage = async () => {
    setIsSavingAbout(true);
    try {
      let finalUrl = aboutUploadedUrlRef.current;

      if (!finalUrl && aboutUploadPromiseRef.current) {
        finalUrl = await aboutUploadPromiseRef.current;
      }

      if (!finalUrl) {
        throw new Error("Vui lòng chọn ảnh hợp lệ trước khi lưu");
      }

      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "ABOUT_IMAGE", value: finalUrl }),
      });

      if (!res.ok) throw new Error("Lưu cài đặt thất bại");

      setAboutImage(finalUrl);
      if (aboutPreviewUrlRef.current) {
        URL.revokeObjectURL(aboutPreviewUrlRef.current);
        aboutPreviewUrlRef.current = null;
      }
      aboutUploadedUrlRef.current = null;
      aboutUploadPromiseRef.current = null;
      setHasNewAboutImage(false);

      alert("Đã lưu ảnh Về chúng tôi!");
      router.refresh();
    } catch (err: unknown) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        alert(err instanceof Error ? err.message : "Lưu cài đặt thất bại");
      }
    } finally {
      setIsSavingAbout(false);
    }
  };

  // --- LOGIC CHO GALLERY ---
  const handleGalleryFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;

    const files = Array.from(e.target.files);
    if (galleryInputRef.current) galleryInputRef.current.value = "";

    setIsUploadingGallery(true);
    let completed = 0;
    setGalleryProgress(`Đang tối ưu & tải ${files.length} ảnh (0/${files.length})...`);

    try {
      // Nén và upload song song (tối đa 3 ảnh cùng lúc)
      const uploadedItems = await Promise.all(
        files.map(async (file) => {
          const optimized = await runCompressLimited(() => optimizeImageOnClient(file));
          const url = await runUploadLimited(() => uploadImageFile(optimized));
          completed++;
          setGalleryProgress(`Đang tải lên (${completed}/${files.length})...`);
          return { url, title: "Hình ảnh thực tế" };
        })
      );

      setGalleryProgress("Đang lưu vào thư viện...");
      const dbRes = await fetch("/api/gallery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: uploadedItems }),
      });

      if (!dbRes.ok) throw new Error("Lưu vào gallery thất bại");

      const created = await dbRes.json();
      const addedList: GalleryImage[] = Array.isArray(created) ? created : [created];
      setGallery((prev) => [...prev, ...addedList]);
      router.refresh();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Upload gallery thất bại");
    } finally {
      setIsUploadingGallery(false);
      setGalleryProgress("");
    }
  };

  const deleteGalleryImage = async (id: number) => {
    if (!confirm("Bạn có chắc muốn xóa ảnh này khỏi Gallery?")) return;

    try {
      const res = await fetch(`/api/gallery/${id}`, {
        method: "DELETE",
      });

      if (!res.ok) throw new Error("Xóa ảnh thất bại");

      setGallery((prev) => prev.filter((img) => img.id !== id));
      router.refresh();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : "Xóa ảnh thất bại");
    }
  };

  return (
    <div>
      {/* SECTION 1: ABOUT IMAGE */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Hình ảnh &quot;Về chúng tôi&quot; (About Section)</h2>

        <div className={styles.formGroup}>
          <label>Ảnh hiển thị hiện tại:</label>
          <img src={aboutImage} alt="About Preview" className={styles.previewImage} />
        </div>

        <div className={styles.formGroup}>
          <input
            type="file"
            accept="image/*"
            ref={aboutInputRef}
            onChange={handleAboutFileSelect}
            style={{ display: "none" }}
          />
          <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" className="btn btn-outline" onClick={() => aboutInputRef.current?.click()}>
              Chọn ảnh mới
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={saveAboutImage}
              disabled={isSavingAbout || !hasNewAboutImage}
            >
              {isSavingAbout ? "Đang lưu..." : aboutPendingUpload ? "Đang tải ảnh..." : "Lưu thay đổi"}
            </button>
          </div>
        </div>
      </section>

      {/* SECTION 2: GALLERY */}
      <section className={styles.section}>
        <h2 className={styles.sectionTitle}>Hình ảnh thực tế (Gallery)</h2>

        <div className={styles.formGroup}>
          <input
            type="file"
            accept="image/*"
            multiple
            ref={galleryInputRef}
            onChange={handleGalleryFileSelect}
            style={{ display: "none" }}
          />
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => galleryInputRef.current?.click()}
            disabled={isUploadingGallery}
          >
            {isUploadingGallery ? galleryProgress || "Đang tải ảnh lên..." : "+ Tải lên ảnh mới"}
          </button>
        </div>

        <div className={styles.galleryGrid}>
          {gallery.length === 0 && <p className="text-muted">Chưa có ảnh nào trong Gallery.</p>}

          {gallery.map((img) => (
            <div key={img.id} className={styles.galleryCard}>
              <div className={styles.galleryImageWrapper}>
                <img
                  src={img.url}
                  alt={img.title || "Gallery image"}
                  className={styles.galleryImage}
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className={styles.galleryInfo}>
                <button
                  type="button"
                  className={styles.deleteBtn}
                  onClick={() => deleteGalleryImage(img.id)}
                >
                  Xóa ảnh này
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
