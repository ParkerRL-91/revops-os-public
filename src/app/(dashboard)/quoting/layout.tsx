import { requireModule } from "@/lib/modules/guards";

export default async function QuotingLayout({ children }: { children: React.ReactNode }) {
  await requireModule("quoting");
  return <div className="mx-auto w-full max-w-[1560px]">{children}</div>;
}
