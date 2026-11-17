import type { Metadata } from "next";
import { ResultsScreen } from "@/components/screens/ResultsScreen";

export const metadata: Metadata = { title: "Results" };

export default function ResultsPage() {
  return <ResultsScreen />;
}
