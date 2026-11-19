import type { Metadata } from "next";
import { BuildScreen } from "@/components/screens/BuildScreen";

export const metadata: Metadata = { title: "Build" };

export default function BuildPage() {
  return <BuildScreen />;
}
