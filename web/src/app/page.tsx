import { TwoChains } from "@/components/TwoChains";
import { HowItWorks } from "@/components/HowItWorks";
import { Outcomes } from "@/components/Outcomes";
import { SolverRepay } from "@/components/SolverRepay";
import { ResultsSheet } from "@/components/ResultsSheet";

export default function Home() {
  return (
    <>
      <TwoChains />
      <ResultsSheet />
      <HowItWorks />
      <Outcomes />
      <SolverRepay />
    </>
  );
}
