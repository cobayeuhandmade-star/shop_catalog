import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { auth } from "@/auth";
import { revalidatePath } from 'next/cache';

// GET /api/products/[id] - Lấy chi tiết 1 sản phẩm
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const resolvedParams = await params;
    const id = parseInt(resolvedParams.id);

    if (isNaN(id)) {
      return NextResponse.json({ error: 'ID không hợp lệ' }, { status: 400 });
    }

    const product = await prisma.product.findUnique({
      where: { id },
      include: {
        images: {
          orderBy: { order: 'asc' }, // Sắp xếp ảnh theo thứ tự order
        },
      },
    });

    if (!product) {
      return NextResponse.json({ error: 'Không tìm thấy sản phẩm' }, { status: 404 });
    }

    return NextResponse.json({ product }, { status: 200 });
  } catch (error) {
    console.error("Error fetching product:", error);
    return NextResponse.json({ error: 'Lỗi khi tải thông tin sản phẩm' }, { status: 500 });
  }
}

// PUT /api/products/[id] - Cập nhật sản phẩm (Admin only)
export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Kích hoạt check session
    const session = await auth();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const resolvedParams = await params;
    const id = parseInt(resolvedParams.id);
    if (isNaN(id)) return NextResponse.json({ error: 'ID không hợp lệ' }, { status: 400 });

    const body = await request.json();
    const {
      name,
      price,
      category,
      subCategory,
      material,
      size,
      description,
      isActive,
      isFeatured,
      images,
      imagesChanged,
    } = body;

    const productData = {
      ...(name && { name }),
      ...(price !== undefined && { price }),
      ...(category && { category }),
      ...(subCategory !== undefined && { subCategory: subCategory || null }),
      ...(material !== undefined && { material: material || null }),
      ...(size !== undefined && { size: size || null }),
      ...(description !== undefined && { description: description || null }),
      ...(isActive !== undefined && { isActive }),
      ...(isFeatured !== undefined && { isFeatured }),
    };

    const shouldUpdateImages = Array.isArray(images) && imagesChanged !== false;

    let responseProduct;
    if (!shouldUpdateImages) {
      responseProduct = await prisma.product.update({
        where: { id },
        data: productData,
      });
    } else {
      const normalizedImages = images
        .filter((img: { url?: unknown }) => typeof img?.url === 'string' && img.url.trim().length > 0)
        .map((img: { url: string; isMain?: boolean; order?: number }, index: number) => ({
          url: img.url.trim(),
          isMain: Boolean(img.isMain),
          order: typeof img.order === 'number' ? img.order : index,
        }));

      if (normalizedImages.length > 0 && !normalizedImages.some((img) => img.isMain)) {
        normalizedImages[0].isMain = true;
      }

      const [updatedProduct] = await prisma.$transaction([
        prisma.product.update({
          where: { id },
          data: productData,
        }),
        prisma.productImage.deleteMany({
          where: { productId: id },
        }),
        ...(normalizedImages.length > 0
          ? [
              prisma.productImage.createMany({
                data: normalizedImages.map((img) => ({
                  productId: id,
                  url: img.url,
                  isMain: img.isMain,
                  order: img.order,
                })),
              }),
            ]
          : []),
      ]);

      responseProduct = {
        ...updatedProduct,
        images: normalizedImages,
      };
    }

    revalidatePath('/', 'layout'); // Xóa cache toàn trang

    return NextResponse.json({ product: responseProduct }, { status: 200 });
  } catch (error: unknown) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      (error as { code?: string }).code === 'P2025'
    ) {
      return NextResponse.json({ error: 'Không tìm thấy sản phẩm' }, { status: 404 });
    }
    console.error("Error updating product:", error);
    return NextResponse.json({ error: 'Lỗi khi cập nhật sản phẩm' }, { status: 500 });
  }
}

// DELETE /api/products/[id] - Xóa sản phẩm (Admin only)
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Kích hoạt check session
    const session = await auth();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const resolvedParams = await params;
    const id = parseInt(resolvedParams.id);
    if (isNaN(id)) return NextResponse.json({ error: 'ID không hợp lệ' }, { status: 400 });

    // Prisma Cascade Delete sẽ tự động xóa các ProductImage liên quan
    await prisma.product.delete({
      where: { id },
    });

    revalidatePath('/', 'layout'); // Xóa cache toàn trang

    return NextResponse.json({ success: true, message: 'Đã xóa sản phẩm' }, { status: 200 });
  } catch (error) {
    console.error("Error deleting product:", error);
    return NextResponse.json({ error: 'Lỗi khi xóa sản phẩm' }, { status: 500 });
  }
}
