import { notFound } from "next/navigation";
import { FEATURES, getFeature } from "@/lib/site/features";
import { CARD_SIZE, socialCard } from "@/lib/site/socialCard";

export const size = CARD_SIZE;
export const contentType = "image/png";

export function generateStaticParams() {
  return FEATURES.map((x) => ({ slug: x.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const item = getFeature((await params).slug);
  if (!item) notFound();
  return socialCard("Feature", item.seoTitle);
}
