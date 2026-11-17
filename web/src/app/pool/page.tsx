import type { Metadata } from "next";
import { PoolScreen } from "@/components/screens/PoolScreen";

export const metadata: Metadata = { title: "Pool" };

export default function PoolPage() {
  return <PoolScreen />;
}
