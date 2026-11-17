import type { Metadata } from "next";
import { SendScreen } from "@/components/screens/SendScreen";

export const metadata: Metadata = { title: "Send" };

export default function SendPage() {
  return <SendScreen />;
}
