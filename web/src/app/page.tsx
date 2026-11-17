import { Hero } from "@/components/Hero";
import { HowItWorks } from "@/components/HowItWorks";
import { Outcomes } from "@/components/Outcomes";
import { SolverRepay } from "@/components/SolverRepay";
import { ResultsSheet } from "@/components/ResultsSheet";

export default function Home() {
  return (
    <>
      <Hero />
      <ResultsSheet />
      <HowItWorks />
      <Outcomes />
      <SolverRepay />
    </>
  );
}
