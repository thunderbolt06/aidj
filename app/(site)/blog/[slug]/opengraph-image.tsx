import { notFound } from "next/navigation";
import { POSTS, getPost } from "@/lib/site/posts";
import { CARD_SIZE, socialCard } from "@/lib/site/socialCard";

export const size = CARD_SIZE;
export const contentType = "image/png";

export function generateStaticParams() {
  return POSTS.map((x) => ({ slug: x.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const item = getPost((await params).slug);
  if (!item) notFound();
  return socialCard(item.tag, item.title);
}
