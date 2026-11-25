import type { Metadata } from "next";
import { WhenScreen } from "@/components/screens/WhenScreen";

export const metadata: Metadata = { title: "Pay when" };

export default function WhenPage() {
  return <WhenScreen />;
}
