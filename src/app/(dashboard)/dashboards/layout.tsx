import { HomeQuoteSlot } from "@/components/quoting/home-quote-slot";
import { HomeQuoteSlotProvider } from "@/components/quoting/home-quote-slot-context";

export default function DashboardsLayout({ children }: { children: React.ReactNode }) {
  return <HomeQuoteSlotProvider slot={<HomeQuoteSlot />}>{children}</HomeQuoteSlotProvider>;
}
