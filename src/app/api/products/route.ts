import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { auth } from "@/auth";
import { revalidatePath } from 'next/cache';

// GET /api/products - Lấy danh sách sản phẩm
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const category = searchParams.get('category');
    const subCategory = searchParams.get('subCategory');

    const products = await prisma.product.findMany({
      where: {
        ...(category && category !== 'all' ? { category } : {}),
        ...(subCategory && subCategory !== 'all' ? { subCategory } : {}),
        isActive: true, // Chỉ lấy sản phẩm đang public
      },
      include: {
        images: {
          where: { isMain: true }, // Chỉ lấy ảnh chính cho thumbnail
          take: 1,
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    return NextResponse.json({ products }, { status: 200 });
  } catch (error) {
    console.error("Error fetching products:", error);
    return NextResponse.json({ error: 'Lỗi khi tải danh sách sản phẩm' }, { status: 500 });
  }
}

// POST /api/products - Tạo sản phẩm mới (Dành cho Admin)
export async function POST(request: Request) {
  try {
    // Kích hoạt check session NextAuth
    const session = await auth();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const body = await request.json();
    const { name, price, category, subCategory, material, size, description, isActive, isFeatured, images } = body;

    if (!name || !price || !category) {
      return NextResponse.json({ error: 'Thiếu thông tin bắt buộc' }, { status: 400 });
    }

    const normalizedImages = Array.isArray(images)
      ? images
          .filter((img: { url?: unknown }) => typeof img?.url === 'string' && img.url.trim().length > 0)
          .map((img: { url: string; isMain?: boolean; order?: number }, index: number) => ({
            url: img.url.trim(),
            isMain: Boolean(img.isMain),
            order: typeof img.order === 'number' ? img.order : index,
          }))
      : [];

    if (normalizedImages.length > 0 && !normalizedImages.some((img) => img.isMain)) {
      normalizedImages[0].isMain = true;
    }

    const product = await prisma.product.create({
      data: {
        name,
        price,
        category,
        subCategory: subCategory || null,
        material: material || null,
        size: size || null,
        description: description || null,
        isActive: isActive !== undefined ? isActive : true,
        isFeatured: isFeatured !== undefined ? isFeatured : false,
        ...(normalizedImages.length > 0 && {
          images: {
            createMany: {
              data: normalizedImages,
            },
          },
        }),
      },
      include: { images: true },
    });

    revalidatePath('/', 'layout'); // Xóa cache toàn trang để UI cập nhật ngay lập tức

    return NextResponse.json({ product }, { status: 201 });
  } catch (error) {
    console.error("Error creating product:", error);
    return NextResponse.json({ error: 'Lỗi khi tạo sản phẩm' }, { status: 500 });
  }
}
