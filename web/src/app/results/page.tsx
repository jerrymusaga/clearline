import type { Metadata } from "next";
import { HowItWorks } from "@/components/HowItWorks";
import { ResultsScreen } from "@/components/screens/ResultsScreen";
import { SolverRepay } from "@/components/SolverRepay";

export const metadata: Metadata = { title: "Proof" };

export default function ResultsPage() {
  return (
    <>
      <ResultsScreen />
      <HowItWorks />
      <SolverRepay />
    </>
  );
}
