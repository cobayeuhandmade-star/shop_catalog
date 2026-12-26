import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { auth } from "@/auth";

// Lấy danh sách ảnh gallery
export async function GET() {
  try {
    const images = await prisma.galleryImage.findMany({
      orderBy: { order: "asc" },
    });
    return NextResponse.json(images);
  } catch (error) {
    return NextResponse.json({ error: "Lỗi server" }, { status: 500 });
  }
}

// Thêm ảnh mới vào gallery
export async function POST(request: Request) {
  const session = await auth();
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = await request.json();

    if (Array.isArray(body?.items)) {
      const validItems = body.items.filter(
        (item: { url?: unknown }) => typeof item?.url === "string" && item.url.trim().length > 0
      );
      if (validItems.length === 0) {
        return NextResponse.json({ error: "Thiếu URL ảnh" }, { status: 400 });
      }

      const lastImage = await prisma.galleryImage.findFirst({
        orderBy: { order: "desc" },
        select: { order: true },
      });
      const startOrder = (lastImage?.order ?? -1) + 1;

      const images = await prisma.galleryImage.createManyAndReturn({
        data: validItems.map((item: { url: string; title?: string }, idx: number) => ({
          url: item.url.trim(),
          title: item.title || "Hình ảnh thực tế",
          order: startOrder + idx,
        })),
      });

      revalidatePath('/', 'layout');
      return NextResponse.json(images, { status: 201 });
    }

    const { url, title } = body;

    if (!url) {
      return NextResponse.json({ error: "Thiếu URL ảnh" }, { status: 400 });
    }

    // Đẩy ảnh mới vào cuối danh sách
    const lastImage = await prisma.galleryImage.findFirst({
      orderBy: { order: "desc" },
      select: { order: true },
    });
    const image = await prisma.galleryImage.create({
      data: {
        url,
        title,
        order: (lastImage?.order ?? -1) + 1,
      },
    });

    revalidatePath('/', 'layout');

    return NextResponse.json(image, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: "Lỗi server" }, { status: 500 });
  }
}
