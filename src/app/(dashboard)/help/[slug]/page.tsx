import { notFound } from "next/navigation";
import { GuideView } from "@/components/help/guide-view";
import { getGuide } from "@/lib/help";

export default async function HelpGuidePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const guide = getGuide(slug);
  if (!guide) notFound();
  return <GuideView guide={guide} />;
}
