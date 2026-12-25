import { notFound } from "next/navigation";
import { COMPARISONS, getComparison } from "@/lib/site/compare";
import { CARD_SIZE, socialCard } from "@/lib/site/socialCard";

export const size = CARD_SIZE;
export const contentType = "image/png";

export function generateStaticParams() {
  return COMPARISONS.map((x) => ({ slug: x.slug }));
}

export default async function Image({ params }: { params: Promise<{ slug: string }> }) {
  const item = getComparison((await params).slug);
  if (!item) notFound();
  return socialCard("Compare", item.title);
}
