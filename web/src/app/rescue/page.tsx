import type { Metadata } from "next";
import { RescueScreen } from "@/components/screens/RescueScreen";

export const metadata: Metadata = { title: "Rescue" };

export default function RescuePage() {
  return <RescueScreen />;
}
